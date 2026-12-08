// 📄 src/lib/doctor-month-totals.ts
// =============================================================================
// CDC Clínicas — Totais por médico × clínica num período
// -----------------------------------------------------------------------------
// Um só cálculo para os Relatórios (tabela por clínica) e para a "Faturação do
// médico" (pedidos de 04/12: 01, 19b, 19d). Antes vivia dentro da página dos
// Relatórios; foi trazido para aqui sem mudar as regras:
//   · Produção = atos executados no período válidos no fecho
//     (lib/commission-accounting.ts) + estornos com efeito no período.
//   · Comissão = regra antiga (atos até 02/12, no mês da execução) + comissão
//     dos pagamentos do período (atos de 03/12 em diante, ao receber).
//   · Recebido = pagamentos do período divididos pelas linhas de cada fatura
//     + faturas do Dentoral de 01/12 (lib/transition-day.ts).
//   · Por receber = comissão de atos já feitos que ainda falta pagar (hoje).
//   · Contas de teste (Doctor.excludeFromReports) ficam de fora.
// Chave das linhas: "médico|clínica".
// =============================================================================

import mongoose from 'mongoose';
import Procedure from '@/models/Procedure';
import Invoice from '@/models/Invoice';
import Doctor from '@/models/Doctor';
import CommissionAdjustment from '@/models/CommissionAdjustment';
import LegacyInvoice from '@/models/LegacyInvoice';
import {
  producedProceduresMatch,
  adjustmentsMatch,
  OLD_RULE_COMMISSION_SUM,
} from '@/lib/commission-accounting';
import {
  loadPaidCommissionMovements,
  loadPendingCommission,
} from '@/lib/commission-on-payment-data';
import {
  paymentsInRange,
  receivedByDoctor,
  type ReceivedInvoice,
} from '@/lib/received-by-doctor';
import { lisbonToUtc } from '@/lib/availability';
import {
  LAST_DENTORAL_DAY,
  transitionDueByDoctorClinic,
  transitionReceivedByDoctorClinic,
} from '@/lib/transition-day';

export interface DoctorClinicRow {
  key: string;
  _id: mongoose.Types.ObjectId; // médico
  clinicId: string;
  n: number;
  producedCents: number;
  costCents: number;
  /** regra antiga + pagamentos do período (sem estornos) */
  commissionCents: number;
  adjN: number;
  adjCommissionCents: number;
  adjPriceCents: number;
  pendingCents: number;
  receivedCents: number;
  /** o que os pacientes ainda devem destes atos (hoje): atos do CDC e
   *  faturas do Dentoral de 01/12 */
  patientDueCents: number;
}

export const dcKey = (doctorId: unknown, clinicId: unknown) =>
  `${String(doctorId)}|${String(clinicId)}`;

/** A pagar ao médico (comissão + estornos) e parte da clínica */
export function rowPayable(r: Pick<DoctorClinicRow, 'commissionCents' | 'adjCommissionCents'>): number {
  return r.commissionCents + r.adjCommissionCents;
}
export function rowClinicShare(r: Pick<DoctorClinicRow, 'receivedCents' | 'commissionCents' | 'adjCommissionCents'>): number {
  return r.receivedCents - rowPayable(r);
}

