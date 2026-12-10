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
// · reconcileEmission   — só administração: resultados incertos (10/12/2026)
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
import { MoloniDocumentLink, moloniLinkKey, type MoloniLinkKind } from '@/models/MoloniDocumentLink';
import { isReinforcedConfirmation } from '@/lib/reinforced-confirmation';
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
  findAssociatedCandidates,
  companyId,
  paymentGetsAutomaticReceipt,
  MoloniNotSentError,
  MOLONI_TIMEOUT_MS,
  type BeforeCreate,
  type EmitLine,
  type MoloniCandidate,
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
//     'reconciliation_required': NÃO se repete; a administração verifica.
// · O id devolvido pelo Moloni grava-se primeiro; o número/ATCUD lêem-se
//   depois e, se falharem, completam-se mais tarde (fillMissingLabels).
//
// Riscos residuais (10/12/2026, 2.ª passagem):
// · FENCING: o pedido que CRIA o documento só sai depois de uma atualização
//   condicional que confirma, nesse instante, que este posto ainda tem o
//   direito de emitir (mesmo opId, ainda 'processing', ainda não enviado) e
//   que ainda há tempo de o pedido acabar antes de o lock expirar
//   (SEND_DEADLINE_MS). Essa atualização grava `sentAt`. Uma execução antiga
//   que perdeu o direito NUNCA chega a enviar.
// · `sentAt` null explícito = o pedido nunca saiu → um lock expirado nesse
//   estado liberta-se sozinho (é seguro). Com `sentAt` (ou registos antigos,
//   sem o campo) → 'reconciliation_required'.
// · Quarentena: a administração só pode dizer "não existe no Moloni" passado
//   RELEASE_QUARANTINE_MS do início — o Moloni pode acabar de processar um
//   pedido que recebeu antes de o posto desistir.
// · Se o Moloni confirmou a criação e a gravação no CDC falhou, o id fica em
//   `createdDocumentId` e o estado em 'reconciliation_required': nunca
//   'failed'. A reconciliação associa esse id; libertar fica proibido.
// -----------------------------------------------------------------------------

export const EMISSION_LOCK_MS = 3 * 60 * 1000;
/** O pedido de criação só sai se, até o lock expirar, ainda couber o timeout
 *  do pedido ao Moloni e uma margem (25 s + 10 s) */
export const SEND_DEADLINE_MS = EMISSION_LOCK_MS - (MOLONI_TIMEOUT_MS + 10_000);
/** Tempo, desde o início da emissão, antes de a administração poder libertar
 *  um resultado incerto (o Moloni pode acabar um pedido já recebido) */
export const RELEASE_QUARANTINE_MS = 15 * 60 * 1000;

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
 * resultado por confirmar; 'expired' = 'processing' para lá do lock.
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

/** `sentAt`: null explícito = não saiu; data = saiu; ausente = registo antigo */
export function sendStatus(sentAt: Date | string | null | undefined): 'not-sent' | 'sent' | 'unknown' {
  if (sentAt === null) return 'not-sent';
  if (sentAt === undefined) return 'unknown';
  return 'sent';
}

export interface EmissionSnapshot {
  state?: string | null;
  startedAt?: Date | null;
  sentAt?: Date | null;
  createdDocumentId?: number | null;
}

/**
 * Regra pura (testada): a administração pode confirmar "não existe no
 * Moloni" e libertar a emissão?
 */
export function releaseDecision(
  s: EmissionSnapshot,
  now = Date.now(),
): { allowed: true } | { allowed: false; reason: 'created' | 'active' | 'quarantine' | 'not-pending' | 'unknown-start'; until?: Date } {
  if (s.createdDocumentId) return { allowed: false, reason: 'created' };
  const gate = emissionGate(s.state ?? null, s.startedAt ?? null, now);
  if (gate === 'claim') return { allowed: false, reason: 'not-pending' };
  if (gate === 'busy') return { allowed: false, reason: 'active' };
  // `sentAt` null EXPLÍCITO só é gravado pelo claim (que também grava
  // startedAt): prova fiável de que o pedido de criação nunca saiu
  if (sendStatus(s.sentAt) === 'not-sent') return { allowed: true };
  // 10/12/2026 (correções adicionais, P2): a ausência de datas NUNCA prova
  // que nada foi criado. A quarentena conta do início; sem início, de
  // `sentAt` (data real e posterior ao início). Sem nenhuma das duas não há
  // de onde contar → só com liberação reforçada (verificação no Moloni +
  // confirmação escrita da administração). Nenhuma data é inventada.
  const base = s.startedAt ?? (sendStatus(s.sentAt) === 'sent' ? s.sentAt : null);
  if (!base) return { allowed: false, reason: 'unknown-start' };
  const until = new Date(new Date(base).getTime() + RELEASE_QUARANTINE_MS);
  return now >= until.getTime() ? { allowed: true } : { allowed: false, reason: 'quarantine', until };
}

export { REINFORCED_CONFIRMATION, isReinforcedConfirmation } from '@/lib/reinforced-confirmation';

// --- "slot" = o sítio onde vive o estado de emissão de um documento ----------
type Logical = 'state' | 'opId' | 'startedAt' | 'sentAt' | 'created' | 'error';
type SlotKind = 'invoice' | 'receipt' | 'creditNote';
const FIELDS: Record<SlotKind, Record<Logical, string>> = {
  invoice: { state: 'state', opId: 'opId', startedAt: 'startedAt', sentAt: 'sentAt', created: 'createdDocumentId', error: 'lastError' },
  receipt: {
    state: 'moloniReceiptState',
    opId: 'moloniReceiptOpId',
    startedAt: 'moloniReceiptStartedAt',
    sentAt: 'moloniReceiptSentAt',
    created: 'moloniReceiptCreatedDocumentId',
    error: 'moloniReceiptError',
  },
  creditNote: {
    state: 'moloniState',
    opId: 'moloniOpId',
    startedAt: 'moloniStartedAt',
    sentAt: 'moloniSentAt',
    created: 'moloniCreatedDocumentId',
    error: 'moloniError',
  },
};

type Cond = Partial<Record<Logical, unknown>>;
interface Slot {
  kind: SlotKind;
  /** filtro: a fatura + este slot com as condições dadas */
  filter(cond: Cond, extra?: { top?: Record<string, unknown>; inner?: Record<string, unknown> }): Record<string, unknown>;
  /** caminhos $set para os campos lógicos dados */
  set(values: Cond): Record<string, unknown>;
  /** caminho $set de um campo do próprio elemento (ex.: moloniDocumentId da NC) */
  raw(field: string): string;
  opts: { arrayFilters?: Record<string, unknown>[] };
}

