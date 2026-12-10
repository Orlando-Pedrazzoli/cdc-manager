// 📄 src/lib/moloni-emission.ts
// =============================================================================
// CDC Clínicas — Emissão interna no Moloni (Fase 7A) — NÃO é server action
// -----------------------------------------------------------------------------
// Este ficheiro NÃO tem 'use server' de propósito. Num ficheiro 'use server'
// TODA a função exportada vira um endpoint POST público, mesmo que só seja
// chamada por outro código do servidor. As funções aqui são chamadas por
// billing.ts (cobrança e anulação) e por actions/moloni.ts, sempre DEPOIS de
// a sessão/permissão ter sido validada pelo chamador — por isso vivem em
// src/lib, fora da fronteira de actions.
//
// 25/11 (Victor): sempre FATURA + RECIBO em separado, nunca fatura-recibo;
// série da CLÍNICA da cobrança (lib/moloni.documentSetFor).
// · emitInvoiceFor      — fatura (cliente por NIF, artigos por referência
//   Dentoral); grava moloniDocumentId/Number/atcud; depois os recibos
// · emitPendingReceipts — um recibo por pagamento ainda sem recibo
// · emitCreditNoteFor   — nota de crédito (total ou parcial) já registada em
//   invoice.creditNotes, associada à fatura Moloni
// · tryEmitInvoice / tryEmitReceipts — emissão automática, best-effort
//   (tryEmitInvoice devolve o que aconteceu, para a cobrança o dizer à receção)
// Erros do Moloni voltam como mensagem; o registo interno nunca fica
// inconsistente (a fatura mantém-se 'awaiting-emission').
// =============================================================================

import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import Clinic from '@/models/Clinic';
import Doctor from '@/models/Doctor';
import Invoice, { type InvoiceDoc } from '@/models/Invoice';
import Patient from '@/models/Patient';
import Procedure from '@/models/Procedure';
import TreatmentType from '@/models/TreatmentType';
import {
  isMoloniEmissionReady,
  moloniEmitsReceipts,
  ensureCustomer,
  insertInvoice,
  insertReceipt,
  insertCreditNote,
  isUnknownOutcome,
  invoiceOurReference,
  documentLabel,
  findInvoicesByOurReference,
  findReceiptCandidates,
  paymentGetsAutomaticReceipt,
  type EmitLine,
} from '@/lib/moloni';
import {
  creditRequestFor,
  doctorLabelForInvoice,
  invoiceNotesWithDoctors,
  type InvoiceDoctor,
} from '@/lib/moloni-payloads';

export const lisbonDate = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);

async function linesFor(
  inv: Pick<InvoiceDoc, 'lines'>,
): Promise<{ lines: EmitLine[]; doctors: InvoiceDoctor[] }> {
  const procs = await Procedure.find({
    _id: { $in: inv.lines.map(l => l.procedureId) },
  })
    .select('treatmentTypeId doctorId')
    .lean();
  // 02/12/2026 (Victor): nome e OMD do médico que fez o ato
  const docs = await Doctor.find({
    _id: { $in: [...new Set(procs.map(p => String(p.doctorId)).filter(Boolean))] },
  })
    .select('name licenseNumber')
    .lean();
  const doctorOf = new Map<string, InvoiceDoctor>(
    docs.map(d => [
      String(d._id),
      { name: d.name, licenseNumber: (d.licenseNumber as string | null) ?? null },
    ]),
  );
  const tts = await TreatmentType.find({
    _id: { $in: procs.map(p => p.treatmentTypeId) },
  })
    .select('dentoralCode')
    .lean();
  const codeOf = new Map(
    tts.map(t => [String(t._id), (t.dentoralCode as string | null) ?? null]),
  );
  const lineDoctors: (InvoiceDoctor | null)[] = inv.lines.map(l => {
    const p = procs.find(x => String(x._id) === String(l.procedureId));
    return p?.doctorId ? (doctorOf.get(String(p.doctorId)) ?? null) : null;
  });
  const doctors = lineDoctors.filter((d): d is InvoiceDoctor => !!d);
  // Mais de um médico na mesma fatura: cada linha diz de quem é
  const perLine = new Set(doctors.map(d => d.name)).size > 1;
  const lines = inv.lines.map((l, i) => {
    const p = procs.find(x => String(x._id) === String(l.procedureId));
    const ref =
      (p && codeOf.get(String(p.treatmentTypeId))) ||
      `CDC-${String(p?.treatmentTypeId ?? l.procedureId).slice(-8)}`;
    const d = lineDoctors[i];
    // Atos clínicos: isentos (M07)
    return {
      reference: ref,
      name: l.description,
      priceCents: l.priceCents,
      qty: 1,
      vatRate: 0,
      ...(perLine && d ? { summary: doctorLabelForInvoice(d) } : {}),
    };
  });
  return { lines, doctors };
}

async function clinicSlugOf(clinicId: unknown): Promise<string> {
  const c = await Clinic.findById(clinicId).select('slug').lean();
  if (!c?.slug) throw new Error('Clínica do documento não encontrada.');
  return c.slug;
}

