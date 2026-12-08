// 📄 src/lib/plan-auto-advance.ts
// =============================================================================
// Pedidos de 04/12 (ponto 15, pedido da Giulia): as fases do orçamento
// avançam sozinhas. Quando o médico regista na consulta um ato que está num
// orçamento aprovado do paciente (mesmo tratamento), o item do orçamento fica
// feito — sem ter de o "executar" também no plano. Assim, ao marcar a próxima
// consulta, a receção já vê a fase seguinte.
// Escolha do item: mesmo tratamento; primeiro os que partilham dente com o
// ato (ou, sem dentes, os que também não têm); depois a fase mais baixa.
// =============================================================================

export interface PlannedCandidate {
  procedureId: string;
  planId: string;
  treatmentTypeId: string;
  toothNumbers: (string | number)[];
  phase: number;
}

export function pickPlanItemForAct(
  candidates: PlannedCandidate[],
  act: { treatmentTypeId: string; toothNumbers: (string | number)[] },
): PlannedCandidate | null {
  const teeth = new Set(act.toothNumbers.map(String));
  const same = candidates.filter(c => c.treatmentTypeId === act.treatmentTypeId);
  if (same.length === 0) return null;
  const score = (c: PlannedCandidate) => {
    const ct = c.toothNumbers.map(String);
    if (teeth.size === 0) return ct.length === 0 ? 2 : 1;
    if (ct.some(t => teeth.has(t))) return 2;
    return ct.length === 0 ? 1 : 0; // dente diferente: só se não houver melhor
  };
  const ranked = same
    .map(c => ({ c, s: score(c) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.c.phase - b.c.phase);
  return ranked[0]?.c ?? null;
}
