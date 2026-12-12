// 📄 scripts/tests/primeiro-dia-02-12.test.ts
// Correr: npx tsx scripts/tests/primeiro-dia-02-12.test.ts
// Primeiro dia de uso (Victor, 02/12/2026): regras puras das correções.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextFreeFrom, slotStatus } from '../../src/lib/slot-status';
import {
  parseEurosToCents,
  procedurePriceEditBlock,
  repricedFields,
} from '../../src/lib/procedure-price';
import { defaultClinic } from '../../src/lib/branding';
import { draftHasContent } from '../../src/lib/appointment-draft';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const h = (hh: number, mm = 0) => hh * 60 + mm;
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// --- 01: sem sobreposição ----------------------------------------------------
const day = {
  free: ['09:00', '09:05', '10:30', '10:35'],
  busy: [{ startMin: h(9, 30), endMin: h(10, 30), label: 'MARIA SILVA' }],
  durationMin: 30,
};
test('01: hora livre', () => {
  assert.equal(slotStatus(day, '09:00').kind, 'free');
});
test('01: hora por cima de outra marcação → ocupado, com quem e quando', () => {
  const s = slotStatus(day, '09:45');
  assert.equal(s.kind, 'busy');
  assert.match(s.text, /MARIA SILVA das 09:30 às 10:30/);
});
test('01: a duração conta — 09:10 + 30 min toca às 09:30', () => {
  assert.equal(slotStatus(day, '09:10').kind, 'busy');
});
test('01: acabar exatamente quando a outra começa não é sobreposição', () => {
  assert.notEqual(slotStatus({ ...day, free: [...day.free, '09:00'] }, '09:00').kind, 'busy');
  assert.equal(slotStatus(day, '10:30').kind, 'free');
});
test('01: fora do horário', () => {
  assert.equal(slotStatus(day, '20:00').kind, 'outside');
});
test('01: sugere a próxima hora livre', () => {
  assert.equal(nextFreeFrom(day, '09:45'), '10:30');
  assert.equal(nextFreeFrom(day, '11:00'), null);
});
test('01: o servidor deixou de aceitar sobreposição (marcar, remarcar, estender)', () => {
  // Auditoria 12/12/2026: a atribuição de médico passou para lib/assign-doctor
  const src =
    read('src/actions/appointments.ts') + read('src/lib/assign-doctor.ts');
  assert.equal((src.match(/allowDoctorOverlap: true/g) ?? []).length, 0);
  assert.ok((src.match(/allowDoctorOverlap: false/g) ?? []).length >= 4);
  const agenda = read('src/actions/agenda.ts');
  assert.equal((agenda.match(/allowDoctorOverlap: true/g) ?? []).length, 0);
});

// --- 21: médico obrigatório ---------------------------------------------------
test('21: marcação, remarcação e urgência exigem médico', () => {
  const src = read('src/actions/appointments.ts');
  assert.equal((src.match(/'Escolha o médico\.'\)/g) ?? []).length, 3);
  assert.ok(!src.includes(".nullable(),\n  ),\n  treatmentTypeId"));
  assert.ok(src.includes('export async function assignDoctorAction'));
});

// --- 11: Colombo pré-definido -------------------------------------------------
test('11: sem clínica principal, vale o Colombo (não a primeira por ordem)', () => {
  const list = [{ slug: 'buraca' }, { slug: 'colombo' }];
  assert.equal(defaultClinic(list)?.slug, 'colombo');
  assert.equal(defaultClinic([{ slug: 'buraca', isDefault: true }, { slug: 'colombo' }])?.slug, 'buraca');
  assert.equal(defaultClinic([{ slug: 'outra' }])?.slug, 'outra');
});

// --- 18: valor do ato -----------------------------------------------------------
const DOC = 'a'.repeat(24);
const now = new Date('2026-12-15T12:00:00Z');
const act = (over: Partial<{ status: string; invoiceId: unknown; doctorId: string | null; executedAt: Date | null }> = {}) => ({
  status: 'completed',
  invoiceId: null,
  doctorId: DOC,
  executedAt: new Date('2026-12-02T10:00:00Z'),
  ...over,
});
test('18: o dono e a gestão alteram um ato por faturar do mês', () => {
  assert.equal(procedurePriceEditBlock(act(), { doctorId: DOC }, now), null);
  assert.equal(procedurePriceEditBlock(act(), { isAdmin: true }, now), null);
});
test('18: outro médico, faturado, anulado ou mês fechado → não', () => {
  assert.match(procedurePriceEditBlock(act(), { doctorId: 'b'.repeat(24) }, now) ?? '', /não lhe pertence/);
  assert.match(procedurePriceEditBlock(act({ status: 'invoiced' }), { doctorId: DOC }, now) ?? '', /faturado/);
  assert.match(procedurePriceEditBlock(act({ invoiceId: 'x' }), { isAdmin: true }, now) ?? '', /faturado/);
  assert.match(procedurePriceEditBlock(act({ status: 'void' }), { isAdmin: true }, now) ?? '', /anulado/);
  assert.match(
    procedurePriceEditBlock(act({ executedAt: new Date('2026-11-20T10:00:00Z') }), { isAdmin: true }, now) ?? '',
    /mês deste ato já fechou/,
  );
  assert.equal(procedurePriceEditBlock(act(), null, now), 'Sem permissões.');
});
test('18: euros escritos à portuguesa', () => {
  assert.equal(parseEurosToCents('45,50'), 4550);
  assert.equal(parseEurosToCents('45'), 4500);
  assert.equal(parseEurosToCents('45.5 €'), 4550);
  assert.equal(parseEurosToCents('-3'), null);
  assert.equal(parseEurosToCents('abc'), null);
  assert.equal(parseEurosToCents('1,234'), null);
});
test('18: comissão percentual recalcula; fixa não muda; desconto sai', () => {
  const pct = repricedFields({ costCents: 1000, commissionMode: 'percent', commissionRate: 0.3, commissionCents: 1500 }, 6000);
  assert.equal(pct.priceCents, 6000);
  assert.equal(pct.listPriceCents, 6000);
  assert.equal(pct.discountCents, 0);
  assert.equal(pct.commissionBaseCents, 5000);
  assert.equal(pct.commissionCents, 1500);
  const fixed = repricedFields({ costCents: 0, commissionMode: 'fixed', commissionRate: 0, commissionCents: 2000 }, 9000);
  assert.equal(fixed.commissionCents, 2000);
});

// --- 22: rascunho -----------------------------------------------------------------
test('22: rascunho só quando há algo escrito', () => {
  const empty = { patient: null, newMode: false, newFirst: '', newLast: '', newPhone: '', newNoPhone: false, treatmentId: '', doctorId: 'x', date: '2026-12-03', start: '10:00', note: '', channel: 'front-desk' as const };
  assert.equal(draftHasContent(empty), false);
  assert.equal(draftHasContent({ ...empty, patient: { id: '1', label: 'A' } }), true);
  assert.equal(draftHasContent({ ...empty, note: 'ligar antes' }), true);
});

// --- 12: relação clínica -------------------------------------------------------------
test('12: relação do médico conta marcação, ato ou orçamento', () => {
  const src = read('src/lib/patient-access-data.ts');
  assert.ok(src.includes('Procedure.exists(filter)'));
  assert.ok(src.includes('TreatmentPlan.exists(filter)'));
  assert.ok(read('src/lib/rbac.ts').includes('doctorHasRelation('));
});

console.log(`\n${n} testes OK (primeiro-dia-02-12)`);
