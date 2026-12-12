// 📄 src/lib/moloni-product-sale.ts
// =============================================================================
// CDC Clínicas — Fatura e recibo Moloni das vendas ao balcão (12/12/2026)
// -----------------------------------------------------------------------------
// Este ficheiro NÃO tem 'use server' (ver lib/moloni-emission): só é chamado
// por actions/product-sales.ts, depois de a sessão e a clínica estarem
// validadas.
//
// Pedido da receção (Eliza, 12/12): a venda de um produto ficava "por
// faturar" e era preciso passar a fatura à mão no Moloni e anotar o n.º.
// Agora a venda tem o botão "Emitir fatura":
//   · FATURA (FT) na série da clínica, com o IVA de cada produto (artigos do
//     tipo "produto", referência PRD-<id>), cliente pelo NIF indicado ou
//     consumidor final; referência interna CDC-VENDA-<id>;
//   · RECIBO (RC) do valor total, com o meio de pagamento da venda, quando os
//     recibos automáticos estão ligados (MOLONI_RECEIPTS=on) — a venda já foi
//     paga ao balcão.
//   Fora das comissões e da faturação dos médicos, como antes.
//
// Sem duplicados, com as mesmas regras das faturas dos atos (auditoria de
// 10/12/2026): direito de emitir por uma atualização condicional (opId),
// fencing imediatamente antes do pedido de criação (sentAt), recusa → pode
// repetir-se; resultado incerto → 'reconciliation_required' e só a gestão,
// com "Verificar no Moloni", associa o documento ou liberta a emissão.
// =============================================================================

import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import Clinic from '@/models/Clinic';
import Patient from '@/models/Patient';
import ProductSale from '@/models/ProductSale';
import {
  isMoloniEmissionReady,
  moloniEmitsReceipts,
  ensureCustomer,
  insertInvoice,
  insertReceipt,
  isUnknownOutcome,
  documentLabel,
  findInvoicesByOurReference,
  findReceiptCandidates,
  taxIdFor,
  MoloniNotSentError,
  MOLONI_TIMEOUT_MS,
  type BeforeCreate,
} from '@/lib/moloni';
import {
  formatEuro,
  saleInvoiceLines,
  saleOurReference,
} from '@/lib/product-sales';

const LOCK_MS = 3 * 60 * 1000;
const SEND_DEADLINE_MS = LOCK_MS - (MOLONI_TIMEOUT_MS + 10_000);
/** Antes de a gestão poder dizer "não existe no Moloni" (o Moloni pode
 *  acabar de processar um pedido que recebeu) */
const QUARANTINE_MS = 15 * 60 * 1000;

export const SALE_RECONCILE_MESSAGE =
  'O resultado da emissão no Moloni ficou por confirmar. Não volte a emitir: a gestão tem de carregar em "Verificar no Moloni" nesta venda.';
const BUSY =
  'Esta venda está a ser faturada noutro posto neste momento. Aguarde uns segundos e atualize a página.';

type SlotName = 'moloniInvoice' | 'moloniReceipt';
type Slot = {
  documentId?: number | null;
  number?: string | null;
  customerId?: number | null;
  state?: string | null;
  opId?: string | null;
  startedAt?: Date | null;
  sentAt?: Date | null;
  createdDocumentId?: number | null;
} | null | undefined;

const short = (e: unknown) => (e instanceof Error ? e.message : 'Erro Moloni.').slice(0, 300);
const lisbonDate = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);

/** Faturação de produtos pronta? (emissão ligada + imposto de cada taxa) */
export function productInvoicingReady(rates: number[] = [23]): { ready: true } | { ready: false; why: string } {
  if (!isMoloniEmissionReady())
    return { ready: false, why: 'A emissão no Moloni não está ligada.' };
  const missing = [...new Set(rates.filter(r => r > 0 && taxIdFor(r) == null))];
  if (missing.length)
    return {
      ready: false,
      why: `Falta o imposto de IVA ${missing.join('%, ')}% na configuração do Moloni (MOLONI_TAX_IDS).`,
    };
  return { ready: true };
}

/** Regra pura (testada): o que fazer com o estado de um documento */
export function saleSlotGate(slot: Slot, now = Date.now()): 'done' | 'claim' | 'busy' | 'expired' | 'reconcile' {
  if (slot?.documentId) return 'done';
  if (slot?.createdDocumentId) return 'reconcile';
  const st = slot?.state ?? null;
  if (!st || st === 'failed') return 'claim';
  if (st === 'processing') {
    const t = slot?.startedAt ? new Date(slot.startedAt).getTime() : 0;
    return !t || now - t > LOCK_MS ? 'expired' : 'busy';
  }
  return 'reconcile';
}

