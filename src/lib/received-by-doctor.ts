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
 * (ou null). O que não tem médico fica na chave "".
 * Arredondamento: o resto de cada pagamento vai para a última linha, para a
 * soma por médico bater ao cêntimo com o total recebido.
 */
export function receivedByDoctor(
  invoices: ReceivedInvoice[],
  doctorOfProcedure: (procedureId: string) => string | null,
  from: Date,
  to: Date,
): Map<string, number> {
  const out = new Map<string, number>();
  const add = (k: string, v: number) => out.set(k, (out.get(k) ?? 0) + v);
  for (const inv of invoices) {
    if (inv.status === 'voided') continue;
    const pays = paymentsInRange(inv, from, to);
    if (pays.length === 0 || inv.lines.length === 0) continue;
    const linesTotal = inv.lines.reduce((s, l) => s + l.priceCents, 0);
    for (const p of pays) {
      let given = 0;
      inv.lines.forEach((l, i) => {
        const share =
          i === inv.lines.length - 1
            ? p.amountCents - given
            : linesTotal > 0
              ? Math.round((p.amountCents * l.priceCents) / linesTotal)
              : 0;
        given += share;
        add(doctorOfProcedure(String(l.procedureId)) ?? '', share);
      });
    }
  }
  return out;
}

/** Taxa de faltas: faltas ÷ (realizadas + faltas). Marcações futuras não contam. */
export function missRatePct(done: number, missed: number): number {
  const base = done + missed;
  return base > 0 ? Math.round((missed / base) * 100) : 0;
}
