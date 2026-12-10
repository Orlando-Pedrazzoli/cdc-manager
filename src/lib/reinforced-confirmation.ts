// 📄 src/lib/reinforced-confirmation.ts
// Liberação reforçada (10/12/2026, correções adicionais, P2): o texto que a
// administração escreve para libertar um registo antigo sem data de início.
// Módulo sem dependências do servidor (usado no painel e na reconciliação).

export const REINFORCED_CONFIRMATION = 'NÃO EXISTE';

export function isReinforcedConfirmation(text: string | null | undefined): boolean {
  return (
    (text ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, ' ') === 'NAO EXISTE'
  );
}
