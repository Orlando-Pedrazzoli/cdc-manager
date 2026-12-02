// 📄 scripts/tests/historico-divida-dentoral.test.ts
// 02/12/2026 — "o mais importante, o histórico de dívida": regras do que conta
// como dívida do Dentoral (src/lib/legacy-debt.ts).
import assert from 'node:assert/strict';
import {
  isLegacyCreditNote,
  isLegacyDebtAct,
  legacyActDebtCents,
  legacyInvoiceDueCents,
  legacyMoneyToCents,
  legacyOrigin,
} from '../../src/lib/legacy-debt';

// --- Valores do Dentoral ---------------------------------------------------
assert.equal(legacyMoneyToCents('70.00'), 7000);
assert.equal(legacyMoneyToCents('70,5'), 7050);
assert.equal(legacyMoneyToCents(12.345), 1235);
assert.equal(legacyMoneyToCents(''), 0);
assert.equal(legacyMoneyToCents(null), 0);
assert.equal(legacyMoneyToCents('abc'), 0);

// --- Atos ----------------------------------------------------------------------
const act = (over: Record<string, unknown> = {}) => ({
  status: 'invoiced',
  invoiceId: null,
  legacyId: 'tratexec:1',
  executedAt: new Date('2026-10-01T10:00:00Z'),
  priceCents: 9000,
  legacyData: { sitFac: 0, valuePac: '70.00' },
  ...over,
});
// por faturar no Dentoral → dívida, pela parte do paciente
assert.equal(isLegacyDebtAct(act()), true);
assert.equal(legacyActDebtCents(act()), 7000);
// faturado em parte → conta
assert.equal(isLegacyDebtAct(act({ legacyData: { sitFac: 2, valuePac: '40' } })), true);
// faturado / anulado / talão no Dentoral → não
assert.equal(isLegacyDebtAct(act({ legacyData: { sitFac: 1, valuePac: '70' } })), false);
assert.equal(isLegacyDebtAct(act({ legacyData: { sitFac: 99, valuePac: '70' } })), false);
assert.equal(isLegacyDebtAct(act({ legacyData: { sitFac: 50, valuePac: '70' } })), false);
// lançado no CDC (sem legacyId) → não
assert.equal(isLegacyDebtAct(act({ legacyId: null })), false);
// já faturado no CDC → não
assert.equal(isLegacyDebtAct(act({ invoiceId: 'x' })), false);
// a realizar (sem data) → não
assert.equal(isLegacyDebtAct(act({ executedAt: null })), false);
// anulado no CDC → não
assert.equal(isLegacyDebtAct(act({ status: 'void' })), false);
// parte do paciente a 0 (só entidade) → não
assert.equal(isLegacyDebtAct(act({ legacyData: { sitFac: 0, valuePac: '0.00' } })), false);
// sem ValuePac → preço do ato
assert.equal(legacyActDebtCents(act({ legacyData: { sitFac: 0 } })), 9000);
// Buraca
assert.equal(isLegacyDebtAct(act({ legacyId: 'buraca:tratexec:7' })), true);
assert.equal(legacyOrigin('buraca:tratexec:7'), 'Buraca');
assert.equal(legacyOrigin('tratexec:7'), 'Colombo');

// --- Faturas ---------------------------------------------------------------------
const ft = { legacyId: '121-1-10', kind: 'FT', docTypeName: 'Fatura', voided: false, totalCents: 10000, paidCents: 3000, relatedLegacyIds: [] };
assert.equal(legacyInvoiceDueCents(ft), 7000);
// paga / anulada / fatura-recibo → 0
assert.equal(legacyInvoiceDueCents({ ...ft, paidCents: 10000 }), 0);
assert.equal(legacyInvoiceDueCents({ ...ft, voided: true }), 0);
assert.equal(legacyInvoiceDueCents({ ...ft, kind: 'FR' }), 0);
// nota de crédito ligada abate; anulada ou de outra fatura não
const nc = { legacyId: '124-1-3', kind: 'NC', docTypeName: 'Nota de Crédito', voided: false, totalCents: 2000, paidCents: 0, relatedLegacyIds: ['121-1-10'] };
assert.equal(legacyInvoiceDueCents(ft, [nc]), 5000);
assert.equal(legacyInvoiceDueCents(ft, [{ ...nc, voided: true }]), 7000);
assert.equal(legacyInvoiceDueCents(ft, [{ ...nc, relatedLegacyIds: ['121-1-11'] }]), 7000);
// valor negativo na NC conta pelo absoluto
assert.equal(legacyInvoiceDueCents(ft, [{ ...nc, totalCents: -2000 }]), 5000);
// recibo marcado como NC pelo Dentoral não abate (já está no ValorPago)
const recibo = { ...nc, docTypeName: 'Recibo' };
assert.equal(isLegacyCreditNote(recibo), false);
assert.equal(legacyInvoiceDueCents(ft, [recibo]), 7000);
// nunca negativo
assert.equal(legacyInvoiceDueCents(ft, [{ ...nc, totalCents: 50000 }]), 0);

console.log('✓ historico-divida-dentoral: regras da dívida do Dentoral');