function slotFor(kind: SlotKind, invoiceId: unknown, subId?: unknown): Slot {
  const f = FIELDS[kind];
  const map = (cond: Cond) =>
    Object.fromEntries(Object.entries(cond).map(([k, v]) => [f[k as Logical], v]));
  if (kind === 'invoice') {
    return {
      kind,
      filter: (cond, extra) => ({
        _id: invoiceId,
        ...Object.fromEntries(Object.entries(map(cond)).map(([k, v]) => [`moloniEmission.${k}`, v])),
        ...(extra?.top ?? {}),
      }),
      set: values => Object.fromEntries(Object.entries(map(values)).map(([k, v]) => [`moloniEmission.${k}`, v])),
      raw: field => field,
      opts: {},
    };
  }
  const arr = kind === 'receipt' ? 'payments' : 'creditNotes';
  const id = kind === 'receipt' ? 'p' : 'c';
  return {
    kind,
    filter: (cond, extra) => ({
      _id: invoiceId,
      [arr]: { $elemMatch: { _id: subId, ...map(cond), ...(extra?.inner ?? {}) } },
      ...(extra?.top ?? {}),
    }),
    set: values => Object.fromEntries(Object.entries(map(values)).map(([k, v]) => [`${arr}.$[${id}].${k}`, v])),
    raw: field => `${arr}.$[${id}].${field}`,
    opts: { arrayFilters: [{ [`${id}._id`]: subId }] },
  };
}

/** Direito de emitir: uma atualização condicional (estado livre, nada criado) */
async function claimSlot(
  sl: Slot,
  opts: { top?: Record<string, unknown>; inner?: Record<string, unknown>; extraSet?: Record<string, unknown>; inc?: Record<string, number> } = {},
): Promise<{ opId: string; claimedAt: number } | null> {
  const opId = newOpId();
  const claimedAt = Date.now();
  const free =
    sl.kind === 'invoice'
      ? {
          $or: [
            { moloniEmission: { $exists: false } },
            { moloniEmission: null },
            { 'moloniEmission.state': { $in: FREE_STATES }, 'moloniEmission.createdDocumentId': null },
          ],
        }
      : {};
  const inner =
    sl.kind === 'invoice'
      ? opts.inner
      : {
          $or: [{ [FIELDS[sl.kind].state]: { $exists: false } }, { [FIELDS[sl.kind].state]: { $in: FREE_STATES } }],
          [FIELDS[sl.kind].created]: null,
          ...(opts.inner ?? {}),
        };
  const w = await Invoice.updateOne(
    sl.filter({}, { top: { ...free, ...(opts.top ?? {}) }, inner }),
    {
      $set: {
        ...sl.set({ state: 'processing', opId, startedAt: new Date(claimedAt), sentAt: null, error: null }),
        ...(opts.extraSet ?? {}),
      },
      ...(opts.inc ? { $inc: opts.inc } : {}),
    },
    sl.opts,
  );
  return w.modifiedCount === 1 ? { opId, claimedAt } : null;
}

/**
 * Fencing: corre IMEDIATAMENTE antes do pedido de criação. Se lançar
 * (sempre MoloniNotSentError), o pedido não sai. `onSent` só é chamado
 * quando o pedido vai mesmo sair.
 */
function makeFence(sl: Slot, opId: string, claimedAt: number, onSent: () => void): BeforeCreate {
  return async () => {
    if (Date.now() - claimedAt > SEND_DEADLINE_MS)
      throw new MoloniNotSentError('Tempo de emissão esgotado antes do envio — nada foi enviado ao Moloni. Pode tentar de novo.');
    let w: { modifiedCount: number };
    try {
      w = await Invoice.updateOne(
        sl.filter({ opId, state: 'processing', sentAt: { $type: 'null' } }),
        { $set: sl.set({ sentAt: new Date() }) },
        sl.opts,
      );
    } catch (e) {
      throw new MoloniNotSentError(`Base de dados indisponível antes do envio (${short(e)}) — nada foi enviado ao Moloni.`);
    }
    if (w.modifiedCount !== 1)
      throw new MoloniNotSentError('Este posto perdeu o direito de emitir antes do envio — nada foi enviado ao Moloni.');
    // a escrita pode ter demorado: volta a confirmar o prazo antes de enviar
    if (Date.now() - claimedAt > SEND_DEADLINE_MS)
      throw new MoloniNotSentError('Tempo de emissão esgotado antes do envio — nada foi enviado ao Moloni. Pode tentar de novo.');
    onSent();
  };
}

/**
 * Depois de uma falha na emissão (o documento NÃO foi confirmado pelo
 * Moloni). Incerto só se o pedido saiu e a falha não é uma recusa.
 */
async function markFailure(sl: Slot, opId: string, e: unknown, sent: boolean): Promise<boolean> {
  const uncertain = sent && isUnknownOutcome(e);
  try {
    await Invoice.updateOne(
      sl.filter({ opId }, sl.kind === 'invoice' ? { top: { moloniDocumentId: null } } : sl.kind === 'creditNote' ? { inner: { moloniDocumentId: null } } : {}),
      {
        $set: sl.set({
          state: uncertain ? 'reconciliation_required' : 'failed',
          error: (uncertain ? `${RECONCILE_MESSAGE} (${short(e)})` : short(e)).slice(0, 300),
          // não saiu → volta a "não enviado" (expirar liberta sozinho)
          ...(sent ? {} : { sentAt: null }),
        }),
      },
      sl.opts,
    );
  } catch (err) {
    // fica 'processing'; ao expirar, `sentAt` decide (nunca 'failed' às cegas)
    console.error('[moloni] gravar o estado depois da falha:', short(err));
  }
  return uncertain;
}

/** O Moloni CRIOU o documento mas o CDC não o gravou: nunca 'failed' */
async function markCreatedNotSaved(sl: Slot, opId: string, documentId: number) {
  try {
    await Invoice.updateOne(sl.filter({ opId }), {
      $set: sl.set({
        state: 'reconciliation_required',
        created: documentId,
        error: `Criado no Moloni (id ${documentId}) mas não ficou gravado no CDC — associar na reconciliação.`,
      }),
    }, sl.opts);
  } catch (e) {
    console.error('[moloni] CRÍTICO: não foi possível registar o id criado', documentId, short(e));
  }
}

/**
 * Lock expirado. Se o pedido nunca saiu, liberta (seguro); senão
 * 'reconciliation_required'. Devolve 'released' | 'reconcile' | 'busy'.
 */
