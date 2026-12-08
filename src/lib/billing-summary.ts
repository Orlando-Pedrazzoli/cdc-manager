// 📄 src/lib/billing-summary.ts
// =============================================================================
// Totais da Faturação (Victor, 07/12, print "Pag. por regularizar"):
// "o CDC lê o valor total das faturas. Tem que considerar o que já foi pago, e
// o pag. por regularizar o que está realmente em aberto para pagamento."
//   · Faturado     = total dos documentos não anulados (inclui os pagos em parte)
//   · Recebido     = o que já entrou (paidCents; null = pago na totalidade)
//   · Por receber  = Faturado − Recebido
// No quadro de cada estado, "Pag. por regularizar" mostra o que falta pagar;
// os outros estados mostram o total dos documentos.
// =============================================================================

import type { InvoiceStatus } from '@/models/Invoice';

export type StatusAggRow = {
  _id: InvoiceStatus;
  count: number;
  cents: number; // soma de totalCents
  paid: number; // soma de paidCents (null ⇒ totalCents)
};

export type BillingSummary = {
  billedCents: number;
  receivedCents: number;
  dueCents: number;
  byStatus: Map<InvoiceStatus, { count: number; cents: number; dueOnly: boolean }>;
};

export function billingSummary(rows: StatusAggRow[]): BillingSummary {
  const live = rows.filter(r => r._id !== 'voided');
  const billedCents = live.reduce((a, r) => a + r.cents, 0);
  const receivedCents = live.reduce((a, r) => a + Math.min(r.paid, r.cents), 0);
  const byStatus = new Map<InvoiceStatus, { count: number; cents: number; dueOnly: boolean }>();
  for (const r of rows) {
    const dueOnly = r._id === 'pending';
    byStatus.set(r._id, {
      count: r.count,
      cents: dueOnly ? Math.max(0, r.cents - r.paid) : r.cents,
      dueOnly,
    });
  }
  return { billedCents, receivedCents, dueCents: Math.max(0, billedCents - receivedCents), byStatus };
}
