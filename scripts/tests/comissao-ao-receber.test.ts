// 📄 scripts/tests/comissao-ao-receber.test.ts
// Comissão sobre o valor recebido (Victor, 03/12/2026) — regras puras.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMISSION_ON_PAYMENT_FROM,
  commissionEventsForInvoice,
  eventsInRange,
  isCommissionOnPayment,
  pendingForProcedure,
  type CommissionInvoice,
  type CommissionProc,
} from '../../src/lib/commission-on-payment';
import {
  needsAdjustmentOnVoid,
  oldRuleCommissionMatch,
  monthBoundsUtc,
} from '../../src/lib/commission-accounting';

const D = (s: string) => new Date(s);
const NEW = D('2026-12-03T10:00:00Z');
const OLD = D('2026-12-02T10:00:00Z');
const sum = (xs: { commissionCents: number }[]) =>
  xs.reduce((s, x) => s + x.commissionCents, 0);

function procs(entries: [string, CommissionProc][]) {
  return new Map(entries);
}

test('corte: atos desde 03/12/2026 (00:00 de Lisboa)', () => {
  assert.equal(COMMISSION_ON_PAYMENT_FROM.toISOString(), '2026-12-03T00:00:00.000Z');
  assert.equal(isCommissionOnPayment(D('2026-12-02T23:59:59Z')), false);
  assert.equal(isCommissionOnPayment(D('2026-12-03T00:00:00Z')), true);
  assert.equal(isCommissionOnPayment(null, NEW), true);
  assert.equal(isCommissionOnPayment(null), false);
});

test('exemplo do Victor: prótese de 500 € a 40 %, paga em 2 vezes', () => {
  const inv: CommissionInvoice = {
    _id: 'f1',
    totalCents: 50_000,
    lines: [{ procedureId: 'p1', priceCents: 50_000 }],
    payments: [
      { amountCents: 25_000, paidAt: D('2026-12-05T10:00:00Z') },
      { amountCents: 25_000, paidAt: D('2027-01-10T10:00:00Z') },
    ],
  };
  const ev = commissionEventsForInvoice(inv, procs([['p1', { commissionCents: 20_000, executedAt: NEW }]]));
  assert.equal(ev.length, 2);
  const [dec0, dec1] = monthBoundsUtc('2026-12');
  const [jan0, jan1] = monthBoundsUtc('2027-01');
  assert.equal(sum(eventsInRange(ev, dec0, dec1)), 10_000);
  assert.equal(sum(eventsInRange(ev, jan0, jan1)), 10_000);
  assert.equal(ev[0].receivedCents, 25_000);
  assert.equal(ev[0].kind, 'payment');
});

test('arredondamento sobre o acumulado: 3 terços dão a comissão exata', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 10_000,
    lines: [{ procedureId: 'p', priceCents: 10_000 }],
    payments: [3333, 3333, 3334].map((a, i) => ({
      amountCents: a,
      paidAt: D(`2026-12-1${i}T10:00:00Z`),
    })),
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 1001, executedAt: NEW }]]));
  assert.equal(sum(ev), 1001);
  assert.equal(ev.reduce((s, e) => s + e.receivedCents, 0), 10_000);
});

