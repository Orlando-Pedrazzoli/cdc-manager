// 📄 scripts/tests/venda-produto-moloni-12-12.test.ts
// Correr: npx tsx scripts/tests/venda-produto-moloni-12-12.test.ts
// 12/12/2026 (Eliza): fatura e recibo Moloni da venda ao balcão.
import assert from 'node:assert/strict';
import {
  grossFromNet,
  netUnitPrice,
  parseInvoiceNif,
  saleInvoiceLines,
  saleInvoiceStatus,
  saleOurReference,
  saleProductReference,
} from '../../src/lib/product-sales';
import {
  productInvoicingReady,
  saleReleaseAllowed,
  saleSlotGate,
} from '../../src/lib/moloni-product-sale';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};

console.log('venda ao balcão — fatura Moloni (12/12/2026)');

test('5 casas decimais chegam: preço sem IVA × (1 + taxa) × qtd volta ao PVP (0,01–999,99 €, 1–10 un.)', () => {
  for (const rate of [0, 6, 13, 23]) {
    for (let cents = 1; cents <= 99_999; cents += cents < 500 ? 1 : 37) {
      for (const qty of [1, 2, 3, 7, 10]) {
        const unit = netUnitPrice(cents, rate);
        assert.equal(Math.round(unit * (1 + rate / 100) * qty * 100), cents * qty, `${cents}c × ${qty} a ${rate}%`);
      }
    }
  }
});

test('o caso da Eliza: 40,00 € a 23% → 32,52033 sem IVA, IVA 7,48', () => {
  assert.equal(netUnitPrice(4000, 23), 32.52033);
  assert.equal(grossFromNet(32.52033, 1, 23), 4000);
});

test('linhas da fatura: artigo "produto", referência PRD-<id>, taxa do catálogo', () => {
  const pid = '6757a1b2c3d4e5f6a7b8c9d0';
  const [l] = saleInvoiceLines([
    { productId: pid, name: 'Branqueamento - Whiteness Perfect 16% Fgm', quantity: 2, unitPriceCents: 4000, vatRate: 23 },
  ]);
  assert.equal(l.reference, `PRD-${pid}`);
  assert.ok(l.reference.length <= 30);
  assert.equal(l.productType, 1);
  assert.equal(l.qty, 2);
  assert.equal(l.vatRate, 23);
  assert.equal(l.unitPrice, 32.52033);
  assert.equal(saleProductReference(pid).length, 28);
  assert.equal(saleOurReference('abc'), 'CDC-VENDA-abc');
});

test('NIF: 9 dígitos, vazio ou 999999990 = consumidor final, resto inválido', () => {
  assert.equal(parseInvoiceNif('  '), '');
  assert.equal(parseInvoiceNif('999999990'), '');
  assert.equal(parseInvoiceNif('123 456 789'), '123456789');
  assert.equal(parseInvoiceNif('12345678'), null);
  assert.equal(parseInvoiceNif('PT123456789'), null);
});

test('estado da fatura de uma venda', () => {
  assert.equal(saleInvoiceStatus({}), 'none');
  assert.equal(saleInvoiceStatus({ fiscalDocument: 'FT 1' }), 'manual');
  assert.equal(saleInvoiceStatus({ fiscalDocument: 'FT COL2026/9', moloniInvoice: { documentId: 9 } }), 'issued');
  assert.equal(saleInvoiceStatus({ moloniInvoice: { state: 'processing' } }), 'processing');
  assert.equal(saleInvoiceStatus({ moloniInvoice: { state: 'failed' } }), 'failed');
  assert.equal(saleInvoiceStatus({ moloniInvoice: { state: 'reconciliation_required' } }), 'reconcile');
  assert.equal(saleInvoiceStatus({ moloniInvoice: { createdDocumentId: 5, state: null } }), 'reconcile');
});

test('direito de emitir: livre, ocupado, expirado, por confirmar, feito', () => {
  const now = Date.now();
  assert.equal(saleSlotGate(null, now), 'claim');
  assert.equal(saleSlotGate({ state: 'failed' }, now), 'claim');
  assert.equal(saleSlotGate({ state: 'processing', startedAt: new Date(now - 10_000) }, now), 'busy');
  assert.equal(saleSlotGate({ state: 'processing', startedAt: new Date(now - 4 * 60_000) }, now), 'expired');
  assert.equal(saleSlotGate({ state: 'reconciliation_required' }, now), 'reconcile');
  assert.equal(saleSlotGate({ state: null, createdDocumentId: 3 }, now), 'reconcile');
  assert.equal(saleSlotGate({ documentId: 3 }, now), 'done');
});

test('libertar um resultado incerto: só sem documento criado e depois da quarentena', () => {
  const now = Date.now();
  assert.deepEqual(saleReleaseAllowed({ state: 'reconciliation_required', sentAt: null }, now), { allowed: true });
  assert.equal(saleReleaseAllowed({ createdDocumentId: 9 }, now).allowed, false);
  const recent = saleReleaseAllowed({ state: 'reconciliation_required', startedAt: new Date(now - 60_000), sentAt: new Date(now - 59_000) }, now);
  assert.equal(recent.allowed, false);
  assert.ok(!recent.allowed && recent.until);
  assert.equal(saleReleaseAllowed({ state: 'reconciliation_required', startedAt: new Date(now - 16 * 60_000), sentAt: new Date(now - 16 * 60_000) }, now).allowed, true);
  assert.equal(saleReleaseAllowed({ state: 'reconciliation_required' }, now).allowed, false);
});

test('sem o imposto de 23% configurado, a fatura não sai (nem cria artigos)', () => {
  const keep = { ...process.env };
  Object.assign(process.env, {
    MOLONI_CLIENT_ID: 'x', MOLONI_CLIENT_SECRET: 'x', MOLONI_USERNAME: 'x', MOLONI_PASSWORD: 'x',
    MOLONI_COMPANY_ID: '1', MOLONI_DOCUMENT_SETS: '{"colombo":1}', MOLONI_CATEGORY_ID: '1', MOLONI_UNIT_ID: '1',
    MOLONI_EMISSION: 'on',
  });
  delete process.env.MOLONI_TAX_IDS;
  const r = productInvoicingReady([23]);
  assert.equal(r.ready, false);
  assert.ok(!r.ready && r.why.includes('MOLONI_TAX_IDS'));
  assert.equal(productInvoicingReady([0]).ready, true);
  process.env.MOLONI_TAX_IDS = '{"23":3962958,"6":3962963,"13":3962968}';
  assert.equal(productInvoicingReady([23, 6, 13]).ready, true);
  process.env.MOLONI_EMISSION = 'off';
  assert.equal(productInvoicingReady([23]).ready, false);
  for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
  Object.assign(process.env, keep);
});

console.log(`${n} testes OK`);
