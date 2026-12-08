// 📄 scripts/tests/relatorios-recebido-dentoral-0112.test.ts
// Relatórios: o recebido das faturas do Dentoral de 01/12 entra por médico
// e clínica (a "Parte da clínica" deixava de ficar negativa).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transitionReceivedByDoctorClinic } from '../../src/lib/transition-day';

const C = 'col', A = 'drA', B = 'drB';
const from = new Date('2026-12-01T00:00:00Z');
const to = new Date('2027-01-01T00:00:00Z');
const docs = [
  // fatura-recibo paga no Dentoral, dois médicos
  { legacyId: '1', kind: 'FR', clinicId: C, totalCents: 10000, paidCents: 10000, lines: [{ doctorId: A, patientCents: 7500 }, { doctorId: B, patientCents: 2500 }] },
  // fatura com metade paga (caso Helena: 180 €, 90 € pagos)
  { legacyId: '2', kind: 'FT', clinicId: C, totalCents: 18000, paidCents: 9000, lines: [{ doctorId: B, patientCents: 18000 }] },
  // recibos não somam (o que pagam já está no pago da fatura)
  { legacyId: '3', kind: 'NC', clinicId: C, totalCents: 9000, paidCents: 9000, lines: [{ doctorId: B, patientCents: 9000 }] },
  // anulada não conta
  { legacyId: '4', kind: 'FR', clinicId: C, totalCents: 5000, paidCents: 5000, voided: true, lines: [{ doctorId: A, patientCents: 5000 }] },
];
const dec = transitionReceivedByDoctorClinic(docs, from, to, true);
assert.equal(dec.get(`${A}|${C}`), 7500);
assert.equal(dec.get(`${B}|${C}`), 2500 + 9000);

// pagamento da dívida feito no CDC em janeiro: conta só em janeiro
const withCdc = [{ ...docs[1], cdcPayments: [{ amountCents: 9000, paidAt: new Date('2027-01-10T10:00:00Z') }] }];
assert.equal(transitionReceivedByDoctorClinic(withCdc, from, to, true).get(`${B}|${C}`), 9000);
const jan = transitionReceivedByDoctorClinic(withCdc, to, new Date('2027-02-01T00:00:00Z'), false);
assert.equal(jan.get(`${B}|${C}`), 9000);

const page = readFileSync('src/app/admin/relatorios/page.tsx', 'utf8');
assert.ok(readFileSync('src/lib/doctor-month-totals.ts', 'utf8').includes('transitionReceivedByDoctorClinic('));
assert.ok(!page.includes('não está no recebido do CDC'));
console.log('relatorios-recebido-dentoral-0112: ok');
