// 📄 src/lib/legacy-debt.ts
// =============================================================================
// CDC Clínicas — Dívida do Dentoral (02/12/2026)
// -----------------------------------------------------------------------------
// O que o Dentoral dava como dívida de um paciente é a sua conta-corrente:
// faturas (FT) emitidas a crédito e não liquidadas por recibo ou nota de
// crédito. É o que a tabela acumpac do Dentoral acumula (Debito = faturas,
// Credito = notas de crédito) — confirmado a 02/12/2026 no MySQL do Dentoral.
//
// Os atos com SitFac 0 ("por faturar") NÃO são dívida: o resumo de 02/12 deu
// 12,6 M€ em 141 mil atos — o Dentoral não marcava como faturados os atos
// pagos por orçamento/plano. Ficam de fora.
//
// Só consulta: não entra no "Em dívida" do CDC, na fila de Cobranças nem nas
// comissões (Orlando, 02/12/2026: "sem comissão, porque ele já recebeu na
// primeira").
// =============================================================================

type LegacyDoc = {
  legacyId: string;
  kind: string;
  /** defdocs.Nome — o Dentoral também marcava recibos como NC */
  docTypeName?: string | null;
  voided?: boolean | null;
  totalCents: number;
  paidCents?: number | null;
  relatedLegacyIds?: string[] | null;
  /** 02/12/2026: recebido no CDC depois do arranque */
  cdcPayments?: { amountCents: number }[] | null;
  /** 02/12/2026: a gestão deu a dívida como resolvida */
  cdcResolved?: { at: Date } | null;
};

/**
 * Valor por pagar de uma fatura (FT) do Dentoral. `creditNotes` são as notas
 * de crédito do mesmo paciente; contam as não anuladas ligadas a esta fatura.
 */
export function legacyDentoralDueCents(doc: LegacyDoc, creditNotes: LegacyDoc[] = []): number {
  if (doc.kind !== 'FT' || doc.voided) return 0;
  const credited = creditNotes
    .filter(n => isLegacyCreditNote(n) && !n.voided && (n.relatedLegacyIds ?? []).includes(doc.legacyId))
    .reduce((a, n) => a + Math.abs(n.totalCents), 0);
  return Math.max(0, doc.totalCents - (doc.paidCents ?? 0) - credited);
}

/** O que o CDC já recebeu desta fatura antiga */
export function legacyCdcPaidCents(doc: Pick<LegacyDoc, 'cdcPayments'>): number {
  return (doc.cdcPayments ?? []).reduce((a, p) => a + (p.amountCents ?? 0), 0);
}

/**
 * O que ainda falta: o que ficou por pagar no Dentoral, menos o recebido no
 * CDC. Dada como resolvida pela gestão → 0 (sai do quadro e dos totais).
 */
export function legacyInvoiceDueCents(doc: LegacyDoc, creditNotes: LegacyDoc[] = []): number {
  if (doc.cdcResolved) return 0;
  return Math.max(0, legacyDentoralDueCents(doc, creditNotes) - legacyCdcPaidCents(doc));
}

/** Valida um pagamento da dívida antiga: inteiro, positivo, até ao que falta */
export function legacyPaymentError(amountCents: number, dueCents: number): string | null {
  if (!Number.isInteger(amountCents) || amountCents <= 0) return 'Indique um valor maior do que zero.';
  if (dueCents <= 0) return 'Esta fatura já não tem valor em dívida.';
  if (amountCents > dueCents) return `O valor não pode passar o que falta pagar (${(dueCents / 100).toFixed(2).replace('.', ',')} €).`;
  return null;
}

/**
 * Nota de crédito a sério (não um recibo marcado como NC): o recibo já está
 * no ValorPago da fatura e não pode ser descontado duas vezes.
 */
export function isLegacyCreditNote(n: Pick<LegacyDoc, 'kind' | 'docTypeName'>): boolean {
  return n.kind === 'NC' && /cr[eé]dito/i.test(n.docTypeName ?? '');
}

/** Origem do registo, para mostrar: Colombo ou Buraca */
export function legacyOrigin(legacyId: string | null | undefined): 'Buraca' | 'Colombo' {
  return legacyId?.startsWith('buraca:') ? 'Buraca' : 'Colombo';
}
