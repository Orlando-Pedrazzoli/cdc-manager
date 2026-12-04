// 📄 scripts/tests/traducao-resiliencia.test.ts
// Correr: npx tsx scripts/tests/traducao-resiliencia.test.ts
// Auditoria 04/12/2026, passo 5: tradução das Novidades com timeouts curtos,
// uma nova tentativa em 503/429 e pausa de 60 s depois de uma falha
// temporária (logs de 03/12: Gemini 503 "high demand" e timeouts de 25 s).
// fetch simulado — nenhuma chamada real.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ABSTRACT_TIMEOUT_MS,
  TITLES_TIMEOUT_MS,
  callTranslator,
  resetTranslatorPause,
  translatorPaused,
} from '../../src/lib/translate-client';

let n = 0;
const test = async (name: string, fn: () => Promise<void>) => {
  resetTranslatorPause();
  await fn();
  n++;
  console.log(`  ✓ ${name}`);
};

const ok = (text: string) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const status = (s: number) => new Response('{"error":"x"}', { status: s });

let calls = 0;
function mockFetch(responses: (() => Promise<Response>)[]) {
  calls = 0;
  globalThis.fetch = (async () => {
    const r = responses[Math.min(calls, responses.length - 1)];
    calls++;
    return r();
  }) as typeof fetch;
}
const quiet = async (fn: () => Promise<void>) => {
  const w = console.warn;
  const e = console.error;
  const logs = { warn: 0, error: 0 };
  console.warn = () => void logs.warn++;
  console.error = () => void logs.error++;
  try {
    await fn();
  } finally {
    console.warn = w;
    console.error = e;
  }
  return logs;
};

async function main() {
  process.env.GEMINI_API_KEY = 'teste';
  delete process.env.GROQ_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;

  await test('timeouts: títulos 8 s, resumo 12 s (antes 25 s)', async () => {
    assert.equal(TITLES_TIMEOUT_MS, 8_000);
    assert.equal(ABSTRACT_TIMEOUT_MS, 12_000);
  });

  await test('sucesso: devolve o texto, uma só chamada', async () => {
    mockFetch([async () => ok('Implantes curtos')]);
    assert.equal(await callTranslator('x', 100, 5_000), 'Implantes curtos');
    assert.equal(calls, 1);
  });

  await test('503 e depois sucesso: nova tentativa resolve, sem pausa', async () => {
    mockFetch([async () => status(503), async () => ok('Periodontite')]);
    assert.equal(await callTranslator('x', 100, 5_000), 'Periodontite');
    assert.equal(calls, 2);
    assert.equal(translatorPaused(), false);
  });

  await test('503 duas vezes: null (original em inglês), 1 aviso, pausa ativa', async () => {
    mockFetch([async () => status(503)]);
    let out: string | null = 'x';
    const logs = await quiet(async () => {
      out = await callTranslator('x', 100, 5_000);
    });
    assert.equal(out, null);
    assert.equal(calls, 2);
    assert.equal(translatorPaused(), true);
    assert.deepEqual(logs, { warn: 1, error: 0 });
  });

  await test('durante a pausa: null imediato, sem chamar o tradutor', async () => {
    mockFetch([async () => status(503)]);
    await quiet(async () => void (await callTranslator('x', 100, 5_000)));
    calls = 0;
    const t0 = Date.now();
    assert.equal(await callTranslator('y', 100, 5_000), null);
    assert.equal(calls, 0);
    assert.ok(Date.now() - t0 < 50);
  });

  await test('timeout: devolve null dentro do prazo e entra em pausa', async () => {
    globalThis.fetch = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      })) as typeof fetch;
    // O temporizador do AbortSignal.timeout não mantém o Node vivo: sem
    // isto o processo de teste terminava a meio (num servidor não acontece)
    const keepAlive = setInterval(() => undefined, 50);
    const t0 = Date.now();
    let out: string | null = 'x';
    try {
      await quiet(async () => {
        out = await callTranslator('x', 100, 300);
      });
    } finally {
      clearInterval(keepAlive);
    }
    assert.equal(out, null);
    assert.ok(Date.now() - t0 < 1_000, `demorou ${Date.now() - t0} ms`);
    assert.equal(translatorPaused(), true);
  });

  await test('chave/modelo inválido (400/403): erro visível, sem pausa nem nova tentativa', async () => {
    mockFetch([async () => status(403)]);
    let out: string | null = 'x';
    const logs = await quiet(async () => {
      out = await callTranslator('x', 100, 5_000);
    });
    assert.equal(out, null);
    assert.equal(calls, 1);
    assert.equal(translatorPaused(), false);
    assert.deepEqual(logs, { warn: 0, error: 1 });
  });

  await test('falha de rede: null e pausa, nunca lança', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    let out: string | null = 'x';
    await quiet(async () => {
      out = await callTranslator('x', 100, 5_000);
    });
    assert.equal(out, null);
    assert.equal(translatorPaused(), true);
  });

  await test('sem chave configurada: null sem chamar ninguém', async () => {
    delete process.env.GEMINI_API_KEY;
    mockFetch([async () => ok('nunca')]);
    assert.equal(await callTranslator('x', 100, 5_000), null);
    assert.equal(calls, 0);
    process.env.GEMINI_API_KEY = 'teste';
  });

  await test('translate.ts usa o cliente com os timeouts por uso', async () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src/lib/translate.ts'), 'utf8');
    assert.ok(src.includes('TITLES_TIMEOUT_MS,\n    );'));
    assert.ok(src.includes('ABSTRACT_TIMEOUT_MS,\n      );'));
    assert.ok(!src.includes('callLLM'));
  });

  console.log(`\n${n} testes passaram (tradução — resiliência)`);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