/** Regra pura (testada): a gestão pode libertar um resultado incerto? */
export function saleReleaseAllowed(slot: Slot, now = Date.now()): { allowed: true } | { allowed: false; until?: Date } {
  if (slot?.documentId || slot?.createdDocumentId) return { allowed: false };
  if (slot?.sentAt === null) return { allowed: true }; // o pedido nunca saiu
  const base = slot?.startedAt ?? slot?.sentAt ?? null;
  if (!base) return { allowed: false };
  const until = new Date(new Date(base).getTime() + QUARANTINE_MS);
  return now >= until.getTime() ? { allowed: true } : { allowed: false, until };
}

const free = (name: SlotName) => ({
  $or: [
    { [name]: null },
    { [name]: { $exists: false } },
    {
      [`${name}.state`]: { $in: [null, 'failed'] },
      [`${name}.documentId`]: null,
      [`${name}.createdDocumentId`]: null,
    },
  ],
});

async function claim(
  saleId: mongoose.Types.ObjectId,
  name: SlotName,
  userId: string,
  extraFilter: Record<string, unknown>,
  keep: Record<string, unknown> = {},
): Promise<{ opId: string; claimedAt: number } | null> {
  const opId = new mongoose.Types.ObjectId().toHexString();
  const claimedAt = Date.now();
  const w = await ProductSale.updateOne(
    { _id: saleId, voidedAt: null, ...extraFilter, ...free(name) },
    {
      $set: {
        [name]: {
          documentId: null,
          number: null,
          atcud: null,
          state: 'processing',
          opId,
          startedAt: new Date(claimedAt),
          sentAt: null,
          createdDocumentId: null,
          lastError: null,
          byUserId: new mongoose.Types.ObjectId(userId),
          ...keep,
        },
      },
    },
  );
  return w.modifiedCount === 1 ? { opId, claimedAt } : null;
}

function fence(saleId: mongoose.Types.ObjectId, name: SlotName, opId: string, claimedAt: number, onSent: () => void): BeforeCreate {
  return async () => {
    if (Date.now() - claimedAt > SEND_DEADLINE_MS)
      throw new MoloniNotSentError('Tempo de emissão esgotado antes do envio — nada foi enviado ao Moloni. Pode tentar de novo.');
    let w: { modifiedCount: number };
    try {
      w = await ProductSale.updateOne(
        { _id: saleId, [`${name}.opId`]: opId, [`${name}.state`]: 'processing', [`${name}.sentAt`]: { $type: 'null' } },
        { $set: { [`${name}.sentAt`]: new Date() } },
      );
    } catch (e) {
      throw new MoloniNotSentError(`Base de dados indisponível antes do envio (${short(e)}) — nada foi enviado ao Moloni.`);
    }
    if (w.modifiedCount !== 1)
      throw new MoloniNotSentError('Este posto perdeu o direito de emitir antes do envio — nada foi enviado ao Moloni.');
    if (Date.now() - claimedAt > SEND_DEADLINE_MS)
      throw new MoloniNotSentError('Tempo de emissão esgotado antes do envio — nada foi enviado ao Moloni. Pode tentar de novo.');
    onSent();
  };
}

async function markFailure(saleId: mongoose.Types.ObjectId, name: SlotName, opId: string, e: unknown, sent: boolean) {
  const uncertain = sent && isUnknownOutcome(e);
  try {
    await ProductSale.updateOne(
      { _id: saleId, [`${name}.opId`]: opId, [`${name}.documentId`]: null },
      {
        $set: {
          [`${name}.state`]: uncertain ? 'reconciliation_required' : 'failed',
          [`${name}.lastError`]: (uncertain ? `${SALE_RECONCILE_MESSAGE} (${short(e)})` : short(e)).slice(0, 300),
          ...(sent ? {} : { [`${name}.sentAt`]: null }),
        },
      },
    );
  } catch (err) {
    console.error('[moloni-venda] gravar o estado depois da falha:', short(err));
  }
  return uncertain;
}

