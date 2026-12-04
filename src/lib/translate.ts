// 📄 src/lib/translate.ts
// =============================================================================
// CDC Clínicas — Tradução EN → PT-PT de conteúdo científico (Novidades)
// -----------------------------------------------------------------------------
// Sem SDK — chamadas HTTP diretas ao fornecedor que tiver chave configurada
// (Gemini free tier por defeito; ver lib/translate-client.ts). Cache de 7 dias por
// conteúdo (unstable_cache, chave = hash do texto) — o mesmo artigo nunca se
// traduz duas vezes. Sem nenhuma chave, devolve null e a página mostra o
// original em inglês (nunca falha por causa disto).
// Terminologia: pede-se português europeu e termos clínicos consagrados
// (ex.: "implante", "periodontite", "ensaio clínico aleatorizado").
// =============================================================================

import { createHash } from 'node:crypto';
import { unstable_cache } from 'next/cache';
import { createBatcher } from './batcher';
import {
  ABSTRACT_TIMEOUT_MS,
  TITLES_TIMEOUT_MS,
  callTranslator,
  provider,
} from './translate-client';

// Chamada HTTP, timeouts, nova tentativa e pausa: lib/translate-client.ts
// (auditoria 04/12/2026, passo 5)

const hash = (s: string) =>
  createHash('sha1').update(s).digest('hex').slice(0, 16);

class TranslateFailed extends Error {}

/**
 * Lê o array JSON devolvido pelo tradutor (tolera ```json e texto à volta).
 * Devolve null se não for exatamente `expected` strings.
 */
export function parseTitleArray(
  out: string,
  expected: number,
): string[] | null {
  const m = out.match(/\[[\s\S]*\]/);
  if (!m) return null;
  let arr: unknown;
  try {
    arr = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (
    !Array.isArray(arr) ||
    arr.length !== expected ||
    !arr.every(x => typeof x === 'string' && x.trim() !== '')
  ) {
    return null;
  }
  return (arr as string[]).map(x => x.trim());
}

// Os títulos que ainda não estão em cache juntam-se numa só chamada ao
// tradutor (lib/batcher). A janela dá tempo às leituras de cache em paralelo.
const translateBatch = createBatcher<string, string>(
  async titles => {
    const numbered = titles.map((t, i) => `${i + 1}. ${t}`).join('\n');
    const out = await callTranslator(
      `Traduz cada título abaixo. Responde APENAS com um array JSON de strings, na mesma ordem, sem numeração e sem texto fora do JSON:\n\n${numbered}`,
      2500,
      TITLES_TIMEOUT_MS,
    );
    if (!out) throw new TranslateFailed('sem resposta');
    const arr = parseTitleArray(out, titles.length);
    if (!arr) throw new TranslateFailed('resposta inválida');
    return arr;
  },
  { windowMs: 60, maxSize: 30 },
);

/** Um título, com cache própria de 7 dias (chave = hash do texto). */
function translateTitle(title: string): Promise<string> {
  return unstable_cache(
    () => translateBatch(title),
    ['pubmed-title-pt-v3', hash(title)],
    { revalidate: 7 * 24 * 3600 },
  )();
}

/**
 * Traduz N títulos; devolve na mesma ordem, com null onde não foi possível.
 * Cache POR TÍTULO: o mesmo artigo aparece em vários filtros (semana/mês,
 * tema/tipo) e só é traduzido uma vez; quando entra um artigo novo na lista
 * traduz-se só esse. Os que faltam saem numa única chamada.
 * IMPORTANTE: a função cacheada LANÇA em caso de falha — o unstable_cache
 * não guarda erros, por isso uma falha (modelo indisponível, quota) nunca
 * fica 7 dias em cache.
 */
export async function translateTitles(
  titles: string[],
): Promise<(string | null)[]> {
  const settled = await Promise.allSettled(titles.map(translateTitle));
  const failed = settled.find(r => r.status === 'rejected');
  if (failed) {
    const reason = (failed as PromiseRejectedResult).reason;
    console.warn(
      '[translate] títulos em inglês:',
      reason instanceof Error ? reason.message : reason,
    );
  }
  return settled.map(r => (r.status === 'fulfilled' ? r.value : null));
}

/** Traduz um abstract (texto corrido) — cache por pmid; falhas não ficam em cache */
export async function translateAbstract(
  pmid: string,
  text: string,
): Promise<string | null> {
  const run = unstable_cache(
    async () => {
      const out = await callTranslator(
        `Traduz o resumo científico abaixo, mantendo a estrutura (parágrafos / secções como Objetivo, Métodos, Resultados, Conclusões quando existirem). Responde só com a tradução.\n\n${text}`,
        2000,
        ABSTRACT_TIMEOUT_MS,
      );
      if (!out) throw new TranslateFailed('sem resposta');
      return out;
    },
    ['pubmed-abstract-pt-v2', pmid, hash(text)],
    { revalidate: 7 * 24 * 3600 },
  );
  try {
    return await run();
  } catch (e) {
    console.warn('[translate] resumo em inglês:', e instanceof Error ? e.message : e);
    return null;
  }
}

export const translationEnabled = () => provider() !== null;
