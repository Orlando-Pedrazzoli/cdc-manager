// 📄 scripts/tests/faturacao-dia-dentoral-0112.test.ts
// 19a (Victor A5): faturas do Dentoral de 01/12 na Faturação de dezembro.
import assert from 'node:assert/strict';
import { periodIncludesDay, transitionDocsToShow, transitionTotals } from '../../src/lib/transition-day';

assert.equal(periodIncludesDay('2026-12-01', '2027-01-01'), true); // dezembro
assert.equal(periodIncludesDay('2026-12-01', '2026-12-02'), true); // o dia
assert.equal(periodIncludesDay('2026-12-02', '2026-12-08'), false);
assert.equal(periodIncludesDay('2026-11-01', '2026-12-01'), false); // novembro

const fr = { legacyId: '120-13912-177664', kind: 'FR', totalCents: 4000, paidCents: 4000 };
const ft2838 = { legacyId: '121-33155-2838', kind: 'FT', totalCents: 18000, paidCents: 9000 };
const rec5493 = { legacyId: '123-33155-5493', kind: 'NC', totalCents: 9000, paidCents: 9000, relatedLegacyIds: ['121-33155-2838'] };
const rec5492 = { legacyId: '123-88632-5492', kind: 'NC', totalCents: 50000, paidCents: 50000, relatedLegacyIds: ['121-88632-2693'] };
const docs = [fr, ft2838, rec5493, rec5492];

assert.deepEqual(transitionDocsToShow(docs).map(d => d.legacyId), [fr.legacyId, ft2838.legacyId, rec5493.legacyId]);
assert.deepEqual(transitionTotals(transitionDocsToShow(docs)), { billedCents: 22000, receivedCents: 13000, dueCents: 9000 });
// A Helena paga os 90 € no CDC → nada por receber
assert.deepEqual(transitionTotals([{ ...ft2838, cdcPayments: [{ amountCents: 9000 }] }]), { billedCents: 18000, receivedCents: 18000, dueCents: 0 });
// Dívida dada como resolvida pela gestão
assert.equal(transitionTotals([{ ...ft2838, cdcResolved: { at: new Date() } }]).dueCents, 0);
// Anulados não entram
assert.equal(transitionTotals([{ ...fr, voided: true }]).billedCents, 0);

console.log('faturacao-dia-dentoral-0112: ok');

// A página usa estas regras e soma aos totais
import { readFileSync } from 'node:fs';
const page = readFileSync('src/app/admin/faturacao/page.tsx', 'utf8');
assert.ok(page.includes('periodIncludesDay(periodFrom, periodTo)'));
assert.ok(page.includes('summary.billedCents + transition.billedCents'));
assert.ok(page.includes('lisbonToUtc(LAST_DENTORAL_DAY, 24 * 60)'));
console.log('faturacao-dia-dentoral-0112 (página): ok');