/** Lock expirado: liberta se o pedido nunca saiu; senão fica por confirmar */
async function resolveExpired(saleId: mongoose.Types.ObjectId, name: SlotName, slot: Slot): Promise<'released' | 'reconcile' | 'busy'> {
  if (slot?.sentAt === null && !slot?.createdDocumentId) {
    const w = await ProductSale.updateOne(
      { _id: saleId, [`${name}.opId`]: slot?.opId ?? null, [`${name}.state`]: 'processing', [`${name}.sentAt`]: { $type: 'null' } },
      { $set: { [`${name}.state`]: 'failed', [`${name}.lastError`]: 'Emissão interrompida antes do envio — nada foi enviado ao Moloni.' } },
    );
    return w.modifiedCount === 1 ? 'released' : 'busy';
  }
  await ProductSale.updateOne(
    { _id: saleId, [`${name}.opId`]: slot?.opId ?? null, [`${name}.state`]: 'processing' },
    { $set: { [`${name}.state`]: 'reconciliation_required', [`${name}.lastError`]: 'Emissão interrompida (tempo esgotado) — o pedido pode ter chegado ao Moloni.' } },
  );
  return 'reconcile';
}

async function gateOrThrow(saleId: mongoose.Types.ObjectId, name: SlotName, slot: Slot) {
  const g = saleSlotGate(slot);
  if (g === 'busy') throw new Error(BUSY);
  if (g === 'reconcile') throw new Error(SALE_RECONCILE_MESSAGE);
  if (g === 'expired') {
    const r = await resolveExpired(saleId, name, slot);
    if (r === 'reconcile') throw new Error(SALE_RECONCILE_MESSAGE);
    if (r === 'busy') throw new Error(BUSY);
  }
  return g;
}

/** Grava o id criado; se não conseguir, fica por confirmar com o id guardado */
async function persistCreated(
  saleId: mongoose.Types.ObjectId,
  name: SlotName,
  opId: string,
  r: { documentId: number; number: string | null; atcud?: string | null },
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const w = await ProductSale.updateOne(
        { _id: saleId, [`${name}.opId`]: opId, [`${name}.documentId`]: null },
        {
          $set: {
            [`${name}.documentId`]: r.documentId,
            [`${name}.number`]: r.number,
            [`${name}.atcud`]: r.atcud ?? null,
            [`${name}.state`]: null,
            [`${name}.lastError`]: null,
            ...extra,
          },
        },
      );
      return w.modifiedCount === 1;
    } catch (e) {
      console.error('[moloni-venda] gravar id (tentativa', attempt + 1, ')', short(e));
    }
  }
  try {
    await ProductSale.updateOne(
      { _id: saleId, [`${name}.opId`]: opId },
      {
        $set: {
          [`${name}.state`]: 'reconciliation_required',
          [`${name}.createdDocumentId`]: r.documentId,
          [`${name}.lastError`]: `Criado no Moloni (id ${r.documentId}) mas não ficou gravado no CDC — "Verificar no Moloni".`,
        },
      },
    );
  } catch (e) {
    console.error('[moloni-venda] CRÍTICO: id criado sem registo', r.documentId, short(e));
  }
  return false;
}

async function clinicSlugOf(clinicId: unknown): Promise<string> {
  const c = await Clinic.findById(clinicId).select('slug').lean();
  if (!c?.slug) throw new Error('Clínica da venda não encontrada.');
  return c.slug;
}

/**
 * Emite a fatura da venda e, a seguir, o recibo. `nif` = '' → consumidor
 * final. Lança Error com mensagem legível quando não pode emitir.
 */
