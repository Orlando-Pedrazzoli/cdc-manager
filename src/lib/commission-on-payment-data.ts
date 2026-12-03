// 📄 src/lib/commission-on-payment-data.ts
// =============================================================================
// CDC Clínicas — Comissão sobre o valor recebido: leitura da base
// -----------------------------------------------------------------------------
// Regras em lib/commission-on-payment.ts. Aqui só se vai buscar as faturas e
// os atos e se devolvem movimentos prontos para relatórios, extrato e painel.
// Só leitura.
// =============================================================================

import mongoose from 'mongoose';
import Invoice from '@/models/Invoice';
import Procedure from '@/models/Procedure';
import {
  COMMISSION_ON_PAYMENT_FROM,
  commissionEventsForInvoice,
  commissionLineStates,
  type CommissionLineState,
  pendingForProcedure,
  type CommissionEvent,
  type CommissionInvoice,
  type CommissionProc,
} from '@/lib/commission-on-payment';

/** Campos do ato que as listagens precisam */
export interface PaidProcSnapshot extends CommissionProc {
  _id: mongoose.Types.ObjectId;
  doctorId: mongoose.Types.ObjectId;
  clinicId: mongoose.Types.ObjectId;
  patientId: mongoose.Types.ObjectId;
  nameSnapshot: string;
  categorySnapshot?: string | null;
  toothNumbers?: number[] | null;
  listPriceCents?: number | null;
  discountCents?: number | null;
  priceCents: number;
  costCents?: number | null;
  commissionBaseCents?: number | null;
  commissionMode?: string | null;
  commissionRate: number;
  commissionFixedCents?: number | null;
  commissionSource?: string | null;
  status: string;
  executedAt?: Date | null;
  createdAt?: Date | null;
}

export interface PaidCommissionMovement extends CommissionEvent {
  proc: PaidProcSnapshot;
  /** Valor da linha na fatura (com desconto) */
  lineCents: number;
  /** Número do documento, se já emitido */
  invoiceNumber: string | null;
}

const PROC_FIELDS =
  'doctorId clinicId patientId nameSnapshot categorySnapshot toothNumbers listPriceCents discountCents priceCents costCents commissionBaseCents commissionMode commissionRate commissionFixedCents commissionSource commissionCents status executedAt createdAt';

const INVOICE_FIELDS =
  'totalCents lines payments paidCents paidAt createdAt status voidedAt creditNotes moloniDocumentNumber';

type Filter = { doctorId?: string | null; clinicId?: string | null };

function procFilter(f: Filter): Record<string, unknown> {
  const q: Record<string, unknown> = {
    $or: [
      { executedAt: { $gte: COMMISSION_ON_PAYMENT_FROM } },
      { executedAt: null, createdAt: { $gte: COMMISSION_ON_PAYMENT_FROM } },
    ],
  };
  if (f.doctorId && mongoose.isValidObjectId(f.doctorId)) {
    q.doctorId = new mongoose.Types.ObjectId(f.doctorId);
  }
  if (f.clinicId && mongoose.isValidObjectId(f.clinicId)) {
    q.clinicId = new mongoose.Types.ObjectId(f.clinicId);
  }
  return q;
}

async function movementsFor(
  invoices: (CommissionInvoice & { moloniDocumentNumber?: string | null })[],
  f: Filter,
): Promise<PaidCommissionMovement[]> {
  const procIds = new Set<string>();
  for (const inv of invoices) for (const l of inv.lines) procIds.add(String(l.procedureId));
  if (procIds.size === 0) return [];
  const procs = (await Procedure.find({
    _id: { $in: [...procIds].map(id => new mongoose.Types.ObjectId(id)) },
    ...procFilter(f),
  })
    .select(PROC_FIELDS)
    .lean()) as unknown as PaidProcSnapshot[];
  const procById = new Map(procs.map(p => [String(p._id), p]));
  const out: PaidCommissionMovement[] = [];
  for (const inv of invoices) {
    for (const e of commissionEventsForInvoice(inv, procById)) {
      const proc = procById.get(e.procedureId);
      if (!proc) continue;
      out.push({
        ...e,
        proc,
        lineCents: inv.lines[e.lineIndex]?.priceCents ?? 0,
        invoiceNumber: inv.moloniDocumentNumber ?? null,
      });
    }
  }
  return out;
}

