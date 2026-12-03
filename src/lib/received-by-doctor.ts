// 📄 src/lib/received-by-doctor.ts
// =============================================================================
// CDC Clínicas — Valor recebido no mês, por profissional (Victor, 03/12/2026)
// -----------------------------------------------------------------------------
// Pedido: "Pode calcular a parte da clínica sobre o cobrado, para bater com a
// comissão?" Cada pagamento recebido no período divide-se pelas linhas da
// fatura na proporção do valor de cada uma, e cada linha pertence ao médico
// do ato. Faturas anuladas não contam (como no "Cobrado no mês").
// Documentos sem lista de pagamentos (anteriores à Fase 5C) contam pelo
// valor pago na data do 1.º pagamento. Funções puras, contas em cêntimos.
// =============================================================================

import { splitByWeight } from '@/lib/cash-close';

export interface ReceivedInvoice {
  totalCents: number;
  status?: string | null;
  lines: { procedureId: unknown; priceCents: number }[];
  payments?: { amountCents: number; paidAt: Date }[] | null;
  paidCents?: number | null;
  paidAt?: Date | null;
}

/** Pagamentos da fatura dentro de [from, to) */
export function paymentsInRange(
  inv: ReceivedInvoice,
  from: Date,
  to: Date,
): { amountCents: number; paidAt: Date }[] {
  const all =
    inv.payments ??
    (inv.paidAt
      ? [{ amountCents: inv.paidCents ?? inv.totalCents, paidAt: inv.paidAt }]
      : []);
  return all.filter(p => {
    const t = new Date(p.paidAt).getTime();
    return p.amountCents > 0 && t >= from.getTime() && t < to.getTime();
  });
}

/**
 * Recebido por médico no período. `doctorOfProcedure` devolve o médico do ato
 * (ou null). Cada pagamento divide-se só pelas linhas com valor (auditoria 5,
 * 03/12: uma linha a 0 € não recebe parte do pagamento); se nenhuma linha tiver
 * valor, o pagamento fica em "" (sem médico), sem divisão arbitrária. A soma
 * bate sempre ao cêntimo com o pagamento (lib/cash-close.ts → splitByWeight).
 */
export function receivedByDoctor(
  invoices: ReceivedInvoice[],
  doctorOfProcedure: (procedureId: string) => string | null,
  from: Date,
  to: Date,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const inv of invoices) {
    if (inv.status === 'voided') continue;
    const pays = paymentsInRange(inv, from, to);
    if (pays.length === 0) continue;
    const weights = inv.lines.map(l => ({
      doctorId: doctorOfProcedure(String(l.procedureId)) ?? '',
      weight: Math.max(0, l.priceCents),
    }));
    for (const p of pays) {
      for (const [k, v] of Object.entries(splitByWeight(p.amountCents, weights))) {
        out.set(k, (out.get(k) ?? 0) + v);
      }
    }
  }
  return out;
}

/** Taxa de faltas: faltas ÷ (realizadas + faltas). Marcações futuras não contam. */
export function missRatePct(done: number, missed: number): number {
  const base = done + missed;
  return base > 0 ? Math.round((missed / base) * 100) : 0;
}
