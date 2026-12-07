// 📄 src/lib/transition-day.ts
// =============================================================================
// 01/12/2026 — último dia no Dentoral (pedidos de 04/12, 19a; Victor A5)
// -----------------------------------------------------------------------------
// As faturas desse dia foram emitidas no Dentoral e estão no CDC como
// LegacyInvoice (só leitura, nunca vão ao Moloni). Para dezembro ficar
// completo, a Faturação mostra-as quando o período inclui 01/12 e soma-as aos
// totais (Faturado / Recebido / Por receber).
//  · Entram: faturas-recibo, faturas, notas de liquidação e os recibos que
//    pagam uma fatura desse mesmo dia (ex.: recibo 5493 → FT 2838).
//  · Ficam de fora: recibos de dívidas antigas (ex.: 5492 → FT 2693, de
//    novembro) — continuam a ser controlados à mão (Victor, 04/12).
//  · Os recibos não somam ao faturado nem ao recebido: o que pagam já está no
//    pago da fatura (paidCents) ou nos pagamentos feitos no CDC (cdcPayments).
// =============================================================================

export const LAST_DENTORAL_DAY = '2026-12-01';

/** Dias 'AAAA-MM-DD' [de, até) — o período da Faturação inclui o 01/12? */
export function periodIncludesDay(from: string, to: string, day = LAST_DENTORAL_DAY): boolean {
  return from <= day && day < to;
}

const INVOICE_KINDS = new Set(['FR', 'FT', 'VD', 'TV']);

type Doc = {
  legacyId: string;
  kind: string;
  totalCents: number;
  paidCents?: number | null;
  relatedLegacyIds?: string[] | null;
  cdcPayments?: { amountCents: number }[] | null;
  cdcResolved?: unknown;
  voided?: boolean | null;
};

/** Os documentos do dia que a Faturação mostra (tira recibos de dívidas antigas) */
export function transitionDocsToShow<T extends Doc>(docs: T[]): T[] {
  const live = docs.filter(d => !d.voided);
  const sameDayInvoices = new Set(live.filter(d => INVOICE_KINDS.has(d.kind)).map(d => d.legacyId));
  return live.filter(
    d => INVOICE_KINDS.has(d.kind) || (d.relatedLegacyIds ?? []).some(id => sameDayInvoices.has(id)),
  );
}

/** Faturado, recebido e por receber das faturas do dia (recibos não contam) */
export function transitionTotals(docs: Doc[]): { billedCents: number; receivedCents: number; dueCents: number } {
  let billedCents = 0;
  let receivedCents = 0;
  let dueCents = 0;
  for (const d of docs) {
    if (d.voided || !INVOICE_KINDS.has(d.kind)) continue;
    const total = Math.max(0, d.totalCents);
    const paidHere = (d.cdcPayments ?? []).reduce((a, p) => a + p.amountCents, 0);
    const paid = Math.min(total, Math.max(0, d.paidCents ?? 0) + paidHere);
    billedCents += total;
    receivedCents += paid;
    // "Dar como resolvida" (gestão) tira a dívida sem dinheiro recebido
    dueCents += d.cdcResolved ? 0 : total - paid;
  }
  return { billedCents, receivedCents, dueCents };
}