async function customerFor(inv: Pick<InvoiceDoc, 'patientId' | 'nifSnapshot'>): Promise<number> {
  const patient = await Patient.findById(inv.patientId)
    .select('name email phone address')
    .lean();
  if (!patient) throw new Error('Paciente não encontrado.');
  return ensureCustomer({
    name: patient.name,
    nif: inv.nifSnapshot ?? null, // o NIF DO DOCUMENTO (pode ser consumidor final)
    email: patient.email ?? null,
    phone: patient.phone ?? null,
    address: patient.address?.street ?? null,
    postalCode: patient.address?.postalCode ?? null,
    city: patient.address?.city ?? null,
  });
}

function insuranceNotes(inv: {
  insuranceSnapshot?: {
    company?: string | null;
    cardNumber?: string | null;
  } | null;
}): string | null {
  const s = inv.insuranceSnapshot;
  if (!s?.company) return null;
  return `Seguradora: ${s.company}${s.cardNumber ? ` · Cartão ${s.cardNumber}` : ''}`;
}

// -----------------------------------------------------------------------------
// Auditoria de 10/12/2026 (P0) — emissão sem duplicados
// · O direito de emitir obtém-se com UMA atualização condicional no MongoDB
//   (estado 'processing' + opId). Funciona entre postos e entre instâncias
//   serverless; nada fica em memória do processo.
// · O Moloni não tem chave de idempotência (API v1). Por isso:
//   – recusa do Moloni (4xx/validação) → 'failed': pode repetir-se;
//   – resultado incerto (rede, timeout, 5xx, resposta sem id) →
//     'reconciliation_required': NÃO se repete; a administração verifica
//     (reconcile* abaixo — a fatura leva our_reference CDC-<id>).
// · Um 'processing' com mais de EMISSION_LOCK_MS também passa a
//   'reconciliation_required' (o posto pode ter caído a meio).
// · O id devolvido pelo Moloni grava-se primeiro; o número/ATCUD lêem-se
//   depois e, se falharem, completam-se mais tarde (fillMissingLabels).
// -----------------------------------------------------------------------------

export const EMISSION_LOCK_MS = 3 * 60 * 1000;

export const RECONCILE_MESSAGE =
  'O resultado da emissão no Moloni ficou por confirmar. Não volte a emitir: a administração tem de verificar no Moloni (botão "Verificar no Moloni" nesta fatura).';
const BUSY_MESSAGE =
  'Este documento está a ser emitido noutro posto neste momento. Aguarde uns segundos e atualize a página.';

const newOpId = () => new mongoose.Types.ObjectId().toHexString();
const isExpired = (startedAt: Date | null | undefined, now = Date.now()) =>
  !startedAt || now - new Date(startedAt).getTime() > EMISSION_LOCK_MS;
const short = (e: unknown) => (e instanceof Error ? e.message : 'Erro Moloni.').slice(0, 300);
/** Estados em que se pode (re)tentar emitir */
const FREE_STATES: ('failed' | null)[] = [null, 'failed'];

/**
 * Regra pura (testada): o que fazer com um estado de emissão existente.
 * 'claim' = pode tentar; 'busy' = outro posto está a emitir; 'reconcile' =
 * resultado por confirmar (inclui 'processing' expirado).
 */
export function emissionGate(
  state: string | null | undefined,
  startedAt: Date | null | undefined,
  now = Date.now(),
): 'claim' | 'busy' | 'reconcile' | 'expired' {
  if (!state || state === 'failed') return 'claim';
  if (state === 'processing') return isExpired(startedAt, now) ? 'expired' : 'busy';
  return 'reconcile';
}

/**
 * Emite a FATURA no Moloni para uma fatura interna e, a seguir, os recibos
 * dos pagamentos já registados. Pré-condições verificadas AQUI: não anulada,
 * ainda sem documento Moloni, total > 0 e sem outra emissão em curso ou por
 * confirmar. Lança Error com mensagem legível quando não pode emitir.
 */