export async function emitSaleInvoice(
  saleId: string,
  opts: { userId: string; nif: string },
): Promise<{ number: string | null; receipt: string | null; receiptError: string | null }> {
  await dbConnect();
  const sale = await ProductSale.findById(saleId).lean();
  if (!sale) throw new Error('Venda não encontrada.');
  if (sale.voidedAt) throw new Error('A venda está anulada.');
  if ((sale.totalCents ?? 0) <= 0) throw new Error('Venda de 0,00 €: não há fatura a emitir.');
  if (sale.fiscalDocument && !sale.moloniInvoice?.documentId)
    throw new Error(`Esta venda já tem o documento ${sale.fiscalDocument} anotado à mão. Para emitir pelo CDC, apague primeiro o n.º anotado.`);
  const ready = productInvoicingReady(sale.lines.map(l => l.vatRate));
  if (!ready.ready) throw new Error(ready.why);

  const id = sale._id as mongoose.Types.ObjectId;
  if (sale.moloniInvoice?.documentId) {
    // fatura já emitida: só falta (talvez) o recibo
    const rc = await emitSaleReceipt(saleId, opts.userId);
    return { number: sale.moloniInvoice.number ?? null, ...rc };
  }
  await gateOrThrow(id, 'moloniInvoice', sale.moloniInvoice as Slot);

  const c = await claim(id, 'moloniInvoice', opts.userId, { fiscalDocument: null });
  if (!c) throw new Error(BUSY);
  const { opId } = c;

  // --- preparar: nada é criado no Moloni até ao fencing ----------------------
  let prepared: { clinicSlug: string; customerId: number };
  try {
    const clinicSlug = await clinicSlugOf(sale.clinicId);
    const patient = sale.patientId
      ? await Patient.findById(sale.patientId).select('name email phone address').lean()
      : null;
    const customerId = await ensureCustomer({
      name: patient?.name ?? 'Consumidor final',
      nif: opts.nif || null,
      email: patient?.email ?? null,
      phone: patient?.phone ?? null,
      address: patient?.address?.street ?? null,
      postalCode: patient?.address?.postalCode ?? null,
      city: patient?.address?.city ?? null,
    });
    prepared = { clinicSlug, customerId };
    // o cliente e o NIF ficam já gravados: se o resultado for incerto, a
    // reconciliação e o recibo precisam deles
    await ProductSale.updateOne(
      { _id: id, 'moloniInvoice.opId': opId },
      { $set: { 'moloniInvoice.customerId': customerId, nifSnapshot: opts.nif || null } },
    );
  } catch (e) {
    await markFailure(id, 'moloniInvoice', opId, e, false);
    throw e;
  }

  let sent = false;
  let r: Awaited<ReturnType<typeof insertInvoice>>;
  try {
    r = await insertInvoice({
      clinicSlug: prepared.clinicSlug,
      customerId: prepared.customerId,
      date: lisbonDate(new Date()),
      lines: saleInvoiceLines(sale.lines),
      notes: 'Venda ao balcão',
      ourReference: saleOurReference(saleId),
      beforeCreate: fence(id, 'moloniInvoice', opId, c.claimedAt, () => (sent = true)),
    });
  } catch (e) {
    const uncertain = await markFailure(id, 'moloniInvoice', opId, e, sent);
    console.error('[moloni-venda] fatura', saleId, uncertain ? 'RESULTADO INCERTO' : sent ? 'recusada' : 'não enviada', short(e));
    if (uncertain) throw new Error(`${SALE_RECONCILE_MESSAGE} (${short(e)})`);
    throw e;
  }

  const label = r.number ?? `Moloni id ${r.documentId}`;
  const ok = await persistCreated(id, 'moloniInvoice', opId, r, {
    'moloniInvoice.customerId': prepared.customerId,
    fiscalDocument: label,
    nifSnapshot: opts.nif || null,
  });
  if (!ok) {
    console.error('[moloni-venda] CRÍTICO: fatura criada sem id gravado', { saleId, documentId: r.documentId });
    throw new Error(SALE_RECONCILE_MESSAGE);
  }
  await logAudit({
    userId: opts.userId,
    action: 'invoice-issue',
    entityType: 'ProductSale',
    entityId: saleId,
    patientId: sale.patientId ? String(sale.patientId) : undefined,
    clinicId: String(sale.clinicId),
    summary: `Venda ao balcão faturada no Moloni: ${label} — ${formatEuro(sale.totalCents)}${opts.nif ? ` (NIF ${opts.nif})` : ' (consumidor final)'}`,
  });

  const rc = await emitSaleReceipt(saleId, opts.userId);
  return { number: r.number, ...rc };
}

/**
 * Recibo do total da venda (já paga ao balcão), associado à fatura. Só com os
 * recibos automáticos ligados. Nunca lança: devolve o erro para a receção.
 */