/**
 * Movimentos de comissão (regra nova) com data em [from, to): pagamentos,
 * notas de crédito e anulações. Filtros opcionais por médico e clínica do ato.
 */
export async function loadPaidCommissionMovements(params: {
  from: Date;
  to: Date;
  doctorId?: string | null;
  clinicId?: string | null;
}): Promise<PaidCommissionMovement[]> {
  const { from, to } = params;
  if (to.getTime() <= COMMISSION_ON_PAYMENT_FROM.getTime()) return [];
  const range = { $gte: from, $lt: to };
  const q: Record<string, unknown> = {
    createdAt: { $gte: COMMISSION_ON_PAYMENT_FROM },
    $or: [
      { 'payments.paidAt': range },
      { 'creditNotes.createdAt': range },
      { voidedAt: range },
    ],
  };
  if (params.doctorId || params.clinicId) {
    const ids = await Procedure.find(procFilter(params)).distinct('_id');
    if (ids.length === 0) return [];
    q['lines.procedureId'] = { $in: ids };
  }
  const invoices = (await Invoice.find(q)
    .select(INVOICE_FIELDS)
    .lean()) as unknown as (CommissionInvoice & { moloniDocumentNumber?: string | null })[];
  const all = await movementsFor(invoices, params);
  return all
    .filter(m => m.at.getTime() >= from.getTime() && m.at.getTime() < to.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

export interface PendingCommissionRow {
  proc: PaidProcSnapshot;
  commissionCents: number;
  earnedCents: number;
  pendingCents: number;
  receivedCents: number;
  dueCents: number;
  /** O ato já está numa fatura válida? (senão, ainda não foi cobrado) */
  invoiced: boolean;
}

/**
 * Comissão por receber, hoje: atos da regra nova, não anulados, cuja
 * comissão ainda não foi toda ganha. Ordenados do mais antigo para o novo.
 */
export async function loadPendingCommission(params: {
  doctorId?: string | null;
  clinicId?: string | null;
  now?: Date;
}): Promise<PendingCommissionRow[]> {
  const now = params.now ?? new Date();
  // Só podem ter comissão por receber: atos ainda por cobrar ('completed') e
  // atos de faturas com pagamento por regularizar ('pending'). Uma fatura
  // paga por inteiro já deu a comissão toda; assim a consulta não cresce com
  // o histórico.
  const openInvoiceProcIds = await Invoice.find({
    status: 'pending',
    createdAt: { $gte: COMMISSION_ON_PAYMENT_FROM },
  }).distinct('lines.procedureId');
  const procs = (await Procedure.find({
    ...procFilter(params),
    commissionCents: { $gt: 0 },
    $and: [
      {
        $or: [
          { status: 'completed' },
          { status: 'invoiced', _id: { $in: openInvoiceProcIds } },
        ],
      },
    ],
  })
    .select(`${PROC_FIELDS} invoiceId`)
    .sort({ executedAt: 1 })
    .lean()) as unknown as (PaidProcSnapshot & { invoiceId?: unknown })[];
  if (procs.length === 0) return [];
  const invoices = (await Invoice.find({
    'lines.procedureId': { $in: procs.map(p => p._id) },
  })
    .select(INVOICE_FIELDS)
    .lean()) as unknown as CommissionInvoice[];
  const procById = new Map(procs.map(p => [String(p._id), p]));
  const eventsByProc = new Map<string, CommissionEvent[]>();
  // Linha em vigor de cada ato (fatura não anulada, linha não creditada)
  const currentLine = new Map<string, CommissionLineState>();
  for (const inv of invoices) {
    for (const e of commissionEventsForInvoice(inv, procById)) {
      if (e.at.getTime() > now.getTime()) continue;
      const arr = eventsByProc.get(e.procedureId) ?? [];
      arr.push(e);
      eventsByProc.set(e.procedureId, arr);
    }
    for (const st of commissionLineStates(inv, procById, now)) {
      if (!st.off) currentLine.set(st.procedureId, st);
    }
  }
  const rows: PendingCommissionRow[] = [];
  for (const p of procs) {
    const st = pendingForProcedure(
      p,
      eventsByProc.get(String(p._id)) ?? [],
      currentLine.get(String(p._id)) ?? null,
    );
    if (st.pendingCents <= 0) continue;
    rows.push({ proc: p, ...st, invoiced: p.status === 'invoiced' || !!p.invoiceId });
  }
  return rows;
}

/** Soma da comissão dos movimentos, por médico */
export function sumByDoctor(movements: PaidCommissionMovement[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of movements) {
    const k = String(x.proc.doctorId);
    m.set(k, (m.get(k) ?? 0) + x.commissionCents);
  }
  return m;
}

// --- Linhas para a listagem detalhada e o extrato ----------------------------

const shortDate = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Lisbon',
});