export async function emitInvoiceFor(
  invoiceId: string,
  opts: { auditUserId: string; automatic: boolean },
): Promise<{ number: string; receipts: number; receiptErrors: string[] }> {
  if (!isMoloniEmissionReady())
    throw new Error(
      'Moloni não está totalmente configurado (séries/categoria/unidade/meios de pagamento).',
    );
  await dbConnect();
  const inv = await Invoice.findById(invoiceId);
  if (!inv) throw new Error('Documento não encontrado.');
  if (inv.status === 'voided') throw new Error('Documento anulado.');
  if (inv.moloniDocumentId) throw new Error('Já emitido no Moloni.');
  if ((inv.totalCents ?? 0) <= 0)
    throw new Error('Documento de 0,00 €: não há fatura a emitir no Moloni.');

  const em = inv.moloniEmission ?? null;
  const gate = emissionGate(em?.state ?? null, em?.startedAt ?? null);
  if (gate === 'busy') throw new Error(BUSY_MESSAGE);
  if (gate === 'expired') {
    // o posto que tinha a emissão não terminou: o resultado é incerto
    await Invoice.updateOne(
      { _id: inv._id, 'moloniEmission.opId': em?.opId ?? null, 'moloniEmission.state': 'processing' },
      { $set: { 'moloniEmission.state': 'reconciliation_required', 'moloniEmission.lastError': 'Emissão interrompida (tempo esgotado).' } },
    );
    throw new Error(RECONCILE_MESSAGE);
  }
  if (gate === 'reconcile') throw new Error(RECONCILE_MESSAGE);

  // --- direito de emitir: uma só atualização condicional ---------------------
  const opId = newOpId();
  const claimed = await Invoice.updateOne(
    {
      _id: inv._id,
      moloniDocumentId: null,
      status: { $ne: 'voided' },
      $or: [{ moloniEmission: { $exists: false } }, { moloniEmission: null }, { 'moloniEmission.state': { $in: FREE_STATES } }],
    },
    {
      $set: {
        'moloniEmission.state': 'processing',
        'moloniEmission.opId': opId,
        'moloniEmission.startedAt': new Date(),
        'moloniEmission.byUserId': new mongoose.Types.ObjectId(opts.auditUserId),
        'moloniEmission.lastError': null,
      },
      $inc: { 'moloniEmission.attempts': 1 },
    },
  );
  if (claimed.modifiedCount !== 1) throw new Error(BUSY_MESSAGE);
  const mine = { _id: inv._id, 'moloniEmission.opId': opId };

  // --- preparar (sem criar a fatura): falhas aqui são seguras ---------------
  let prepared: { clinicSlug: string; customerId: number; lines: EmitLine[]; doctors: InvoiceDoctor[] };
  try {
    const clinicSlug = await clinicSlugOf(inv.clinicId);
    const customerId = await customerFor(inv);
    const { lines, doctors } = await linesFor(inv);
    prepared = { clinicSlug, customerId, lines, doctors };
  } catch (e) {
    await Invoice.updateOne(mine, { $set: { 'moloniEmission.state': 'failed', 'moloniEmission.lastError': short(e) } });
    throw e;
  }

  // --- criar no Moloni ---------------------------------------------------------
  let r: Awaited<ReturnType<typeof insertInvoice>>;
  try {
    r = await insertInvoice({
      clinicSlug: prepared.clinicSlug,
      customerId: prepared.customerId,
      date: lisbonDate(inv.createdAt),
      lines: prepared.lines,
      notes: invoiceNotesWithDoctors(prepared.doctors, insuranceNotes(inv)),
      ourReference: invoiceOurReference(invoiceId),
    });
  } catch (e) {
    const unknown = isUnknownOutcome(e);
    await Invoice.updateOne(mine, {
      $set: {
        'moloniEmission.state': unknown ? 'reconciliation_required' : 'failed',
        'moloniEmission.lastError': short(e),
      },
    });
    console.error('[moloni] fatura', invoiceId, unknown ? 'RESULTADO INCERTO' : 'recusada', short(e));
    if (unknown) throw new Error(`${RECONCILE_MESSAGE} (${short(e)})`);
    throw e;
  }

  // --- gravar o id (primeiro) ----------------------------------------------------
  const set = {
    moloniDocumentId: r.documentId,
    moloniDocumentNumber: r.number,
    moloniDocumentSetId: r.setId,
    atcud: r.atcud,
    'moloniEmission.state': null,
    'moloniEmission.lastError': null,
  };
  let persisted = false;
  for (let attempt = 0; attempt < 2 && !persisted; attempt++) {
    try {
      const w = await Invoice.updateOne({ ...mine, moloniDocumentId: null }, { $set: set });
      persisted = w.modifiedCount === 1;
      if (!persisted) break;
    } catch (e) {
      console.error('[moloni] gravar id da fatura (tentativa', attempt + 1, ')', short(e));
    }
  }
  if (!persisted) {
    // O documento EXISTE no Moloni mas não ficou gravado: fica 'processing'
    // e, expirado, vai para reconciliação (encontra-se por our_reference).
    console.error('[moloni] CRÍTICO: fatura criada no Moloni sem id gravado no CDC', {
      invoiceId,
      moloniDocumentId: r.documentId,
    });
    throw new Error(RECONCILE_MESSAGE);
  }
  await Invoice.updateOne({ _id: inv._id, status: 'awaiting-emission' }, { $set: { status: 'issued' } });

  await logAudit({
    userId: opts.auditUserId,
    action: 'invoice-issue',
    entityType: 'Invoice',
    entityId: invoiceId,
    patientId: String(inv.patientId),
    clinicId: String(inv.clinicId),
    summary: opts.automatic
      ? `Fatura emitida automaticamente no Moloni: ${r.number ?? `id ${r.documentId}`}`
      : `Fatura emitida no Moloni: ${r.number ?? `id ${r.documentId}`}`,
  });

  const rc = await emitPendingReceipts(invoiceId);
  return { number: r.number ?? '', receipts: rc.issued.length, receiptErrors: rc.errors };
}

/**
 * Número/ATCUD que ficaram por ler (o Moloni criou o documento mas a leitura
 * falhou). Best-effort; nunca lança.
 */
