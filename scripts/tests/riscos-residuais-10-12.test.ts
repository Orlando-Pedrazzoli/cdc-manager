// 📄 scripts/tests/riscos-residuais-10-12.test.ts
// Riscos residuais de produção (10/12/2026, 2.ª passagem). Testes SEM base de
// dados nem Moloni real (o fetch é simulado). O lock, o fencing e a
// concorrência contra um MongoDB a sério estão em
// scripts/integracao/moloni-emissao-concorrencia.ts (cenários G–S).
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

type Reply = { status?: number; body?: unknown; throws?: boolean };
let plan: Record<string, Reply> = {};
const sent: string[] = [];
let pdfHandler: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith('https://api.moloni.pt/v1/')) {
    if (!pdfHandler) throw new Error('fetch inesperado: ' + url);
    return pdfHandler(url, init);
  }
  const ep = url.replace('https://api.moloni.pt/v1/', '').split('/?')[0].replace(/\/$/, '');
  sent.push(ep);
  const r = plan[ep] ?? (ep.startsWith('grant') ? { body: { access_token: 'x', expires_in: 3600 } } : { body: [] });
  if (r.throws) throw new TypeError('fetch failed');
  return new Response(JSON.stringify(r.body ?? null), { status: r.status ?? 200 });
}) as typeof fetch;

const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%fake\n');

