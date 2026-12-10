// 📄 scripts/tests/moloni-associacao-https-10-12.test.ts
// Correções adicionais de segurança Moloni (10/12/2026). Testes SEM base de
// dados nem Moloni real. A exclusividade da associação com concorrência real
// está em scripts/integracao/moloni-emissao-concorrencia.ts (cenários T–AD).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

Object.assign(process.env, {
  MOLONI_CLIENT_ID: 't',
  MOLONI_CLIENT_SECRET: 't',
  MOLONI_USERNAME: 't',
  MOLONI_PASSWORD: 't',
  MOLONI_COMPANY_ID: '1',
  MOLONI_DOCUMENT_SETS: JSON.stringify({ colombo: 77 }),
  MOLONI_CATEGORY_ID: '1',
  MOLONI_UNIT_ID: '1',
  MOLONI_EMISSION: 'on',
  MOLONI_PAYMENT_METHODS: JSON.stringify({ cash: 1 }),
});

const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%fake\n');
let handler: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;
const requested: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  requested.push(url);
  if (!handler) throw new Error('fetch inesperado: ' + url);
  return handler(url, init);
}) as typeof fetch;
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });
const pdfRes = () => new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } });

(async () => {
  const em = await import('../../src/lib/moloni-emission');
  const link = await import('../../src/models/MoloniDocumentLink');
  const rc = await import('../../src/lib/reinforced-confirmation');
  const pdf = await import('../../src/lib/invoice-pdf');

  // ===== P2: registos sem datas ==============================================
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms);
  const Q = em.RELEASE_QUARANTINE_MS;
  const LOCK = em.EMISSION_LOCK_MS;
  const R = 'reconciliation_required';
  const d = (s: Parameters<typeof em.releaseDecision>[0]) => em.releaseDecision(s, now);

  // sem startedAt e sem sentAt → nunca liberta por omissão
  assert.deepEqual(d({ state: R }), { allowed: false, reason: 'unknown-start' });
  assert.deepEqual(d({ state: R, startedAt: null }), { allowed: false, reason: 'unknown-start' });
  assert.deepEqual(d({ state: 'processing' }), { allowed: false, reason: 'unknown-start' }, 'processing sem datas (expirado)');
  // sem startedAt mas com sentAt → quarentena desde sentAt (data real)
  const s1 = d({ state: R, sentAt: ago(60_000) });
  assert.equal(!s1.allowed && s1.reason, 'quarantine');
  assert.equal(!s1.allowed && s1.until?.getTime(), now - 60_000 + Q);
  assert.deepEqual(d({ state: R, sentAt: ago(Q + 1) }), { allowed: true });
  // com startedAt e sem sentAt → quarentena desde startedAt (inalterado)
  const s2 = d({ state: R, startedAt: ago(LOCK + 1) });
  assert.equal(!s2.allowed && s2.reason, 'quarantine');
  assert.deepEqual(d({ state: R, startedAt: ago(Q + 1) }), { allowed: true });
  // com as duas: conta do início (inalterado)
  const s3 = d({ state: R, startedAt: ago(Q - 1000), sentAt: ago(1000) });
  assert.equal(!s3.allowed && s3.reason, 'quarantine');
  assert.deepEqual(d({ state: R, startedAt: ago(Q + 1), sentAt: ago(1000) }), { allowed: true });
  // registo novo que nunca chegou ao envio (sentAt null explícito): inalterado
  assert.deepEqual(d({ state: 'processing', startedAt: ago(LOCK + 1), sentAt: null }), { allowed: true });
  // ativo: nunca
  assert.deepEqual(d({ state: 'processing', startedAt: ago(1000), sentAt: ago(500) }), { allowed: false, reason: 'active' });
  // com createdDocumentId: nunca, com ou sem datas
  assert.deepEqual(d({ state: R, createdDocumentId: 9 }), { allowed: false, reason: 'created' });
  assert.deepEqual(d({ state: R, startedAt: ago(10 * Q), sentAt: ago(10 * Q), createdDocumentId: 9 }), { allowed: false, reason: 'created' });

  // painel: registo antigo sem datas pede liberação reforçada
  const items = em.pendingReconciliations(
    {
      moloniDocumentId: null,
      moloniEmission: { state: R },
      payments: [
        { _id: 'p1', amountCents: 100, moloniReceiptState: R, moloniReceiptSentAt: ago(1000) },
        { _id: 'p2', amountCents: 100, moloniReceiptState: R, moloniReceiptCreatedDocumentId: 5 },
      ],
    },
    now,
  );
  assert.deepEqual(
    items.map(i => [i.key, i.needsReinforced, !!i.releaseFrom, i.created]),
    [
      ['invoice', true, false, false],
      ['receipt-p1', false, true, false],
      ['receipt-p2', false, false, true],
    ],
  );

  // confirmação escrita
  for (const ok of ['NÃO EXISTE', 'não existe', ' nao  existe ', 'NAO EXISTE']) assert.equal(rc.isReinforcedConfirmation(ok), true, ok);
  for (const bad of ['', 'sim', 'NÃO', 'existe', 'NÃO EXISTE!', null, undefined]) assert.equal(rc.isReinforcedConfirmation(bad), false, String(bad));
  assert.equal(em.isReinforcedConfirmation, rc.isReinforcedConfirmation);

  // ===== P1: chave única ======================================================
  assert.equal(link.moloniLinkKey(1, 'receipt', 42), '1:receipt:42');
  assert.notEqual(link.moloniLinkKey(1, 'receipt', 42), link.moloniLinkKey(2, 'receipt', 42), 'empresas diferentes');
  assert.notEqual(link.moloniLinkKey(1, 'receipt', 42), link.moloniLinkKey(1, 'creditNote', 42), 'tipos diferentes');
  for (const [co, id] of [[0, 1], [1, 0], [-1, 1], [1, 1.5], [Number.NaN, 1]] as [number, number][])
    assert.throws(() => link.moloniLinkKey(co, 'receipt', id));

  const emSrc = readFileSync('src/lib/moloni-emission.ts', 'utf8');
  const linkSrc = emSrc.slice(emSrc.indexOf('export async function linkMoloniDocumentExclusively'), emSrc.indexOf('export async function reconcileEmission'));
  assert.ok(linkSrc.includes('session.withTransaction('), 'registo + associação na mesma transação');
  assert.ok(linkSrc.indexOf('MoloniDocumentLink.create(') < linkSrc.indexOf('o.apply(session)'), 'registo único antes da associação');
  assert.ok(linkSrc.includes('o.historicallyTaken(session)'), 'histórico verificado também dentro da transação');
  const rcSrc = emSrc.slice(emSrc.indexOf('// --- RECIBO'), emSrc.indexOf('// --- NOTA DE CRÉDITO'));
  const ncSrc = emSrc.slice(emSrc.indexOf('// --- NOTA DE CRÉDITO'), emSrc.indexOf('export interface PendingReconciliation'));
  assert.ok(rcSrc.includes("kind: 'receipt'") && rcSrc.includes('linkMoloniDocumentExclusively('), 'recibos pelo registo único');
  assert.ok(ncSrc.includes("kind: 'creditNote'") && ncSrc.includes('linkMoloniDocumentExclusively('), 'NC pelo registo único');
  // sem índices novos: a unicidade é o _id
  const modelSrc = readFileSync('src/models/MoloniDocumentLink.ts', 'utf8');
  assert.ok(!/\.index\(|unique:\s*true|index:\s*true/.test(modelSrc), 'o modelo não declara índices');
  assert.ok(modelSrc.includes("import './_sem-indices-automaticos'"));

  // ===== Preservação: a emissão não mudou ==========================================
  for (const fn of ['export async function emitInvoiceFor', 'export async function emitCreditNoteFor', 'export async function emitPendingReceipts'])
    assert.ok(emSrc.includes(fn), fn);
  assert.equal(em.EMISSION_LOCK_MS, 180_000);
  assert.equal(em.SEND_DEADLINE_MS, 145_000);
  assert.equal(em.RELEASE_QUARANTINE_MS, 15 * 60_000);

  // ===== P2: PDF só por HTTPS ==================================================
  const page = 'https://www.moloni.pt/downloads/index.php?action=getDownloadPage&h=1';
  assert.equal(pdf.isMoloniHost(page), true, 'HTTPS legítimo');
  assert.equal(pdf.isMoloniHost('https://plugins.moloni.pt/x'), true, 'subdomínio HTTPS');
  assert.equal(pdf.isMoloniHost('http://www.moloni.pt/downloads/x'), false, 'HTTP do Moloni');
  assert.equal(pdf.isMoloniHost('https://moloni.pt.evil.com/x'), false);
  assert.equal(pdf.isMoloniHost('https://evilmoloni.pt/x'), false);
  assert.equal(pdf.isMoloniHost('https://moloni-pdf.com/x'), false, 'externo com "moloni" no nome');
  assert.equal(pdf.isMoloniHost('https://user:pw@www.moloni.pt/x'), false, 'credenciais no URL');
  assert.equal(pdf.isMoloniHost('ftp://www.moloni.pt/x'), false);

  // HTTP: nem chega a pedir
  handler = async () => pdfRes();
  requested.length = 0;
  await assert.rejects(pdf.fetchMoloniPdf('http://www.moloni.pt/downloads/x'), /sem HTTPS/);
  assert.equal(requested.length, 0);
  // PDF válido direto
  assert.deepEqual(await pdf.fetchMoloniPdf(page), pdfBytes);
  // HTML intermediário válido → PDF (link relativo resolve em HTTPS)
  const html = `<html><a href="index.php?action=getDownload&amp;h=1">Descarregar</a></html>`;
  requested.length = 0;
  handler = async url => (url.includes('getDownloadPage') ? new Response(html, { headers: { 'content-type': 'text/html' } }) : pdfRes());
  assert.deepEqual(await pdf.fetchMoloniPdf(page), pdfBytes);
  assert.ok(requested.every(u => u.startsWith('https://www.moloni.pt/')), requested.join(' '));
  // redirecionamento HTTPS → HTTPS (Moloni): segue
  requested.length = 0;
  handler = async url => (url === page ? redirect('https://files.moloni.pt/doc.pdf') : pdfRes());
  assert.deepEqual(await pdf.fetchMoloniPdf(page), pdfBytes);
  assert.deepEqual(requested, [page, 'https://files.moloni.pt/doc.pdf']);
  // redirecionamento HTTPS → HTTP: recusado ANTES de pedir o HTTP
  requested.length = 0;
  handler = async url => (url === page ? redirect('http://www.moloni.pt/doc.pdf') : pdfRes());
  await assert.rejects(pdf.fetchMoloniPdf(page), /para HTTP/);
  assert.deepEqual(requested, [page], 'o destino HTTP não foi pedido');
  // redirecionamento relativo com esquema http (//host) → mantém https
  requested.length = 0;
  handler = async url => (url === page ? redirect('//www.moloni.pt/doc.pdf') : pdfRes());
  assert.deepEqual(await pdf.fetchMoloniPdf(page), pdfBytes);
  assert.equal(requested[1], 'https://www.moloni.pt/doc.pdf');
  // redirecionamento para domínio externo: recusado antes de pedir
  requested.length = 0;
  handler = async url => (url === page ? redirect('https://exemplo.com/doc.pdf', 301) : pdfRes());
  await assert.rejects(pdf.fetchMoloniPdf(page), /fora do Moloni/);
  assert.deepEqual(requested, [page]);
  // na página HTML, link absoluto HTTP: recusado
  requested.length = 0;
  handler = async url =>
    url === page ? new Response(`<a href="http://www.moloni.pt/dl.pdf">Descarregar</a>`, { headers: { 'content-type': 'text/html' } }) : pdfRes();
  await assert.rejects(pdf.fetchMoloniPdf(page));
  assert.ok(!requested.some(u => u.startsWith('http:')), 'pediu por HTTP');
  // redirecionamentos a mais
  handler = async url => redirect(url + 'x');
  await assert.rejects(pdf.fetchMoloniPdf(page), /demasiadas vezes/);
  // URL final (defesa) fora do Moloni
  handler = async () => {
    const r = pdfRes();
    Object.defineProperty(r, 'url', { value: 'http://www.moloni.pt/doc.pdf' });
    return r;
  };
  await assert.rejects(pdf.fetchMoloniPdf(page), /para HTTP/);
  // Content-Type incorreto
  handler = async () => new Response('x', { headers: { 'content-type': 'image/png' } });
  await assert.rejects(pdf.fetchMoloniPdf(page), /conteúdo inesperado/);
  // PDF acima do limite
  handler = async () => new Response(pdfBytes, { headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.PDF_MAX_BYTES + 1) } });
  await assert.rejects(pdf.fetchMoloniPdf(page), /grande demais/);
  assert.equal(pdf.PDF_MAX_BYTES, 8 * 1024 * 1024);
  assert.equal(pdf.PDF_FETCH_TIMEOUT_MS, 20_000);
  // timeout (com redirecionamento pelo meio: o prazo é o total)
  handler = (url, init) =>
    url === page
      ? Promise.resolve(redirect('https://files.moloni.pt/lento.pdf'))
      : new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
  const keepAlive = setInterval(() => undefined, 1000);
  const t0 = Date.now();
  await assert.rejects(pdf.fetchMoloniPdf(page, 80), /a tempo/);
  clearInterval(keepAlive);
  assert.ok(Date.now() - t0 < 2000);
  // o pedido usa redirect manual (cada destino validado antes)
  assert.ok(readFileSync('src/lib/invoice-pdf.ts', 'utf8').includes("redirect: 'manual'"));
  handler = null;

  console.log('moloni-associacao-https-10-12: ok');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