export async function fillMissingLabels(invoiceId: string): Promise<void> {
  try {
    await dbConnect();
    const inv = await Invoice.findById(invoiceId)
      .select('moloniDocumentId moloniDocumentNumber moloniReceipts creditNotes')
      .lean();
    if (!inv?.moloniDocumentId) return;
    if (!inv.moloniDocumentNumber) {
      const l = await documentLabel(inv.moloniDocumentId);
      await Invoice.updateOne(
        { _id: inv._id, moloniDocumentNumber: null },
        { $set: { moloniDocumentNumber: l.number, atcud: l.atcud } },
      );
    }
    for (const rc of inv.moloniReceipts ?? []) {
      if (rc.number) continue;
      const l = await documentLabel(rc.documentId);
      await Invoice.updateOne(
        { _id: inv._id },
        { $set: { 'moloniReceipts.$[r].number': l.number } },
        { arrayFilters: [{ 'r.documentId': rc.documentId }] },
      );
    }
    for (const cn of inv.creditNotes ?? []) {
      if (!cn.moloniDocumentId || cn.moloniDocumentNumber) continue;
      const l = await documentLabel(cn.moloniDocumentId);
      await Invoice.updateOne(
        { _id: inv._id, 'creditNotes._id': cn._id },
        { $set: { 'creditNotes.$.moloniDocumentNumber': l.number } },
      );
    }
  } catch (e) {
    console.error('[moloni] completar números:', short(e));
  }
}

/**
 * (Só com MOLONI_RECEIPTS=on — por omissão a clínica regista os pagamentos
 * à mão no Moloni.)
 * Um RECIBO por pagamento registado que ainda não o tenha. Só depois de a
 * fatura existir no Moloni. Cada pagamento tem o seu direito de emitir
 * (10/12/2026): nunca dois recibos para o mesmo pagamento. Nunca lança.
 */
export async function emitPendingReceipts(
  invoiceId: string,
): Promise<{ issued: string[]; errors: string[] }> {
  const issued: string[] = [];
  const errors: string[] = [];
  try {
    // 30/11: os pagamentos são registados à mão no Moloni — sem
    // MOLONI_RECEIPTS=on não sai recibo nenhum daqui.
    if (!moloniEmitsReceipts()) return { issued, errors };
    await dbConnect();
    const inv = await Invoice.findById(invoiceId).lean();
    if (!inv?.moloniDocumentId || inv.status === 'voided')
      return { issued, errors };
    const done = new Set(
      (inv.moloniReceipts ?? []).map(r => String(r.paymentId)),
    );
    // 10/12/2026: só pagamentos desde a ligação dos recibos automáticos
    // (os anteriores foram registados à mão no Moloni)
    const todo = (inv.payments ?? []).filter(
      p => !done.has(String(p._id)) && paymentGetsAutomaticReceipt(p.paidAt),
    );
    // Documentos anteriores à Fase 5C (sem payments) não geram recibo aqui
    if (todo.length === 0) return { issued, errors };

    let ctx: { clinicSlug: string; customerId: number } | null = null;
    for (const p of todo) {
      const euros = `${(p.amountCents / 100).toFixed(2)} €`;
      const gate = emissionGate(p.moloniReceiptState ?? null, p.moloniReceiptStartedAt ?? null);
      if (gate === 'busy') continue; // outro posto está a emitir este recibo
      if (gate === 'expired') {
        await Invoice.updateOne(
          { _id: inv._id, payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: p.moloniReceiptOpId ?? null, moloniReceiptState: 'processing' } } },
          { $set: { 'payments.$[p].moloniReceiptState': 'reconciliation_required', 'payments.$[p].moloniReceiptError': 'Emissão interrompida (tempo esgotado).' } }, { arrayFilters: [{ 'p._id': p._id }] });
        errors.push(`Recibo de ${euros}: ${RECONCILE_MESSAGE}`);
        continue;
      }
      if (gate === 'reconcile') {
        errors.push(`Recibo de ${euros}: ${RECONCILE_MESSAGE}`);
        continue;
      }
      const opId = newOpId();
      const claim = await Invoice.updateOne(
        {
          _id: inv._id,
          'moloniReceipts.paymentId': { $ne: p._id },
          payments: {
            $elemMatch: {
              _id: p._id,
              $or: [{ moloniReceiptState: { $exists: false } }, { moloniReceiptState: { $in: FREE_STATES } }],
            },
          },
        },
        {
          $set: {
            'payments.$[p].moloniReceiptState': 'processing',
            'payments.$[p].moloniReceiptOpId': opId,
            'payments.$[p].moloniReceiptStartedAt': new Date(),
            'payments.$[p].moloniReceiptError': null,
          },
        }, { arrayFilters: [{ 'p._id': p._id }] });
      if (claim.modifiedCount !== 1) continue; // outro posto ganhou
      const minePayment = { _id: inv._id, payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: opId } } };
      try {
        ctx ??= { clinicSlug: await clinicSlugOf(inv.clinicId), customerId: await customerFor(inv) };
      } catch (e) {
        await Invoice.updateOne(minePayment, { $set: { 'payments.$[p].moloniReceiptState': 'failed', 'payments.$[p].moloniReceiptError': short(e) } }, { arrayFilters: [{ 'p._id': p._id }] });
        errors.push(short(e));
        continue;
      }
      let rc: Awaited<ReturnType<typeof insertReceipt>>;
      try {
        rc = await insertReceipt({
          clinicSlug: ctx.clinicSlug,
          customerId: ctx.customerId,
          date: lisbonDate(p.paidAt),
          invoiceDocumentId: inv.moloniDocumentId,
          method: p.method,
          valueCents: p.amountCents,
          notes: p.note ?? null,
        });
      } catch (e) {
        const unknown = isUnknownOutcome(e);
        await Invoice.updateOne(minePayment, {
          $set: {
            'payments.$[p].moloniReceiptState': unknown ? 'reconciliation_required' : 'failed',
            'payments.$[p].moloniReceiptError': short(e),
          },
        }, { arrayFilters: [{ 'p._id': p._id }] });
        errors.push(unknown ? `Recibo de ${euros}: ${RECONCILE_MESSAGE} (${short(e)})` : short(e));
        continue;
      }
      // gravar: o recibo entra na lista e o estado do pagamento limpa-se, na
      // mesma atualização (atómica) — nunca dois recibos para um pagamento
      let persisted = false;
      for (let attempt = 0; attempt < 2 && !persisted; attempt++) {
        try {
          const w = await Invoice.updateOne(
            { ...minePayment, 'moloniReceipts.paymentId': { $ne: p._id } },
            {
              $push: {
                moloniReceipts: { paymentId: p._id, documentId: rc.documentId, number: rc.number, createdAt: new Date() },
              },
              $set: { 'payments.$[p].moloniReceiptState': null, 'payments.$[p].moloniReceiptError': null },
            }, { arrayFilters: [{ 'p._id': p._id }] });
          persisted = w.modifiedCount === 1;
          if (!persisted) break;
        } catch (e) {
          console.error('[moloni] gravar recibo (tentativa', attempt + 1, ')', short(e));
        }
      }
      if (!persisted) {
        console.error('[moloni] CRÍTICO: recibo criado no Moloni sem registo no CDC', {
          invoiceId,
          paymentId: String(p._id),
          moloniDocumentId: rc.documentId,
        });
        errors.push(`Recibo de ${euros}: ${RECONCILE_MESSAGE}`);
        continue;
      }
      issued.push(rc.number ?? `id ${rc.documentId}`);
      await logAudit({
        userId: String(p.receivedByUserId),
        action: 'invoice-issue',
        entityType: 'Invoice',
        entityId: invoiceId,
        patientId: String(inv.patientId),
        clinicId: String(inv.clinicId),
        summary: `Recibo emitido no Moloni: ${rc.number ?? `id ${rc.documentId}`} (${euros} — fatura ${inv.moloniDocumentNumber ?? ''})`,
      });
    }
  } catch (e) {
    errors.push(short(e));
  }
  if (errors.length) console.error('[moloni] recibos:', errors.join(' | '));
  return { issued, errors };
}

