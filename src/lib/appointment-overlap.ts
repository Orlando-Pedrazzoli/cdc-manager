// 📄 src/lib/appointment-overlap.ts
// =============================================================================
// CDC Clínicas — Marcações no mesmo horário para o mesmo médico: regras puras
// -----------------------------------------------------------------------------
// Victor, 25/11/2026 (resposta C4): "O sistema deve impedir marcações no
// mesmo horário para o mesmo médico."
//
// As marcações normais, as remarcações e o aumento de duração já são
// recusados quando o médico está ocupado (lib/availability isSlotAvailable,
// dentro da transação). A única entrada que não validava era a URGÊNCIA
// (paciente sem marcação, criada "agora"): passa a avisar quem o médico tem
// nesse horário e só regista depois de a receção confirmar. Bloquear a
// urgência por completo fica por decidir com o Victor.
// Sem BD nem React, para ser testada.
// =============================================================================

export interface BusySlot {
  startLabel: string; // "15:00"
  endLabel: string; // "15:30"
  patientName: string | null;
}

/** Dois intervalos [início, fim[ sobrepõem-se? Encostados não contam. */
export function intervalsOverlap(
  aStartMs: number,
  aEndMs: number,
  bStartMs: number,
  bEndMs: number,
): boolean {
  return aStartMs < bEndMs && bStartMs < aEndMs;
}

/** Texto do aviso mostrado à receção antes de registar a urgência */
export function overlapWarningText(doctorName: string, busy: BusySlot[]): string {
  if (busy.length === 0) return '';
  const list = busy
    .slice(0, 3)
    .map(b => `${b.startLabel}–${b.endLabel}${b.patientName ? ` (${b.patientName})` : ''}`)
    .join(', ');
  const more = busy.length > 3 ? ` e mais ${busy.length - 3}` : '';
  return `${doctorName} já tem ${busy.length === 1 ? 'marcação' : 'marcações'} neste horário: ${list}${more}. A urgência fica por cima ${busy.length === 1 ? 'dessa marcação' : 'dessas marcações'}.`;
}

// -----------------------------------------------------------------------------
// Capacidade da clínica ("Consultas em simultâneo") — revisão de 01/12/2026
// -----------------------------------------------------------------------------
// A capacidade compara-se com o MAIOR número de marcações que estão a decorrer
// ao mesmo tempo dentro da janela pedida — e não com o total de marcações que
// tocam essa janela. Duas consultas seguidas no mesmo gabinete (10:00–10:30 e
// 10:30–11:00) ocupam uma cadeira, não duas: contar as duas fazia a clínica
// parecer cheia com metade dos gabinetes livres (com quatro médicos a atender
// consultas de 30 minutos, uma marcação de 40 minutos para um quinto médico
// via 8 "sobrepostas" e era recusada com capacidade 5).
// -----------------------------------------------------------------------------
export interface TimeInterval {
  startMs: number;
  endMs: number;
}

/**
 * Maior número de intervalos em simultâneo dentro de [startMs, endMs[.
 * Intervalos encostados (um acaba quando o outro começa) não contam como
 * simultâneos; os que ficam fora da janela não contam.
 */
export function peakConcurrent(
  intervals: readonly TimeInterval[],
  startMs: number,
  endMs: number,
): number {
  if (!(endMs > startMs)) return 0;
  // +1 quando uma marcação começa, −1 quando acaba (cortadas pela janela)
  const events: [number, number][] = [];
  for (const i of intervals) {
    if (!intervalsOverlap(i.startMs, i.endMs, startMs, endMs)) continue;
    events.push([Math.max(i.startMs, startMs), 1]);
    events.push([Math.min(i.endMs, endMs), -1]);
  }
  // no mesmo instante, primeiro as que acabam: encostadas não se somam
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let peak = 0;
  for (const [, delta] of events) {
    current += delta;
    if (current > peak) peak = current;
  }
  return peak;
}