async function resolveExpired(sl: Slot, cur: EmissionSnapshot & { opId?: string | null }): Promise<'released' | 'reconcile' | 'busy'> {
  if (sendStatus(cur.sentAt) === 'not-sent' && !cur.createdDocumentId) {
    const w = await Invoice.updateOne(
      sl.filter({ opId: cur.opId ?? null, state: 'processing', sentAt: { $type: 'null' } }),
      { $set: sl.set({ state: 'failed', error: 'Emissão interrompida antes do envio — nada foi enviado ao Moloni.' }) },
      sl.opts,
    );
    return w.modifiedCount === 1 ? 'released' : 'busy';
  }
  await Invoice.updateOne(
    sl.filter({ opId: cur.opId ?? null, state: 'processing' }),
    { $set: sl.set({ state: 'reconciliation_required', error: 'Emissão interrompida (tempo esgotado) — o pedido pode ter chegado ao Moloni.' }) },
    sl.opts,
  );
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

  const sl = slotFor('invoice', inv._id);
  const em = inv.moloniEmission ?? null;
  if (em?.createdDocumentId) throw new Error(RECONCILE_MESSAGE);
  const gate = emissionGate(em?.state ?? null, em?.startedAt ?? null);
  if (gate === 'busy') throw new Error(BUSY_MESSAGE);
  if (gate === 'reconcile') throw new Error(RECONCILE_MESSAGE);
  if (gate === 'expired') {
    const r = await resolveExpired(sl, { opId: em?.opId, sentAt: em?.sentAt, createdDocumentId: em?.createdDocumentId });
    if (r === 'reconcile') throw new Error(RECONCILE_MESSAGE);
    if (r === 'busy') throw new Error(BUSY_MESSAGE);
    // 'released': o pedido nunca tinha saído → pode emitir-se agora
  }

  // --- direito de emitir: uma só atualização condicional ---------------------
  const claim = await claimSlot(sl, {
    top: { moloniDocumentId: null, status: { $ne: 'voided' } },
    extraSet: { 'moloniEmission.byUserId': new mongoose.Types.ObjectId(opts.auditUserId) },
    inc: { 'moloniEmission.attempts': 1 },
  });
  if (!claim) throw new Error(BUSY_MESSAGE);
  const { opId } = claim;
  const mine = { _id: inv._id, 'moloniEmission.opId': opId };

  // --- preparar (sem criar a fatura): falhas aqui são seguras ---------------
  let prepared: { clinicSlug: string; customerId: number; lines: EmitLine[]; doctors: InvoiceDoctor[] };
  try {
    const clinicSlug = await clinicSlugOf(inv.clinicId);
    const customerId = await customerFor(inv);
    const { lines, doctors } = await linesFor(inv);
    prepared = { clinicSlug, customerId, lines, doctors };
  } catch (e) {
    await markFailure(sl, opId, e, false);
    throw e;
  }

  // --- criar no Moloni (só depois do fencing) ---------------------------------
  let sent = false;
  let r: Awaited<ReturnType<typeof insertInvoice>>;
  try {
    r = await insertInvoice({
      clinicSlug: prepared.clinicSlug,
      customerId: prepared.customerId,
      date: lisbonDate(inv.createdAt),
      lines: prepared.lines,
      notes: invoiceNotesWithDoctors(prepared.doctors, insuranceNotes(inv)),
      ourReference: invoiceOurReference(invoiceId),
      beforeCreate: makeFence(sl, opId, claim.claimedAt, () => (sent = true)),
    });
  } catch (e) {
    const unknown = await markFailure(sl, opId, e, sent);
    console.error('[moloni] fatura', invoiceId, unknown ? 'RESULTADO INCERTO' : sent ? 'recusada' : 'não enviada', short(e));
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
    // O documento EXISTE no Moloni mas não ficou gravado: por confirmar, com
    // o id guardado (a reconciliação associa-o; nunca se reemite)
    console.error('[moloni] CRÍTICO: fatura criada no Moloni sem id gravado no CDC', {
      invoiceId,
      moloniDocumentId: r.documentId,
    });
    await markCreatedNotSaved(sl, opId, r.documentId);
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
      const sl = slotFor('receipt', inv._id, p._id);
      if (p.moloniReceiptCreatedDocumentId) {
        errors.push(`Recibo de ${euros}: ${RECONCILE_MESSAGE}`);
        continue;
      }
      const gate = emissionGate(p.moloniReceiptState ?? null, p.moloniReceiptStartedAt ?? null);
      if (gate === 'busy') continue; // outro posto está a emitir este recibo
      if (gate === 'reconcile') {
        errors.push(`Recibo de ${euros}: ${RECONCILE_MESSAGE}`);
        continue;
      }
      if (gate === 'expired') {
        const r = await resolveExpired(sl, {
          opId: p.moloniReceiptOpId,
          sentAt: p.moloniReceiptSentAt,
          createdDocumentId: p.moloniReceiptCreatedDocumentId,
        });
        if (r === 'busy') continue;
        if (r === 'reconcile') {
          errors.push(`Recibo de ${euros}: ${RECONCILE_MESSAGE}`);
          continue;
        }
      }
      const claim = await claimSlot(sl, { top: { 'moloniReceipts.paymentId': { $ne: p._id } } });
      if (!claim) continue; // outro posto ganhou
      const { opId } = claim;
      const minePayment = { _id: inv._id, payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: opId } } };
      try {
        ctx ??= { clinicSlug: await clinicSlugOf(inv.clinicId), customerId: await customerFor(inv) };
      } catch (e) {
        await markFailure(sl, opId, e, false);
        errors.push(short(e));
        continue;
      }
      let sent = false;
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
          beforeCreate: makeFence(sl, opId, claim.claimedAt, () => (sent = true)),
        });
      } catch (e) {
        const unknown = await markFailure(sl, opId, e, sent);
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
        await markCreatedNotSaved(sl, opId, rc.documentId);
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
 * voltam na resposta; o registo interno nunca se perde.
 *
 * 10/12/2026 (riscos residuais, P0): as fases estão separadas —
 *   preparar / fencing  → falha segura ('failed', pode repetir-se);
 *   pedido enviado      → recusa = 'failed'; sem resposta = por confirmar;
 *   Moloni confirmou    → a gravação no CDC pode falhar, mas o estado NUNCA
 *                         volta a 'failed': fica por confirmar com o id.
 */
export async function emitCreditNoteFor(
  invoiceId: string,
  creditNoteId: string,
): Promise<{ error?: string; number?: string }> {
  if (!isMoloniEmissionReady()) return {};
  let inv: InvoiceDoc | null;
  try {
    await dbConnect();
    inv = await Invoice.findById(invoiceId);
  } catch (e) {
    return { error: short(e) };
  }
  if (!inv?.moloniDocumentId) return {};
  const cn = (inv.creditNotes ?? []).find(c => String(c._id) === creditNoteId);
  if (!cn || cn.moloniDocumentId) return {};
  if (cn.moloniCreatedDocumentId) return { error: RECONCILE_MESSAGE };
  const sl = slotFor('creditNote', inv._id, cn._id);

  // --- estado atual ---------------------------------------------------------
  try {
    const gate = emissionGate(cn.moloniState ?? null, cn.moloniStartedAt ?? null);
    if (gate === 'busy') return { error: BUSY_MESSAGE };
    if (gate === 'reconcile') return { error: RECONCILE_MESSAGE };
    if (gate === 'expired') {
      const r = await resolveExpired(sl, {
        opId: cn.moloniOpId,
        sentAt: cn.moloniSentAt,
        createdDocumentId: cn.moloniCreatedDocumentId,
      });
      if (r === 'reconcile') return { error: RECONCILE_MESSAGE };
      if (r === 'busy') return { error: BUSY_MESSAGE };
    }
  } catch (e) {
    return { error: short(e) };
  }

  // --- direito de emitir ------------------------------------------------------
  let claim: Awaited<ReturnType<typeof claimSlot>>;
  try {
    claim = await claimSlot(sl, { inner: { moloniDocumentId: null } });
  } catch (e) {
    return { error: short(e) };
  }
  if (!claim) return { error: BUSY_MESSAGE };
  const { opId } = claim;

  // --- preparar (nada é criado aqui) ----------------------------------------------
  let prepared: { clinicSlug: string; customerId: number; credit: ReturnType<typeof creditRequestFor> };
  try {
    // As linhas da nota de crédito são montadas a partir da fatura no
    // Moloni (lib/moloni-payloads); aqui só se decide O QUE creditar.
    const before = (inv.creditNotes ?? []).filter(c => String(c._id) !== creditNoteId);
    const credit = creditRequestFor(
      { kind: cn.kind, lineIndexes: cn.lineIndexes, totalCents: cn.totalCents },
      before.map(c => ({ kind: c.kind, lineIndexes: c.lineIndexes })),
      inv.lines.length,
    );
    prepared = { clinicSlug: await clinicSlugOf(inv.clinicId), customerId: await customerFor(inv), credit };
  } catch (e) {
    await markFailure(sl, opId, e, false);
    return { error: short(e) };
  }

  // --- criar no Moloni (só depois do fencing) ---------------------------------
  let sent = false;
  let r: Awaited<ReturnType<typeof insertCreditNote>>;
  try {
    r = await insertCreditNote({
      clinicSlug: prepared.clinicSlug,
      customerId: prepared.customerId,
      date: lisbonDate(new Date()),
      associatedDocumentId: inv.moloniDocumentId,
      totalCents: cn.totalCents,
      credit: prepared.credit,
      notes: cn.reason,
      beforeCreate: makeFence(sl, opId, claim.claimedAt, () => (sent = true)),
    });
  } catch (e) {
    const unknown = await markFailure(sl, opId, e, sent);
    console.error('[moloni] nota de crédito', invoiceId, creditNoteId, unknown ? 'RESULTADO INCERTO' : sent ? 'recusada' : 'não enviada', short(e));
    return { error: unknown ? RECONCILE_MESSAGE : short(e) };
  }

  // --- o Moloni confirmou: gravar (a partir daqui nunca 'failed') --------------
  let persisted = false;
  for (let attempt = 0; attempt < 2 && !persisted; attempt++) {
    try {
      const w = await Invoice.updateOne(
        sl.filter({ opId }, { inner: { moloniDocumentId: null } }),
        {
          $set: {
            [sl.raw('moloniDocumentId')]: r.documentId,
            [sl.raw('moloniDocumentNumber')]: r.number,
            ...sl.set({ state: null, error: null }),
          },
        },
        sl.opts,
      );
      persisted = w.modifiedCount === 1;
      if (!persisted) break;
    } catch (e) {
      console.error('[moloni] gravar nota de crédito (tentativa', attempt + 1, ')', short(e));
    }
  }
  if (!persisted) {
    console.error('[moloni] CRÍTICO: nota de crédito criada no Moloni sem registo no CDC', {
      invoiceId,
      creditNoteId,
      moloniDocumentId: r.documentId,
    });
    await markCreatedNotSaved(sl, opId, r.documentId);
    return { error: RECONCILE_MESSAGE };
  }
  try {
    // compatibilidade: o 1.º campo de NC continua a apontar para a anulação
    if (cn.kind === 'void' || cn.kind === 'total')
      await Invoice.updateOne({ _id: inv._id, creditNoteMoloniId: null }, { $set: { creditNoteMoloniId: r.documentId } });
  } catch (e) {
    console.error('[moloni] creditNoteMoloniId (compatibilidade):', short(e));
  }
  return { number: r.number ?? `id ${r.documentId}` };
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
// Reconciliação (administração) — 10/12/2026, auditoria P0 + riscos residuais
// Para emissões com resultado incerto. Nunca se emite nada daqui:
//   · search → fatura: procura por our_reference (CDC-<id>) — é inequívoca,
//              exatamente 1 → associa; vários → possível duplicado.
//              recibo / nota de crédito: o Moloni não aceita referência
//              nestes documentos → devolve CANDIDATOS (cliente, data, valor,
//              fatura associada); NUNCA associa sozinho.
//              Se o Moloni confirmou a criação (id guardado), associa esse id.
//   · link   → a administração escolhe UM candidato (recibo/NC). Volta a
//              confirmar no Moloni que ele é candidato e que não está ligado
//              a outro registo; fica na auditoria.
//   · absent → a administração confirma que o documento NÃO existe → volta a
//              'failed'. Só depois da quarentena e nunca com id confirmado.
// -----------------------------------------------------------------------------

export type ReconcileTarget =
  | { kind: 'invoice' }
  | { kind: 'receipt'; paymentId: string }
  | { kind: 'creditNote'; creditNoteId: string };

export type ReconcileResult =
  | { status: 'linked'; number: string }
  | { status: 'not-found' }
  | { status: 'ambiguous'; numbers: string[] }
  | { status: 'candidates'; candidates: MoloniCandidate[] }
  | { status: 'released' }
  | { status: 'too-early'; until: string }
  | { status: 'exists'; documentId: number }
  | { status: 'not-needed' }
  /** registo antigo sem data de início: só com liberação reforçada */
  | { status: 'needs-reinforced' }
  /** liberação reforçada recusada: a procura no Moloni encontrou documentos */
  | { status: 'found-in-moloni'; numbers: string[] }
  /** o documento já está associado a outro registo do CDC */
  | { status: 'taken' }
  /** outro documento desta fatura está a ser emitido / associado agora */
  | { status: 'busy' };

// --- Associação exclusiva (10/12/2026, correções adicionais, P1) -------------
// Um documento Moloni (recibo / NC) só pode ficar associado a UM registo do
// CDC. O registo em MoloniDocumentLink (chave única no _id) e a associação na
// fatura gravam-se na MESMA transação MongoDB: duas instâncias em paralelo →
// uma falha com chave duplicada (ou conflito de escrita) e nada dela fica.
// Se a transação falhar a meio, não fica nada gravado → nada a recuperar.
// Associações históricas (só na fatura) são verificadas antes e DENTRO da
// transação; não são alteradas.
let linkCollectionReady = false;
async function ensureLinkCollection() {
  if (linkCollectionReady) return;
  // cria a coleção (vazia, sem índices além do _id) fora da transação
  await MoloniDocumentLink.createCollection().catch((e: { code?: number; codeName?: string }) => {
    if (e?.code !== 48 && e?.codeName !== 'NamespaceExists') throw e;
  });
  linkCollectionReady = true;
}

const TAKEN = 'MOLONI_LINK_TAKEN';
const NOT_APPLIED = 'MOLONI_LINK_NOT_APPLIED';
const isDuplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000;

export type ExclusiveLinkOutcome = 'linked' | 'already' | 'taken' | 'not-applied';

/**
 * Associa o documento `documentId` ao registo `targetId` de forma exclusiva e
 * idempotente. `historicallyTaken` procura associações nas faturas (as
 * anteriores a este registo); `apply` faz a atualização condicional na fatura
 * e devolve se alterou (dentro da transação).
 */
export async function linkMoloniDocumentExclusively(o: {
  companyId: number;
  kind: MoloniLinkKind;
  documentId: number;
  invoiceId: mongoose.Types.ObjectId;
  targetId: mongoose.Types.ObjectId;
  adminUserId: string;
  how: string;
  historicallyTaken: (session?: mongoose.ClientSession) => Promise<boolean>;
  apply: (session: mongoose.ClientSession) => Promise<boolean>;
}): Promise<ExclusiveLinkOutcome> {
  const key = moloniLinkKey(o.companyId, o.kind, o.documentId);
  const sameTarget = (d: { invoiceId?: unknown; targetId?: unknown } | null) =>
    !!d && String(d.invoiceId) === String(o.invoiceId) && String(d.targetId) === String(o.targetId);
  const existing = await MoloniDocumentLink.findById(key).lean();
  if (existing) return sameTarget(existing) ? 'already' : 'taken';
  if (await o.historicallyTaken()) {
    // pode ser a associação que outra tentativa para o MESMO destino acabou
    // de gravar (idempotente) — o registo único diz de quem é
    return sameTarget(await MoloniDocumentLink.findById(key).lean()) ? 'already' : 'taken';
  }
  await ensureLinkCollection();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await MoloniDocumentLink.create(
        [
          {
            _id: key,
            companyId: o.companyId,
            kind: o.kind,
            documentId: o.documentId,
            invoiceId: o.invoiceId,
            targetId: o.targetId,
            linkedAt: new Date(),
            linkedByUserId: new mongoose.Types.ObjectId(o.adminUserId),
            how: o.how.slice(0, 300),
          },
        ],
        { session },
      );
      if (await o.historicallyTaken(session)) throw new Error(TAKEN);
      if (!(await o.apply(session))) throw new Error(NOT_APPLIED);
    });
    return 'linked';
  } catch (e) {
    if (e instanceof Error && e.message === TAKEN) return 'taken';
    if (e instanceof Error && e.message === NOT_APPLIED) return 'not-applied';
    if (isDuplicateKey(e)) {
      const now = await MoloniDocumentLink.findById(key).lean();
      return sameTarget(now) ? 'already' : 'taken';
    }
    throw e; // a transação foi abortada: nada ficou gravado
  } finally {
    await session.endSession();
  }
}