/**
 * Nota de crédito no Moloni para uma entrada de `invoice.creditNotes` já
 * gravada (anulação, total ou parcial). Sem fatura Moloni, ou já emitida →
 * não faz nada. Erros ficam gravados na própria entrada (moloniError) e
 * voltam na resposta; o registo interno nunca se perde. Mesmo controlo de
 * emissão que a fatura (10/12/2026).
 */
export async function emitCreditNoteFor(
  invoiceId: string,
  creditNoteId: string,
): Promise<{ error?: string; number?: string }> {
  let opId: string | null = null;
  try {
    if (!isMoloniEmissionReady()) return {};
    await dbConnect();
    const inv = await Invoice.findById(invoiceId);
    if (!inv?.moloniDocumentId) return {};
    const cn = (inv.creditNotes ?? []).find(c => String(c._id) === creditNoteId);
    if (!cn || cn.moloniDocumentId) return {};
    const gate = emissionGate(cn.moloniState ?? null, cn.moloniStartedAt ?? null);
    if (gate === 'busy') return { error: BUSY_MESSAGE };
    if (gate === 'expired' || gate === 'reconcile') {
      await Invoice.updateOne(
        { _id: inv._id, creditNotes: { $elemMatch: { _id: cn._id, moloniDocumentId: null } } },
        { $set: { 'creditNotes.$.moloniState': 'reconciliation_required' } },
      );
      return { error: RECONCILE_MESSAGE };
    }
    opId = newOpId();
    const claim = await Invoice.updateOne(
      {
        _id: inv._id,
        creditNotes: {
          $elemMatch: {
            _id: cn._id,
            moloniDocumentId: null,
            $or: [{ moloniState: { $exists: false } }, { moloniState: { $in: FREE_STATES } }],
          },
        },
      },
      {
        $set: {
          'creditNotes.$.moloniState': 'processing',
          'creditNotes.$.moloniOpId': opId,
          'creditNotes.$.moloniStartedAt': new Date(),
        },
      },
    );
    if (claim.modifiedCount !== 1) return { error: BUSY_MESSAGE };

    // As linhas da nota de crédito são montadas a partir da fatura no
    // Moloni (lib/moloni-payloads); aqui só se decide O QUE creditar.
    const before = (inv.creditNotes ?? []).filter(
      c => String(c._id) !== creditNoteId,
    );
    const credit = creditRequestFor(
      { kind: cn.kind, lineIndexes: cn.lineIndexes, totalCents: cn.totalCents },
      before.map(c => ({ kind: c.kind, lineIndexes: c.lineIndexes })),
      inv.lines.length,
    );

    const r = await insertCreditNote({
      clinicSlug: await clinicSlugOf(inv.clinicId),
      customerId: await customerFor(inv),
      date: lisbonDate(new Date()),
      associatedDocumentId: inv.moloniDocumentId,
      totalCents: cn.totalCents,
      credit,
      notes: cn.reason,
    }).catch(e => {
      throw Object.assign(new Error(short(e)), { insertFailed: true, unknown: isUnknownOutcome(e) });
    });
    const w = await Invoice.updateOne(
      { _id: inv._id, creditNotes: { $elemMatch: { _id: cn._id, moloniOpId: opId, moloniDocumentId: null } } },
      {
        $set: {
          'creditNotes.$.moloniDocumentId': r.documentId,
          'creditNotes.$.moloniDocumentNumber': r.number,
          'creditNotes.$.moloniError': null,
          'creditNotes.$.moloniState': null,
        },
      },
    );
    if (w.modifiedCount !== 1) {
      console.error('[moloni] CRÍTICO: nota de crédito criada no Moloni sem registo no CDC', {
        invoiceId,
        creditNoteId,
        moloniDocumentId: r.documentId,
      });
      return { error: RECONCILE_MESSAGE };
    }
    // compatibilidade: o 1.º campo de NC continua a apontar para a anulação
    if (cn.kind === 'void' || cn.kind === 'total')
      await Invoice.updateOne({ _id: inv._id, creditNoteMoloniId: null }, { $set: { creditNoteMoloniId: r.documentId } });
    return { number: r.number ?? `id ${r.documentId}` };
  } catch (e) {
    const msg = short(e);
    const unknown = !!(e as { insertFailed?: boolean; unknown?: boolean }).insertFailed && !!(e as { unknown?: boolean }).unknown;
    try {
      await Invoice.updateOne(
        { _id: invoiceId, creditNotes: { $elemMatch: { _id: creditNoteId, ...(opId ? { moloniOpId: opId } : {}) } } },
        {
          $set: {
            'creditNotes.$.moloniError': (unknown ? `${RECONCILE_MESSAGE} (${msg})` : msg).slice(0, 300),
            ...(opId ? { 'creditNotes.$.moloniState': unknown ? 'reconciliation_required' : 'failed' } : {}),
          },
        },
      );
    } catch {
      /* best-effort */
    }
    return { error: unknown ? RECONCILE_MESSAGE : msg };
  }
}

