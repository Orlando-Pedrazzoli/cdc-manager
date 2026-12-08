// 📄 scripts/tests/faturacao-medico-04-12.test.ts
// Pedidos de 04/12 (01, 19b, 19d): ecrã "Faturação do médico".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDentoralDay, totalsByOrigin, invoiceNumberLabel } from '../../src/lib/doctor-billing-data';
import { transitionDueByDoctorClinic } from '../../src/lib/transition-day';
import { rowPayable, rowClinicShare } from '../../src/lib/doctor-month-totals';

// 01/12 em Lisboa = [01/12 00:00, 02/12 00:00) (inverno: UTC+0)
assert.equal(isDentoralDay(new Date('2026-12-01T00:00:00Z')), true);
assert.equal(isDentoralDay(new Date('2026-12-01T23:59:59Z')), true);
assert.equal(isDentoralDay(new Date('2026-12-02T00:00:00Z')), false);
assert.equal(isDentoralDay(null), false);

const o = totalsByOrigin([
  { origin: 'Dentoral 01/12', priceCents: 7000 },
  { origin: 'CDC', priceCents: 6000 },
  { origin: 'CDC', priceCents: 4000 },
]);
assert.deepEqual(o, { 'Dentoral 01/12': { n: 1, cents: 7000 }, CDC: { n: 2, cents: 10000 } });

assert.equal(invoiceNumberLabel({ _id: 'x', moloniDocumentNumber: 'FT COL2026/56' }), 'FT COL2026/56');
assert.equal(invoiceNumberLabel({ _id: '6aee08c297c383eebc740114', moloniDocumentNumber: null }), 'Interno #740114');

// dívida da Helena (FT 2838: 180 €, 90 € pagos) → 90 € por receber da Dra. Nataliia
const due = transitionDueByDoctorClinic([
  { legacyId: '2838', kind: 'FT', clinicId: 'col', totalCents: 18000, paidCents: 9000, lines: [{ doctorId: 'nat', patientCents: 9000 }, { doctorId: 'nat', patientCents: 9000 }] },
  { legacyId: '5493', kind: 'NC', clinicId: 'col', totalCents: 9000, paidCents: 9000, lines: [{ doctorId: 'nat', patientCents: 9000 }] },
  { legacyId: '9', kind: 'FT', clinicId: 'col', totalCents: 5000, paidCents: 0, cdcResolved: { at: new Date() }, lines: [{ doctorId: 'x', patientCents: 5000 }] },
]);
assert.equal(due.get('nat|col'), 9000);
assert.equal(due.has('x|col'), false);

// a pagar = comissão + estornos; parte da clínica = recebido − a pagar
assert.equal(rowPayable({ commissionCents: 67000, adjCommissionCents: -1000 }), 66000);
assert.equal(rowClinicShare({ receivedCents: 167500, commissionCents: 67000, adjCommissionCents: 0 }), 100500); // Dr. Éder (19d)

// o médico só vê o seu (doctorId da sessão) e com os valores ocultos ao abrir
const doctorPage = readFileSync('src/app/doutor/faturacao/page.tsx', 'utf8');
assert.ok(doctorPage.includes("mode='doctor'"));
assert.ok(doctorPage.includes('medico: undefined'));
assert.ok(doctorPage.includes('session.user.doctorId'));
const view = readFileSync('src/components/faturacao-medico/DoctorBillingPage.tsx', 'utf8');
assert.ok(view.includes("<HiddenValues startHidden={mode === 'doctor'}>"));
assert.ok(view.includes("mode === 'doctor'\n      ? (sessionDoctorId ?? '')"));
const adminPage = readFileSync('src/app/admin/faturacao-medico/page.tsx', 'utf8');
assert.ok(adminPage.includes("session.user.role !== 'admin'"));
// os Relatórios usam o mesmo cálculo
assert.ok(readFileSync('src/app/admin/relatorios/page.tsx', 'utf8').includes('loadDoctorClinicTotals('));
console.log('faturacao-medico-04-12: ok');
