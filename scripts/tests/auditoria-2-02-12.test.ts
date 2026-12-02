// 📄 scripts/tests/auditoria-2-02-12.test.ts
// Correr: npx tsx scripts/tests/auditoria-2-02-12.test.ts
// Segunda auditoria (02/12/2026, noite). O teste com base de dados real das
// marcações em simultâneo está em scripts/integracao/concorrencia-marcacao.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bookingLockKeys } from '../../src/lib/availability';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('fecho: médico e clínica, sempre pela mesma ordem', () => {
  assert.deepEqual(bookingLockKeys({ doctorId: 'd1', clinicId: 'c1' }), ['doctor:d1', 'clinic:c1']);
  assert.deepEqual(bookingLockKeys({ doctorId: null, clinicId: 'c1' }), ['clinic:c1']);
});

test('isSlotAvailable fecha ANTES de contar, quando está numa transação', () => {
  const src = read('src/lib/availability.ts');
  const body = src.slice(src.indexOf('export async function isSlotAvailable'));
  const lockAt = body.indexOf('lockBookingResources(');
  const countAt = body.indexOf('Appointment.countDocuments(');
  assert.ok(lockAt > 0 && countAt > lockAt, 'o fecho tem de vir antes da contagem');
  assert.ok(body.slice(0, countAt).includes('if (params.session)'));
  assert.ok(src.includes("{ $inc: { seq: 1 }, $set: { at: new Date() } }"));
  assert.ok(src.includes('upsert: true, session: params.session'));
});

test('as três gravações transacionais passam a sessão ao isSlotAvailable', () => {
  const src = read('src/actions/appointments.ts');
  const calls = src.split('isSlotAvailable({').slice(1);
  const inTx = calls.filter(c => c.slice(0, 300).includes('session,'));
  assert.ok(inTx.length >= 3, `esperava ≥ 3 chamadas com sessão, há ${inTx.length}`);
});

test('médico tem de trabalhar na clínica: marcação, remarcação (mesmo com encaixe) e urgência', () => {
  const src = read('src/actions/appointments.ts');
  assert.equal((src.match(/!doctorWorksAt\(doctor, data\.clinicId\)/g) ?? []).length, 3);
  const resched = src.slice(src.indexOf('export async function rescheduleAppointmentAction'));
  const check = resched.indexOf('doctorWorksAt(');
  const force = resched.indexOf('if (doctor && !data.force)');
  assert.ok(check > 0 && check < force, 'a verificação da clínica vem antes (e fora) do "force"');
  const walkIn = src.slice(src.indexOf('export async function createWalkInAction'));
  assert.ok(walkIn.slice(0, 2500).includes('doctorWorksAt('));
});

test('cobrança só fatura atos com o valor que entrou na fatura', () => {
  const src = read('src/actions/billing.ts');
  assert.ok(src.includes('priceCents: priceSeen.get(String(d.id))'));
  assert.ok(src.includes('priceCents: discountedPrice.get(String(p._id)) ?? p.priceCents'));
});

test('sala de espera: médicos escalados no dia, mesmo sem pacientes', () => {
  const src = read('src/app/admin/sala-espera/page.tsx');
  assert.ok(src.includes('workingRangesForDate(d, clinic, date).length > 0'));
});

console.log(`\n${n} testes OK (auditoria-2-02-12)`);