export async function loadDoctorClinicTotals(params: {
  start: Date;
  end: Date;
  doctorId?: string | null;
  clinicId?: string | null;
}): Promise<{
  rows: DoctorClinicRow[];
  /** cobranças e valor cobrado por clínica (sem contas de teste) */
  invClinicCalc: Map<string, { n: number; cents: number }>;
  isTestDoctor: Set<string>;
}> {
  const { start, end } = params;
  const testDoctorIds = (await Doctor.find({ excludeFromReports: true }).distinct(
    '_id',
  )) as mongoose.Types.ObjectId[];
  const isTestDoctor = new Set(testDoctorIds.map(String));
  const notTest = testDoctorIds.length ? { doctorId: { $nin: testDoctorIds } } : {};
  const scope: Record<string, unknown> = { ...notTest };
  if (params.doctorId) scope.doctorId = new mongoose.Types.ObjectId(params.doctorId);
  if (params.clinicId) scope.clinicId = new mongoose.Types.ObjectId(params.clinicId);
  const wanted = (key: string) => {
    const [d, c] = key.split('|');
    if (isTestDoctor.has(d)) return false;
    if (params.doctorId && d !== params.doctorId) return false;
    if (params.clinicId && c !== params.clinicId) return false;
    return /^[0-9a-f]{24}$/i.test(d);
  };

  const [prodRaw, adjRaw, invRaw, paidMovements, pendingRows] = await Promise.all([
    Procedure.aggregate<{
      _id: { d: mongoose.Types.ObjectId; c: mongoose.Types.ObjectId };
      n: number;
      producedCents: number;
      costCents: number;
      commissionCents: number;
    }>([
      { $match: producedProceduresMatch(start, end, scope) },
      {
        $group: {
          _id: { d: '$doctorId', c: '$clinicId' },
          n: { $sum: 1 },
          producedCents: { $sum: '$priceCents' },
          costCents: { $sum: { $ifNull: ['$costCents', 0] } },
          // Só a regra antiga; os atos de 03/12 em diante contam ao receber
          commissionCents: OLD_RULE_COMMISSION_SUM,
        },
      },
    ]),
    CommissionAdjustment.aggregate<{
      _id: { d: mongoose.Types.ObjectId; c: mongoose.Types.ObjectId };
      n: number;
      priceCents: number;
      commissionCents: number;
    }>([
      { $match: adjustmentsMatch(start, end, scope) },
      {
        $group: {
          _id: { d: '$doctorId', c: '$clinicId' },
          n: { $sum: 1 },
          priceCents: { $sum: '$priceCents' },
          commissionCents: { $sum: '$commissionCents' },
        },
      },
    ]),
    Invoice.find({
      status: { $ne: 'voided' },
      ...(params.clinicId ? { clinicId: new mongoose.Types.ObjectId(params.clinicId) } : {}),
      $or: [
        { 'payments.paidAt': { $gte: start, $lt: end } },
        { payments: { $exists: false }, paidAt: { $gte: start, $lt: end } },
      ],
    })
      .select('clinicId totalCents status lines payments paidCents paidAt')
      .lean(),
    loadPaidCommissionMovements({ from: start, to: end }),
    loadPendingCommission({}),
  ]);

  // Recebido: cada pagamento do período dividido pelas linhas da fatura
  const monthInvoices = invRaw as unknown as (ReceivedInvoice & {
    clinicId: mongoose.Types.ObjectId;
  })[];
  const lineProcIds = [...new Set(monthInvoices.flatMap(i => i.lines.map(l => String(l.procedureId))))];
  const lineProcs = lineProcIds.length
    ? await Procedure.find({ _id: { $in: lineProcIds } }).select('doctorId').lean()
    : [];
  const doctorOfProc = new Map(lineProcs.map(p => [String(p._id), String(p.doctorId)]));
  const receivedByDoc = new Map<string, number>();
  for (const c of new Set(monthInvoices.map(i => String(i.clinicId)))) {
    const perDoc = receivedByDoctor(
      monthInvoices.filter(i => String(i.clinicId) === c),
      id => doctorOfProc.get(id) ?? null,
      start,
      end,
    );
    for (const [d, cents] of perDoc) if (d) receivedByDoc.set(dcKey(d, c), cents);
  }
  const legacyDue = new Map<string, number>();
  // Faturas do Dentoral de 01/12: pago no Dentoral no período que inclui
  // 01/12; pagamentos de dívidas feitos depois no CDC, quando entram.
  {
    const dayStart = lisbonToUtc(LAST_DENTORAL_DAY, 0);
    const dayEnd = lisbonToUtc(LAST_DENTORAL_DAY, 24 * 60);
    const includesDay = start <= dayStart && dayStart < end;
    // (todos os do dia: a dívida que ainda falta é "hoje", como o por receber)
    const legacyAll = await LegacyInvoice.find({
      issuedAt: { $gte: dayStart, $lt: dayEnd },
      voided: false,
      ...(params.clinicId ? { clinicId: new mongoose.Types.ObjectId(params.clinicId) } : {}),
    })
      .select('clinicId kind totalCents paidCents voided lines.doctorId lines.patientCents lines.voided cdcPayments cdcResolved legacyId')
      .lean();
    type Docs = Parameters<typeof transitionReceivedByDoctorClinic>[0];
    for (const [k, cents] of transitionDueByDoctorClinic(legacyAll as unknown as Docs)) {
      legacyDue.set(k, cents);
    }
    const legacy = includesDay
      ? legacyAll
      : legacyAll.filter(l =>
          ((l.cdcPayments as { paidAt?: Date | null }[] | null | undefined) ?? []).some(
            p => p.paidAt && p.paidAt >= start && p.paidAt < end,
          ),
        );
    const extra = transitionReceivedByDoctorClinic(
      legacy as unknown as Docs,
      start,
      end,
      includesDay,
    );
    for (const [k, cents] of extra) receivedByDoc.set(k, (receivedByDoc.get(k) ?? 0) + cents);
  }

  // Cobrado por clínica (sem contas de teste)
  const invClinicCalc = new Map<string, { n: number; cents: number }>();
  for (const inv of monthInvoices) {
    const perDoc = receivedByDoctor([inv], id => doctorOfProc.get(id) ?? null, start, end);
    let cents = 0;
    for (const [d, c] of perDoc) if (!isTestDoctor.has(d)) cents += c;
    if (cents === 0 && paymentsInRange(inv, start, end).length === 0) continue;
    const k = String(inv.clinicId);
    const e = invClinicCalc.get(k) ?? { n: 0, cents: 0 };
    e.n += 1;
    e.cents += cents;
    invClinicCalc.set(k, e);
  }

  // Comissão ao receber: pagamentos do período e por receber hoje
  const paidByKey = new Map<string, number>();
  for (const x of paidMovements) {
    const k = dcKey(x.proc.doctorId, x.proc.clinicId);
    paidByKey.set(k, (paidByKey.get(k) ?? 0) + x.commissionCents);
  }
  const pendingByKey = new Map<string, number>();
  const dueByKey = new Map<string, number>();
  for (const p of pendingRows) {
    const k = dcKey(p.proc.doctorId, p.proc.clinicId);
    pendingByKey.set(k, (pendingByKey.get(k) ?? 0) + p.pendingCents);
    dueByKey.set(k, (dueByKey.get(k) ?? 0) + p.dueCents);
  }
  for (const [k, cents] of legacyDue) dueByKey.set(k, (dueByKey.get(k) ?? 0) + cents);

  // Junta tudo; quem só tem estornos, pagamentos, recebido ou por receber
  // também aparece
  const empty = (key: string): DoctorClinicRow => {
    const [d, c] = key.split('|');
    return {
      key,
      _id: new mongoose.Types.ObjectId(d),
      clinicId: c,
      n: 0,
      producedCents: 0,
      costCents: 0,
      commissionCents: 0,
      adjN: 0,
      adjCommissionCents: 0,
      adjPriceCents: 0,
      pendingCents: 0,
      receivedCents: 0,
      patientDueCents: 0,
    };
  };
  const byKey = new Map<string, DoctorClinicRow>();
  for (const r of prodRaw) {
    const key = dcKey(r._id.d, r._id.c);
    byKey.set(key, { ...empty(key), n: r.n, producedCents: r.producedCents, costCents: r.costCents, commissionCents: r.commissionCents });
  }
  for (const a of adjRaw) {
    const key = dcKey(a._id.d, a._id.c);
    const row = byKey.get(key) ?? empty(key);
    row.adjN = a.n;
    row.adjCommissionCents = a.commissionCents;
    row.adjPriceCents = a.priceCents;
    byKey.set(key, row);
  }
  for (const key of new Set([...paidByKey.keys(), ...pendingByKey.keys(), ...receivedByDoc.keys(), ...dueByKey.keys()])) {
    if (!wanted(key)) continue;
    if (!byKey.has(key)) byKey.set(key, empty(key));
  }
  const rows = [...byKey.values()].filter(r => wanted(r.key));
  for (const r of rows) {
    r.commissionCents += paidByKey.get(r.key) ?? 0;
    r.pendingCents = pendingByKey.get(r.key) ?? 0;
    r.receivedCents = receivedByDoc.get(r.key) ?? 0;
    r.patientDueCents = dueByKey.get(r.key) ?? 0;
  }
  rows.sort((a, b) => b.producedCents - a.producedCents);
  return { rows, invClinicCalc, isTestDoctor };
}
