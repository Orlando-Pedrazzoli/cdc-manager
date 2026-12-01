// 📄 src/lib/template-search.ts
// =============================================================================
// CDC Clínicas — "Emitir documento": procurar o modelo pelo nome
// -----------------------------------------------------------------------------
// Pedido do Victor (30/11/2026): "Filtro para digitar o documento que o médico
// quer." Regra pura (testada em scripts/tests/pedidos-whatsapp-30-11.test.ts):
// sem acentos nem maiúsculas, e todas as palavras escritas têm de aparecer no
// título ou no nome da pasta — "consent impl" encontra "Consentimento —
// Implantes". Texto vazio devolve tudo.
// =============================================================================

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

export function filterTemplatesByText<T extends { title: string }>(
  templates: T[],
  text: string,
  folderLabel: (t: T) => string = () => '',
): T[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return templates;
  return templates.filter(t => {
    const hay = fold(`${t.title} ${folderLabel(t)}`);
    return words.every(w => hay.includes(w));
  });
}
