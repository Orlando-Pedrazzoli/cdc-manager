// 📄 src/lib/translate-client.ts
// =============================================================================
// CDC Clínicas — Chamada HTTP ao tradutor (Gemini / Groq / Anthropic)
// -----------------------------------------------------------------------------
// Auditoria 04/12/2026, passo 5. Logs de 03/12: o Gemini respondeu 503
// ("high demand", picos temporários) e houve timeouts de 25 s — um médico
// clicou num resumo, esperou 25 s e recebeu o original em inglês; cada falha
// deixava dezenas de linhas de erro nos logs. Agora:
//   · timeout por uso (títulos 8 s — aparecem em inglês enquanto esperam;
//     resumo 12 s — o médico está à espera);
//   · 503/429: UMA nova tentativa após 700 ms (os picos costumam passar);
//   · falha temporária (503/429 repetido, 5xx, timeout, rede) → pausa de
//     60 s: durante a pausa devolve null logo (original em inglês), em vez de
//     cada visita esperar outra vez pelo timeout;
//   · logs: falha temporária = 1 linha de aviso; configuração (400/401/403,
//     modelo inexistente) = erro, para ser visto e corrigido.
// Sem SDK, sem dependências; sem Next (testável com fetch simulado).
// Nunca lança: devolve o texto traduzido ou null.
// =============================================================================

export const SYSTEM_PROMPT =
  'És um tradutor especializado em medicina dentária. Traduz do inglês para PORTUGUÊS EUROPEU (Portugal), com terminologia clínica corrente entre médicos dentistas portugueses. Mantém siglas consagradas (RCT, CAD/CAM, CBCT), nomes de materiais e valores numéricos. Não acrescentes comentários nem explicações.';

export const TITLES_TIMEOUT_MS = 8_000;
export const ABSTRACT_TIMEOUT_MS = 12_000;
export const RETRY_DELAY_MS = 700;
export const COOLDOWN_MS = 60_000;

export type Provider = 'gemini' | 'groq' | 'anthropic' | null;

// Fornecedor escolhido pela chave presente (ordem: grátis primeiro):
//   GEMINI_API_KEY   → Google Gemini Flash (free tier, sem cartão)
//   GROQ_API_KEY     → Groq / Llama 3.3 70B (free tier, sem cartão)
//   ANTHROPIC_API_KEY→ Claude Haiku (pago, cêntimos)
export function provider(): Provider {
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.GROQ_API_KEY) return 'groq';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  return null;
}

// Pausa por instância (cada função da Vercel tem a sua): suficiente para não
// repetir o timeout em todas as visitas seguintes durante um pico
let unavailableUntil = 0;
export function translatorPaused(now = Date.now()): boolean {
  return now < unavailableUntil;
}
/** Só para testes */
export function resetTranslatorPause(): void {
  unavailableUntil = 0;
}
function pause(reason: string): void {
  unavailableUntil = Date.now() + COOLDOWN_MS;
  console.warn(`[translate] indisponível (${reason}) — original em inglês durante ${COOLDOWN_MS / 1000} s`);
}

type Request = { url: string; init: RequestInit; parse: (json: unknown) => string | null };

function buildRequest(p: Exclude<Provider, null>, user: string, maxTokens: number): Request {
  if (p === 'gemini') {
    const model = process.env.TRANSLATE_MODEL ?? 'gemini-3.6-flash';
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: {
            // Modelos Gemini 2.5+/3.x "pensam" por defeito e o raciocínio
            // gasta tokens de saída — para tradução é desperdício e pode
            // devolver texto vazio. Sem raciocínio + margem folgada.
            maxOutputTokens: Math.max(maxTokens, 8192),
            temperature: 0.2,
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      },
      parse: json => {
        const j = json as {
          candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
          promptFeedback?: { blockReason?: string };
        };
        const text = (j.candidates?.[0]?.content?.parts ?? []).map(x => x.text ?? '').join('').trim();
        if (!text) {
          console.warn(
            '[translate] gemini resposta vazia:',
            JSON.stringify({ finishReason: j.candidates?.[0]?.finishReason, blockReason: j.promptFeedback?.blockReason }),
          );
          return null;
        }
        return text;
      },
    };
  }
  if (p === 'groq') {
    return {
      url: 'https://api.groq.com/openai/v1/chat/completions',
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.GROQ_API_KEY}` },
        body: JSON.stringify({
          model: process.env.TRANSLATE_MODEL ?? 'llama-3.3-70b-versatile',
          max_tokens: maxTokens,
          temperature: 0.2,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: user },
          ],
        }),
      },
      parse: json =>
        (json as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content?.trim() || null,
    };
  }
  return {
    url: 'https://api.anthropic.com/v1/messages',
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY as string,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: process.env.TRANSLATE_MODEL ?? 'claude-haiku-4-5-20251001',
        max_tokens: maxTokens,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: user }],
      }),
    },
    parse: json =>
      ((json as { content?: { type: string; text?: string }[] }).content ?? [])
        .map(c => (c.type === 'text' ? (c.text ?? '') : ''))
        .join('')
        .trim() || null,
  };
}

const TRANSIENT_RETRY = new Set([429, 503]);
const isTimeout = (e: unknown) =>
  e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');

/** Texto traduzido, ou null (sem chave, em pausa, falha). Nunca lança. */
export async function callTranslator(user: string, maxTokens: number, timeoutMs: number): Promise<string | null> {
  const p = provider();
  if (!p || translatorPaused()) return null;
  const req = buildRequest(p, user, maxTokens);
  const deadline = Date.now() + timeoutMs;

  for (let attempt = 0; attempt < 2; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) {
      pause(`${p} timeout`);
      return null;
    }
    try {
      const res = await fetch(req.url, { ...req.init, signal: AbortSignal.timeout(left) });
      if (res.ok) return req.parse(await res.json());
      const body = (await res.text().catch(() => '')).slice(0, 200).replace(/\s+/g, ' ');
      if (TRANSIENT_RETRY.has(res.status) && attempt === 0 && deadline - Date.now() > RETRY_DELAY_MS) {
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      if (res.status >= 500 || TRANSIENT_RETRY.has(res.status)) {
        pause(`${p} ${res.status}`);
        return null;
      }
      // 400/401/403/404: configuração (chave, modelo) — tem de ser visto
      console.error(`[translate] ${p} ${res.status}: ${body}`);
      return null;
    } catch (e) {
      pause(isTimeout(e) ? `${p} timeout ${Math.round(timeoutMs / 1000)} s` : `${p} rede: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  }
  return null;
}