/**
 * Emissão automática pós-cobrança (best-effort). O utilizador já foi
 * validado pela cobrança; o trilho de auditoria fica em nome de quem emitiu
 * a fatura interna. Nunca lança: se o Moloni não estiver pronto ou recusar,
 * a fatura fica por emitir e emite-se depois pelo botão — o resultado volta
 * a quem chamou.
 */
export type EmitOutcome =
  | { status: 'off' }
  /** 02/12/2026: cobrança de 0,00 € — não há documento fiscal a emitir */
  | { status: 'zero' }
  | { status: 'emitted'; number: string }
  | { status: 'failed'; error: string }
  /** 10/12/2026: resultado incerto — não repetir; a administração verifica */
  | { status: 'uncertain'; error: string };

export async function tryEmitInvoice(invoiceId: string): Promise<EmitOutcome> {
  if (!isMoloniEmissionReady()) return { status: 'off' };
  try {
    await dbConnect();
    const inv = await Invoice.findById(invoiceId)
      .select('status moloniDocumentId moloniDocumentNumber issuedByUserId totalCents')
      .lean();
    if (!inv || inv.status === 'voided') return { status: 'off' };
    if (!inv.moloniDocumentId && (inv.totalCents ?? 0) <= 0) return { status: 'zero' };
    if (inv.moloniDocumentId) {
      if (!inv.moloniDocumentNumber) await fillMissingLabels(invoiceId);
      return { status: 'emitted', number: inv.moloniDocumentNumber ?? '' };
    }
    const r = await emitInvoiceFor(invoiceId, {
      auditUserId: String(inv.issuedByUserId),
      automatic: true,
    });
    return { status: 'emitted', number: r.number };
  } catch (e) {
    const error = e instanceof Error ? e.message : 'Erro Moloni.';
    console.error('[moloni] emissão automática:', error);
    if (error.startsWith(RECONCILE_MESSAGE)) return { status: 'uncertain', error };
    // Revisão de 01/12/2026: a falha deixa de ser muda — volta à receção,
    // que emite depois pelo botão "Emitir no Moloni" da fatura.
    return { status: 'failed', error };
  }
}

/** Depois de registar um pagamento: o recibo (se a fatura já está no Moloni) */
export async function tryEmitReceipts(invoiceId: string): Promise<void> {
  if (!moloniEmitsReceipts()) return;
  await emitPendingReceipts(invoiceId);
}

