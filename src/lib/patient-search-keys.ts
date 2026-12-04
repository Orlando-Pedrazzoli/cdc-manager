// 📄 src/lib/patient-search-keys.ts
// =============================================================================
// CDC Clínicas — Fragmentos indexados para a pesquisa de pacientes
// -----------------------------------------------------------------------------
// Auditoria de desempenho (04/12/2026), passo 2. A pesquisa por PARTE do nome
// ou do telemóvel usava regex sem âncora ("contém"), que nenhum índice
// consegue limitar. Explain em produção (99 811 fichas):
//   · nome raro / sem resultado → 99 811 documentos lidos, 629 ms
//   · parte do telemóvel        → 93 830 chaves lidas, 450 ms
//
// Solução, sem mudar o comportamento:
//   · nameKeys  — trigramas de cada palavra do nome normalizado
//                 (minúsculas, sem acentos): "joão silva" → joa, oao, sil, ilv, lva
//   · phoneKeys — janelas de 6 dígitos do telemóvel
//   · searchName — o nome normalizado (para confirmar o "contém")
// A consulta usa UM fragmento por palavra no índice e confirma depois com a
// mesma regra de sempre: todas as palavras contidas, ordem livre.
// Diferença deliberada: deixa de distinguir acentos ("joao" encontra "João").
//
// Fichas ainda sem fragmentos (antes do script de preenchimento, ou gravadas
// por um caminho que não passe pelo modelo) continuam a ser encontradas pelo
// caminho antigo — nada fica invisível.
//
// Módulo puro (sem Mongo, sem server-only): usado pelo modelo, pela pesquisa,
// pelos scripts e pelos testes.
// =============================================================================

export const NAME_GRAM = 3;
export const PHONE_GRAM = 6;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Minúsculas, sem acentos, só letras/dígitos separados por um espaço */
export function normalizeForSearch(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function grams(s: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + n <= s.length; i++) out.push(s.slice(i, i + n));
  return out;
}

/** Campos derivados do nome (gravar sempre os dois juntos) */
export function nameSearchFields(name: string | null | undefined): {
  searchName: string;
  nameKeys: string[];
} {
  const searchName = normalizeForSearch(name);
  const keys = new Set<string>();
  for (const w of searchName.split(' ')) {
    if (w.length >= NAME_GRAM) for (const g of grams(w, NAME_GRAM)) keys.add(g);
  }
  return { searchName, nameKeys: [...keys] };
}

/** Janelas de 6 dígitos do telemóvel ([] sem telemóvel ou curto demais) */
export function phoneSearchKeys(phone: string | null | undefined): string[] {
  const digits = (phone ?? '').replace(/\D/g, '');
  return [...new Set(grams(digits, PHONE_GRAM))];
}

// Letras frequentes em nomes portugueses: um trigrama só com estas é pouco
// seletivo ("ana", "ria"); um com letras raras é muito ("vez", "xav").
const COMMON = new Set('aeiosrnmldtcu');

function gramScore(g: string): number {
  let s = 0;
  for (const c of g) s += COMMON.has(c) ? 1 : 4;
  return s;
}

/** O trigrama provavelmente mais raro da palavra (empate: o último) */
export function selectiveGram(word: string): string {
  let best = word.slice(0, NAME_GRAM);
  let bestScore = -1;
  for (const g of grams(word, NAME_GRAM)) {
    const sc = gramScore(g);
    if (sc >= bestScore) {
      best = g;
      bestScore = sc;
    }
  }
  return best;
}

/**
 * Cláusulas $or para o NOME. Com pelo menos uma palavra de 3+ letras:
 *   1. caminho indexado (nameKeys + confirmação em searchName);
 *   2. caminho antigo, só para fichas ainda sem fragmentos.
 * Só palavras curtas ("jo", "da"): caminho antigo (muitos resultados, a
 * consulta pára cedo nos primeiros por n.º de processo).
 */
