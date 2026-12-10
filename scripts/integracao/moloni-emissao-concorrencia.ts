// 📄 scripts/integracao/moloni-emissao-concorrencia.ts
// =============================================================================
// Teste de INTEGRAÇÃO — auditoria de 10/12/2026 (P0): emissão Moloni sem
// duplicados. Usa um MongoDB a sério (o lock é uma atualização condicional na
// base, por isso tem de ser testado numa base real) e um Moloni SIMULADO (o
// `fetch` para api.moloni.pt é substituído — nada sai para o Moloni real).
//
// A ligação pode ser a do .env.local; o teste usa SEMPRE a base
// `cdc_teste_moloni` (ou MONGODB_DB_TESTE, que tem de ter "teste" no nome).
//
//   $env:MONGODB_URI_TESTE = '<ligação do .env.local>'
//   npm run test:integracao:moloni
//
// Cenários:
//   A. 10 rondas, 5 pedidos em paralelo para a MESMA fatura → 1 só fatura
//   B. 10 rondas, fatura com 2 pagamentos, 5 pedidos de recibos em paralelo
//      → exatamente 1 recibo por pagamento
//   C. o Moloni cria a fatura mas a ligação cai → 'reconciliation_required';
//      nova tentativa NÃO emite; "Verificar no Moloni" associa a existente
//   D. o Moloni recusa (422) → 'failed'; a nova tentativa emite uma vez
//   E. 'processing' abandonado (registo antigo, sem sentAt) → por confirmar;
//      "não existe" só depois da quarentena; depois emite 1 vez
//   F. HTTP 500 num recibo → recibo por confirmar; não se repete sozinho
// Riscos residuais (10/12/2026, 2.ª passagem):
//   G. NC: recusa antes de criar → failed → nova tentativa emite 1 vez
//   H. NC: criada, resposta cai → por confirmar; repetir bloqueado; a
//      administração escolhe o candidato; nenhuma NC nova
//   I. NC: criada, MongoDB falha a gravar o id → por confirmar com o id;
//      "não existe" RECUSADO; associação do id; nenhuma NC nova
//   J. NC: 5 pedidos em paralelo (dois administradores) → 1 só NC; NC já
//      emitida não se volta a emitir
//   K. execução antiga parada antes do envio; lock expira; nova tentativa
//      emite; a antiga acorda e NÃO envia (fencing) → 1 fatura
//   L. lock expira com o pedido JÁ enviado → nova tentativa bloqueada; a
//      administração não consegue libertar (quarentena); a antiga termina e
//      grava → 1 fatura
//   M. o prazo de envio passou antes do fencing → nada enviado → failed
//   N. 'processing' expirado sem envio → liberta sozinho e emite 1 vez
//   O. administração tenta libertar uma emissão ativa → recusado
//   P. dois recibos de 100 € no mesmo dia (resposta cai nos dois) → só
//      candidatos; a administração associa; um recibo não serve 2 pagamentos;
//      decisão na auditoria
//   Q. pagamentos de valores diferentes → cada um só vê o seu candidato
//   R. nenhum candidato → not-found
//   S. recibo criado e MongoDB falha a gravar → por confirmar com o id →
//      associa esse id (sem procurar)
// Limpeza: apaga só os documentos que o teste criou.
// =============================================================================

import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = process.env.MONGODB_URI_TESTE ?? '';
if (!uri) {
  console.error('Defina MONGODB_URI_TESTE (base de testes).');
  process.exit(1);
}
const testDbName = process.env.MONGODB_DB_TESTE || 'cdc_teste_moloni';
if (!/teste/i.test(testDbName)) {
  console.error(`MONGODB_DB_TESTE="${testDbName}" não tem "teste" no nome — não corro aqui.`);
  process.exit(1);
}

// --- Moloni simulado ----------------------------------------------------------
Object.assign(process.env, {
  MOLONI_CLIENT_ID: 'teste',
  MOLONI_CLIENT_SECRET: 'teste',
  MOLONI_USERNAME: 'teste',
  MOLONI_PASSWORD: 'teste',
  MOLONI_COMPANY_ID: '1',
  MOLONI_DOCUMENT_SETS: JSON.stringify({ 'teste-moloni': 77 }),
  MOLONI_CATEGORY_ID: '1',
  MOLONI_UNIT_ID: '1',
  MOLONI_EMISSION: 'on',
  MOLONI_RECEIPTS: 'on',
  MOLONI_PAYMENT_METHODS: JSON.stringify({ cash: 1, card: 2, mbway: 3, transfer: 4 }),
  MOLONI_TAX_IDS: JSON.stringify({ '0': 1 }),
});

