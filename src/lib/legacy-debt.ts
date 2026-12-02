// 📄 src/lib/legacy-debt.ts
// =============================================================================
// CDC Clínicas — Histórico de dívida do Dentoral (02/12/2026, dia do arranque)
// -----------------------------------------------------------------------------
// Na migração (decisão de 30/11) todos os atos executados do Dentoral entraram
// como "faturados", para a clínica arrancar sem pendências. O estado original
// ficou guardado em `Procedure.legacyData.sitFac`. Este módulo volta a mostrar
// o que estava em dívida no Dentoral, SÓ PARA CONSULTA — não entra no "Em
// dívida" do CDC, na fila de Cobranças nem nas comissões.
//
// Duas origens, que não se sobrepõem:
//   1. Atos executados e por faturar no Dentoral (SitFac 0) ou faturados só em
//      parte (SitFac 2). Valor = parte do paciente (ValuePac).
//   2. Faturas (FT) do Dentoral com valor por pagar (Valor − ValorPago), já
//      descontadas as notas de crédito ligadas a elas.
// As faturas-recibo (FR), talões e recibos são pagos no ato — nunca são dívida.
//
// Comissões: o médico já recebeu no Dentoral (Orlando, 02/12/2026: "sem
// comissão, porque ele já recebeu na primeira").
// =============================================================================

/** SitFac do Dentoral: 0 por faturar · 2 faturado em parte */
export const LEGACY_DEBT_SITFAC = [0, 2] as const;

/** Converte um valor monetário do Dentoral ("70.00", "70,00", 70) em cêntimos */
export function legacyMoneyToCents(v: unknown): number {
  if (v == null || v === '') return 0;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

type LegacyAct = {
  status?: string | null;
  invoiceId?: unknown;
  legacyId?: string | null;
  executedAt?: Date | string | null;
  priceCents?: number | null;
  legacyData?: { sitFac?: unknown; valuePac?: unknown } | null;
};

/** O ato é uma dívida do Dentoral? (importado, executado, por faturar ou em parte) */
export function isLegacyDebtAct(p: LegacyAct): boolean {
  if (!p.legacyId) return false;
  if (p.status !== 'invoiced') return false; // a migração gravou-os como faturados
  if (p.invoiceId) return false; // faturado no CDC → já não é dívida antiga
  if (!p.executedAt) return false;
  const sit = Number(p.legacyData?.sitFac);
  if (!(LEGACY_DEBT_SITFAC as readonly number[]).includes(sit)) return false;
  return legacyActDebtCents(p) > 0;
}

/** Parte do paciente do ato (ValuePac); sem ela, o preço do ato */
export function legacyActDebtCents(p: LegacyAct): number {
  const raw = p.legacyData?.valuePac;
  if (raw != null && raw !== '') return Math.max(0, legacyMoneyToCents(raw));
  return Math.max(0, p.priceCents ?? 0);
}

/** Filtro Mongo dos atos candidatos (o resto confirma-se com isLegacyDebtAct) */
export function legacyDebtActsQuery(patientId: string) {
  return {
    patientId,
    status: 'invoiced' as const,
    invoiceId: null,
    legacyId: { $ne: null },
    executedAt: { $ne: null },
    'legacyData.sitFac': { $in: [...LEGACY_DEBT_SITFAC] },
  };
}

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