export async function emitSaleReceipt(
  saleId: string,
  userId: string,
): Promise<{ receipt: string | null; receiptError: string | null }> {
  if (!moloniEmitsReceipts()) return { receipt: null, receiptError: null };
  try {
    await dbConnect();
    const sale = await ProductSale.findById(saleId).lean();
    if (!sale || sale.voidedAt) return { receipt: null, receiptError: null };
    const inv = sale.moloniInvoice;
    if (!inv?.documentId) return { receipt: null, receiptError: null };
    if (sale.moloniReceipt?.documentId)
      return { receipt: sale.moloniReceipt.number ?? null, receiptError: null };
    const id = sale._id as mongoose.Types.ObjectId;
    await gateOrThrow(id, 'moloniReceipt', sale.moloniReceipt as Slot);

    const c = await claim(id, 'moloniReceipt', userId, { 'moloniInvoice.documentId': inv.documentId });
    if (!c) throw new Error(BUSY);
    const customerId = inv.customerId ?? null;
    let clinicSlug: string;
    try {
      clinicSlug = await clinicSlugOf(sale.clinicId);
      if (!customerId) throw new Error('Cliente Moloni da fatura desconhecido — "Verificar no Moloni".');
    } catch (e) {
      await markFailure(id, 'moloniReceipt', c.opId, e, false);
      throw e;
    }
    let sent = false;
    let r: Awaited<ReturnType<typeof insertReceipt>>;
    try {
      r = await insertReceipt({
        clinicSlug,
        customerId,
        date: lisbonDate(new Date()),
        invoiceDocumentId: inv.documentId,
        method: sale.paymentMethod,
        valueCents: sale.totalCents,
        notes: 'Venda ao balcão',
        beforeCreate: fence(id, 'moloniReceipt', c.opId, c.claimedAt, () => (sent = true)),
      });
    } catch (e) {
      const uncertain = await markFailure(id, 'moloniReceipt', c.opId, e, sent);
      throw new Error(uncertain ? `${SALE_RECONCILE_MESSAGE} (${short(e)})` : short(e));
    }
    const ok = await persistCreated(id, 'moloniReceipt', c.opId, r);
    if (!ok) throw new Error(SALE_RECONCILE_MESSAGE);
    await logAudit({
      userId,
      action: 'invoice-issue',
      entityType: 'ProductSale',
      entityId: saleId,
      clinicId: String(sale.clinicId),
      summary: `Recibo da venda ao balcão emitido no Moloni: ${r.number ?? `id ${r.documentId}`} — ${formatEuro(sale.totalCents)}`,
    });
    return { receipt: r.number, receiptError: null };
  } catch (e) {
    return { receipt: null, receiptError: short(e) };
  }
}

/**
 * Só a gestão: resultado incerto (fatura ou recibo). Procura o documento no
 * Moloni — a fatura pela referência interna CDC-VENDA-<id>, o recibo pelo
 * cliente, série, data, valor e fatura associada:
 *   · encontrado um → associa-o à venda;
 *   · nenhum e já passou a quarentena (ou o pedido nunca saiu) → liberta
 *     ('failed'), e pode emitir-se de novo;
 *   · mais de um → não mexe: há duplicados a anular no Moloni.
 */