type Mode = 'ok' | 'drop-after-create' | 'reject' | 'http500';
const fake = {
  invoiceMode: 'ok' as Mode,
  receiptMode: 'ok' as Mode,
  cnMode: 'ok' as Mode,
  nextId: 1000,
  invoices: [] as { document_id: number; our_reference: string; number: number }[],
  receipts: [] as { document_id: number; associated_id: number; value: number; date: string }[],
  creditNotes: [] as { document_id: number; associated_id: number; value: number; date: string }[],
  /** pedidos retidos: o endpoint só responde quando a promessa resolve */
  hold: {} as Record<string, Promise<void>>,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('https://api.moloni.pt/')) return realFetch(input, init);
  const ep = url.replace('https://api.moloni.pt/v1/', '').split('/?')[0].replace(/\/$/, '');
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const held = fake.hold[ep];
  if (held) await held;
  await sleep(30 + Math.random() * 60); // latência
  if (ep.startsWith('grant')) return json({ access_token: 'tok', expires_in: 3600 });
  if (ep === 'customers/getByVat' || ep === 'customers/getBySearch') return json([{ customer_id: 5, name: 'Paciente Teste' }]);
  if (ep === 'customers/getNextNumber') return json({ number: '1' });
  if (ep === 'customers/insert') return json({ valid: 1, customer_id: 5 });
  if (ep === 'products/getByReference') return json([{ product_id: 9, reference: String(body.reference ?? '') }]);
  if (ep === 'products/insert') return json({ valid: 1, product_id: 9 });
  if (ep === 'maturityDates/getAll' || ep === 'paymentMethods/getAll') return json([]);
  if (ep === 'invoices/insert') {
    if (fake.invoiceMode === 'reject') return json([{ code: 1, field: 'products', description: 'inválido' }]);
    if (fake.invoiceMode === 'http500') return json({ error: 'x' }, 500);
    const id = fake.nextId++;
    fake.invoices.push({ document_id: id, our_reference: String(body.our_reference ?? ''), number: id });
    await sleep(150); // janela de concorrência
    if (fake.invoiceMode === 'drop-after-create') throw new TypeError('fetch failed');
    return json({ valid: 1, document_id: id });
  }
  if (ep === 'receipts/insert') {
    if (fake.receiptMode === 'reject') return json([{ code: 1, field: 'payments', description: 'inválido' }]);
    if (fake.receiptMode === 'http500') return json({ error: 'x' }, 500);
    const id = fake.nextId++;
    const ad = (body.associated_documents as { associated_id: number; value: number }[])[0];
    fake.receipts.push({ document_id: id, associated_id: ad.associated_id, value: ad.value, date: String(body.date) });
    await sleep(150);
    if (fake.receiptMode === 'drop-after-create') throw new TypeError('fetch failed');
    return json({ valid: 1, document_id: id });
  }
  if (ep === 'creditNotes/insert') {
    if (fake.cnMode === 'reject') return json([{ code: 1, field: 'products', description: 'inválido' }]);
    if (fake.cnMode === 'http500') return json({ error: 'x' }, 500);
    const id = fake.nextId++;
    const ad = (body.associated_documents as { associated_id: number; value: number }[])[0];
    fake.creditNotes.push({ document_id: id, associated_id: ad.associated_id, value: ad.value, date: String(body.date) });
    await sleep(150);
    if (fake.cnMode === 'drop-after-create') throw new TypeError('fetch failed');
    return json({ valid: 1, document_id: id });
  }
  if (ep === 'documents/getOne') {
    const id = Number(body.document_id);
    const r = fake.receipts.find(x => x.document_id === id);
    const c = fake.creditNotes.find(x => x.document_id === id);
    const a = r ?? c;
    return json({
      document_id: id,
      number: id,
      date: a?.date,
      document_set_name: 'TST',
      document_type: { saft_code: r ? 'RC' : c ? 'NC' : 'FT' },
      atcud: `ATC-${id}`,
      associated_documents: a ? [{ associated_id: a.associated_id }] : [],
      products: a ? [] : [{ document_product_id: id * 10, product_id: 9, name: 'Ato teste', price: 100, qty: 1, order: 0, exemption_reason: 'M07', taxes: [] }],
    });
  }
  if (ep === 'creditNotes/getAll')
    return json(fake.creditNotes.map(r => ({ document_id: r.document_id, net_value: r.value })));
  if (ep === 'invoices/getAll') {
    const ref = String(body.our_reference ?? '');
    return json(fake.invoices.filter(i => !ref || i.our_reference === ref).map(i => ({ ...i, document_set_id: 77 })));
  }
  if (ep === 'receipts/getAll')
    return json(fake.receipts.map(r => ({ document_id: r.document_id, net_value: r.value })));
  return json([]);
}) as typeof fetch;

