// 📄 src/lib/cash-close.ts
// =============================================================================
// CDC Clínicas — Fecho de caixa (regras puras, testáveis)
// -----------------------------------------------------------------------------
// Auditoria 3 (03/12/2026, primeiro dia/14): fecho de caixa com o médico em
// cada linha e PDF. Regra de turnos dada pelo Victor a 03/12/2026:
//   · Colombo — dois turnos, SEM hora fixa ("às vezes passa"): a receção
//     carrega em "Fechar turno da manhã" quando fecha. A manhã vai do início
//     do dia até esse instante; a noite, desse instante ao fim do dia. Antes
//     de fechar, a manhã é "até agora" e a noite ainda não começou.
//   · Buraca (e qualquer outra clínica) — um fecho único no dia.
// · Cada linha é um PAGAMENTO (faturas do CDC, cada recibo no seu meio, e o
//   que se recebeu das dívidas antigas do Dentoral), como no Diário de caixa.
// · O subtotal por médico reparte cada pagamento pelo peso das linhas de cada
//   médico na fatura.
// =============================================================================

export type CashShift = 'manha' | 'noite' | 'dia';

export const CASH_SHIFT_LABEL: Record<CashShift, string> = {
  manha: 'Manhã',
  noite: 'Noite',
  dia: 'Dia todo',
};

/** Clínicas com fecho da manhã e da noite; as outras têm um fecho único */
export function clinicHasTwoShifts(clinicSlug: string | null | undefined): boolean {
  return clinicSlug === 'colombo';
}

export function parseShift(v: unknown, twoShifts: boolean): CashShift {
  if (!twoShifts) return 'dia';
  return v === 'manha' || v === 'noite' ? v : 'dia';
}

/**
 * Janela [de, até) do turno em instantes.
 * `closedAt` = quando se fechou o turno da manhã (null = ainda não fechou).
 * Sem fecho: a manhã vai até `now` (ou ao fim do dia, se o dia já passou) e
 * a noite fica vazia (null).
 */
export function shiftWindow(params: {
  shift: CashShift;
  dayStart: Date;
  dayEnd: Date;
  closedAt: Date | null;
  now: Date;
}): { from: Date; to: Date } | null {
  const { shift, dayStart, dayEnd, closedAt, now } = params;
  if (shift === 'dia') return { from: dayStart, to: dayEnd };
  const cut = closedAt ?? null;
  if (shift === 'manha') {
    const to = cut ?? (now < dayEnd ? now : dayEnd);
    return { from: dayStart, to: to > dayStart ? to : dayStart };
  }
  // noite
  if (!cut) return null;
  return { from: cut, to: dayEnd };
}

export interface CashLineInput {
  method: string;
  amountCents: number;
  /** peso de cada médico na fatura (ex.: valor das linhas de cada um) */
  doctorWeights: { doctorId: string; weight: number }[];
}

/** Totais por meio e por médico */
export function cashCloseTotals(lines: CashLineInput[]): {
  count: number;
  totalCents: number;
  byMethod: Record<string, number>;
  byDoctor: Record<string, number>;
} {
  const byMethod: Record<string, number> = {};
  const byDoctor: Record<string, number> = {};
  let totalCents = 0;
  for (const l of lines) {
    totalCents += l.amountCents;
    byMethod[l.method] = (byMethod[l.method] ?? 0) + l.amountCents;
    const shares = splitByWeight(l.amountCents, l.doctorWeights);
    for (const [doctorId, cents] of Object.entries(shares)) {
      byDoctor[doctorId] = (byDoctor[doctorId] ?? 0) + cents;
    }
  }
  return { count: lines.length, totalCents, byMethod, byDoctor };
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
