// 📄 scripts/tests/auditoria-riscos-10-12.test.ts
// Auditoria de riscos de produção (10/12/2026). Testes sem base de dados nem
// Moloni real (o fetch do Moloni é simulado). A concorrência real (lock no
// MongoDB) está em scripts/integracao/moloni-emissao-concorrencia.ts.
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
});

type Reply = { status?: number; body?: unknown; throws?: boolean };
let plan: Record<string, Reply> = {};
const sent: { ep: string; body: Record<string, unknown> }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const ep = url.replace('https://api.moloni.pt/v1/', '').split('/?')[0].replace(/\/$/, '');
  if (ep.startsWith('grant')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  sent.push({ ep, body });
  const r = plan[ep] ?? { body: [] };
  if (r.throws) throw new TypeError('fetch failed');
  return new Response(JSON.stringify(r.body ?? null), { status: r.status ?? 200 });
}) as typeof fetch;

(async () => {
  const m = await import('../../src/lib/moloni');
  const em = await import('../../src/lib/moloni-emission');
  const { pickPlanItemForAct } = await import('../../src/lib/plan-auto-advance');
  const { kodakApplyDecision } = await import('../migracao/lib/kodak-pastas');
  const { receiptsExpected } = await import('../../src/lib/invoice-pdf');
  const { missingReceiptsWarning } = await import('../../src/lib/print-pdf');

  // --- P0: recusa vs. resultado desconhecido ---------------------------------
  const kind = async (r: Reply) => {
    plan = { 'x/y': r };
    try {
      await m.moloni('x/y', {});
      return 'ok';
    } catch (e) {
      return m.isUnknownOutcome(e) ? 'unknown' : 'rejected';
    }
  };
  assert.equal(await kind({ status: 422, body: { e: 1 } }), 'rejected');
  assert.equal(await kind({ body: [{ code: 1, field: 'f', description: 'd' }] }), 'rejected');
  assert.equal(await kind({ body: { valid: 0 } }), 'rejected');
  assert.equal(await kind({ status: 500, body: {} }), 'unknown');
  assert.equal(await kind({ status: 502, body: {} }), 'unknown');
  assert.equal(await kind({ throws: true }), 'unknown');
  assert.equal(await kind({ body: { valid: 1 } }), 'ok');
  assert.ok(m.isUnknownOutcome(new Error('qualquer outro')), 'erro sem classe = desconhecido (seguro)');
  assert.throws(() => m.requireDocumentId({ valid: 1 }, 'invoices/insert'), (e: unknown) => m.isUnknownOutcome(e));

  // --- P0: a fatura leva our_reference; o id não se perde se o número falhar --
  plan = {
    'products/getByReference': { body: [{ product_id: 9, reference: 'R' }] },
    'invoices/insert': { body: { valid: 1, document_id: 4242 } },
    'documents/getOne': { throws: true },
  };
  sent.length = 0;
  const r = await m.insertInvoice({
    clinicSlug: 'colombo',
    customerId: 5,
    date: '2026-12-10',
    lines: [{ reference: 'R', name: 'Ato', priceCents: 1000, qty: 1, vatRate: 0 }],
    ourReference: m.invoiceOurReference('abc'),
  });
  assert.equal(r.documentId, 4242);
  assert.equal(r.number, null);
  assert.equal(sent.find(s => s.ep === 'invoices/insert')?.body.our_reference, 'CDC-abc');

  // --- P0: estados de emissão -------------------------------------------------
  const now = Date.now();
  assert.equal(em.emissionGate(null, null, now), 'claim');
  assert.equal(em.emissionGate(undefined, undefined, now), 'claim');
  assert.equal(em.emissionGate('failed', null, now), 'claim');
  assert.equal(em.emissionGate('processing', new Date(now - 10_000), now), 'busy');
  assert.equal(em.emissionGate('processing', new Date(now - em.EMISSION_LOCK_MS - 1), now), 'expired');
  assert.equal(em.emissionGate('reconciliation_required', new Date(now), now), 'reconcile');

  const items = em.pendingReconciliations(
    {
      moloniDocumentId: 7,
      payments: [
        { _id: 'p1', amountCents: 19000, moloniReceiptState: 'reconciliation_required', moloniReceiptError: 'timeout' },
        { _id: 'p2', amountCents: 5000, moloniReceiptState: 'processing', moloniReceiptStartedAt: new Date(now - 1000) },
        { _id: 'p3', amountCents: 5000, moloniReceiptState: 'processing', moloniReceiptStartedAt: new Date(now - em.EMISSION_LOCK_MS - 1) },
        { _id: 'p4', amountCents: 5000, moloniReceiptState: 'reconciliation_required' },
      ],
      moloniReceipts: [{ paymentId: 'p4' }],
      creditNotes: [{ _id: 'c1', totalCents: 100, moloniState: 'reconciliation_required' }],
    },
    now,
  );
  assert.deepEqual(items.map(i => i.key), ['receipt-p1', 'receipt-p3', 'cn-c1']);
  assert.equal(items[0].label, 'Recibo de 190,00 €');
  // fatura já com documento: nunca "por confirmar"
  assert.equal(em.pendingReconciliations({ moloniDocumentId: 1, moloniEmission: { state: 'reconciliation_required' } }, now).length, 0);
  assert.equal(em.pendingReconciliations({ moloniDocumentId: null, moloniEmission: { state: 'reconciliation_required' } }, now)[0].key, 'invoice');

  // --- P0: o código usa as atualizações condicionais -------------------------
  const emSrc = readFileSync('src/lib/moloni-emission.ts', 'utf8');
  // (10/12, 2.ª passagem) o direito de emitir vive em claimSlot, comum aos 3 documentos
  assert.ok(emSrc.includes("state: 'processing', opId, startedAt: new Date(claimedAt), sentAt: null"));
  assert.ok(emSrc.includes("'moloniReceipts.paymentId': { $ne: p._id }"));
  // dois arrays na consulta: o recibo do pagamento certo via arrayFilters
  assert.ok(!emSrc.includes("'payments.$."), 'nada de posicional $ nos pagamentos');
  assert.ok(emSrc.includes("arrayFilters: [{ 'p._id': p._id }]"));
  assert.ok(!/inv\.save\(\)/.test(emSrc), 'a emissão já não grava o documento inteiro');
  const billing = readFileSync('src/actions/billing.ts', 'utf8');
  assert.ok(billing.includes('$push: { payments: payment }'));
  // o saldo depois do pagamento conta o valor acabado de pagar
  assert.ok(/invoiceDueCents\(\{[^}]*paidCents: newPaid/.test(billing));
  assert.ok(!billing.includes('invoice.payments = [\n      ...(invoice.payments ?? []),'));

  // --- P1: PDF com recibos em falta -------------------------------------------
  assert.equal(receiptsExpected({ automaticReceipts: true, paymentIds: ['a', 'b'], linkedPaymentIds: ['a'] }), 2);
  assert.equal(receiptsExpected({ automaticReceipts: false, paymentIds: ['a', 'b'], linkedPaymentIds: ['a'] }), 1);
  assert.equal(receiptsExpected({ automaticReceipts: true, paymentIds: [], linkedPaymentIds: [] }), 0);
  assert.equal(missingReceiptsWarning(1, 1), null);
  assert.equal(missingReceiptsWarning(0, 0), null);
  assert.match(missingReceiptsWarning(2, 1)!, /1 de 2 recibos — falta 1 recibo/);
  const route = readFileSync('src/app/api/faturas/[id]/pdf/route.ts', 'utf8');
  assert.ok(route.includes("'X-Recibos-Esperados'"));
  // a autorização vem antes de qualquer pedido ao Moloni
  assert.ok(route.indexOf('canOperateClinic') < route.indexOf('documentPdfLink('));

  // --- P1: orçamentos ----------------------------------------------------------
  const c = (id: string, plan: string, teeth: number[], phase: number) => ({ procedureId: id, planId: plan, treatmentTypeId: 't', toothNumbers: teeth, phase });
  // dois orçamentos ativos com o mesmo tratamento e dente: não escolhe
  assert.equal(pickPlanItemForAct([c('a', 'P1', [16], 1), c('b', 'P2', [16], 1)], { treatmentTypeId: 't', toothNumbers: [16] }), null);
  // fases diferentes em orçamentos diferentes continuam ambíguas
  assert.equal(pickPlanItemForAct([c('a', 'P1', [16], 1), c('b', 'P2', [16], 3)], { treatmentTypeId: 't', toothNumbers: [16] }), null);
  // só um orçamento tem o dente: esse
  assert.equal(pickPlanItemForAct([c('a', 'P1', [16], 1), c('b', 'P2', [26], 1)], { treatmentTypeId: 't', toothNumbers: [16] })?.procedureId, 'a');
  // mesmo orçamento, empate total: sempre o mesmo (id menor)
  assert.equal(pickPlanItemForAct([c('z', 'P1', [16], 1), c('m', 'P1', [16], 1)], { treatmentTypeId: 't', toothNumbers: [16] })?.procedureId, 'm');
  const procSrc = readFileSync('src/actions/procedures.ts', 'utf8');
  assert.ok(procSrc.includes('session.withTransaction'));
  assert.ok(procSrc.includes("{ _id: input.procedureId, treatmentPlanId: null }"));

  // --- P1: Kodak ---------------------------------------------------------------
  const k = (motivo: Parameters<typeof kodakApplyDecision>[0]['motivo'], o: Partial<{ includeShared: boolean; onlyProcess: number | null; approvedBy: string | null }> = {}) =>
    kodakApplyDecision({ motivo, includeShared: false, onlyProcess: null, approvedBy: null, ...o });
  assert.equal(k('repor'), 'apply');
  assert.equal(k('partilhada'), 'review'); // mesmo nome + data já não chega
  assert.equal(k('partilhada', { includeShared: true, onlyProcess: 89148 }), 'review'); // falta quem aprovou
  assert.equal(k('partilhada', { includeShared: true, approvedBy: 'Victor' }), 'review'); // falta --processo
  assert.equal(k('partilhada', { includeShared: true, onlyProcess: 89148, approvedBy: 'Victor' }), 'apply');
  assert.equal(k('formato inválido'), 'skip');
  assert.equal(k('ok'), 'skip');
  const k22 = readFileSync('scripts/migracao/22-kodak-pastas-calculadas.ts', 'utf8');
  assert.ok(!k22.includes("c.motivo === 'repor' || sameOne"), 'nome + data já não repõe sozinho');
  assert.ok(k22.includes('--apply exige --aprovado-por'));

  // --- 10/12: recibos automáticos só desde 08/12 às 17:00 -------------------
  assert.equal(m.paymentGetsAutomaticReceipt(new Date('2026-12-08T16:35:34Z')), false); // registado à mão
  assert.equal(m.paymentGetsAutomaticReceipt(new Date('2026-12-08T17:00:00Z')), true);
  assert.equal(m.paymentGetsAutomaticReceipt(new Date('2026-12-09T15:10:00Z')), true); // RE COL2026/61
  assert.equal(m.paymentGetsAutomaticReceipt(null), false);
  assert.ok(emSrc.includes('paymentGetsAutomaticReceipt(p.paidAt)'));
  assert.ok(readFileSync('src/app/admin/faturacao/[id]/page.tsx', 'utf8').includes('paymentGetsAutomaticReceipt(p.paidAt as Date)'));
  assert.ok(route.includes('paymentGetsAutomaticReceipt(p.paidAt as Date)'));

  console.log('auditoria-riscos-10-12: ok');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
