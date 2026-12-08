// 📄 src/lib/doctor-ranking.ts
// =============================================================================
// CDC Clínicas — Ranking dos médicos (pedidos de 04/12, ponto 20; Victor B3)
// -----------------------------------------------------------------------------
// Ordem por faturado. Por médico, no período e na clínica do filtro:
//   · Faturado, atos, comissão, parte da clínica — lib/doctor-month-totals
//     (os mesmos números dos Relatórios e da Faturação do médico).
//   · Pacientes = pacientes diferentes nos atos produzidos.
//   · Orçamentos apresentados = planos apresentados ao paciente no período
//     (proposedAt), com o valor e quantos foram aceites (Victor B3:
//     "apresentados").
//   · Tempo médio = da chegada (checkedInAt) ao fim do atendimento — a
//     cobrança, ou, sem ela, o fim da consulta (sem "Tudo OK" desde 08/12).
//   · Turnos = dias em que trabalhou até agora (dias com consulta concluída).
// Só administração.
// =============================================================================

import mongoose from 'mongoose';
import Procedure from '@/models/Procedure';
import Appointment from '@/models/Appointment';
import TreatmentPlan from '@/models/TreatmentPlan';
import { producedProceduresMatch } from '@/lib/commission-accounting';
import { loadDoctorClinicTotals, rowPayable, rowClinicShare } from '@/lib/doctor-month-totals';

export interface RankingRow {
  doctorId: string;
  producedCents: number;
  acts: number;
  patients: number;
  plansPresented: number;
  plansPresentedCents: number;
  plansAccepted: number;
  avgMinutes: number | null;
  days: number;
  payableCents: number;
  clinicShareCents: number;
}

/** Média de minutos entre chegada e saída; ignora pares inválidos ou > 12 h */
export function averageVisitMinutes(visits: { checkedInAt?: Date | null; exitAt?: Date | null }[]): number | null {
  const mins = visits
    .filter(v => v.checkedInAt && v.exitAt)
    .map(v => (new Date(v.exitAt as Date).getTime() - new Date(v.checkedInAt as Date).getTime()) / 60000)
    .filter(m => m > 0 && m <= 12 * 60);
  if (mins.length === 0) return null;
  return Math.round(mins.reduce((s, m) => s + m, 0) / mins.length);
}

/** Dias diferentes (Lisboa) de uma lista de instantes */
export function distinctLisbonDays(dates: Date[]): number {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' });
  return new Set(dates.map(d => f.format(d))).size;
}

export function sortRanking(rows: RankingRow[]): RankingRow[] {
  return [...rows].sort((a, b) => b.producedCents - a.producedCents || b.acts - a.acts);
}

export async function loadDoctorRanking(params: { start: Date; end: Date; clinicId?: string | null }): Promise<RankingRow[]> {
  const { start, end } = params;
  const clinic = params.clinicId ? { clinicId: new mongoose.Types.ObjectId(params.clinicId) } : {};
  const { rows, isTestDoctor } = await loadDoctorClinicTotals({ start, end, clinicId: params.clinicId ?? null });

  const [patients, plans, visits] = await Promise.all([
    Procedure.aggregate<{ _id: mongoose.Types.ObjectId; patients: number }>([
      { $match: producedProceduresMatch(start, end, clinic) },
      { $group: { _id: { d: '$doctorId', p: '$patientId' } } },
      { $group: { _id: '$_id.d', patients: { $sum: 1 } } },
    ]),
    TreatmentPlan.aggregate<{ _id: mongoose.Types.ObjectId; n: number; cents: number; accepted: number }>([
      { $match: { ...clinic, proposedAt: { $gte: start, $lt: end } } },
      {
        $group: {
          _id: '$doctorId',
          n: { $sum: 1 },
          cents: { $sum: { $subtract: [{ $ifNull: ['$totalCents', 0] }, { $ifNull: ['$discountCents', 0] }] } },
          accepted: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$approvedAt', null] }, null] }, 1, 0] } },
        },
      },
    ]),
    Appointment.find({ ...clinic, status: 'completed', startAt: { $gte: start, $lt: end }, doctorId: { $ne: null } })
      .select('doctorId startAt checkedInAt closedAt completedAt')
      .lean(),
  ]);

  const byDoctor = new Map<string, RankingRow>();
  const get = (id: string): RankingRow => {
    let r = byDoctor.get(id);
    if (!r) {
      r = { doctorId: id, producedCents: 0, acts: 0, patients: 0, plansPresented: 0, plansPresentedCents: 0, plansAccepted: 0, avgMinutes: null, days: 0, payableCents: 0, clinicShareCents: 0 };
      byDoctor.set(id, r);
    }
    return r;
  };
  for (const t of rows) {
    const r = get(String(t._id));
    r.producedCents += t.producedCents;
    r.acts += t.n;
    r.payableCents += rowPayable(t);
    r.clinicShareCents += rowClinicShare(t);
  }
  for (const p of patients) if (p._id) get(String(p._id)).patients = p.patients;
  for (const p of plans) {
    if (!p._id) continue;
    const r = get(String(p._id));
    r.plansPresented = p.n;
    r.plansPresentedCents = p.cents;
    r.plansAccepted = p.accepted;
  }
  const visitsByDoctor = new Map<string, typeof visits>();
  for (const v of visits) {
    const k = String(v.doctorId);
    (visitsByDoctor.get(k) ?? visitsByDoctor.set(k, []).get(k)!).push(v);
  }
  for (const [k, list] of visitsByDoctor) {
    const r = get(k);
    r.avgMinutes = averageVisitMinutes(
      list.map(v => ({ checkedInAt: v.checkedInAt as Date | null, exitAt: (v.closedAt ?? v.completedAt) as Date | null })),
    );
    r.days = distinctLisbonDays(list.map(v => v.startAt as Date));
  }
  // Só quem trabalhou no período (sem atos nem consultas, só orçamentos de
  // migração — ex.: "Médico não identificado (Dentoral)" — fica de fora)
  return sortRanking(
    [...byDoctor.values()].filter(r => !isTestDoctor.has(r.doctorId) && (r.acts > 0 || r.days > 0 || r.producedCents !== 0)),
  );
}
