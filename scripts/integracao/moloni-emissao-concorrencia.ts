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
//   npx tsx scripts/integracao/moloni-emissao-concorrencia.ts
//
// Cenários:
//   A. 10 rondas, 5 pedidos em paralelo para a MESMA fatura → 1 só fatura
//   B. 10 rondas, fatura com 2 pagamentos, 5 pedidos de recibos em paralelo
//      → exatamente 1 recibo por pagamento
//   C. o Moloni cria a fatura mas a ligação cai → 'reconciliation_required';
//      nova tentativa NÃO emite; "Verificar no Moloni" associa a existente
//   D. o Moloni recusa (422) → 'failed'; a nova tentativa emite uma vez
//   E. 'processing' abandonado há mais de 3 min → passa a por confirmar
//   F. HTTP 500 num recibo → recibo por confirmar; não se repete sozinho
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
  nextId: 1000,
  invoices: [] as { document_id: number; our_reference: string; number: number }[],
  receipts: [] as { document_id: number; associated_id: number; value: number; date: string }[],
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
  if (ep === 'documents/getOne') {
    const id = Number(body.document_id);
    const r = fake.receipts.find(x => x.document_id === id);
    return json({
      document_id: id,
      number: id,
      document_set_name: 'TST',
      document_type: { saft_code: r ? 'RC' : 'FT' },
      atcud: `ATC-${id}`,
      associated_documents: r ? [{ associated_id: r.associated_id }] : [],
    });
  }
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
      // não existe no Moloni → a administração confirma e liberta
      assert.equal((await em.reconcileEmission(id, { kind: 'invoice' }, 'search', String(userId))).status, 'not-found');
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

    console.log('\nmoloni-emissao-concorrencia: TODOS OS CENÁRIOS PASSARAM');
  } finally {
    await db.collection('invoices').deleteMany({ _id: { $in: created } });
    await db.collection('clinics').deleteOne({ _id: clinicId });
    await db.collection('patients').deleteOne({ _id: patientId });
    await db.collection('auditlogs').deleteMany({ entityId: { $in: created.map(String) } }).catch(() => undefined);
    await mongoose.disconnect();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
