// 📄 src/lib/waiting-room-order.ts
// =============================================================================
// Ordem da sala de espera (pedidos de 04/12, ponto 08 — Victor): "dos últimos
// para os primeiros". Ordena pela hora de entrada (ou, sem entrada, pela hora
// da marcação), a mais recente em cima. O "#" continua a ser a ordem de
// chegada: o primeiro a chegar é o 1, mesmo estando agora em baixo.
// =============================================================================

export function sortWaitingRoomNewestFirst<T extends { orderKey: number }>(rows: T[]): T[] {
  return [...rows].sort((x, y) => y.orderKey - x.orderKey);
}

/** N.º de chegada de uma linha na lista ordenada do mais recente para o mais antigo */
export function arrivalNumber(index: number, total: number): number {
  return total - index;
}
