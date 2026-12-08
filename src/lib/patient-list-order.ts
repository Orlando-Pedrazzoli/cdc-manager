// 📄 src/lib/patient-list-order.ts
// =============================================================================
// Lista de pacientes — pré-marcações (pedidos de 04/12, ponto 07; C1 de 07/12)
// "As primeiras marcações ficam sempre no topo, fora de ordem." As fichas
// numeradas vêm por n.º (o mais recente primeiro); as pré-marcações não têm
// n.º. Na 1.ª página passam a entrar na mesma ordem, pela data da ficha:
// cada pré-marcação fica antes da 1.ª ficha numerada mais antiga do que ela.
// As pré-marcações mais antigas do que toda a página ficam no fim dela (para
// não desaparecerem da lista).
// =============================================================================

export function mergePreBookings<T extends { createdAt?: Date | string | null }>(
  numbered: T[],
  preBookings: T[],
): T[] {
  const t = (x: T) => (x.createdAt ? new Date(x.createdAt).getTime() : 0);
  const pre = [...preBookings].sort((a, b) => t(b) - t(a));
  const out: T[] = [];
  let i = 0;
  for (const row of numbered) {
    while (i < pre.length && t(pre[i]) >= t(row)) out.push(pre[i++]);
    out.push(row);
  }
  while (i < pre.length) out.push(pre[i++]);
  return out;
}
