// 📄 scripts/tests/faturacao-totais-recebido.test.ts
// Victor, 07/12 (print de "Pag. por regularizar"): o CDC somava o total das
// faturas pagas em parte e deixava "Cobrado" a 0 €.
import assert from 'node:assert/strict';
import { billingSummary } from '../../src/lib/billing-summary';

// O exemplo do print: 2 faturas, 380 € (180 € em dívida) e 830 € (415 € em dívida)
const s = billingSummary([{ _id: 'pending', count: 2, cents: 121000, paid: 20000 + 41500 }]);
assert.equal(s.billedCents, 121000);
assert.equal(s.receivedCents, 61500);
assert.equal(s.dueCents, 59500);
assert.deepEqual(s.byStatus.get('pending'), { count: 2, cents: 59500, dueOnly: true });

// Com emitidas pagas, anuladas e uma por emitir
const m = billingSummary([
  { _id: 'issued', count: 50, cents: 400000, paid: 400000 },
  { _id: 'awaiting-emission', count: 2, cents: 14000, paid: 14000 },
  { _id: 'pending', count: 1, cents: 38000, paid: 20000 },
  { _id: 'voided', count: 3, cents: 21000, paid: 21000 },
]);
assert.equal(m.billedCents, 452000); // anuladas fora
assert.equal(m.receivedCents, 434000);
assert.equal(m.dueCents, 18000);
assert.equal(m.byStatus.get('issued')?.cents, 400000);
assert.equal(m.byStatus.get('voided')?.cents, 21000);
// transferência a confirmar (nada pago ainda)
assert.equal(billingSummary([{ _id: 'pending', count: 1, cents: 5000, paid: 0 }]).dueCents, 5000);

console.log('faturacao-totais-recebido: ok');