test('fatura com dois médicos: o pagamento divide-se pelo valor de cada ato', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 40_000,
    lines: [
      { procedureId: 'a', priceCents: 30_000 },
      { procedureId: 'b', priceCents: 10_000 },
    ],
    payments: [{ amountCents: 20_000, paidAt: D('2026-12-04T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(
    inv,
    procs([
      ['a', { commissionCents: 12_000, executedAt: NEW }],
      ['b', { commissionCents: 5_000, executedAt: NEW }],
    ]),
  );
  assert.equal(ev.find(e => e.procedureId === 'a')!.commissionCents, 6_000);
  assert.equal(ev.find(e => e.procedureId === 'b')!.commissionCents, 2_500);
  assert.equal(ev.find(e => e.procedureId === 'a')!.receivedCents, 15_000);
});

test('ato da regra antiga na mesma fatura não gera movimentos', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 20_000,
    lines: [
      { procedureId: 'velho', priceCents: 10_000 },
      { procedureId: 'novo', priceCents: 10_000 },
    ],
    payments: [{ amountCents: 20_000, paidAt: D('2026-12-04T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(
    inv,
    procs([
      ['velho', { commissionCents: 4_000, executedAt: OLD }],
      ['novo', { commissionCents: 4_000, executedAt: NEW }],
    ]),
  );
  assert.deepEqual(ev.map(e => e.procedureId), ['novo']);
  assert.equal(sum(ev), 4_000);
});

test('ato feito e não pago: nada ganho, tudo por receber', () => {
  const st = pendingForProcedure({ commissionCents: 20_000, priceCents: 50_000 }, []);
  assert.deepEqual(st, {
    commissionCents: 20_000,
    earnedCents: 0,
    pendingCents: 20_000,
    receivedCents: 0,
    dueCents: 50_000,
  });
});

test('pagamento parcial: o que falta pagar e a comissão por receber', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 50_000,
    lines: [{ procedureId: 'p', priceCents: 50_000 }],
    payments: [{ amountCents: 20_000, paidAt: D('2026-12-04T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 20_000, executedAt: NEW }]]));
  const st = pendingForProcedure({ commissionCents: 20_000, priceCents: 50_000 }, ev);
  assert.equal(st.earnedCents, 8_000);
  assert.equal(st.pendingCents, 12_000);
  assert.equal(st.dueCents, 30_000);
});

test('nota de crédito de valor baixa o que falta pagar: pago o resto, comissão completa', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 50_000,
    lines: [{ procedureId: 'p', priceCents: 50_000 }],
    payments: [{ amountCents: 40_000, paidAt: D('2026-12-04T10:00:00Z') }],
    creditNotes: [{ kind: 'value', totalCents: 10_000, createdAt: D('2026-12-20T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 20_000, executedAt: NEW }]]));
  assert.equal(sum(ev), 20_000);
  assert.equal(ev[1].kind, 'credit');
  assert.equal(ev[1].commissionCents, 4_000);
});

test('nota de crédito de linhas: a linha creditada estorna o que já tinha ganho', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 20_000,
    lines: [
      { procedureId: 'a', priceCents: 10_000 },
      { procedureId: 'b', priceCents: 10_000 },
    ],
    payments: [{ amountCents: 10_000, paidAt: D('2026-12-04T10:00:00Z') }],
    creditNotes: [{ kind: 'lines', totalCents: 10_000, lineIndexes: [1], createdAt: D('2027-01-05T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(
    inv,
    procs([
      ['a', { commissionCents: 4_000, executedAt: NEW }],
      ['b', { commissionCents: 4_000, executedAt: NEW }],
    ]),
  );
  const [jan0, jan1] = monthBoundsUtc('2027-01');
  const jan = eventsInRange(ev, jan0, jan1);
  // b estorna os 2 000 ganhos em dezembro; a fica paga por inteiro
  assert.equal(jan.find(e => e.procedureId === 'b')!.commissionCents, -2_000);
  assert.equal(jan.find(e => e.procedureId === 'b')!.kind, 'void');
  assert.equal(jan.find(e => e.procedureId === 'a')!.commissionCents, 2_000);
  assert.equal(sum(ev.filter(e => e.procedureId === 'b')), 0);
});

test('fatura anulada depois de paga: estorno total na data da anulação', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 10_000,
    lines: [{ procedureId: 'p', priceCents: 10_000 }],
    payments: [{ amountCents: 10_000, paidAt: D('2026-12-04T10:00:00Z') }],
    status: 'voided',
    voidedAt: D('2027-01-08T10:00:00Z'),
    creditNotes: [{ kind: 'total', totalCents: 10_000, createdAt: D('2027-01-08T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 4_000, executedAt: NEW }]]));
  assert.deepEqual(ev.map(e => e.commissionCents), [4_000, -4_000]);
  assert.equal(ev[1].at.toISOString(), '2027-01-08T10:00:00.000Z');
  // O ato volta à cobrança e é pago numa fatura nova: ganha de novo, uma só vez no total
  const novo: CommissionInvoice = {
    _id: 'g',
    totalCents: 10_000,
    lines: [{ procedureId: 'p', priceCents: 10_000 }],
    payments: [{ amountCents: 10_000, paidAt: D('2027-01-08T11:00:00Z') }],
  };
  const ev2 = commissionEventsForInvoice(novo, procs([['p', { commissionCents: 4_000, executedAt: NEW }]]));
  const st = pendingForProcedure({ commissionCents: 4_000, priceCents: 10_000 }, [...ev, ...ev2]);
  assert.equal(st.earnedCents, 4_000);
  assert.equal(st.pendingCents, 0);
});

test('anulada sem nota de crédito registada: usa voidedAt', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 10_000,
    lines: [{ procedureId: 'p', priceCents: 10_000 }],
    payments: [{ amountCents: 10_000, paidAt: D('2026-12-04T10:00:00Z') }],
    status: 'voided',
    voidedAt: D('2026-12-04T12:00:00Z'),
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 4_000, executedAt: NEW }]]));
  assert.equal(sum(ev), 0);
});

test('documento sem lista de pagamentos conta como pago na data de pagamento', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 10_000,
    lines: [{ procedureId: 'p', priceCents: 10_000 }],
    paidAt: D('2026-12-04T10:00:00Z'),
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 4_000, executedAt: NEW }]]));
  assert.equal(sum(ev), 4_000);
  // lista vazia = nada pago
  const ev2 = commissionEventsForInvoice({ ...inv, payments: [] }, procs([['p', { commissionCents: 4_000, executedAt: NEW }]]));
  assert.equal(ev2.length, 0);
});