const needsReconcile = (s: EmissionSnapshot) => {
  if (s.createdDocumentId) return true;
  const g = emissionGate(s.state ?? null, s.startedAt ?? null);
  return g === 'reconcile' || g === 'expired';
};

const pt = (d: Date) =>
  new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', dateStyle: 'short', timeStyle: 'short' }).format(d);

async function labelOf(documentId: number): Promise<string | null> {
  try {
    return (await documentLabel(documentId)).number;
  } catch {
    return null; // completa-se depois (fillMissingLabels)
  }
}

export async function reconcileEmission(
  invoiceId: string,
  target: ReconcileTarget,
  mode: 'search' | 'absent' | 'link' | 'absent-confirmed',
  adminUserId: string,
  documentId?: number,
  confirmation?: string,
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
  /**
   * Pode libertar? null = sim (normal); 'reinforced' = sim, liberação
   * reforçada de um registo antigo sem data de início (verificado no Moloni
   * agora, sem resultados, e com a confirmação escrita); senão, a recusa.
   */
  const refuseRelease = async (
    snap: EmissionSnapshot,
    label: string,
    moloniCheck: () => Promise<ReconcileResult | null>,
  ): Promise<ReconcileResult | 'reinforced' | null> => {
    const d = releaseDecision(snap);
    if (d.allowed) return null;
    if (d.reason === 'created') {
      await audit(`${label}: pedido para libertar RECUSADO — o Moloni confirmou a criação (id ${snap.createdDocumentId}).`);
      return { status: 'exists', documentId: Number(snap.createdDocumentId) };
    }
    if (d.reason === 'quarantine') return { status: 'too-early', until: d.until!.toISOString() };
    if (d.reason === 'unknown-start') {
      if (mode !== 'absent-confirmed' || !isReinforcedConfirmation(confirmation)) return { status: 'needs-reinforced' };
      const found = await moloniCheck();
      if (found) {
        await audit(`${label}: liberação reforçada RECUSADA — a procura no Moloni encontrou documento(s) possível(is).`);
        return found;
      }
      return 'reinforced';
    }
    return { status: 'not-needed' };
  };
  const REINFORCED_NOTE =
    ' LIBERAÇÃO REFORÇADA: registo antigo sem data de início; procura automática no Moloni sem resultados e confirmação escrita da administração.';

  // --- FATURA -------------------------------------------------------------------
  if (target.kind === 'invoice') {
    const em = inv.moloniEmission ?? null;
    const snap: EmissionSnapshot = { state: em?.state, startedAt: em?.startedAt, sentAt: em?.sentAt, createdDocumentId: em?.createdDocumentId };
    if (inv.moloniDocumentId || !em || !needsReconcile(snap)) return { status: 'not-needed' };
    const guard = { _id: inv._id, moloniDocumentId: null, 'moloniEmission.opId': em.opId ?? null };
    if (mode === 'link') return { status: 'not-needed' }; // a fatura encontra-se por referência
    if (mode === 'absent' || mode === 'absent-confirmed') {
      const refused = await refuseRelease(snap, 'Fatura por confirmar', async () => {
        const hits = await findInvoicesByOurReference(invoiceOurReference(invoiceId));
        return hits.length ? { status: 'found-in-moloni', numbers: hits.map(h => h.number) } : null;
      });
      if (refused && refused !== 'reinforced') return refused;
      const w = await Invoice.updateOne(
        { ...guard, 'moloniEmission.state': { $in: ['processing', 'reconciliation_required'] }, 'moloniEmission.createdDocumentId': null },
        {
          $set: {
            'moloniEmission.state': 'failed',
            'moloniEmission.lastError': 'Administração confirmou que não existe no Moloni.',
            'moloniEmission.resolvedAt': resolved.at,
            'moloniEmission.resolvedByUserId': resolved.by,
          },
        },
      );
      if (w.modifiedCount !== 1) return { status: 'not-needed' };
      await audit(
        'Emissão Moloni por confirmar: a administração confirmou que a fatura NÃO existe no Moloni — pode emitir-se de novo.' +
          (refused === 'reinforced' ? REINFORCED_NOTE + ' (a procura automática só encontra faturas com a referência CDC-<id>.)' : ''),
      );
      return { status: 'released' };
    }
    let hit: { documentId: number; number: string | null; atcud: string | null; setId: number | null } | null = null;
    if (em.createdDocumentId) {
      const l = await documentLabel(em.createdDocumentId).catch(() => ({ number: null, atcud: null }));
      hit = { documentId: em.createdDocumentId, number: l.number, atcud: l.atcud, setId: null };
    } else {
      const hits = await findInvoicesByOurReference(invoiceOurReference(invoiceId));
      if (hits.length === 0) return { status: 'not-found' };
      if (hits.length > 1) {
        await audit(`Emissão Moloni por confirmar: POSSÍVEL DUPLICADO — ${hits.map(h => h.number).join(', ')}.`);
        return { status: 'ambiguous', numbers: hits.map(h => h.number) };
      }
      hit = hits[0];
    }
    const w = await Invoice.updateOne(guard, {
      $set: {
        moloniDocumentId: hit.documentId,
        moloniDocumentNumber: hit.number,
        atcud: hit.atcud,
        ...(hit.setId != null ? { moloniDocumentSetId: hit.setId } : {}),
        'moloniEmission.state': null,
        'moloniEmission.lastError': null,
        'moloniEmission.resolvedAt': resolved.at,
        'moloniEmission.resolvedByUserId': resolved.by,
      },
    });
    if (w.modifiedCount !== 1) return { status: 'not-needed' };
    await Invoice.updateOne({ _id: inv._id, status: 'awaiting-emission' }, { $set: { status: 'issued' } });
    const label = hit.number ?? `id ${hit.documentId}`;
    await audit(`Emissão Moloni reconciliada: a fatura ${label} já existia no Moloni e ficou associada (sem nova emissão).`);
    await emitPendingReceipts(invoiceId);
    return { status: 'linked', number: label };
  }

  if (!inv.moloniDocumentId) return { status: 'not-needed' };
  const invoiceDocumentId = inv.moloniDocumentId;

  // --- RECIBO -------------------------------------------------------------------
  if (target.kind === 'receipt') {
    const p = (inv.payments ?? []).find(x => String(x._id) === target.paymentId);
    if (!p) return { status: 'not-needed' };
    const already = (inv.moloniReceipts ?? []).find(r => String(r.paymentId) === target.paymentId);
    if (already) {
      // repetição da mesma operação: idempotente
      if (mode === 'link' && documentId === already.documentId) return { status: 'linked', number: already.number ?? `id ${already.documentId}` };
      return { status: 'not-needed' };
    }
    const snap: EmissionSnapshot = {
      state: p.moloniReceiptState,
      startedAt: p.moloniReceiptStartedAt,
      sentAt: p.moloniReceiptSentAt,
      createdDocumentId: p.moloniReceiptCreatedDocumentId,
    };
    if (!needsReconcile(snap)) return { status: 'not-needed' };
    const euros = `${(p.amountCents / 100).toFixed(2)} €`;
    const paidOn = pt(new Date(p.paidAt));
    const guard = {
      _id: inv._id,
      'moloniReceipts.paymentId': { $ne: p._id },
      payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: p.moloniReceiptOpId ?? null } },
    };
    // recibos já ligados a QUALQUER registo (histórico nas faturas + registo único)
    const taken = async (ids: number[]) => {
      const out = new Set(
        (
          await Invoice.find({ 'moloniReceipts.documentId': { $in: ids } })
            .select('moloniReceipts.documentId')
            .lean()
        ).flatMap(d => (d.moloniReceipts ?? []).map(r => r.documentId)),
      );
      const co = companyId();
      if (co > 0 && ids.length) {
        const keys = ids.filter(i => Number.isInteger(i) && i > 0).map(i => moloniLinkKey(co, 'receipt', i));
        for (const l of await MoloniDocumentLink.find({ _id: { $in: keys } }).select('documentId').lean()) out.add(l.documentId);
      }
      return out;
    };
    const receiptCandidates = async () => {
      const all = await findAssociatedCandidates({
        kind: 'receipts',
        clinicSlug: await clinicSlugOf(inv.clinicId),
        customerId: await customerFor(inv),
        date: lisbonDate(p.paidAt),
        invoiceDocumentId,
        valueCents: p.amountCents,
      });
      const used = await taken(all.map(c => c.documentId));
      return { all, candidates: all.filter(c => !used.has(c.documentId)) };
    };
    if (mode === 'absent' || mode === 'absent-confirmed') {
      const refused = await refuseRelease(snap, `Recibo de ${euros}`, async () => {
        const { all } = await receiptCandidates();
        return all.length ? { status: 'found-in-moloni', numbers: all.map(c => c.number) } : null;
      });
      if (refused && refused !== 'reinforced') return refused;
      const w = await Invoice.updateOne(
        { ...guard, payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: p.moloniReceiptOpId ?? null, moloniReceiptCreatedDocumentId: null } } },
        {
          $set: { 'payments.$[p].moloniReceiptState': 'failed', 'payments.$[p].moloniReceiptError': 'Administração confirmou que não existe no Moloni.' },
        },
        { arrayFilters: [{ 'p._id': p._id }] },
      );
      if (w.modifiedCount !== 1) return { status: 'not-needed' };
      await audit(
        `Recibo de ${euros} (${paidOn}) por confirmar: a administração confirmou que NÃO existe no Moloni — pode emitir-se de novo.` +
          (refused === 'reinforced' ? REINFORCED_NOTE : ''),
      );
      return { status: 'released' };
    }
    // outro recibo desta fatura a ser emitido AGORA (o documento dele pode
    // ainda não estar gravado) → não se associa nada até terminar
    const busyNow = { $gt: new Date(Date.now() - EMISSION_LOCK_MS) };
    const otherInFlight = (inv.payments ?? []).some(
      x => String(x._id) !== String(p._id) && x.moloniReceiptState === 'processing' && !isExpired(x.moloniReceiptStartedAt),
    );
    const link = async (docId: number, how: string): Promise<ReconcileResult> => {
      if (otherInFlight) return { status: 'busy' };
      const number = (await labelOf(docId)) ?? null;
      const r = await linkMoloniDocumentExclusively({
        companyId: companyId(),
        kind: 'receipt',
        documentId: docId,
        invoiceId: inv._id,
        targetId: p._id,
        adminUserId,
        how,
        historicallyTaken: async session =>
          !!(await Invoice.exists({ 'moloniReceipts.documentId': docId }).session(session ?? null)),
        apply: async session => {
          const w = await Invoice.updateOne(
            {
              _id: inv._id,
              'moloniReceipts.paymentId': { $ne: p._id },
              'moloniReceipts.documentId': { $ne: docId },
              payments: { $elemMatch: { _id: p._id, moloniReceiptOpId: p.moloniReceiptOpId ?? null } },
              $nor: [{ payments: { $elemMatch: { _id: { $ne: p._id }, moloniReceiptState: 'processing', moloniReceiptStartedAt: busyNow } } }],
            },
            {
              $push: { moloniReceipts: { paymentId: p._id, documentId: docId, number, createdAt: new Date() } },
              $set: {
                'payments.$[p].moloniReceiptState': null,
                'payments.$[p].moloniReceiptError': null,
                'payments.$[p].moloniReceiptCreatedDocumentId': null,
              },
            },
            { arrayFilters: [{ 'p._id': p._id }], session },
          );
          return w.modifiedCount === 1;
        },
      });
      if (r === 'taken') {
        await audit(`Recibo ${number ?? `id ${docId}`}: associação ao pagamento de ${euros} RECUSADA — o documento já está associado a outro registo.`);
        return { status: 'taken' };
      }
      if (r === 'already') return { status: 'linked', number: number ?? `id ${docId}` };
      if (r === 'not-applied') return { status: 'not-needed' };
      await audit(`Recibo reconciliado: ${number ?? `id ${docId}`} associado ao pagamento de ${euros} de ${paidOn} (${how}; sem nova emissão).`);
      return { status: 'linked', number: number ?? `id ${docId}` };
    };
    // o Moloni confirmou a criação: o id é deste pagamento
    if (p.moloniReceiptCreatedDocumentId) {
      if (mode === 'link' && documentId != null && documentId !== p.moloniReceiptCreatedDocumentId) return { status: 'not-needed' };
      return link(p.moloniReceiptCreatedDocumentId, 'id devolvido pelo Moloni na emissão');
    }
    const { candidates } = await receiptCandidates();
    if (mode === 'search') return candidates.length ? { status: 'candidates', candidates } : { status: 'not-found' };
    // link: só um documento que é candidato AGORA
    const chosen = candidates.find(c => c.documentId === documentId);
    if (!chosen) return { status: 'not-needed' };
    const twins = (inv.payments ?? []).filter(
      x => String(x._id) !== String(p._id) && x.amountCents === p.amountCents && lisbonDate(x.paidAt) === lisbonDate(p.paidAt),
    ).length;
    return link(
      chosen.documentId,
      `decisão da administração entre ${candidates.length} candidato(s)${twins ? `; atenção: ${twins} outro(s) pagamento(s) de ${euros} no mesmo dia nesta fatura` : ''}`,
    );
  }

  // --- NOTA DE CRÉDITO --------------------------------------------------------------
  const cn = (inv.creditNotes ?? []).find(c => String(c._id) === target.creditNoteId);
  if (!cn) return { status: 'not-needed' };
  if (cn.moloniDocumentId) {
    if (mode === 'link' && documentId === cn.moloniDocumentId) return { status: 'linked', number: cn.moloniDocumentNumber ?? `id ${cn.moloniDocumentId}` };
    return { status: 'not-needed' };
  }
  const snap: EmissionSnapshot = {
    state: cn.moloniState,
    startedAt: cn.moloniStartedAt,
    sentAt: cn.moloniSentAt,
    createdDocumentId: cn.moloniCreatedDocumentId,
  };
  if (!needsReconcile(snap)) return { status: 'not-needed' };
  const euros = `${(cn.totalCents / 100).toFixed(2)} €`;
  const guard = {
    _id: inv._id,
    creditNotes: { $elemMatch: { _id: cn._id, moloniDocumentId: null, moloniOpId: cn.moloniOpId ?? null } },
  };
  const opts = { arrayFilters: [{ 'c._id': cn._id }] };
  // NC já ligada a QUALQUER registo (histórico nas faturas + registo único)
  const takenNc = async (id: number) => {
    if (await Invoice.exists({ $or: [{ creditNotes: { $elemMatch: { moloniDocumentId: id } } }, { creditNoteMoloniId: id }] })) return true;
    const co = companyId();
    return co > 0 && !!(await MoloniDocumentLink.exists({ _id: moloniLinkKey(co, 'creditNote', id) }));
  };
  const ncCandidates = async () => {
    const all = await findAssociatedCandidates({
      kind: 'creditNotes',
      clinicSlug: await clinicSlugOf(inv.clinicId),
      customerId: await customerFor(inv),
      date: lisbonDate(new Date(cn.moloniStartedAt ?? cn.createdAt)),
      invoiceDocumentId,
      valueCents: cn.totalCents,
    });
    const candidates: MoloniCandidate[] = [];
    for (const c of all) if (!(await takenNc(c.documentId))) candidates.push(c);
    return { all, candidates };
  };
  if (mode === 'absent' || mode === 'absent-confirmed') {
    const refused = await refuseRelease(snap, `Nota de crédito de ${euros}`, async () => {
      const { all } = await ncCandidates();
      return all.length ? { status: 'found-in-moloni', numbers: all.map(c => c.number) } : null;
    });
    if (refused && refused !== 'reinforced') return refused;
    const w = await Invoice.updateOne(
      { _id: inv._id, creditNotes: { $elemMatch: { _id: cn._id, moloniDocumentId: null, moloniOpId: cn.moloniOpId ?? null, moloniCreatedDocumentId: null } } },
      { $set: { 'creditNotes.$[c].moloniState': 'failed', 'creditNotes.$[c].moloniError': 'Administração confirmou que não existe no Moloni.' } },
      opts,
    );
    if (w.modifiedCount !== 1) return { status: 'not-needed' };
    await audit(
      `Nota de crédito de ${euros} por confirmar: a administração confirmou que NÃO existe no Moloni — pode enviar-se de novo.` +
        (refused === 'reinforced' ? REINFORCED_NOTE : ''),
    );
    return { status: 'released' };
  }
  const otherNcInFlight = (inv.creditNotes ?? []).some(
    c => String(c._id) !== String(cn._id) && c.moloniState === 'processing' && !isExpired(c.moloniStartedAt),
  );
  const linkNc = async (docId: number, how: string): Promise<ReconcileResult> => {
    if (otherNcInFlight) return { status: 'busy' };
    const number = await labelOf(docId);
    const r = await linkMoloniDocumentExclusively({
      companyId: companyId(),
      kind: 'creditNote',
      documentId: docId,
      invoiceId: inv._id,
      targetId: cn._id,
      adminUserId,
      how,
      historicallyTaken: async session =>
        !!(await Invoice.exists({ $or: [{ creditNotes: { $elemMatch: { moloniDocumentId: docId } } }, { creditNoteMoloniId: docId }] }).session(
          session ?? null,
        )),
      apply: async session => {
        const w = await Invoice.updateOne(
          {
            ...guard,
            $nor: [
              { creditNotes: { $elemMatch: { _id: { $ne: cn._id }, moloniState: 'processing', moloniStartedAt: { $gt: new Date(Date.now() - EMISSION_LOCK_MS) } } } },
            ],
          },
          {
            $set: {
              'creditNotes.$[c].moloniDocumentId': docId,
              'creditNotes.$[c].moloniDocumentNumber': number,
              'creditNotes.$[c].moloniState': null,
              'creditNotes.$[c].moloniError': null,
              'creditNotes.$[c].moloniCreatedDocumentId': null,
            },
          },
          { ...opts, session },
        );
        if (w.modifiedCount !== 1) return false;
        if (cn.kind === 'void' || cn.kind === 'total')
          await Invoice.updateOne({ _id: inv._id, creditNoteMoloniId: null }, { $set: { creditNoteMoloniId: docId } }, { session });
        return true;
      },
    });
    if (r === 'taken') {
      await audit(`Nota de crédito ${number ?? `id ${docId}`}: associação RECUSADA — o documento já está associado a outro registo.`);
      return { status: 'taken' };
    }
    if (r === 'already') return { status: 'linked', number: number ?? `id ${docId}` };
    if (r === 'not-applied') return { status: 'not-needed' };
    await audit(`Nota de crédito reconciliada: ${number ?? `id ${docId}`} (${euros}) associada à fatura ${inv.moloniDocumentNumber ?? ''} (${how}; sem nova emissão).`);
    return { status: 'linked', number: number ?? `id ${docId}` };
  };
  if (cn.moloniCreatedDocumentId) {
    if (mode === 'link' && documentId != null && documentId !== cn.moloniCreatedDocumentId) return { status: 'not-needed' };
    return linkNc(cn.moloniCreatedDocumentId, 'id devolvido pelo Moloni na emissão');
  }
  const { candidates } = await ncCandidates();
  if (mode === 'search') return candidates.length ? { status: 'candidates', candidates } : { status: 'not-found' };
  const chosen = candidates.find(c => c.documentId === documentId);
  if (!chosen) return { status: 'not-needed' };
  return linkNc(chosen.documentId, `decisão da administração entre ${candidates.length} candidato(s)`);
}

