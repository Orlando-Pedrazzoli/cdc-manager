// 📄 src/lib/doctor-month-finance.ts
// =============================================================================
// CDC Clínicas — "O meu mês" da dashboard do médico, em cache curta
// (auditoria técnica 12/12/2026, P1 · Desempenho da dashboard do doutor)
// -----------------------------------------------------------------------------
// A dashboard do médico atualiza-se a cada 20 s (o paciente lançado pela
// receção tem de aparecer logo). Antes, CADA atualização refazia também a
// parte histórica e financeira — três agregações dos atos do mês, os
// estornos, os pagamentos do mês com comissão e a comissão por receber —
// que muda poucas vezes por dia. Agora:
//   · agenda do dia, próximo paciente, sala de espera, estados e alertas
//     clínicos → continuam a ser lidos em TODAS as atualizações;
//   · produção, comissões, gráfico e "por receber" → calculados aqui, no
//     máximo uma vez a cada FINANCE_TTL_S por médico e por dia, e a página
//     mostra a hora a que foram calculados (nunca passam por "atuais").
//
// Isolamento: a chave da cache leva o doctorId e o dia (Lisboa) — os dados
// de um médico nunca servem outro, e à meia-noite começa um mês/dia novo.
// O resultado é JSON simples (o unstable_cache serializa): números e textos.
// Ao concluir uma consulta, o próprio médico invalida a sua entrada
// (actions/procedures.ts → expireDoctorMonthFinance); cobranças, pagamentos,
// anulações, notas de crédito, dívidas antigas e atos anulados invalidam as
// de todos (expireAllDoctorsMonthFinance). O TTL é só a rede de segurança.
// =============================================================================

import mongoose from 'mongoose';
import { revalidateTag, unstable_cache } from 'next/cache';
import Procedure from '@/models/Procedure';
import CommissionAdjustment from '@/models/CommissionAdjustment';
import Patient from '@/models/Patient';
import {
  adjustmentsMatch,
  producedProceduresMatch,
  OLD_RULE_COMMISSION_SUM,
} from '@/lib/commission-accounting';
import {
  loadPaidCommissionMovements,
  loadPendingCommission,
} from '@/lib/commission-on-payment-data';
import { lisbonToUtc } from '@/lib/availability';

/** Tempo máximo (s) que os valores do mês ficam em cache */
export const FINANCE_TTL_S = 300;
/** Linhas da lista "por receber" mostradas na dashboard */
export const PENDING_SHOWN = 8;

export interface DoctorMonthFinance {
  computedAtMs: number;
  monthCents: number;
  /** Comissão da regra antiga (atos até 03/12) — a página soma o resto */
  monthOldRuleComm: number;
  monthN: number;
  prevCents: number;
  /** Produção por dia civil Lisboa ('YYYY-MM-DD') */
  dayRows: { day: string; cents: number; n: number }[];
  monthAdjComm: number;
  monthAdjN: number;
  monthPaidComm: number;
  pendingTotal: number;
  pendingCount: number;
  pendingRows: {
    id: string;
    patientName: string;
    name: string;
    invoiced: boolean;
    dueCents: number;
    pendingCents: number;
  }[];
}

/** Janelas do mês (mesma comparação honesta dia 1–N da admin) — pura */
export function monthWindows(today: string): {
  monthStart: Date;
  dayEnd: Date;
  prevStart: Date;
  prevEnd: Date;
  spark30StartStr: string;
  aggStart: Date;
} {
  const [y, m, d] = today.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  const monthStart = lisbonToUtc(`${y}-${pad(m)}-01`, 0);
  const dayEnd = lisbonToUtc(today, 24 * 60);
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const prevMonthDays = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
  const prevD = Math.min(d, prevMonthDays); // clamp fim de mês (31→28/29/30)
  const prevStart = lisbonToUtc(`${prevY}-${pad(prevM)}-01`, 0);
  const prevEnd = lisbonToUtc(`${prevY}-${pad(prevM)}-${pad(prevD)}`, 24 * 60);
  const spark30StartStr = new Date(Date.UTC(y, m - 1, d - 29))
    .toISOString()
    .slice(0, 10);
  const spark30Start = lisbonToUtc(spark30StartStr, 0);
  return {
    monthStart,
    dayEnd,
    prevStart,
    prevEnd,
    spark30StartStr,
    // Auditoria 3 (03/12): começa no que vier primeiro (mês ou 30 dias)
    aggStart: monthStart < spark30Start ? monthStart : spark30Start,
  };
}

