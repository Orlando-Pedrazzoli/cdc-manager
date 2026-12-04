// 📄 src/lib/cash-close-data.ts
// =============================================================================
// CDC Clínicas — Fecho de caixa por turno: leitura da base (auditoria 3,
// 03/12/2026, primeiro dia/14). Regras em lib/cash-close.ts; usado pela
// página /admin/caixa e pelo PDF /admin/caixa/pdf.
// =============================================================================

import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import Invoice from '@/models/Invoice';
import LegacyInvoice, { legacyPaidBetween } from '@/models/LegacyInvoice';
import Procedure from '@/models/Procedure';
import Patient from '@/models/Patient';
import Doctor from '@/models/Doctor';
import User from '@/models/User';
import { lisbonToUtc, utcToLisbonParts } from '@/lib/availability';
import CashShiftClose from '@/models/CashShiftClose';
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from '@/lib/domain';
import {
  cashCloseTotals,
  clinicHasTwoShifts,
  parseShift,
  shiftWindow,
  type CashShift,
} from '@/lib/cash-close';

export interface CashCloseRow {
  time: string; // 'HH:mm'
  patient: string;
  document: string;
  doctors: string; // "Dra. X" ou "Dra. X + Dr. Y"
  method: string; // rótulo
  amountCents: number;
  receivedBy: string;
}

export interface CashCloseData {
  rows: CashCloseRow[];
  count: number;
  totalCents: number;
  byMethod: { label: string; cents: number }[];
  byDoctor: { name: string; cents: number }[];
}

