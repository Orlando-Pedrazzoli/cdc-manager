// 📄 scripts/tests/perf-dentoral-caixa.test.ts
// Correr: npx tsx scripts/tests/perf-dentoral-caixa.test.ts
// Desempenho 3 (04/12/2026): pagamentos de dívidas do Dentoral no fecho e no
// diário de caixa pelo índice parcial (antes: Colombo 330 784 documentos
// lidos, 2 s, em cada fecho). Script: scripts/integracao/explain-dentoral-caixa.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import LegacyInvoice, { legacyPaidBetween } from '../../src/models/LegacyInvoice';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const read = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8');

test('condição: o mesmo intervalo de antes + o $exists que o índice parcial exige', () => {
  const a = new Date('2026-12-04T00:00:00Z');
  const b = new Date('2026-12-05T00:00:00Z');
  assert.deepEqual(legacyPaidBetween(a, b), { 'cdcPayments.paidAt': { $exists: true, $gte: a, $lt: b } });
});

test('mesmos documentos: $exists não exclui nada que o intervalo apanhasse', () => {
  // um documento sem pagamentos nunca satisfazia $gte/$lt; com pagamentos, $exists é verdade
  const docs = [
    { cdcPayments: [] as { paidAt: Date }[] },
    { cdcPayments: [{ paidAt: new Date('2026-12-04T10:00:00Z') }] },
    { cdcPayments: [{ paidAt: new Date('2026-11-04T10:00:00Z') }] },
  ];
  const a = new Date('2026-12-04T00:00:00Z');
  const b = new Date('2026-12-05T00:00:00Z');
  const before = docs.filter(d => d.cdcPayments.some(p => p.paidAt >= a) && d.cdcPayments.some(p => p.paidAt < b));
  const after = docs.filter(d => d.cdcPayments.length > 0 && d.cdcPayments.some(p => p.paidAt >= a) && d.cdcPayments.some(p => p.paidAt < b));
  assert.deepEqual(after, before);
});

test('índice parcial declarado no modelo, com nome; o script cria o mesmo', () => {
  const idx = LegacyInvoice.schema.indexes().find(([k]) => JSON.stringify(k) === '{"cdcPayments.paidAt":1,"clinicId":1}');
  assert.ok(idx);
  assert.equal((idx![1] as { name?: string }).name, 'cdcPayments.paidAt_1_clinicId_1_parcial');
  assert.deepEqual((idx![1] as { partialFilterExpression?: unknown }).partialFilterExpression, {
    'cdcPayments.paidAt': { $exists: true },
  });
  const script = read('scripts/criar-indices-dentoral-caixa.ts');
  assert.ok(script.includes("const NAME = 'cdcPayments.paidAt_1_clinicId_1_parcial';"));
});

test('fecho e diário de caixa usam a condição partilhada', () => {
  assert.ok(read('src/lib/cash-close-data.ts').includes('...legacyPaidBetween(from, to),'));
  assert.ok(read('src/lib/listagens.ts').includes('...legacyPaidBetween(s, e),'));
  assert.ok(!/'cdcPayments\.paidAt': \{ \$gte/.test(read('src/lib/cash-close-data.ts') + read('src/lib/listagens.ts')));
});

console.log(`\n${n} testes passaram (perf Dentoral / caixa)`);