const eurPlain = (c: number) =>
  `${(c / 100).toFixed(2).replace('.', ',')} €`;

export interface MovementRow {
  key: string;
  date: Date;
  patientId: string;
  doctorId: string;
  description: string;
  category: string;
  listPriceCents: number;
  discountCents: number;
  /** Valor recebido (ou estornado) da linha neste movimento */
  priceCents: number;
  costCents: number;
  baseCents: number;
  rule: string;
  commissionCents: number;
  isAdjustment: boolean;
  note: string;
}

/**
 * Um movimento → uma linha de listagem. PVP, desconto, custo e base vêm na
 * proporção do que foi recebido, para os totais da listagem somarem o ato
 * inteiro quando a fatura fica paga.
 */
export function movementRow(m: PaidCommissionMovement): MovementRow {
  const p = m.proc;
  const f = (v: number) =>
    m.lineCents > 0 ? Math.round((v * m.receivedCents) / m.lineCents) : 0;
  const listPrice = p.listPriceCents ?? p.priceCents;
  const rule =
    p.commissionMode === 'fixed'
      ? `Fixo ${eurPlain(p.commissionFixedCents ?? 0)} · ao receber`
      : `${Math.round(p.commissionRate * 10000) / 100}% · ao receber`;
  const doc = m.invoiceNumber ? ` (${m.invoiceNumber})` : '';
  const executed = p.executedAt ?? p.createdAt;
  const ofAct = executed ? `ato de ${shortDate.format(executed)}` : 'ato';
  const name =
    p.nameSnapshot +
    (p.toothNumbers?.length ? ` (dentes ${p.toothNumbers.join(', ')})` : '');
  let description = name;
  let note: string;
  if (m.kind === 'payment') {
    note = `Pagamento de ${shortDate.format(m.at)}${doc} — ${ofAct}, valor ${eurPlain(m.lineCents)}`;
  } else if (m.kind === 'credit') {
    note = `Nota de crédito de ${shortDate.format(m.at)}${doc} baixou o valor em dívida — ${ofAct}`;
  } else {
    description = `ESTORNO — ${name}`;
    note = `Nota de crédito ou anulação de ${shortDate.format(m.at)}${doc} — ${ofAct}`;
  }
  return {
    key: `m-${m.invoiceId}-${m.lineIndex}-${m.at.getTime()}`,
    date: m.at,
    patientId: String(p.patientId),
    doctorId: String(p.doctorId),
    description,
    category: p.categorySnapshot ?? '—',
    listPriceCents: f(listPrice),
    discountCents: f(p.discountCents ?? 0),
    priceCents: m.receivedCents,
    costCents: f(p.costCents ?? 0),
    baseCents: f(p.commissionBaseCents ?? p.priceCents),
    rule,
    commissionCents: m.commissionCents,
    isAdjustment: m.commissionCents < 0,
    note,
  };
}
