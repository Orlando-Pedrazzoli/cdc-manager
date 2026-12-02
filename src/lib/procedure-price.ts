// 📄 src/lib/procedure-price.ts
// =============================================================================
// CDC Clínicas — Alterar o valor de um ato já registado (regras puras)
// -----------------------------------------------------------------------------
// Primeiro dia (Victor, 02/12/2026, ponto 18): "às vezes o médico regista o
// ato e precisa de alterar o valor; hoje o sistema obriga a apagar tudo e
// fazer um registo novo".
//
// Quem: o médico dono do ato e a gestão (a mesma regra de corrigir
// lançamentos, 6.ª ronda/03). Quando: enquanto o ato não está faturado e o
// mês do ato ainda não fechou (comissão por pagar). Depois de faturado só por
// nota de crédito; de um mês fechado, anula-se e lança-se de novo (há estorno).
// O valor novo passa a ser o PVP do ato, sem desconto; a comissão recalcula
// pela mesma regra congelada no ato (percentual; a fixa não muda). O valor
// anterior fica no registo de auditoria.
// =============================================================================

import { commissionCentsOf } from '@/lib/commissions';
import { needsAdjustmentOnVoid } from '@/lib/commission-accounting';

export const PRICE_MAX_CENTS = 10_000_000; // 100 000 €

export interface RepriceableAct {
  status: string;
  invoiceId?: unknown;
  doctorId: string | null;
  executedAt?: Date | null;
}

/** null = pode alterar; caso contrário, o motivo */
export function procedurePriceEditBlock(
  act: RepriceableAct,
  viewer: { doctorId?: string | null; isAdmin?: boolean } | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!viewer || (!viewer.isAdmin && !viewer.doctorId)) return 'Sem permissões.';
  if (act.status === 'void') return 'O ato está anulado.';
  if (act.status === 'invoiced' || act.invoiceId) {
    return 'O ato já foi faturado — corrija pela fatura (nota de crédito).';
  }
  if (act.status !== 'completed' && act.status !== 'planned') {
    return 'Este ato não pode mudar de valor.';
  }
  if (!viewer.isAdmin && act.doctorId !== viewer.doctorId) {
    return 'Este ato não lhe pertence.';
  }
  if (needsAdjustmentOnVoid(act.executedAt ?? null, now)) {
    return 'O mês deste ato já fechou (comissões). Anule o ato e lance-o de novo.';
  }
  return null;
}

/** "45,50" / "45.5" / "45" → cêntimos; null se inválido */
export function parseEurosToCents(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const s = String(raw).trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents >= 0 && cents <= PRICE_MAX_CENTS ? cents : null;
}

/** Campos financeiros do ato com o valor novo */
export function repricedFields(
  line: {
    costCents?: number | null;
    commissionMode?: string | null;
    commissionRate: number;
    commissionCents: number;
  },
  newPriceCents: number,
) {
  const commissionBaseCents = Math.max(0, newPriceCents - (line.costCents ?? 0));
  return {
    listPriceCents: newPriceCents,
    discountMode: null,
    discountPct: null,
    discountCents: 0,
    priceCents: newPriceCents,
    commissionBaseCents,
    commissionCents:
      line.commissionMode === 'fixed'
        ? line.commissionCents
        : commissionCentsOf(commissionBaseCents, line.commissionRate),
  };
}