// -----------------------------------------------------------------------------
// Reconciliação (administração) — 10/12/2026, auditoria P0
// Para emissões com resultado incerto ('reconciliation_required', ou
// 'processing' expirado). Nunca se emite nada daqui:
//   · search  → procura o documento no Moloni. Exatamente 1 → associa.
//               0 ou vários → não decide; devolve o que encontrou.
//   · absent  → a administração confirma, depois de ver no Moloni, que o
//               documento NÃO existe → volta a 'failed' (pode emitir-se).
// Tudo fica na auditoria.
// -----------------------------------------------------------------------------

export type ReconcileTarget =
  | { kind: 'invoice' }
  | { kind: 'receipt'; paymentId: string }
  | { kind: 'creditNote'; creditNoteId: string };

export type ReconcileResult =
  | { status: 'linked'; number: string }
  | { status: 'not-found' }
  | { status: 'ambiguous'; numbers: string[] }
  | { status: 'released' }
  | { status: 'not-needed' };

const needsReconcile = (state: string | null | undefined, startedAt: Date | null | undefined) => {
  const g = emissionGate(state ?? null, startedAt ?? null);
  return g === 'reconcile' || g === 'expired';
};

export async function reconcileEmission(
  invoiceId: string,
  target: ReconcileTarget,
  mode: 'search' | 'absent',
  adminUserId: string,
): Promise<ReconcileResult> {
  await dbConnect();
  const inv = await Invoice.findById(invoiceId).lean();
  if (!inv) throw new Error('Documento não encontrado.');
  const audit = (summary: string) =>
    logAudit({
      userId: adminUserId,
      action: 'update',
      entityType: 'Invoice',
      entityId: invoiceId,
      patientId: String(inv.patientId),
      clinicId: String(inv.clinicId),
      summary,
    });
  const resolved = { at: new Date(), by: new mongoose.Types.ObjectId(adminUserId) };

  if (target.kind === 'invoice') {
    const em = inv.moloniEmission ?? null;
    if (inv.moloniDocumentId || !needsReconcile(em?.state, em?.startedAt)) return { status: 'not-needed' };
    const guard = { _id: inv._id, moloniDocumentId: null, 'moloniEmission.opId': em?.opId ?? null };
    if (mode === 'absent') {
      const w = await Invoice.updateOne(guard, {
        $set: {
          'moloniEmission.state': 'failed',
          'moloniEmission.lastError': 'Administração confirmou que não existe no Moloni.',
          'moloniEmission.resolvedAt': resolved.at,
          'moloniEmission.resolvedByUserId': resolved.by,
        },
      });
      if (w.modifiedCount !== 1) return { status: 'not-needed' };
      await audit('Emissão Moloni por confirmar: a administração confirmou que a fatura NÃO existe no Moloni — pode emitir-se de novo.');
      return { status: 'released' };
    }
    const hits = await findInvoicesByOurReference(invoiceOurReference(invoiceId));
    if (hits.length === 0) return { status: 'not-found' };
    if (hits.length > 1) {
      await audit(`Emissão Moloni por confirmar: POSSÍVEL DUPLICADO — ${hits.map(h => h.number).join(', ')}.`);
      return { status: 'ambiguous', numbers: hits.map(h => h.number) };
    }
    const h = hits[0];
    const w = await Invoice.updateOne(guard, {
      $set: {
        moloniDocumentId: h.documentId,
        moloniDocumentNumber: h.number,
        atcud: h.atcud,
        ...(h.setId != null ? { moloniDocumentSetId: h.setId } : {}),
        'moloniEmission.state': null,
        'moloniEmission.lastError': null,
        'moloniEmission.resolvedAt': resolved.at,
        'moloniEmission.resolvedByUserId': resolved.by,
      },
    });
    if (w.modifiedCount !== 1) return { status: 'not-needed' };
    await Invoice.updateOne({ _id: inv._id, status: 'awaiting-emission' }, { $set: { status: 'issued' } });
    await audit(`Emissão Moloni reconciliada: a fatura ${h.number} já existia no Moloni e ficou associada (sem nova emissão).`);
    await emitPendingReceipts(invoiceId);
    return { status: 'linked', number: h.number };
  }

  if (target.kind === 'receipt') {
    const p = (inv.payments ?? []).find(x => String(x._id) === target.paymentId);
    if (!p || !inv.moloniDocumentId) return { status: 'not-needed' };
    if ((inv.moloniReceipts ?? []).some(r => String(r.paymentId) === target.paymentId)) return { status: 'not-needed' };
    if (!needsReconcile(p.moloniReceiptState, p.moloniReceiptStartedAt)) return { status: 'not-needed' };
    const euros = `${(p.amountCents / 100).toFixed(2)} €`;
    const guard = {
      _id: inv._id,
      'moloniReceipts.paymentId': { $ne: p._id },
      payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: p.moloniReceiptOpId ?? null } },
    };
    if (mode === 'absent') {
      const w = await Invoice.updateOne(guard, {
        $set: { 'payments.$[p].moloniReceiptState': 'failed', 'payments.$[p].moloniReceiptError': 'Administração confirmou que não existe no Moloni.' },
      }, { arrayFilters: [{ 'p._id': p._id }] });
      if (w.modifiedCount !== 1) return { status: 'not-needed' };
      await audit(`Recibo de ${euros} por confirmar: a administração confirmou que NÃO existe no Moloni — pode emitir-se de novo.`);
      return { status: 'released' };
    }
    const already = new Set((inv.moloniReceipts ?? []).map(r => r.documentId));
    const hits = (
      await findReceiptCandidates({
        clinicSlug: await clinicSlugOf(inv.clinicId),
        customerId: await customerFor(inv),
        date: lisbonDate(p.paidAt),
        invoiceDocumentId: inv.moloniDocumentId,
        valueCents: p.amountCents,
      })
    ).filter(h => !already.has(h.documentId));
    if (hits.length === 0) return { status: 'not-found' };
    if (hits.length > 1) {
      await audit(`Recibo de ${euros} por confirmar: vários recibos possíveis no Moloni — ${hits.map(h => h.number).join(', ')}.`);
      return { status: 'ambiguous', numbers: hits.map(h => h.number) };
    }
    const h = hits[0];
    const w = await Invoice.updateOne(guard, {
      $push: { moloniReceipts: { paymentId: p._id, documentId: h.documentId, number: h.number, createdAt: new Date() } },
      $set: { 'payments.$[p].moloniReceiptState': null, 'payments.$[p].moloniReceiptError': null },
    }, { arrayFilters: [{ 'p._id': p._id }] });
    if (w.modifiedCount !== 1) return { status: 'not-needed' };
    await audit(`Recibo reconciliado: ${h.number} (${euros}) já existia no Moloni e ficou associado ao pagamento (sem nova emissão).`);
    return { status: 'linked', number: h.number };
  }

  // nota de crédito: só confirmação manual (a API não dá forma segura de a
  // encontrar); a administração vê no Moloni e decide
  const cn = (inv.creditNotes ?? []).find(c => String(c._id) === target.creditNoteId);
  if (!cn || cn.moloniDocumentId || !needsReconcile(cn.moloniState, cn.moloniStartedAt)) return { status: 'not-needed' };
  if (mode === 'search') return { status: 'not-found' };
  const w = await Invoice.updateOne(
    { _id: inv._id, creditNotes: { $elemMatch: { _id: cn._id, moloniDocumentId: null } } },
    { $set: { 'creditNotes.$.moloniState': 'failed', 'creditNotes.$.moloniError': 'Administração confirmou que não existe no Moloni.' } },
  );
  if (w.modifiedCount !== 1) return { status: 'not-needed' };
  await audit(`Nota de crédito de ${(cn.totalCents / 100).toFixed(2)} € por confirmar: a administração confirmou que NÃO existe no Moloni — pode enviar-se de novo.`);
  return { status: 'released' };
}

