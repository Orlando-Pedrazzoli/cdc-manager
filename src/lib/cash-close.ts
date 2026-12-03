// 📄 src/lib/cash-close.ts
// =============================================================================
// CDC Clínicas — Fecho de caixa por turno (regras puras, testáveis)
// -----------------------------------------------------------------------------
// Auditoria 3 (03/12/2026, primeiro dia/14): "fecho de caixa de manhã e de
// noite — com o turno, o médico em cada linha e o PDF desse fecho".
//
// · Turno = parte do dia pela HORA DO PAGAMENTO (Lisboa): Manhã até à hora
//   de troca, Noite a partir dela, ou o dia todo. A troca por omissão segue
//   a escala da clínica (Colombo 09–16 / 16–23 → 16:00; Buraca 10–13 /
//   14–20 → 14:00) e pode ser mudada no ecrã.
// · Cada linha é um PAGAMENTO (o que entrou na caixa), como no Diário de
//   caixa: faturas do CDC (cada recibo no seu meio) e o que se recebeu das
//   dívidas antigas do Dentoral.
// · Médico na linha: o(s) médico(s) dos atos da fatura. O subtotal por
//   médico reparte cada pagamento pelo peso das linhas de cada médico.
// =============================================================================

export type CashShift = 'manha' | 'noite' | 'dia';

export const CASH_SHIFT_LABEL: Record<CashShift, string> = {
  manha: 'Manhã',
  noite: 'Noite',
  dia: 'Dia todo',
};

/** Hora de troca de turno por omissão, pela escala de cada clínica */
export function defaultShiftBoundary(clinicSlug: string | null | undefined): string {
  return clinicSlug === 'colombo' ? '16:00' : '14:00';
}

export function parseShift(v: unknown): CashShift {
  return v === 'manha' || v === 'noite' ? v : 'dia';
}

export function parseBoundary(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fallback;
}

/** [início, fim) do turno em minutos do dia (Lisboa) */
export function shiftWindowMin(shift: CashShift, boundary: string): [number, number] {
  const [h, m] = boundary.split(':').map(Number);
  const b = h * 60 + m;
  if (shift === 'manha') return [0, b];
  if (shift === 'noite') return [b, 24 * 60];
  return [0, 24 * 60];
}

export interface CashLineInput {
  minOfDay: number; // hora do pagamento, minutos do dia em Lisboa
  method: string;
  amountCents: number;
  /** peso de cada médico na fatura (ex.: valor das linhas de cada um) */
  doctorWeights: { doctorId: string; weight: number }[];
}

/** Totais por meio e por médico das linhas que caem no turno */
export function cashCloseTotals(
  lines: CashLineInput[],
  shift: CashShift,
  boundary: string,
): {
  count: number;
  totalCents: number;
  byMethod: Record<string, number>;
  byDoctor: Record<string, number>;
} {
  const [a, b] = shiftWindowMin(shift, boundary);
  const byMethod: Record<string, number> = {};
  const byDoctor: Record<string, number> = {};
  let totalCents = 0;
  let count = 0;
  for (const l of lines) {
    if (l.minOfDay < a || l.minOfDay >= b) continue;
    count++;
    totalCents += l.amountCents;
    byMethod[l.method] = (byMethod[l.method] ?? 0) + l.amountCents;
    const shares = splitByWeight(l.amountCents, l.doctorWeights);
    for (const [doctorId, cents] of Object.entries(shares)) {
      byDoctor[doctorId] = (byDoctor[doctorId] ?? 0) + cents;
    }
  }
  return { count, totalCents, byMethod, byDoctor };
}

/**
 * Reparte um valor pelos pesos, em cêntimos inteiros (o resto vai para o
 * maior peso — a soma bate sempre certo). Sem médico → chave ''.
 */
export function splitByWeight(
  amountCents: number,
  weights: { doctorId: string; weight: number }[],
): Record<string, number> {
  const valid = weights.filter(w => w.weight > 0);
  if (valid.length === 0) return { '': amountCents };
  const merged = new Map<string, number>();
  for (const w of valid) merged.set(w.doctorId, (merged.get(w.doctorId) ?? 0) + w.weight);
  const total = [...merged.values()].reduce((s, w) => s + w, 0);
  const out: Record<string, number> = {};
  let given = 0;
  let biggest = '';
  let biggestW = -1;
  for (const [id, w] of merged) {
    const c = Math.floor((amountCents * w) / total);
    out[id] = c;
    given += c;
    if (w > biggestW) {
      biggestW = w;
      biggest = id;
    }
  }
  out[biggest] += amountCents - given;
  return out;
}
