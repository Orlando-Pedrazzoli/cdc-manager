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

type DocWithLines = Omit<Doc, 'cdcPayments'> & {
  clinicId: unknown;
  lines?: { doctorId?: unknown; patientCents: number; voided?: boolean | null }[] | null;
  cdcPayments?: { amountCents: number; paidAt?: Date | string | null }[] | null;
};

/**
 * Relatórios (Recebido por médico e clínica): o dinheiro das faturas do
 * Dentoral de 01/12 entra no mês, dividido pelas linhas (valor ao paciente)
 * de cada médico. Conta o que foi pago no Dentoral (paidCents) e o que foi
 * pago no CDC dentro do período [from, to). Sem isto, os médicos de 01/12
 * tinham a comissão desses atos mas não o recebido — "Parte da clínica"
 * ficava negativa (ex.: Dra. Christina −132 €).
 * Chave do mapa: "médico|clínica".
 */
export function transitionReceivedByDoctorClinic(
  docs: DocWithLines[],
  from: Date,
  to: Date,
  includeDentoralPaid: boolean,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of docs) {
    if (d.voided || !INVOICE_KINDS.has(d.kind)) continue;
    const total = Math.max(0, d.totalCents);
    const cdc = (d.cdcPayments ?? [])
      .filter(p => p.paidAt && new Date(p.paidAt) >= from && new Date(p.paidAt) < to)
      .reduce((a, p) => a + p.amountCents, 0);
    const dentoral = includeDentoralPaid ? Math.max(0, d.paidCents ?? 0) : 0;
    const paid = Math.min(total, dentoral + cdc);
    if (paid <= 0) continue;
    const lines = (d.lines ?? []).filter(l => !l.voided && l.doctorId && l.patientCents > 0);
    const weight = lines.reduce((a, l) => a + l.patientCents, 0);
    if (weight <= 0) continue;
    // divisão proporcional, com o resto de arredondamento na última linha
    let given = 0;
    lines.forEach((l, i) => {
      const cents = i === lines.length - 1 ? paid - given : Math.round((paid * l.patientCents) / weight);
      given += cents;
      const k = `${String(l.doctorId)}|${String(d.clinicId)}`;
      out.set(k, (out.get(k) ?? 0) + cents);
    });
  }
  return out;
}

/**
 * O que ainda falta pagar (hoje) nas faturas do Dentoral de 01/12, por
 * "médico|clínica", dividido pelas linhas (ex.: os 90 € da Helena → Dra.
 * Nataliia). "Dar como resolvida" tira a dívida.
 */
export function transitionDueByDoctorClinic(docs: DocWithLines[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of docs) {
    if (d.voided || !INVOICE_KINDS.has(d.kind) || d.cdcResolved) continue;
    const total = Math.max(0, d.totalCents);
    const cdc = (d.cdcPayments ?? []).reduce((a, p) => a + p.amountCents, 0);
    const due = total - Math.min(total, Math.max(0, d.paidCents ?? 0) + cdc);
    if (due <= 0) continue;
    const lines = (d.lines ?? []).filter(l => !l.voided && l.doctorId && l.patientCents > 0);
    const weight = lines.reduce((a, l) => a + l.patientCents, 0);
    if (weight <= 0) continue;
    let given = 0;
    lines.forEach((l, i) => {
      const cents = i === lines.length - 1 ? due - given : Math.round((due * l.patientCents) / weight);
      given += cents;
      const k = `${String(l.doctorId)}|${String(d.clinicId)}`;
      out.set(k, (out.get(k) ?? 0) + cents);
    });
  }
  return out;
}
