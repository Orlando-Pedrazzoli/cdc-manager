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
};

/**
 * Valor por pagar de uma fatura (FT) do Dentoral. `creditNotes` são as notas
 * de crédito do mesmo paciente; contam as não anuladas ligadas a esta fatura.
 */
export function legacyInvoiceDueCents(doc: LegacyDoc, creditNotes: LegacyDoc[] = []): number {
  if (doc.kind !== 'FT' || doc.voided) return 0;
  const credited = creditNotes
    .filter(n => isLegacyCreditNote(n) && !n.voided && (n.relatedLegacyIds ?? []).includes(doc.legacyId))
    .reduce((a, n) => a + Math.abs(n.totalCents), 0);
  return Math.max(0, doc.totalCents - (doc.paidCents ?? 0) - credited);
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
