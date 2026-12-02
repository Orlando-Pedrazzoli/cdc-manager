// 📄 scripts/tests/historico-divida-dentoral.test.ts
// 02/12/2026 — "o mais importante, o histórico de dívida": o que conta
// como dívida do Dentoral (src/lib/legacy-debt.ts).
import assert from 'node:assert/strict';
import {
  isLegacyCreditNote,
  legacyDentoralDueCents,
  legacyPaymentError,
  legacyInvoiceDueCents,
  legacyOrigin,
} from '../../src/lib/legacy-debt';

// Dívida do Dentoral = faturas FT por pagar (os atos SitFac 0 não contam:
// 12,6 M€ em 141 mil atos no resumo de 02/12 — não é dívida real).
assert.equal(legacyOrigin('buraca:121-1-10'), 'Buraca');
assert.equal(legacyOrigin('121-1-10'), 'Colombo');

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

// --- Cobrar no CDC (02/12/2026) --------------------------------------------------
// pagamentos recebidos no CDC abatem; o que ficou no Dentoral não muda
assert.equal(legacyInvoiceDueCents({ ...ft, cdcPayments: [{ amountCents: 2000 }] }), 5000);
assert.equal(legacyDentoralDueCents({ ...ft, cdcPayments: [{ amountCents: 2000 }] }), 7000);
assert.equal(legacyInvoiceDueCents({ ...ft, cdcPayments: [{ amountCents: 2000 }, { amountCents: 5000 }] }), 0);
// dada como resolvida → sai
assert.equal(legacyInvoiceDueCents({ ...ft, cdcResolved: { at: new Date() } }), 0);
// valores aceites: > 0 e até ao que falta
assert.equal(legacyPaymentError(7000, 7000), null);
assert.equal(legacyPaymentError(100, 7000), null);
assert.match(legacyPaymentError(7001, 7000) ?? '', /não pode passar/);
assert.match(legacyPaymentError(0, 7000) ?? '', /maior do que zero/);
assert.match(legacyPaymentError(Number.NaN, 7000) ?? '', /maior do que zero/);
assert.match(legacyPaymentError(500, 0) ?? '', /já não tem valor/);

console.log('✓ historico-divida-dentoral: regras da dívida do Dentoral');
