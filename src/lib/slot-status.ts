// 📄 src/lib/slot-status.ts
// =============================================================================
// CDC Clínicas — Estado de uma hora escrita pela receção (puro, testável)
// -----------------------------------------------------------------------------
// Victor, 02/12/2026 (primeiro dia, pontos 01 e 05): "não deixar sobrepor".
// A receção escreve a hora (de 5 em 5); o ecrã diz logo se está livre, se o
// médico já tem alguém nesse período (e quem), ou se fica fora do horário.
// Só "livre" deixa gravar no ecrã; o servidor volta a verificar na transação.
// =============================================================================

export interface DaySlotsLike {
  free: string[];
  busy: { startMin: number; endMin: number; label: string }[];
  durationMin: number;
  /** Inícios recusados só por a clínica estar cheia (11/12/2026) */
  full?: string[];
  /** Horário do médico nesse dia, ex. "09:00–23:00" */
  hours?: string;
}

export type SlotStatus =
  | { kind: 'free'; text: string }
  | { kind: 'busy'; text: string }
  | { kind: 'outside'; text: string };

function hhmmToMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minToHhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export function slotStatus(day: DaySlotsLike, start: string): SlotStatus {
  if (!/^\d{2}:\d{2}$/.test(start)) {
    return { kind: 'outside', text: 'Hora inválida.' };
  }
  const s = hhmmToMin(start);
  const e = s + Math.max(day.durationMin, 5);
  const clash = day.busy.find(b => b.startMin < e && b.endMin > s);
  if (clash) {
    return {
      kind: 'busy',
      text: `Ocupado: o médico já tem ${clash.label} das ${minToHhmm(clash.startMin)} às ${minToHhmm(clash.endMin)}. Escolha outra hora.`,
    };
  }
  if (day.free.includes(start)) {
    return {
      kind: 'free',
      text: `Livre (${minToHhmm(s)}–${minToHhmm(e)}).`,
    };
  }
  // 11/12/2026 (receção: "horários livres que não conseguimos marcar"):
  // dizer o motivo certo em vez de "pode estar cheia".
  if (day.full?.includes(start)) {
    return {
      kind: 'outside',
      text: `O médico está livre, mas a clínica já tem todos os gabinetes ocupados das ${minToHhmm(s)} às ${minToHhmm(e)} (limite de consultas em simultâneo em Configurações → Clínicas). Escolha outra hora.`,
    };
  }
  // Parte 2 do primeiro dia (Victor, 02/12, ponto 04): o caso mais comum é
  // a marcação passar do fim do turno (22:40 + 30 min > 23:00). Dizer a hora
  // a que acabaria e lembrar que a duração se acerta aqui mesmo.
  const hours = day.hours ? ` (horário do médico neste dia: ${day.hours})` : '';
  return {
    kind: 'outside',
    text: `Não cabe no horário do médico${hours}: ${minToHhmm(s)}–${minToHhmm(e)} (${Math.max(day.durationMin, 5)} min). Reduza a duração (−5 / −15) ou escolha outra hora; se for hoje, a hora já pode ter passado.`,
  };
}

/** Próximo início livre a partir de uma hora (para sugerir à receção) */
export function nextFreeFrom(day: DaySlotsLike, start: string): string | null {
  const s = /^\d{2}:\d{2}$/.test(start) ? hhmmToMin(start) : 0;
  return day.free.find(f => hhmmToMin(f) >= s) ?? null;
}