export interface PendingReconciliation {
  key: string;
  label: string;
  error: string | null;
  target: ReconcileTarget;
  releaseFrom: string | null;
  created: boolean;
  /** registo antigo sem data de início: libertar só com liberação reforçada */
  needsReinforced: boolean;
}

/** Itens desta fatura com emissão por confirmar (para a página da fatura) */
export function pendingReconciliations(inv: {
  moloniDocumentId?: number | null;
  moloniEmission?: { state?: string | null; startedAt?: Date | null; sentAt?: Date | null; createdDocumentId?: number | null; lastError?: string | null } | null;
  payments?: {
    _id: unknown;
    amountCents: number;
    moloniReceiptState?: string | null;
    moloniReceiptStartedAt?: Date | null;
    moloniReceiptSentAt?: Date | null;
    moloniReceiptCreatedDocumentId?: number | null;
    moloniReceiptError?: string | null;
  }[] | null;
  moloniReceipts?: { paymentId: unknown }[] | null;
  creditNotes?: {
    _id: unknown;
    totalCents: number;
    moloniDocumentId?: number | null;
    moloniState?: string | null;
    moloniStartedAt?: Date | null;
    moloniSentAt?: Date | null;
    moloniCreatedDocumentId?: number | null;
    moloniError?: string | null;
  }[] | null;
}, now = Date.now()): PendingReconciliation[] {
  const out: PendingReconciliation[] = [];
  const info = (s: EmissionSnapshot) => {
    const none = { pending: false, releaseFrom: null, created: false, needsReinforced: false };
    if (s.createdDocumentId) return { ...none, pending: true, created: true };
    const g = emissionGate(s.state ?? null, s.startedAt ?? null, now);
    if (g !== 'reconcile' && g !== 'expired') return none;
    // expirado sem nunca ter enviado: liberta-se sozinho na próxima tentativa
    if (g === 'expired' && sendStatus(s.sentAt) === 'not-sent') return none;
    const d = releaseDecision(s, now);
    return {
      ...none,
      pending: true,
      releaseFrom: !d.allowed && d.reason === 'quarantine' && d.until ? d.until.toISOString() : null,
      needsReinforced: !d.allowed && d.reason === 'unknown-start',
    };
  };
  const em = inv.moloniEmission;
  if (!inv.moloniDocumentId && em) {
    const i = info(em);
    if (i.pending)
      out.push({ key: 'invoice', label: 'Fatura', error: em.lastError ?? null, target: { kind: 'invoice' }, releaseFrom: i.releaseFrom, created: i.created, needsReinforced: i.needsReinforced });
  }
  const linked = new Set((inv.moloniReceipts ?? []).map(r => String(r.paymentId)));
  for (const p of inv.payments ?? []) {
    if (linked.has(String(p._id))) continue;
    const i = info({
      state: p.moloniReceiptState,
      startedAt: p.moloniReceiptStartedAt,
      sentAt: p.moloniReceiptSentAt,
      createdDocumentId: p.moloniReceiptCreatedDocumentId,
    });
    if (!i.pending) continue;
    out.push({
      key: `receipt-${String(p._id)}`,
      label: `Recibo de ${(p.amountCents / 100).toFixed(2).replace('.', ',')} €`,
      error: p.moloniReceiptError ?? null,
      target: { kind: 'receipt', paymentId: String(p._id) },
      releaseFrom: i.releaseFrom,
      created: i.created,
      needsReinforced: i.needsReinforced,
    });
  }
  for (const c of inv.creditNotes ?? []) {
    if (c.moloniDocumentId) continue;
    const i = info({ state: c.moloniState, startedAt: c.moloniStartedAt, sentAt: c.moloniSentAt, createdDocumentId: c.moloniCreatedDocumentId });
    if (!i.pending) continue;
    out.push({
      key: `cn-${String(c._id)}`,
      label: `Nota de crédito de ${(c.totalCents / 100).toFixed(2).replace('.', ',')} €`,
      error: c.moloniError ?? null,
      target: { kind: 'creditNote', creditNoteId: String(c._id) },
      releaseFrom: i.releaseFrom,
      created: i.created,
      needsReinforced: i.needsReinforced,
    });
  }
  return out;
}