(async () => {
  const m = await import('../../src/lib/moloni');
  const em = await import('../../src/lib/moloni-emission');
  const pdf = await import('../../src/lib/invoice-pdf');

  // --- token: falha = nada enviado (antes era "resultado incerto") -------------
  plan = { 'grant': { throws: true } };
  await assert.rejects(m.moloni('x/y'), (e: unknown) => e instanceof m.MoloniNotSentError && !m.isUnknownOutcome(e));
  plan = { 'grant': { status: 401, body: { error: 'invalid' } } };
  await assert.rejects(m.moloni('x/y'), (e: unknown) => e instanceof m.MoloniNotSentError);
  plan = {};
  assert.equal(m.isUnknownOutcome(new m.MoloniNotSentError('x')), false);
  assert.equal(m.isUnknownOutcome(new m.MoloniUnknownOutcomeError('x')), true);
  assert.equal(m.isUnknownOutcome(new Error('outro')), true, 'erro sem classe continua incerto (seguro)');
  const tokenSrc = readFileSync('src/lib/moloni.ts', 'utf8');
  assert.ok(tokenSrc.includes('signal: AbortSignal.timeout(MOLONI_TOKEN_TIMEOUT_MS)'), 'token com timeout');

  // --- fencing: se beforeCreate lança, o pedido de criação NÃO sai ------------
  const refuse = async () => {
    throw new m.MoloniNotSentError('perdeu o direito');
  };
  plan = { 'products/getByReference': { body: [{ product_id: 9, reference: 'R' }] } };
  sent.length = 0;
  await assert.rejects(
    m.insertInvoice({ clinicSlug: 'colombo', customerId: 5, date: '2026-12-10', lines: [{ reference: 'R', name: 'Ato', priceCents: 1000, qty: 1 }], beforeCreate: refuse }),
    (e: unknown) => e instanceof m.MoloniNotSentError,
  );
  assert.ok(!sent.includes('invoices/insert'), 'fatura: nada enviado depois de perder o direito');
  sent.length = 0;
  await assert.rejects(
    m.insertReceipt({ clinicSlug: 'colombo', customerId: 5, date: '2026-12-10', invoiceDocumentId: 1, method: 'cash', valueCents: 100, beforeCreate: refuse }),
    (e: unknown) => e instanceof m.MoloniNotSentError,
  );
  assert.ok(!sent.includes('receipts/insert'), 'recibo: nada enviado');
  plan = { 'documents/getOne': { body: { products: [{ document_product_id: 3, product_id: 9, name: 'A', price: 10, qty: 1, order: 0 }] } } };
  sent.length = 0;
  await assert.rejects(
    m.insertCreditNote({ clinicSlug: 'colombo', customerId: 5, date: '2026-12-10', associatedDocumentId: 1, totalCents: 1000, credit: { kind: 'lines', lineIndexes: [0] }, beforeCreate: refuse }),
    (e: unknown) => e instanceof m.MoloniNotSentError,
  );
  assert.ok(!sent.includes('creditNotes/insert'), 'NC: nada enviado');
  // o fencing corre DEPOIS da preparação e IMEDIATAMENTE antes do insert
  let order: string[] = [];
  sent.length = 0;
  plan = {
    'documents/getOne': { body: { products: [{ document_product_id: 3, product_id: 9, name: 'A', price: 10, qty: 1, order: 0 }] } },
    'creditNotes/insert': { body: { valid: 1, document_id: 88 } },
  };
  const r = await m.insertCreditNote({
    clinicSlug: 'colombo', customerId: 5, date: '2026-12-10', associatedDocumentId: 1, totalCents: 1000,
    credit: { kind: 'lines', lineIndexes: [0] },
    beforeCreate: async () => { order = [...sent]; },
  });
  assert.equal(r.documentId, 88);
  assert.ok(order.includes('documents/getOne') && !order.includes('creditNotes/insert'), 'fencing entre a preparação e o insert');
  // preparação da NC falha (rede a ler a fatura) → não enviado, não incerto
  plan = { 'documents/getOne': { throws: true } };
  sent.length = 0;
  await assert.rejects(
    m.insertCreditNote({ clinicSlug: 'colombo', customerId: 5, date: '2026-12-10', associatedDocumentId: 1, totalCents: 1000, credit: { kind: 'lines', lineIndexes: [0] } }),
    (e: unknown) => e instanceof m.MoloniNotSentError && !m.isUnknownOutcome(e),
  );
  assert.ok(!sent.includes('creditNotes/insert'));
  // NC: Moloni cria mas a resposta cai → incerto
  plan = {
    'documents/getOne': { body: { products: [{ document_product_id: 3, product_id: 9, name: 'A', price: 10, qty: 1, order: 0 }] } },
    'creditNotes/insert': { throws: true },
  };
  await assert.rejects(
    m.insertCreditNote({ clinicSlug: 'colombo', customerId: 5, date: '2026-12-10', associatedDocumentId: 1, totalCents: 1000, credit: { kind: 'lines', lineIndexes: [0] } }),
    (e: unknown) => m.isUnknownOutcome(e),
  );

  // --- regras puras: lock, envio, quarentena ----------------------------------
  const now = Date.now();
  const LOCK = em.EMISSION_LOCK_MS;
  assert.equal(LOCK, 180_000, 'o prazo de 3 min mantém-se (não foi só aumentado)');
  assert.ok(em.SEND_DEADLINE_MS <= LOCK - m.MOLONI_TIMEOUT_MS, 'o pedido acaba antes de o lock expirar');
  assert.equal(em.sendStatus(null), 'not-sent');
  assert.equal(em.sendStatus(undefined), 'unknown');
  assert.equal(em.sendStatus(new Date()), 'sent');
  const ago = (ms: number) => new Date(now - ms);
  // ativo: nunca se liberta
  assert.deepEqual(em.releaseDecision({ state: 'processing', startedAt: ago(10_000), sentAt: ago(5_000) }, now), { allowed: false, reason: 'active' });
  // expirado sem envio: pode libertar já
  assert.deepEqual(em.releaseDecision({ state: 'processing', startedAt: ago(LOCK + 1), sentAt: null }, now), { allowed: true });
  // incerto com envio: quarentena de 15 min desde o início
  const q = em.releaseDecision({ state: 'reconciliation_required', startedAt: ago(LOCK + 1), sentAt: ago(LOCK) }, now);
  assert.equal(q.allowed, false);
  assert.equal(!q.allowed && q.reason, 'quarantine');
  assert.deepEqual(em.releaseDecision({ state: 'reconciliation_required', startedAt: ago(em.RELEASE_QUARANTINE_MS + 1), sentAt: ago(em.RELEASE_QUARANTINE_MS) }, now), { allowed: true });
  // registo antigo (sem sentAt) também tem quarentena
  assert.equal(em.releaseDecision({ state: 'reconciliation_required', startedAt: ago(LOCK + 1) }, now).allowed, false);
  // o Moloni confirmou a criação: NUNCA se liberta
  assert.deepEqual(em.releaseDecision({ state: 'reconciliation_required', startedAt: ago(3600_000), sentAt: ago(3600_000), createdDocumentId: 77 }, now), { allowed: false, reason: 'created' });
  assert.deepEqual(em.releaseDecision({ state: 'failed' }, now), { allowed: false, reason: 'not-pending' });

  // --- painel: o que aparece por confirmar ------------------------------------
  const items = em.pendingReconciliations(
    {
      moloniDocumentId: 7,
      payments: [
        { _id: 'p1', amountCents: 100, moloniReceiptState: 'processing', moloniReceiptStartedAt: ago(LOCK + 1), moloniReceiptSentAt: null }, // nunca saiu
        { _id: 'p2', amountCents: 100, moloniReceiptState: 'processing', moloniReceiptStartedAt: ago(LOCK + 1), moloniReceiptSentAt: ago(LOCK) }, // saiu
        { _id: 'p3', amountCents: 100, moloniReceiptState: 'reconciliation_required', moloniReceiptStartedAt: ago(LOCK), moloniReceiptCreatedDocumentId: 55 },
        { _id: 'p4', amountCents: 100, moloniReceiptState: 'processing', moloniReceiptStartedAt: ago(LOCK + 1) }, // antigo
      ],
      creditNotes: [
        { _id: 'c1', totalCents: 500, moloniState: 'failed' },
        { _id: 'c2', totalCents: 500, moloniState: 'reconciliation_required', moloniStartedAt: ago(20 * 60_000), moloniSentAt: ago(20 * 60_000) },
      ],
    },
    now,
  );
  assert.deepEqual(items.map(i => i.key), ['receipt-p2', 'receipt-p3', 'receipt-p4', 'cn-c2']);
  assert.ok(items[0].releaseFrom, 'p2 em quarentena');
  assert.equal(items[1].created, true);
  assert.equal(items[1].releaseFrom, null);
  assert.equal(items[3].releaseFrom, null, 'c2 já passou a quarentena');

  // --- código: a NC já não tem o catch genérico que marcava 'failed' -------------
  const emSrc = readFileSync('src/lib/moloni-emission.ts', 'utf8');
  const cnSrc = emSrc.slice(emSrc.indexOf('export async function emitCreditNoteFor'), emSrc.indexOf('export type EmitOutcome'));
  assert.ok(!cnSrc.includes('insertFailed'), 'o catch genérico da NC foi removido');
  assert.ok(cnSrc.includes('markCreatedNotSaved(sl, opId, r.documentId)'), 'persistência falhada → por confirmar com o id');
  assert.ok(cnSrc.includes('beforeCreate: makeFence('), 'NC com fencing');
  assert.equal((emSrc.match(/beforeCreate: makeFence\(/g) ?? []).length, 3, 'fatura, recibo e NC com fencing');
  // a reconciliação de recibos nunca associa só porque há 1 candidato
  const rcSrc = emSrc.slice(emSrc.indexOf('// --- RECIBO'), emSrc.indexOf('// --- NOTA DE CRÉDITO'));
  assert.ok(rcSrc.includes("if (mode === 'search') return candidates.length ? { status: 'candidates', candidates } : { status: 'not-found' };"));
  assert.ok(!rcSrc.includes('hits.length === 1'), 'sem associação automática');
  const act = readFileSync('src/actions/moloni.ts', 'utf8');
  const reconcileAct = act.slice(act.indexOf('export async function reconcileMoloniAction'));
  assert.ok(reconcileAct.indexOf("session.user.role !== 'admin'") < reconcileAct.indexOf('reconcileEmission('), 'só administração');
  assert.ok(reconcileAct.includes("user.role !== 'admin'") && reconcileAct.includes('canOperateClinic'), 'admin ativa e da clínica');

  // --- P2: PDF ----------------------------------------------------------------------
  assert.equal(pdf.isMoloniHost('https://www.moloni.pt/downloads/index.php?x=1'), true);
  assert.equal(pdf.isMoloniHost('https://moloni.com/a'), true);
  assert.equal(pdf.isMoloniHost('https://evilmoloni.pt/a'), false);
  assert.equal(pdf.isMoloniHost('https://moloni.pt.evil.com/a'), false);
  assert.equal(pdf.isMoloniHost('file:///etc/passwd'), false);
  assert.equal(pdf.pdfContentKind('application/pdf'), 'pdf');
  assert.equal(pdf.pdfContentKind('application/octet-stream; charset=binary'), 'pdf');
  assert.equal(pdf.pdfContentKind(null), 'pdf');
  assert.equal(pdf.pdfContentKind('text/html; charset=utf-8'), 'html');
  assert.equal(pdf.pdfContentKind('image/png'), 'other');

  const page = 'https://www.moloni.pt/downloads/index.php?action=getDownloadPage&h=1';
  const html = `<html><a href="index.php?action=getDownload&amp;h=1&amp;d=2">Descarregar</a></html>`;
  // fluxo normal: página HTML → PDF (A4/A5 continuam a usar estes bytes)
  pdfHandler = async url =>
    url.includes('getDownloadPage')
      ? new Response(html, { headers: { 'content-type': 'text/html' } })
      : new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } });
  assert.deepEqual(await pdf.fetchMoloniPdf(page), pdfBytes);
  // PDF direto
  pdfHandler = async () => new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } });
  assert.deepEqual(await pdf.fetchMoloniPdf(page), pdfBytes);
  // HTTP inválido
  pdfHandler = async () => new Response('x', { status: 503 });
  await assert.rejects(pdf.fetchMoloniPdf(page), /respondeu 503/);
  // tipo inesperado
  pdfHandler = async () => new Response('x', { headers: { 'content-type': 'image/png' } });
  await assert.rejects(pdf.fetchMoloniPdf(page), /conteúdo inesperado/);
  // "PDF" que não é PDF
  pdfHandler = async () => new Response('não sou pdf', { headers: { 'content-type': 'application/pdf' } });
  await assert.rejects(pdf.fetchMoloniPdf(page), /não devolveu um PDF/);
  // grande demais (declarado)
  pdfHandler = async () => new Response(pdfBytes, { headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.PDF_MAX_BYTES + 1) } });
  await assert.rejects(pdf.fetchMoloniPdf(page), /grande demais/);
  // grande demais (em stream, sem content-length)
  const big = new ReadableStream<Uint8Array>({
    pull(c) {
      c.enqueue(new Uint8Array(64 * 1024));
    },
  });
  await assert.rejects(pdf.readCapped(new Response(big), 256 * 1024), /grande demais/);
  // ligação fora do Moloni: nem chega a pedir
  let called = false;
  pdfHandler = async () => {
    called = true;
    return new Response(pdfBytes);
  };
  await assert.rejects(pdf.fetchMoloniPdf('https://exemplo.com/x.pdf'), /fora do Moloni/);
  assert.equal(called, false);
  // redirecionamento para fora do Moloni
  pdfHandler = async () => {
    const res = new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } });
    Object.defineProperty(res, 'url', { value: 'https://exemplo.com/x.pdf' });
    return res;
  };
  await assert.rejects(pdf.fetchMoloniPdf(page), /fora do Moloni/);
  // timeout: o pedido é abortado e a impressão não fica pendurada
  pdfHandler = (_url, init) =>
    new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));
    });
  const t0 = Date.now();
  // (o temporizador do AbortSignal.timeout não segura o processo: este sim)
  const keepAlive = setInterval(() => undefined, 1000);
  await assert.rejects(pdf.fetchMoloniPdf(page, 80), /a tempo/);
  clearInterval(keepAlive);
  assert.ok(Date.now() - t0 < 2000, 'aborta perto do limite');
  pdfHandler = null;

  // a rota do PDF só LÊ: nunca chama emissão
  const route = readFileSync('src/app/api/faturas/[id]/pdf/route.ts', 'utf8');
  assert.ok(!route.includes('moloni-emission') && !/insert(Invoice|Receipt|CreditNote)|tryEmit|emitPending|emitInvoiceFor/.test(route), 'a rota do PDF não emite');
  assert.ok(route.includes('export const maxDuration = 60'));
  assert.ok(readFileSync('src/lib/print-pdf.ts', 'utf8').includes('AbortSignal.timeout('));

  console.log('riscos-residuais-10-12: ok');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