async function main() {
  await mongoose.connect(uri, { dbName: testDbName, bufferCommands: false, autoIndex: false });
  global.mongooseCache = { conn: mongoose, promise: null };
  const { default: Invoice } = await import('../../src/models/Invoice');
  const em = await import('../../src/lib/moloni-emission');
  const db = mongoose.connection.db!;
  const created: mongoose.Types.ObjectId[] = [];
  const { RELEASE_QUARANTINE_MS, EMISSION_LOCK_MS } = em;

  // Falha simulada do MongoDB DEPOIS de o Moloni confirmar (só a gravação do
  // id; o resto da base funciona)
  type Upd = { $set?: Record<string, unknown>; $push?: Record<string, unknown> };
  let failPersist: ((u: Upd) => boolean) | null = null;
  const realUpdateOne = Invoice.updateOne.bind(Invoice);
  (Invoice as unknown as { updateOne: unknown }).updateOne = (f: unknown, u: Upd, o?: unknown) =>
    failPersist?.(u ?? {})
      ? Promise.reject(new Error('MongoDB simulado: escrita falhou'))
      : (realUpdateOne as (...a: unknown[]) => unknown)(f, u, o);
  const waitFor = async (cond: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (await cond()) return;
      await sleep(25);
    }
    throw new Error(`timeout à espera de: ${what}`);
  };
  const ago = (ms: number) => new Date(Date.now() - ms);
  const emitted = async (payments: number[] = []) => {
    const r0 = fake.receiptMode;
    fake.receiptMode = 'reject'; // recibos ficam por emitir (failed)
    const id = await newInvoice(payments);
    await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true });
    fake.receiptMode = r0;
    return id;
  };
  const addCreditNote = async (id: string, totalCents = 10000) => {
    const cnId = new mongoose.Types.ObjectId();
    await db.collection('invoices').updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { $push: { creditNotes: { _id: cnId, kind: 'total', totalCents, reason: 'Teste', moloniDocumentId: null, moloniDocumentNumber: null, moloniError: null, createdAt: new Date(), createdByUserId: userId } } as never },
    );
    return String(cnId);
  };
  const cnOf = async (id: string, cnId: string) =>
    (await Invoice.findById(id).lean())!.creditNotes!.find(c => String(c._id) === cnId)!;
  const audits = async (id: string, re: RegExp) =>
    (await db.collection('auditlogs').find({ entityId: new mongoose.Types.ObjectId(id) }).toArray()).filter(a => re.test(String(a.summary ?? ''))).length;

  const clinicId = new mongoose.Types.ObjectId();
  const patientId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  await db.collection('clinics').insertOne({ _id: clinicId, slug: 'teste-moloni', name: 'Clínica teste', testeMoloni: true });
  await db.collection('patients').insertOne({ _id: patientId, name: 'Paciente Teste', testeMoloni: true });

  const newInvoice = async (payments: number[] = [], paid = true) => {
    const _id = new mongoose.Types.ObjectId();
    created.push(_id);
    await db.collection('invoices').insertOne({
      _id,
      clinicId,
      patientId,
      status: 'awaiting-emission',
      lines: [{ procedureId: new mongoose.Types.ObjectId(), description: 'Ato teste', priceCents: 10000 }],
      totalCents: 10000,
      paymentMethod: 'cash',
      paidAt: paid ? new Date() : null,
      payments: payments.map(c => ({ _id: new mongoose.Types.ObjectId(), amountCents: c, method: 'cash', paidAt: new Date(), receivedByUserId: userId, note: null })),
      paidCents: payments.reduce((s, c) => s + c, 0),
      moloniDocumentId: null,
      moloniDocumentNumber: null,
      issuedByUserId: userId,
      createdAt: new Date(),
      updatedAt: new Date(),
      testeMoloni: true,
    });
    return String(_id);
  };
  const settle = (ps: Promise<unknown>[]) => Promise.allSettled(ps);

  try {
    // A ------------------------------------------------------------------------
    for (let round = 0; round < 10; round++) {
      const id = await newInvoice();
      const before = fake.invoices.length;
      await settle(Array.from({ length: 5 }, () => em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true })));
      assert.equal(fake.invoices.length - before, 1, `A${round}: mais de uma fatura emitida`);
      const inv = await Invoice.findById(id).lean();
      assert.ok(inv?.moloniDocumentId, `A${round}: id não gravado`);
      assert.equal(inv?.moloniEmission?.state ?? null, null);
    }
    console.log('A. 5 pedidos em paralelo, 10 rondas: 1 fatura por ronda — ok');

    // B ------------------------------------------------------------------------
    for (let round = 0; round < 10; round++) {
      fake.receiptMode = 'reject';
      const id = await newInvoice([3000, 7000]);
      await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true });
      fake.receiptMode = 'ok';
      const before = fake.receipts.length;
      await settle(Array.from({ length: 5 }, () => em.emitPendingReceipts(id)));
      assert.equal(fake.receipts.length - before, 2, `B${round}: ${fake.receipts.length - before} recibos em vez de 2`);
      const inv = await Invoice.findById(id).lean();
      assert.equal(inv?.moloniReceipts?.length, 2);
      assert.equal(new Set(inv!.moloniReceipts!.map(r => String(r.paymentId))).size, 2, `B${round}: pagamento com 2 recibos`);
    }
    console.log('B. 2 pagamentos, 5 pedidos de recibos em paralelo, 10 rondas: 1 recibo por pagamento — ok');

    // C ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      fake.invoiceMode = 'drop-after-create';
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true }), /por confirmar/);
      let inv = await Invoice.findById(id).lean();
      assert.equal(inv?.moloniEmission?.state, 'reconciliation_required');
      assert.equal(inv?.moloniDocumentId, null);
      fake.invoiceMode = 'ok';
      const before = fake.invoices.length;
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }), /por confirmar/);
      const auto = await em.tryEmitInvoice(id);
      assert.equal(auto.status, 'uncertain');
      assert.equal(fake.invoices.length, before, 'C: reemitiu às cegas');
      const r = await em.reconcileEmission(id, { kind: 'invoice' }, 'search', String(userId));
      assert.equal(r.status, 'linked');
      inv = await Invoice.findById(id).lean();
      assert.ok(inv?.moloniDocumentId);
      assert.equal(fake.invoices.length, before, 'C: a reconciliação emitiu');
    }
    console.log('C. ligação cai depois de o Moloni criar: não reemite; "Verificar" associa — ok');

    // D ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      fake.invoiceMode = 'reject';
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }), /inválido/);
      assert.equal((await Invoice.findById(id).lean())?.moloniEmission?.state, 'failed');
      fake.invoiceMode = 'ok';
      const before = fake.invoices.length;
      await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false });
      assert.equal(fake.invoices.length - before, 1);
    }
    console.log('D. recusa do Moloni → failed → nova tentativa emite 1 vez — ok');

    // E ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      await Invoice.updateOne(
        { _id: id },
        { $set: { 'moloniEmission.state': 'processing', 'moloniEmission.opId': 'abandonado', 'moloniEmission.startedAt': new Date(Date.now() - 10 * 60 * 1000) } },
      );
      const before = fake.invoices.length;
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }), /por confirmar/);
      assert.equal((await Invoice.findById(id).lean())?.moloniEmission?.state, 'reconciliation_required');
      assert.equal(fake.invoices.length, before);
      // não existe no Moloni → a administração confirma e liberta — mas só
      // depois da quarentena (registo antigo: pode ter saído)
      assert.equal((await em.reconcileEmission(id, { kind: 'invoice' }, 'search', String(userId))).status, 'not-found');
      assert.equal((await em.reconcileEmission(id, { kind: 'invoice' }, 'absent', String(userId))).status, 'too-early');
      await Invoice.updateOne({ _id: id }, { $set: { 'moloniEmission.startedAt': ago(RELEASE_QUARANTINE_MS + 1000) } });
      assert.equal((await em.reconcileEmission(id, { kind: 'invoice' }, 'absent', String(userId))).status, 'released');
      await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false });
      assert.equal(fake.invoices.length - before, 1);
    }
    console.log('E. processing abandonado → por confirmar; "não existe" liberta e emite 1 vez — ok');

    // F ------------------------------------------------------------------------
    {
      fake.receiptMode = 'reject';
      const id = await newInvoice([5000]);
      await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true });
      fake.receiptMode = 'http500';
      const r1 = await em.emitPendingReceipts(id);
      assert.equal(r1.issued.length, 0);
      fake.receiptMode = 'ok';
      const before = fake.receipts.length;
      const r2 = await em.emitPendingReceipts(id);
      assert.equal(r2.issued.length, 0);
      assert.ok(r2.errors.some(e => /por confirmar/.test(e)));
      assert.equal(fake.receipts.length, before, 'F: recibo repetido às cegas');
      const inv = await Invoice.findById(id).lean();
      const items = em.pendingReconciliations(inv!);
      assert.equal(items.length, 1);
      assert.equal(items[0].target.kind, 'receipt');
    }
    console.log('F. HTTP 500 no recibo → por confirmar; não se repete sozinho — ok');


    // G ------------------------------------------------------------------------
    {
      const id = await emitted();
      const cnId = await addCreditNote(id);
      fake.cnMode = 'reject';
      const before = fake.creditNotes.length;
      const r1 = await em.emitCreditNoteFor(id, cnId);
      assert.match(r1.error ?? '', /inválido/);
      assert.equal((await cnOf(id, cnId)).moloniState, 'failed');
      fake.cnMode = 'ok';
      const r2 = await em.emitCreditNoteFor(id, cnId);
      assert.ok(r2.number, 'G: nova tentativa emitiu');
      assert.equal(fake.creditNotes.length - before, 1);
    }
    console.log('G. NC recusada antes de criar → failed → nova tentativa emite 1 vez — ok');

    // H ------------------------------------------------------------------------
    {
      const id = await emitted();
      const cnId = await addCreditNote(id);
      fake.cnMode = 'drop-after-create';
      const before = fake.creditNotes.length;
      const r1 = await em.emitCreditNoteFor(id, cnId);
      assert.match(r1.error ?? '', /por confirmar/);
      assert.equal((await cnOf(id, cnId)).moloniState, 'reconciliation_required');
      fake.cnMode = 'ok';
      // retry automático e manual bloqueados
      for (let i = 0; i < 3; i++) assert.match((await em.emitCreditNoteFor(id, cnId)).error ?? '', /por confirmar/);
      assert.equal(fake.creditNotes.length - before, 1, 'H: NC repetida às cegas');
      const s1 = await em.reconcileEmission(id, { kind: 'creditNote', creditNoteId: cnId }, 'search', String(userId));
      assert.equal(s1.status, 'candidates', 'H: a NC não se associa sozinha');
      assert.equal((await cnOf(id, cnId)).moloniDocumentId, null);
      const cand = s1.status === 'candidates' ? s1.candidates : [];
      assert.equal(cand.length, 1);
      const l = await em.reconcileEmission(id, { kind: 'creditNote', creditNoteId: cnId }, 'link', String(userId), cand[0].documentId);
      assert.equal(l.status, 'linked');
      const cn = await cnOf(id, cnId);
      assert.equal(cn.moloniDocumentId, cand[0].documentId);
      assert.equal((await Invoice.findById(id).lean())?.creditNoteMoloniId, cand[0].documentId, 'H: ligação à fatura original');
      assert.equal(fake.creditNotes.length - before, 1);
      assert.deepEqual(await em.emitCreditNoteFor(id, cnId), {}, 'H: NC já emitida não se repete');
    }
    console.log('H. NC criada e resposta perdida → por confirmar; retry bloqueado; admin escolhe — ok');

    // I ------------------------------------------------------------------------
    {
      const id = await emitted();
      const cnId = await addCreditNote(id);
      const before = fake.creditNotes.length;
      failPersist = u => Object.keys(u.$set ?? {}).some(k => k.startsWith('creditNotes.') && k.endsWith('.moloniDocumentId'));
      const r1 = await em.emitCreditNoteFor(id, cnId);
      failPersist = null;
      assert.match(r1.error ?? '', /por confirmar/);
      let cn = await cnOf(id, cnId);
      assert.equal(cn.moloniState, 'reconciliation_required', 'I: nunca failed depois de criada');
      assert.equal(cn.moloniCreatedDocumentId, fake.creditNotes.at(-1)!.document_id, 'I: id do Moloni guardado');
      assert.match((await em.emitCreditNoteFor(id, cnId)).error ?? '', /por confirmar/);
      assert.equal(fake.creditNotes.length - before, 1, 'I: NC duplicada');
      // mesmo depois da quarentena: libertar é recusado (o Moloni confirmou)
      await Invoice.updateOne({ _id: id, 'creditNotes._id': new mongoose.Types.ObjectId(cnId) }, { $set: { 'creditNotes.$.moloniStartedAt': ago(RELEASE_QUARANTINE_MS * 2) } });
      assert.equal((await em.reconcileEmission(id, { kind: 'creditNote', creditNoteId: cnId }, 'absent', String(userId))).status, 'exists');
      const l = await em.reconcileEmission(id, { kind: 'creditNote', creditNoteId: cnId }, 'search', String(userId));
      assert.equal(l.status, 'linked');
      cn = await cnOf(id, cnId);
      assert.equal(cn.moloniDocumentId, fake.creditNotes.at(-1)!.document_id);
      assert.equal(fake.creditNotes.length - before, 1);
    }
    console.log('I. NC criada e MongoDB falha a gravar → por confirmar com id; libertar recusado; associa — ok');

    // J ------------------------------------------------------------------------
    for (let round = 0; round < 5; round++) {
      const id = await emitted();
      const cnId = await addCreditNote(id);
      const before = fake.creditNotes.length;
      await settle(Array.from({ length: 5 }, () => em.emitCreditNoteFor(id, cnId)));
      assert.equal(fake.creditNotes.length - before, 1, `J${round}: mais de uma NC`);
      assert.ok((await cnOf(id, cnId)).moloniDocumentId);
      await settle(Array.from({ length: 3 }, () => em.emitCreditNoteFor(id, cnId)));
      assert.equal(fake.creditNotes.length - before, 1, `J${round}: NC emitida de novo`);
    }
    console.log('J. 5 pedidos de NC em paralelo, 5 rondas: 1 NC; já emitida não se repete — ok');

    // K ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      let release!: () => void;
      fake.hold['products/getByReference'] = new Promise<void>(r => (release = r));
      const old = em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true }).then(() => null, (e: Error) => e);
      await waitFor(async () => (await Invoice.findById(id).lean())?.moloniEmission?.state === 'processing', 'K: processing');
      delete fake.hold['products/getByReference'];
      // passaram "4 minutos": o lock expirou com a execução antiga parada
      await Invoice.updateOne({ _id: id }, { $set: { 'moloniEmission.startedAt': ago(EMISSION_LOCK_MS + 60_000) } });
      const before = fake.invoices.length;
      await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }); // nunca saiu → liberta e emite
      assert.equal(fake.invoices.length - before, 1);
      release();
      const oldErr = await old;
      assert.ok(oldErr instanceof Error && /nada foi enviado/.test(oldErr.message), `K: a antiga devia parar (${oldErr?.message})`);
      assert.equal(fake.invoices.length - before, 1, 'K: a execução antiga criou outra fatura');
      const inv = await Invoice.findById(id).lean();
      assert.equal(inv?.moloniDocumentId, fake.invoices.at(-1)!.document_id);
      assert.equal(inv?.moloniEmission?.state ?? null, null);
    }
    console.log('K. execução antiga acorda depois de perder o lock → não envia (fencing) — ok');

    // L ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      let release!: () => void;
      fake.hold['invoices/insert'] = new Promise<void>(r => (release = r));
      const old = em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true }).then(() => null, (e: Error) => e);
      await waitFor(async () => (await Invoice.findById(id).lean())?.moloniEmission?.sentAt instanceof Date, 'L: pedido enviado');
      delete fake.hold['invoices/insert'];
      await Invoice.updateOne({ _id: id }, { $set: { 'moloniEmission.startedAt': ago(EMISSION_LOCK_MS + 60_000) } });
      const before = fake.invoices.length;
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }), /por confirmar/);
      assert.equal((await Invoice.findById(id).lean())?.moloniEmission?.state, 'reconciliation_required');
      // a administração não consegue libertar enquanto o pedido pode acabar
      assert.equal((await em.reconcileEmission(id, { kind: 'invoice' }, 'absent', String(userId))).status, 'too-early');
      release();
      assert.equal(await old, null, 'L: a execução original termina e grava');
      assert.equal(fake.invoices.length - before, 1);
      const inv = await Invoice.findById(id).lean();
      assert.equal(inv?.moloniDocumentId, fake.invoices.at(-1)!.document_id);
      assert.equal(inv?.moloniEmission?.state ?? null, null);
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }), /Já emitido/);
      assert.equal(fake.invoices.length - before, 1);
    }
    console.log('L. lock expira com o pedido em curso → bloqueado; quarentena; a original grava — ok');

    // M ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      let release!: () => void;
      fake.hold['products/getByReference'] = new Promise<void>(r => (release = r));
      const realNow = Date.now;
      const old = em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: true }).then(() => null, (e: Error) => e);
      await waitFor(async () => (await Invoice.findById(id).lean())?.moloniEmission?.state === 'processing', 'M: processing');
      delete fake.hold['products/getByReference'];
      Date.now = () => realNow() + em.SEND_DEADLINE_MS + 5_000; // a preparação "demorou" 2,5 min
      const before = fake.invoices.length;
      release();
      const err = await old;
      Date.now = realNow;
      assert.ok(err instanceof Error && /esgotado antes do envio/.test(err.message), `M: ${err?.message}`);
      assert.equal(fake.invoices.length, before, 'M: enviou depois do prazo');
      const inv = await Invoice.findById(id).lean();
      assert.equal(inv?.moloniEmission?.state, 'failed', 'M: nada saiu → pode repetir-se');
      assert.equal(inv?.moloniEmission?.sentAt ?? null, null);
      await em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false });
      assert.equal(fake.invoices.length - before, 1);
    }
    console.log('M. prazo de envio ultrapassado → nada enviado → failed → nova tentativa 1 vez — ok');

    // N ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      await Invoice.updateOne(
        { _id: id },
        { $set: { 'moloniEmission.state': 'processing', 'moloniEmission.opId': 'parado', 'moloniEmission.startedAt': ago(EMISSION_LOCK_MS + 1000), 'moloniEmission.sentAt': null } },
      );
      assert.equal(em.pendingReconciliations((await Invoice.findById(id).lean())!).length, 0, 'N: não aparece como por confirmar');
      const before = fake.invoices.length;
      await settle(Array.from({ length: 5 }, () => em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false })));
      assert.equal(fake.invoices.length - before, 1, 'N: 1 só fatura');
    }
    console.log('N. processing expirado sem envio → liberta sozinho, 5 em paralelo → 1 fatura — ok');

    // O ------------------------------------------------------------------------
    {
      const id = await newInvoice();
      await Invoice.updateOne(
        { _id: id },
        { $set: { 'moloniEmission.state': 'processing', 'moloniEmission.opId': 'ativo', 'moloniEmission.startedAt': ago(5_000), 'moloniEmission.sentAt': ago(4_000) } },
      );
      assert.equal((await em.reconcileEmission(id, { kind: 'invoice' }, 'absent', String(userId))).status, 'not-needed');
      assert.equal((await Invoice.findById(id).lean())?.moloniEmission?.state, 'processing', 'O: libertou uma emissão ativa');
      await assert.rejects(em.emitInvoiceFor(id, { auditUserId: String(userId), automatic: false }), /outro posto/);
    }
    console.log('O. administração não liberta uma emissão ativa — ok');

    // P ------------------------------------------------------------------------
    {
      const id = await emitted([10000, 10000]);
      fake.receiptMode = 'drop-after-create';
      const beforeR = fake.receipts.length;
      await em.emitPendingReceipts(id);
      fake.receiptMode = 'ok';
      assert.equal(fake.receipts.length - beforeR, 2, 'P: 2 recibos criados no Moloni');
      let inv = (await Invoice.findById(id).lean())!;
      const [p1, p2] = inv.payments!.map(p => String(p._id));
      assert.equal(em.pendingReconciliations(inv).length, 2);
      const s1 = await em.reconcileEmission(id, { kind: 'receipt', paymentId: p1 }, 'search', String(userId));
      assert.equal(s1.status, 'candidates');
      const c1 = s1.status === 'candidates' ? s1.candidates : [];
      assert.equal(c1.length, 2, 'P: dois candidatos iguais');
      assert.equal((await Invoice.findById(id).lean())?.moloniReceipts?.length ?? 0, 0, 'P: associou sem decisão');
      assert.equal((await em.reconcileEmission(id, { kind: 'receipt', paymentId: p1 }, 'link', String(userId), 999999)).status, 'not-needed', 'P: id que não é candidato');
      assert.equal((await em.reconcileEmission(id, { kind: 'receipt', paymentId: p1 }, 'link', String(userId), c1[0].documentId)).status, 'linked');
      // o 2.º pagamento: só resta 1 candidato — mesmo assim NÃO associa sozinho
      const s2 = await em.reconcileEmission(id, { kind: 'receipt', paymentId: p2 }, 'search', String(userId));
      assert.equal(s2.status, 'candidates');
      const c2 = s2.status === 'candidates' ? s2.candidates : [];
      assert.deepEqual(c2.map(c => c.documentId), [c1[1].documentId], 'P: o recibo já ligado não volta a aparecer');
      inv = (await Invoice.findById(id).lean())!;
      assert.equal(inv.moloniReceipts!.length, 1);
      // recibo já associado a outro pagamento: recusado
      assert.equal((await em.reconcileEmission(id, { kind: 'receipt', paymentId: p2 }, 'link', String(userId), c1[0].documentId)).status, 'not-needed');
      assert.equal((await em.reconcileEmission(id, { kind: 'receipt', paymentId: p2 }, 'link', String(userId), c2[0].documentId)).status, 'linked');
      inv = (await Invoice.findById(id).lean())!;
      assert.equal(inv.moloniReceipts!.length, 2);
      assert.equal(new Set(inv.moloniReceipts!.map(r => r.documentId)).size, 2, 'P: um recibo em dois pagamentos');
      assert.equal(fake.receipts.length - beforeR, 2, 'P: a reconciliação emitiu');
      assert.ok((await audits(id, /decisão da administração.*outro\(s\) pagamento\(s\)/)) >= 2, 'P: decisão na auditoria');
    }
    console.log('P. 2 pagamentos iguais no mesmo dia → só candidatos; admin associa; sem reutilização; auditado — ok');

    // Q ------------------------------------------------------------------------
    {
      const id = await emitted([3000, 7000]);
      fake.receiptMode = 'drop-after-create';
      await em.emitPendingReceipts(id);
      fake.receiptMode = 'ok';
      const inv = (await Invoice.findById(id).lean())!;
      for (const p of inv.payments!) {
        const s = await em.reconcileEmission(id, { kind: 'receipt', paymentId: String(p._id) }, 'search', String(userId));
        assert.equal(s.status, 'candidates');
        const c = s.status === 'candidates' ? s.candidates : [];
        assert.equal(c.length, 1);
        assert.equal(c[0].valueCents, p.amountCents, 'Q: candidato de outro valor');
      }
      assert.equal((await Invoice.findById(id).lean())?.moloniReceipts?.length ?? 0, 0, 'Q: associou sozinho');
    }
    console.log('Q. valores diferentes → cada pagamento só vê o seu candidato; nada automático — ok');

    // R ------------------------------------------------------------------------
    {
      const id = await emitted([4000]);
      fake.receiptMode = 'http500';
      await em.emitPendingReceipts(id);
      fake.receiptMode = 'ok';
      const inv = (await Invoice.findById(id).lean())!;
      const pid = String(inv.payments![0]._id);
      assert.equal((await em.reconcileEmission(id, { kind: 'receipt', paymentId: pid }, 'search', String(userId))).status, 'not-found');
      assert.equal((await em.reconcileEmission(id, { kind: 'receipt', paymentId: pid }, 'absent', String(userId))).status, 'too-early');
    }
    console.log('R. nenhum candidato → not-found; libertar só depois da quarentena — ok');

    // S ------------------------------------------------------------------------
    {
      const id = await emitted([6000]);
      const beforeR = fake.receipts.length;
      failPersist = u => !!u.$push && 'moloniReceipts' in u.$push;
      const r = await em.emitPendingReceipts(id);
      failPersist = null;
      assert.ok(r.errors.some(e => /por confirmar/.test(e)));
      let inv = (await Invoice.findById(id).lean())!;
      const p = inv.payments![0];
      assert.equal(p.moloniReceiptState, 'reconciliation_required');
      assert.equal(p.moloniReceiptCreatedDocumentId, fake.receipts.at(-1)!.document_id);
      await em.emitPendingReceipts(id);
      assert.equal(fake.receipts.length - beforeR, 1, 'S: recibo repetido');
      const l = await em.reconcileEmission(id, { kind: 'receipt', paymentId: String(p._id) }, 'search', String(userId));
      assert.equal(l.status, 'linked');
      inv = (await Invoice.findById(id).lean())!;
      assert.equal(inv.moloniReceipts![0].documentId, fake.receipts.at(-1)!.document_id);
    }
    console.log('S. recibo criado e MongoDB falha a gravar → por confirmar com id → associa — ok');

    console.log('\nmoloni-emissao-concorrencia: TODOS OS CENÁRIOS PASSARAM');
  } finally {
    failPersist = null;
    await db.collection('invoices').deleteMany({ _id: { $in: created } });
    await db.collection('clinics').deleteOne({ _id: clinicId });
    await db.collection('patients').deleteOne({ _id: patientId });
    await db.collection('auditlogs').deleteMany({ entityId: { $in: created } }).catch(() => undefined);
    await mongoose.disconnect();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