/** Pagamentos da clínica em [from, to) — a janela vem do turno (lib/cash-close) */
export async function loadCashClose(params: {
  clinicId: string;
  from: Date;
  to: Date;
}): Promise<CashCloseData> {
  await dbConnect();
  const { from, to } = params;
  const clinicId = new mongoose.Types.ObjectId(params.clinicId);

  const [invoices, legacy] = await Promise.all([
    Invoice.find({
      clinicId,
      status: { $ne: 'voided' },
      $or: [
        { 'payments.paidAt': { $gte: from, $lt: to } },
        { payments: null, paidAt: { $gte: from, $lt: to } },
      ],
    })
      .select('patientId lines totalCents paidAt paymentMethod payments moloniDocumentNumber')
      .lean(),
    LegacyInvoice.find({
      clinicId,
      // Desempenho 3 (04/12): índice parcial dos pagamentos do Dentoral
      ...legacyPaidBetween(from, to),
    })
      .select('patientId displayNumber cdcPayments lines')
      .lean(),
  ]);

  // Médicos dos atos de cada fatura (peso = valor das linhas de cada um)
  const procIds = invoices.flatMap(i => (i.lines ?? []).map(l => l.procedureId));
  const procs = procIds.length
    ? await Procedure.find({ _id: { $in: procIds } }).select('doctorId').lean()
    : [];
  const procDoctor = new Map(procs.map(p => [String(p._id), p.doctorId ? String(p.doctorId) : '']));

  type Raw = {
    paidAt: Date;
    patientId: string;
    document: string;
    method: string;
    amountCents: number;
    userId: string | null;
    weights: { doctorId: string; weight: number }[];
  };
  const raws: Raw[] = [];
  for (const inv of invoices) {
    const weights = (inv.lines ?? []).map(l => ({
      doctorId: procDoctor.get(String(l.procedureId)) ?? '',
      // Auditoria 5 (03/12): linha a 0 € não leva parte do pagamento; se
      // todas forem 0 €, o valor fica em "Sem médico" (splitByWeight)
      weight: Math.max(0, Number(l.priceCents ?? 0)),
    }));
    const doc = inv.moloniDocumentNumber ?? 'Fatura (sem n.º Moloni)';
    if (inv.payments == null) {
      if (inv.paidAt && inv.paymentMethod)
        raws.push({
          paidAt: inv.paidAt as Date,
          patientId: String(inv.patientId),
          document: doc,
          method: inv.paymentMethod,
          amountCents: inv.totalCents,
          userId: null,
          weights,
        });
      continue;
    }
    for (const p of inv.payments) {
      if (!p.paidAt || p.amountCents <= 0) continue;
      raws.push({
        paidAt: p.paidAt as Date,
        patientId: String(inv.patientId),
        document: doc,
        method: p.method,
        amountCents: p.amountCents,
        userId: p.receivedByUserId ? String(p.receivedByUserId) : null,
        weights,
      });
    }
  }
  for (const l of legacy) {
    const weights = (l.lines ?? []).map(x => ({
      doctorId: x.doctorId ? String(x.doctorId) : '',
      weight: Math.max(0, Number(x.patientCents ?? 0)),
    }));
    for (const p of l.cdcPayments ?? []) {
      if (!p.paidAt || p.amountCents <= 0) continue;
      raws.push({
        paidAt: p.paidAt as Date,
        patientId: String(l.patientId),
        document: `Dentoral ${l.displayNumber}`,
        method: p.method,
        amountCents: p.amountCents,
        userId: p.userId ? String(p.userId) : null,
        weights,
      });
    }
  }
  const inWindow = raws
    .filter(r => r.paidAt >= from && r.paidAt < to)
    .sort((x, y) => x.paidAt.getTime() - y.paidAt.getTime());

  const doctorIds = [...new Set(inWindow.flatMap(r => r.weights.map(w => w.doctorId)).filter(Boolean))];
  const [patients, doctors, users] = await Promise.all([
    Patient.find({ _id: { $in: [...new Set(inWindow.map(r => r.patientId))] } })
      .select('name processNumber')
      .lean(),
    doctorIds.length
      ? Doctor.find({ _id: { $in: doctorIds } }).select('name').lean()
      : [],
    User.find({ _id: { $in: [...new Set(inWindow.map(r => r.userId).filter(Boolean))] } })
      .select('name')
      .lean(),
  ]);
  const patientLabel = new Map(
    patients.map(p => [
      String(p._id),
      p.processNumber != null ? `${p.name} (n.º ${p.processNumber})` : p.name,
    ]),
  );
  const doctorName = new Map(doctors.map(d => [String(d._id), d.name]));
  const userName = new Map(users.map(u => [String(u._id), u.name as string]));
  const methodLabel = (m: string) => PAYMENT_METHOD_LABEL[m as PaymentMethod] ?? m;

  const rows: CashCloseRow[] = inWindow.map(r => {
    const names = [...new Set(r.weights.map(w => w.doctorId))]
      .map(id => (id ? (doctorName.get(id) ?? '—') : 'Sem médico'))
      .join(' + ');
    const t = utcToLisbonParts(r.paidAt).min;
    return {
      time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`,
      patient: patientLabel.get(r.patientId) ?? '—',
      document: r.document,
      doctors: names || '—',
      method: methodLabel(r.method),
      amountCents: r.amountCents,
      receivedBy: r.userId ? (userName.get(r.userId) ?? '—') : '—',
    };
  });

  const totals = cashCloseTotals(
    inWindow.map(r => ({
      method: r.method,
      amountCents: r.amountCents,
      doctorWeights: r.weights,
    })),
  );

  return {
    rows,
    count: totals.count,
    totalCents: totals.totalCents,
    byMethod: Object.entries(totals.byMethod)
      .map(([m, cents]) => ({ label: methodLabel(m), cents }))
      .sort((x, y) => y.cents - x.cents),
    byDoctor: Object.entries(totals.byDoctor)
      .map(([id, cents]) => ({
        name: id ? (doctorName.get(id) ?? '—') : 'Sem médico',
        cents,
      }))
      .sort((x, y) => y.cents - x.cents),
  };
}

/**
 * Turno pedido → janela de instantes, com o fecho da manhã registado nesse
 * dia (Colombo). Usado pela página e pelo PDF, para darem o mesmo resultado.
 */
export async function resolveCashShift(params: {
  clinicId: string;
  clinicSlug: string;
  date: string; // 'YYYY-MM-DD'
  shiftParam: unknown;
  now?: Date;
}): Promise<{
  twoShifts: boolean;
  shift: CashShift;
  window: { from: Date; to: Date } | null;
  closed: { at: Date; byName: string; time: string } | null;
  shiftText: string;
}> {
  await dbConnect();
  const twoShifts = clinicHasTwoShifts(params.clinicSlug);
  const shift = parseShift(params.shiftParam, twoShifts);
  const [y, m, d] = params.date.split('-').map(Number);
  const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const dayStart = lisbonToUtc(params.date, 0);
  const dayEnd = lisbonToUtc(nextDay, 0);
  const rec = twoShifts
    ? await CashShiftClose.findOne({
        clinicId: new mongoose.Types.ObjectId(params.clinicId),
        day: params.date,
      }).lean()
    : null;
  let closed: { at: Date; byName: string; time: string } | null = null;
  if (rec) {
    const u = await User.findById(rec.closedByUserId).select('name').lean();
    const t = utcToLisbonParts(rec.closedAt as Date).min;
    closed = {
      at: rec.closedAt as Date,
      byName: (u?.name as string | undefined) ?? '—',
      time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`,
    };
  }
  const window = shiftWindow({
    shift,
    dayStart,
    dayEnd,
    closedAt: closed?.at ?? null,
    now: params.now ?? new Date(),
  });
  const shiftText = !twoShifts
    ? 'Fecho do dia'
    : shift === 'dia'
      ? 'Dia todo'
      : shift === 'manha'
        ? closed
          ? `Manhã (fechada às ${closed.time} por ${closed.byName})`
          : 'Manhã (ainda por fechar — até agora)'
        : closed
          ? `Noite (desde as ${closed.time})`
          : 'Noite (a manhã ainda não foi fechada)';
  return { twoShifts, shift, window, closed, shiftText };
}