test('comissão fixa também segue a proporção paga', () => {
  const inv: CommissionInvoice = {
    _id: 'f',
    totalCents: 8_000,
    lines: [{ procedureId: 'p', priceCents: 8_000 }],
    payments: [{ amountCents: 2_000, paidAt: D('2026-12-04T10:00:00Z') }],
  };
  const ev = commissionEventsForInvoice(inv, procs([['p', { commissionCents: 1_500, executedAt: NEW }]]));
  assert.equal(sum(ev), 375);
});

test('regra antiga: sem estorno pela comissão inteira nos atos novos; listagem só até 02/12', () => {
  assert.equal(needsAdjustmentOnVoid(NEW, D('2027-02-01T10:00:00Z')), false);
  assert.equal(needsAdjustmentOnVoid(D('2026-11-20T10:00:00Z'), D('2026-12-05T10:00:00Z')), true);
  const [s, e] = monthBoundsUtc('2026-12');
  const m = oldRuleCommissionMatch(s, e) as { executedAt: { $lt: Date } };
  assert.equal(m.executedAt.$lt.toISOString(), COMMISSION_ON_PAYMENT_FROM.toISOString());
  const [s2, e2] = monthBoundsUtc('2026-11');
  const m2 = oldRuleCommissionMatch(s2, e2) as { executedAt: { $lt: Date } };
  assert.equal(m2.executedAt.$lt.toISOString(), e2.toISOString());
  const [s3, e3] = monthBoundsUtc('2027-01');
  const m3 = oldRuleCommissionMatch(s3, e3) as { executedAt: { $gte: Date; $lt: Date } };
  assert.ok(m3.executedAt.$lt.getTime() <= m3.executedAt.$gte.getTime(), 'janeiro: nenhum ato da regra antiga');
});