export function nameSearchClauses(term: string): Record<string, unknown>[] {
  const raw = term.split(/\s+/).filter(Boolean);
  if (!raw.length) return [];
  const legacyWords = raw.map(w => ({ name: { $regex: escapeRegex(w), $options: 'i' } }));
  const legacy = legacyWords.length === 1 ? legacyWords[0] : { $and: legacyWords };

  const words = normalizeForSearch(term).split(' ').filter(Boolean);
  const long = words.filter(w => w.length >= NAME_GRAM);
  if (!long.length) return [legacy];

  // Um fragmento por palavra longa, o mais seletivo primeiro (é esse que o
  // planeador usa para os limites do índice)
  const keys = [...new Set(long.map(selectiveGram))].sort((a, b) => gramScore(b) - gramScore(a));
  const contains = words.map(w => ({ searchName: { $regex: escapeRegex(w) } }));
  const indexed: Record<string, unknown> = {
    nameKeys: keys.length === 1 ? keys[0] : { $all: keys },
    ...(contains.length === 1 ? contains[0] : { $and: contains }),
  };
  return [indexed, { nameKeys: { $exists: false }, ...legacy }];
}

/** Cláusulas $or para PARTE do telemóvel (≥ 6 dígitos) */
export function phoneSearchClauses(digits: string): Record<string, unknown>[] {
  if (digits.length < PHONE_GRAM) return [];
  const re = { $regex: escapeRegex(digits) };
  return [
    // Os últimos 6 dígitos escritos: o início ("351 91…") é comum a quase todos
    { phoneKeys: digits.slice(-PHONE_GRAM), phone: re },
    { phoneKeys: { $exists: false }, phone: re },
  ];
}

/**
 * Para os hooks do modelo: dado um update ($set / campos no topo / $unset),
 * devolve os $set derivados a acrescentar, ou null se o update não mexe no
 * nome nem no telemóvel.
 */
export function derivedSearchSet(update: Record<string, unknown>): Record<string, unknown> | null {
  const set = (update.$set ?? {}) as Record<string, unknown>;
  const unset = (update.$unset ?? {}) as Record<string, unknown>;
  const pick = (k: string): { has: boolean; value: unknown } => {
    if (k in set) return { has: true, value: set[k] };
    if (k in update && !k.startsWith('$')) return { has: true, value: update[k] };
    if (k in unset) return { has: true, value: null };
    return { has: false, value: undefined };
  };
  const out: Record<string, unknown> = {};
  const name = pick('name');
  if (name.has) Object.assign(out, nameSearchFields(name.value as string | null));
  const phone = pick('phone');
  if (phone.has) out.phoneKeys = phoneSearchKeys(phone.value as string | null);
  return Object.keys(out).length ? out : null;
}

// -----------------------------------------------------------------------------
// N.º de processo (desempenho 2c, 04/12/2026). O índice do n.º de processo é
// PARCIAL ({ processNumber: { $type: 'number' } }, por causa das pré-marcações
// sem número) e o MongoDB só o usa quando a consulta garante essa condição.
// Explain em produção: listagem, pesquisa "1234", próximo n.º e pesquisa do
// médico liam as ~99 800 fichas (200–550 ms cada). Dados confirmados a 04/12:
// ficha com número ⇔ ficha não provisória (0 exceções nos dois sentidos) —
// acrescentar a condição não esconde nenhuma ficha.
// -----------------------------------------------------------------------------
export const HAS_PROCESS_NUMBER = { $type: 'number' } as const;

/** Cláusula de pesquisa por n.º de processo que pode usar o índice parcial */
export function processNumberClause(n: number | readonly number[]): Record<string, unknown> {
  return {
    processNumber:
      typeof n === 'number'
        ? { $eq: n, ...HAS_PROCESS_NUMBER }
        : { $in: [...n], ...HAS_PROCESS_NUMBER },
  };
}

/** Fichas numeradas (não provisórias), ordenáveis pelo índice do n.º */
export function numberedPatientsFilter(filter: Record<string, unknown>): Record<string, unknown> {
  return { ...filter, provisional: { $ne: true }, processNumber: HAS_PROCESS_NUMBER };
}

/** Último n.º da numeração normal (abaixo da faixa da Buraca) */
export function lastProcessNumberFilter(reservedFrom: number): Record<string, unknown> {
  return { processNumber: { ...HAS_PROCESS_NUMBER, $lt: reservedFrom } };
}