export async function reconcileSale(
  saleId: string,
  userId: string,
): Promise<{ message: string }> {
  await dbConnect();
  const sale = await ProductSale.findById(saleId).lean();
  if (!sale) throw new Error('Venda não encontrada.');
  const id = sale._id as mongoose.Types.ObjectId;
  const pending = (s: Slot) => !!s && !s.documentId && (s.state === 'reconciliation_required' || !!s.createdDocumentId || (s.state === 'processing' && saleSlotGate(s) === 'expired'));

  const inv = sale.moloniInvoice as Slot;
  if (pending(inv)) {
    let docId = inv?.createdDocumentId ?? null;
    let number: string | null = null;
    if (!docId) {
      const hits = await findInvoicesByOurReference(saleOurReference(saleId));
      if (hits.length > 1)
        throw new Error(`Há ${hits.length} faturas no Moloni com a referência ${saleOurReference(saleId)} (${hits.map(h => h.number).join(', ')}). Anule as que sobram no Moloni (nota de crédito) e volte a verificar.`);
      if (hits[0]) {
        docId = hits[0].documentId;
        number = hits[0].number;
      }
    } else {
      number = (await documentLabel(docId).catch(() => null))?.number ?? null;
    }
    if (docId) {
      const label = number ?? `Moloni id ${docId}`;
      await ProductSale.updateOne(
        { _id: id, 'moloniInvoice.documentId': null },
        {
          $set: {
            'moloniInvoice.documentId': docId,
            'moloniInvoice.number': number,
            'moloniInvoice.state': null,
            'moloniInvoice.lastError': null,
            fiscalDocument: label,
          },
        },
      );
      await logAudit({
        userId,
        action: 'update',
        entityType: 'ProductSale',
        entityId: saleId,
        clinicId: String(sale.clinicId),
        summary: `Venda ao balcão: fatura confirmada no Moloni e associada (${label})`,
        changedFields: ['moloniInvoice'],
      });
      const rc = await emitSaleReceipt(saleId, userId);
      return {
        message: `Fatura encontrada no Moloni: ${label}. Ficou associada à venda.${rc.receipt ? ` Recibo emitido: ${rc.receipt}.` : rc.receiptError ? ` Recibo por emitir: ${rc.receiptError}` : ''}`,
      };
    }
    const rel = saleReleaseAllowed(inv);
    if (!rel.allowed)
      throw new Error(
        rel.until
          ? `A fatura não aparece no Moloni, mas o pedido saiu há pouco. Volte a verificar depois das ${rel.until.toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' })}.`
          : 'Não é possível confirmar automaticamente. Verifique no Moloni e contacte o suporte.',
      );
    await ProductSale.updateOne(
      { _id: id, 'moloniInvoice.documentId': null, 'moloniInvoice.createdDocumentId': null },
      { $set: { 'moloniInvoice.state': 'failed', 'moloniInvoice.lastError': 'Verificado: a fatura não existe no Moloni. Pode emitir de novo.' } },
    );
    await logAudit({
      userId,
      action: 'update',
      entityType: 'ProductSale',
      entityId: saleId,
      clinicId: String(sale.clinicId),
      summary: 'Venda ao balcão: verificado que a fatura não existe no Moloni — emissão libertada',
      changedFields: ['moloniInvoice'],
    });
    return { message: 'A fatura não existe no Moloni. Já pode emitir de novo.' };
  }

  const rc = sale.moloniReceipt as Slot;
  const invDoc = sale.moloniInvoice?.documentId ?? null;
  if (pending(rc) && invDoc) {
    let docId = rc?.createdDocumentId ?? null;
    let number: string | null = null;
    if (!docId) {
      const customerId = sale.moloniInvoice?.customerId ?? null;
      if (!customerId) throw new Error('Cliente Moloni da fatura desconhecido. Confirme o recibo no Moloni.');
      const startedAt = rc?.startedAt ?? rc?.sentAt ?? new Date();
      const hits = await findReceiptCandidates({
        clinicSlug: await clinicSlugOf(sale.clinicId),
        customerId,
        date: lisbonDate(new Date(startedAt)),
        invoiceDocumentId: invDoc,
        valueCents: sale.totalCents,
      });
      if (hits.length > 1)
        throw new Error(`Há ${hits.length} recibos no Moloni para esta fatura (${hits.map(h => h.number).join(', ')}). Anule o que sobra no Moloni e volte a verificar.`);
      if (hits[0]) {
        docId = hits[0].documentId;
        number = hits[0].number;
      }
    } else {
      number = (await documentLabel(docId).catch(() => null))?.number ?? null;
    }
    if (docId) {
      await ProductSale.updateOne(
        { _id: id, 'moloniReceipt.documentId': null },
        { $set: { 'moloniReceipt.documentId': docId, 'moloniReceipt.number': number, 'moloniReceipt.state': null, 'moloniReceipt.lastError': null } },
      );
      await logAudit({
        userId,
        action: 'update',
        entityType: 'ProductSale',
        entityId: saleId,
        clinicId: String(sale.clinicId),
        summary: `Venda ao balcão: recibo confirmado no Moloni e associado (${number ?? `id ${docId}`})`,
        changedFields: ['moloniReceipt'],
      });
      return { message: `Recibo encontrado no Moloni: ${number ?? `id ${docId}`}. Ficou associado à venda.` };
    }
    const rel = saleReleaseAllowed(rc);
    if (!rel.allowed)
      throw new Error(
        rel.until
          ? `O recibo não aparece no Moloni, mas o pedido saiu há pouco. Volte a verificar depois das ${rel.until.toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' })}.`
          : 'Não é possível confirmar automaticamente. Verifique no Moloni.',
      );
    await ProductSale.updateOne(
      { _id: id, 'moloniReceipt.documentId': null, 'moloniReceipt.createdDocumentId': null },
      { $set: { 'moloniReceipt.state': 'failed', 'moloniReceipt.lastError': 'Verificado: o recibo não existe no Moloni.' } },
    );
    const again = await emitSaleReceipt(saleId, userId);
    return {
      message: again.receipt
        ? `O recibo não existia no Moloni. Foi emitido agora: ${again.receipt}.`
        : `O recibo não existe no Moloni.${again.receiptError ? ` Nova tentativa falhou: ${again.receiptError}` : ''}`,
    };
  }
  return { message: 'Nada por confirmar nesta venda.' };
}
