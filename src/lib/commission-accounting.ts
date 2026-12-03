// 📄 src/lib/commission-accounting.ts
// =============================================================================
// CDC Clínicas — Contabilidade mensal de comissões (Fase 1)
// -----------------------------------------------------------------------------
// Fonte ÚNICA das regras de "fecho de mês" usadas por: relatórios admin,
// listagem detalhada de remuneração, dashboard do médico e ações de
// anulação. Se a regra mudar, muda AQUI.
//
// REGRA: o mapa do mês M é o que estava válido no FECHO de M.
//   · Ato executado em M conta em M se, no fecho de M, não estava anulado:
//       status ∈ {completed, invoiced}  OU  (status = void E voidedAt ≥ fim M)
//   · Um ato anulado DEPOIS do fecho do seu mês gera um CommissionAdjustment
//     negativo com effectiveAt = data da anulação → cai no mês da anulação.
//   · Um ato anulado DENTRO do próprio mês não gera ajuste: sai da produção.
//
// Funções de aggregation ($match) e de decisão puras (sem I/O).
//
// 03/12/2026 (Victor): atos executados a partir de 03/12 passam a dar
// comissão À MEDIDA QUE SÃO PAGOS (lib/commission-on-payment.ts). Esta regra
// de fecho de mês continua a valer para a PRODUÇÃO de todos os atos e para a
// COMISSÃO dos atos executados até 02/12. Nos atos novos não há estornos
// (CommissionAdjustment): o estorno sai dos movimentos da própria fatura.
// =============================================================================

import { lisbonToUtc } from '@/lib/availability';
import { COMMISSION_ON_PAYMENT_FROM } from '@/lib/commission-on-payment';

/** "YYYY-MM" civil de Lisboa para um instante */
export function lisbonMonthOf(d: Date): string {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(d)) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return `${p.year}-${p.month}`;
}

export function shiftMonth(mes: string, delta: number): string {
  const [y, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Limites UTC do mês civil de Lisboa [início, fim) */
export function monthBoundsUtc(mes: string): [Date, Date] {
  const start = lisbonToUtc(`${mes}-01`, 0);
  const end = lisbonToUtc(`${shiftMonth(mes, 1)}-01`, 0);
  return [start, end];
}

/**
 * $match de atos que CONTAM na produção/comissão do intervalo [start, end).
 * `end` deve ser o fim do mês (ou "agora" para o mês corrente — nesse caso
 * um ato já anulado hoje não conta, como se espera).
 */
export function producedProceduresMatch(
  start: Date,
  end: Date,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...extra,
    executedAt: { $gte: start, $lt: end },
    $or: [
      { status: { $in: ['completed', 'invoiced'] } },
      { status: 'void', voidedAt: { $gte: end } },
    ],
  };
}

/**
 * Como producedProceduresMatch, mas só os atos da regra ANTIGA (executados
 * antes de 03/12/2026): são os únicos cuja comissão conta no mês da execução.
 */
export function oldRuleCommissionMatch(
  start: Date,
  end: Date,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const cap =
    end.getTime() < COMMISSION_ON_PAYMENT_FROM.getTime()
      ? end
      : COMMISSION_ON_PAYMENT_FROM;
  return {
    ...producedProceduresMatch(start, end, extra),
    executedAt: { $gte: start, $lt: cap },
  };
}

/** Expressão de $group: comissão só dos atos da regra antiga */
export const OLD_RULE_COMMISSION_SUM = {
  $sum: {
    $cond: [
      { $lt: ['$executedAt', COMMISSION_ON_PAYMENT_FROM] },
      '$commissionCents',
      0,
    ],
  },
};

/** $match de ajustes (estornos) com efeito no intervalo */
export function adjustmentsMatch(
  start: Date,
  end: Date,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ...extra, effectiveAt: { $gte: start, $lt: end } };
}

/**
 * Decide se anular um ato AGORA exige estorno: sim quando o ato foi
 * executado num mês civil (Lisboa) ANTERIOR ao mês da anulação.
 */
export function needsAdjustmentOnVoid(
  executedAt: Date | null | undefined,
  voidedAt: Date = new Date(),
): boolean {
  if (!executedAt) return false;
  // Regra nova (03/12/2026): a comissão só se ganha com o pagamento e o
  // estorno sai da própria fatura — nunca um estorno pela comissão inteira.
  if (executedAt.getTime() >= COMMISSION_ON_PAYMENT_FROM.getTime()) return false;
  return lisbonMonthOf(executedAt) < lisbonMonthOf(voidedAt);
}
