// 📄 scripts/tests/relatorios-duvidas-03-12.test.ts
// Dúvidas do Victor sobre os relatórios (03/12/2026): recebido por médico,
// cobrado pelos pagamentos do mês, taxa de faltas.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  missRatePct,
  paymentsInRange,
  receivedByDoctor,
  type ReceivedInvoice,
} from '../../src/lib/received-by-doctor';

const D = (s: string) => new Date(s);
const DEC = [D('2026-12-01T00:00:00Z'), D('2027-01-01T00:00:00Z')] as const;

test('faltas: base = realizadas + faltas (o exemplo do Victor dá 36 %)', () => {
  assert.equal(missRatePct(147, 83), 36);
  assert.equal(missRatePct(0, 0), 0);
  assert.equal(missRatePct(10, 0), 0);
});

test('recebido: pagamento dividido pelos médicos das linhas', () => {
  const inv: ReceivedInvoice = {
    totalCents: 10_000,
    lines: [
      { procedureId: 'a', priceCents: 7_000 },
      { procedureId: 'b', priceCents: 3_000 },
    ],
    payments: [{ amountCents: 10_000, paidAt: D('2026-12-03T10:00:00Z') }],
  };
  const doc = (id: string) => (id === 'a' ? 'dr1' : 'dr2');
  const r = receivedByDoctor([inv], doc, ...DEC);
  assert.equal(r.get('dr1'), 7_000);
  assert.equal(r.get('dr2'), 3_000);
});

test('recebido: só os pagamentos do mês; parcial conta pelo que entrou', () => {
  const inv: ReceivedInvoice = {
    totalCents: 50_000,
    lines: [{ procedureId: 'p', priceCents: 50_000 }],
    payments: [
      { amountCents: 25_000, paidAt: D('2026-12-05T10:00:00Z') },
      { amountCents: 25_000, paidAt: D('2027-01-05T10:00:00Z') },
    ],
  };
  const r = receivedByDoctor([inv], () => 'dr', ...DEC);
  assert.equal(r.get('dr'), 25_000);
  assert.equal(paymentsInRange(inv, ...DEC).length, 1);
});

test('recebido: arredondamento bate ao cêntimo com o pagamento', () => {
  const inv: ReceivedInvoice = {
    totalCents: 300,
    lines: [
      { procedureId: 'a', priceCents: 100 },
      { procedureId: 'b', priceCents: 100 },
      { procedureId: 'c', priceCents: 100 },
    ],
    payments: [{ amountCents: 100, paidAt: D('2026-12-05T10:00:00Z') }],
  };
  const r = receivedByDoctor([inv], id => id, ...DEC);
  assert.equal([...r.values()].reduce((s, v) => s + v, 0), 100);
});

test('recebido: fatura anulada não conta; documento antigo conta pela data de pagamento', () => {
  const base = {
    totalCents: 1_000,
    lines: [{ procedureId: 'p', priceCents: 1_000 }],
  };
  const voided: ReceivedInvoice = {
    ...base,
    status: 'voided',
    payments: [{ amountCents: 1_000, paidAt: D('2026-12-05T10:00:00Z') }],
  };
  const old: ReceivedInvoice = { ...base, paidAt: D('2026-12-05T10:00:00Z') };
  const r = receivedByDoctor([voided, old], () => 'dr', ...DEC);
  assert.equal(r.get('dr'), 1_000);
});