export async function computeDoctorMonthFinance(
  doctorId: string,
  today: string,
): Promise<DoctorMonthFinance> {
  const w = monthWindows(today);
  const doctorOid = new mongoose.Types.ObjectId(doctorId);

  const [monthAgg, prevAgg, sparkAgg, monthAdjAgg, paidMovements, pendingRows] =
    await Promise.all([
      // Produção e comissão do PRÓPRIO médico: mês corrente até hoje.
      // Snapshots imutáveis — somar sem recalcular, como nos relatórios.
      Procedure.aggregate<{ _id: null; cents: number; comm: number; n: number }>([
        {
          $match: {
            doctorId: doctorOid,
            status: { $in: ['completed', 'invoiced'] },
            executedAt: { $gte: w.monthStart, $lt: w.dayEnd },
          },
        },
        {
          $group: {
            _id: null,
            cents: { $sum: '$priceCents' },
            // 03/12/2026: só a regra antiga; os atos novos contam ao receber
            comm: OLD_RULE_COMMISSION_SUM,
            n: { $sum: 1 },
          },
        },
      ]),
      // Mesmo intervalo de dias (1–N) do mês anterior
      Procedure.aggregate<{ _id: null; cents: number }>([
        { $match: producedProceduresMatch(w.prevStart, w.prevEnd, { doctorId: doctorOid }) },
        { $group: { _id: null, cents: { $sum: '$priceCents' } } },
      ]),
      // Produção por dia civil Lisboa: últimos 30 dias + mês inteiro
      Procedure.aggregate<{ _id: string; cents: number; n: number }>([
        {
          $match: {
            doctorId: doctorOid,
            status: { $in: ['completed', 'invoiced'] },
            executedAt: { $gte: w.aggStart, $lt: w.dayEnd },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$executedAt',
                timezone: 'Europe/Lisbon',
              },
            },
            cents: { $sum: '$priceCents' },
            n: { $sum: 1 },
          },
        },
      ]),
      // Estornos de comissão com efeito este mês
      CommissionAdjustment.aggregate<{ _id: null; comm: number; n: number }>([
        { $match: adjustmentsMatch(w.monthStart, w.dayEnd, { doctorId: doctorOid }) },
        { $group: { _id: null, comm: { $sum: '$commissionCents' }, n: { $sum: 1 } } },
      ]),
      // Comissão ao receber (Victor, 03/12/2026)
      loadPaidCommissionMovements({ from: w.monthStart, to: w.dayEnd, doctorId }),
      loadPendingCommission({ doctorId }),
    ]);

  const shown = pendingRows.slice(0, PENDING_SHOWN);
  const names = shown.length
    ? await Patient.find({ _id: { $in: [...new Set(shown.map(r => String(r.proc.patientId)))] } })
        .select('name')
        .lean()
    : [];
  const nameById = new Map(names.map(p => [String(p._id), String(p.name)]));

  return {
    computedAtMs: Date.now(),
    monthCents: monthAgg[0]?.cents ?? 0,
    monthOldRuleComm: monthAgg[0]?.comm ?? 0,
    monthN: monthAgg[0]?.n ?? 0,
    prevCents: prevAgg[0]?.cents ?? 0,
    dayRows: sparkAgg.map(r => ({ day: r._id, cents: r.cents, n: r.n })),
    monthAdjComm: monthAdjAgg[0]?.comm ?? 0,
    monthAdjN: monthAdjAgg[0]?.n ?? 0,
    monthPaidComm: paidMovements.reduce((s, m) => s + m.commissionCents, 0),
    pendingTotal: pendingRows.reduce((s, r) => s + r.pendingCents, 0),
    pendingCount: pendingRows.length,
    pendingRows: shown.map(r => ({
      id: String(r.proc._id),
      patientName: nameById.get(String(r.proc.patientId)) ?? 'Paciente',
      name: r.proc.nameSnapshot,
      invoiced: r.invoiced,
      dueCents: r.dueCents,
      pendingCents: r.pendingCents,
    })),
  };
}

/** Tag comum a todas as entradas (cobranças/pagamentos afetam vários médicos) */
export const ALL_DOCTORS_FINANCE_TAG = 'doutor-financas';

export function doctorMonthFinanceTag(doctorId: string): string {
  return `doutor-financas:${doctorId}`;
}

/** Valores do mês com cache curta, por médico e por dia */
export function getDoctorMonthFinance(
  doctorId: string,
  today: string,
): Promise<DoctorMonthFinance> {
  if (!/^[0-9a-fA-F]{24}$/.test(doctorId)) {
    return Promise.reject(new Error('Médico inválido.'));
  }
  return unstable_cache(
    () => computeDoctorMonthFinance(doctorId, today),
    ['doutor-dashboard-financas-v1', doctorId, today],
    { revalidate: FINANCE_TTL_S, tags: [doctorMonthFinanceTag(doctorId), ALL_DOCTORS_FINANCE_TAG] },
  )();
}

/** O médico acabou de concluir uma consulta: os valores dele recalculam já */
export function expireDoctorMonthFinance(doctorId: string | null | undefined): void {
  if (!doctorId) return;
  try {
    revalidateTag(doctorMonthFinanceTag(doctorId), { expire: 0 });
  } catch (err) {
    // Fora de um pedido do Next (scripts): a cache expira pelo TTL
    console.error('[doutor-financas] invalidação falhou', err);
  }
}

/**
 * Cobrança, pagamento, anulação, nota de crédito, dívida antiga ou ato
 * anulado: mudam a produção/comissão de um ou mais médicos. Expira a cache
 * de todos (são poucos; o recálculo só acontece quando cada um abrir a
 * dashboard). O TTL fica como rede de segurança.
 */
export function expireAllDoctorsMonthFinance(): void {
  try {
    revalidateTag(ALL_DOCTORS_FINANCE_TAG, { expire: 0 });
  } catch (err) {
    console.error('[doutor-financas] invalidação falhou', err);
  }
}