/** Itens desta fatura com emissão por confirmar (para a página da fatura) */
export function pendingReconciliations(inv: {
  moloniDocumentId?: number | null;
  moloniEmission?: { state?: string | null; startedAt?: Date | null; lastError?: string | null } | null;
  payments?: { _id: unknown; amountCents: number; moloniReceiptState?: string | null; moloniReceiptStartedAt?: Date | null; moloniReceiptError?: string | null }[] | null;
  moloniReceipts?: { paymentId: unknown }[] | null;
  creditNotes?: { _id: unknown; totalCents: number; moloniDocumentId?: number | null; moloniState?: string | null; moloniStartedAt?: Date | null; moloniError?: string | null }[] | null;
}, now = Date.now()): { key: string; label: string; error: string | null; target: ReconcileTarget }[] {
  const out: { key: string; label: string; error: string | null; target: ReconcileTarget }[] = [];
  const em = inv.moloniEmission;
  const pending = (state?: string | null, at?: Date | null) => {
    const g = emissionGate(state ?? null, at ?? null, now);
    return g === 'reconcile' || g === 'expired';
  };
  if (!inv.moloniDocumentId && em && pending(em.state, em.startedAt))
    out.push({ key: 'invoice', label: 'Fatura', error: em.lastError ?? null, target: { kind: 'invoice' } });
  const linked = new Set((inv.moloniReceipts ?? []).map(r => String(r.paymentId)));
  for (const p of inv.payments ?? []) {
    if (linked.has(String(p._id)) || !pending(p.moloniReceiptState, p.moloniReceiptStartedAt)) continue;
    out.push({
      key: `receipt-${String(p._id)}`,
      label: `Recibo de ${(p.amountCents / 100).toFixed(2).replace('.', ',')} €`,
      error: p.moloniReceiptError ?? null,
      target: { kind: 'receipt', paymentId: String(p._id) },
    });
  }
  for (const c of inv.creditNotes ?? []) {
    if (c.moloniDocumentId || !pending(c.moloniState, c.moloniStartedAt)) continue;
    out.push({
      key: `cn-${String(c._id)}`,
      label: `Nota de crédito de ${(c.totalCents / 100).toFixed(2).replace('.', ',')} €`,
      error: c.moloniError ?? null,
      target: { kind: 'creditNote', creditNoteId: String(c._id) },
    });
  }
  return out;
}
