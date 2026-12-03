// 📄 src/lib/booking-duration.ts
// =============================================================================
// CDC Clínicas — Duração escolhida na própria marcação (puro, testável)
// -----------------------------------------------------------------------------
// Auditoria 3 (03/12/2026), pontos do "Primeiro dia" do Victor:
//   07 — "tempo em cada linha do orçamento": a linha leva a sua duração e o
//        "Marcar este" da nova marcação usa-a;
//   09 — "arrastar na agenda para escolher o horário": arrastar na coluna do
//        médico escolhe a hora de início E a duração.
// Antes a duração vinha sempre do catálogo do ato e só se acertava depois de
// criada. Agora pode vir já na marcação: de 5 em 5 minutos, entre 5 min e 8 h.
// O servidor volta a verificar tudo (horário do médico e sobreposição) com a
// duração escolhida.
// =============================================================================

export const BOOKING_DURATION_STEP = 5;
export const BOOKING_DURATION_MIN = 5;
export const BOOKING_DURATION_MAX = 8 * 60;

/** Duração válida (múltiplo de 5, 5–480 min) ou null */
export function validBookingDuration(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isInteger(n)) return null;
  if (n < BOOKING_DURATION_MIN || n > BOOKING_DURATION_MAX) return null;
  if (n % BOOKING_DURATION_STEP !== 0) return null;
  return n;
}

/** Soma um passo (±5, ±15…) e mantém dentro dos limites */
export function stepBookingDuration(current: number, delta: number): number {
  const next = Math.round((current + delta) / BOOKING_DURATION_STEP) * BOOKING_DURATION_STEP;
  return Math.min(BOOKING_DURATION_MAX, Math.max(BOOKING_DURATION_MIN, next));
}

/**
 * Seleção arrastada na grelha: do minuto onde se carregou até ao minuto onde
 * se largou (em qualquer sentido), em passos de 5. Devolve null se o rato
 * quase não se mexeu (é um clique, não um arrasto).
 */
export function dragSelection(
  fromMin: number,
  toMin: number,
  step: number = BOOKING_DURATION_STEP,
): { startMin: number; durationMin: number } | null {
  const a = Math.min(fromMin, toMin);
  const b = Math.max(fromMin, toMin) + step;
  const durationMin = b - a;
  if (durationMin < 2 * step) return null;
  return { startMin: a, durationMin: Math.min(durationMin, BOOKING_DURATION_MAX) };
}

/** Rótulo "1 h 15 min" / "45 min" */
export function durationLabel(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
