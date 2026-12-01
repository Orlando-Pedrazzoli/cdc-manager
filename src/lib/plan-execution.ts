// 📄 src/lib/plan-execution.ts
// =============================================================================
// CDC Clínicas — Ato de orçamento: clínica onde é efetivamente feito
// -----------------------------------------------------------------------------
// Victor, 01/12/2026: um orçamento feito no Colombo e executado na Buraca (ou
// o contrário) "deve sair por onde for executado efetivamente". Até aqui o ato
// ficava sempre na clínica do orçamento: ia para a fila de cobrança e para a
// série de faturação da clínica errada.
//
// A clínica da execução é a da consulta que o médico tem com o paciente nesse
// dia — o mesmo princípio dos atos lançados na consulta ("a clínica do ato é
// a da consulta real"). Sem consulta nesse dia, mantém-se a do orçamento.
// Função pura, testada em scripts/tests/respostas-victor-01-12.test.ts.
// =============================================================================

export interface ExecutionAppointment {
  clinicId: string;
  status: string;
  startMs: number;
  endMs: number;
}

/** Faltas e canceladas não dizem onde o paciente está a ser tratado */
const IGNORED = new Set(['cancelled', 'no-show']);
/** Em consulta ganha a tudo; depois quem já chegou; depois as restantes */
const RANK: Record<string, number> = { 'in-progress': 0, 'checked-in': 1 };

/**
 * Clínica da consulta do médico com o paciente hoje: a que está em curso;
 * senão a de quem já chegou; senão a mais próxima da hora atual. null quando
 * não há consulta hoje (fica a clínica do orçamento).
 */
export function executionClinicId(
  todayAppointments: readonly ExecutionAppointment[],
  nowMs: number,
): string | null {
  const distance = (a: ExecutionAppointment) =>
    nowMs < a.startMs ? a.startMs - nowMs : nowMs > a.endMs ? nowMs - a.endMs : 0;
  const candidates = todayAppointments
    .filter(a => !IGNORED.has(a.status))
    .sort(
      (a, b) =>
        (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2) || distance(a) - distance(b),
    );
  return candidates[0]?.clinicId ?? null;
}
