// 📄 scripts/tests/auditoria-3-03-12.test.ts
// Correr: npx tsx scripts/tests/auditoria-3-03-12.test.ts
// Terceira auditoria (03/12/2026): fecho das marcações na 1.ª criação,
// duração na marcação (07/09), fecho de caixa por turno (14), orçamento
// corrigido no próprio dia (20), portal (23), produção do mês (03),
// clínica por omissão (11) e foto na consulta (19). O teste com MongoDB real
// das marcações em simultâneo é `npm run test:integracao`.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDuplicateKeyError, markTransient } from '../../src/lib/availability';
import {
  dragSelection,
  durationLabel,
  stepBookingDuration,
  validBookingDuration,
} from '../../src/lib/booking-duration';
import {
  cashCloseTotals,
  clinicHasTwoShifts,
  parseShift,
  shiftWindow,
  splitByWeight,
} from '../../src/lib/cash-close';
import { canEditPlanSameDay, isPlanVisibleToPatient } from '../../src/lib/budgets';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// --- Concorrência: 1.ª criação do documento de fecho -------------------------
test('E11000 reconhecida e marcada como transitória (o withTransaction repete)', () => {
  assert.equal(isDuplicateKeyError({ code: 11000 }), true);
  assert.equal(isDuplicateKeyError({ code: 112 }), false);
  assert.equal(isDuplicateKeyError(null), false);
  const labels: string[] = [];
  const err = { code: 11000, addErrorLabel: (l: string) => labels.push(l) };
  assert.equal(markTransient(err), err);
  assert.deepEqual(labels, ['TransientTransactionError']);
  const plain: { code: number; errorLabels?: string[] } = { code: 11000 };
  markTransient(plain);
  assert.deepEqual(plain.errorLabels, ['TransientTransactionError']);
});

test('fecho: documento criado fora da transação antes do $inc dentro dela', () => {
  const src = read('src/lib/availability.ts');
  const body = src.slice(src.indexOf('export async function lockBookingResources'));
  const pre = body.indexOf('$setOnInsert');
  const inTx = body.indexOf('upsert: true, session: params.session');
  assert.ok(pre > 0 && inTx > pre);
  assert.ok(body.includes('if (isDuplicateKeyError(err)) throw markTransient(err);'));
});

test('teste de integração: sem dropDatabase, conta erros inesperados, tem comando npm', () => {
  const src = read('scripts/integracao/concorrencia-marcacao.ts');
  assert.ok(!src.includes('dropDatabase'));
  assert.ok(src.includes("deleteMany({ clinicId })"));
  assert.ok(src.includes("errors === 0"));
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['test:integracao'], 'tsx scripts/integracao/concorrencia-marcacao.ts');
});

// --- 07 / 09: duração escolhida na marcação ---------------------------------
test('duração: de 5 em 5, entre 5 min e 8 h', () => {
  assert.equal(validBookingDuration(45), 45);
  assert.equal(validBookingDuration('30'), 30);
  assert.equal(validBookingDuration(''), null);
  assert.equal(validBookingDuration(null), null);
  assert.equal(validBookingDuration(42), null);
  assert.equal(validBookingDuration(0), null);
  assert.equal(validBookingDuration(485), null);
  assert.equal(stepBookingDuration(30, 15), 45);
  assert.equal(stepBookingDuration(5, -15), 5);
  assert.equal(stepBookingDuration(475, 15), 480);
  assert.equal(durationLabel(75), '1 h 15 min');
  assert.equal(durationLabel(45), '45 min');
  assert.equal(durationLabel(60), '1 h');
});

test('arrastar: para baixo ou para cima dá a mesma seleção; clique não é arrasto', () => {
  assert.deepEqual(dragSelection(600, 640), { startMin: 600, durationMin: 45 });
  assert.deepEqual(dragSelection(640, 600), { startMin: 600, durationMin: 45 });
  assert.equal(dragSelection(600, 600), null);
  assert.deepEqual(dragSelection(600, 605), { startMin: 600, durationMin: 10 });
});

test('servidor aceita a duração na marcação e nas horas livres', () => {
  const ap = read('src/actions/appointments.ts');
  assert.ok(ap.includes('data.durationMin ?? treatment.durationMin + (treatment.bufferMin ?? 0)'));
  const ag = read('src/actions/agenda.ts');
  assert.ok(ag.includes('...(override ? { durationMin: override } : {})'));
  const modal = read('src/components/agenda/NewAppointmentModal.tsx');
  assert.ok(modal.includes("name='durationMin'"));
  assert.ok(modal.includes('validBookingDuration(i.durationMin)'));
  const grid = read('src/components/agenda/AgendaGrid.tsx');
  assert.ok(grid.includes('preferredDurationMin={slot?.durationMin ?? null}'));
  assert.ok(grid.includes('onMouseDown='));
});

test('linha do orçamento guarda o tempo (modelo, validação, editor)', () => {
  assert.ok(read('src/models/TreatmentPlan.ts').includes('durationMin: { type: Number, min: 5, max: 480, default: null }'));
  assert.ok(read('src/lib/validations/procedure.ts').includes(".multipleOf(5, 'A duração vai de 5 em 5 minutos')"));
  assert.ok(read('src/components/clinico/PlanEditor.tsx').includes("label='Tempo (min)'"));
});

// --- 14: fecho de caixa por turno --------------------------------------------
test('turnos (Victor, 03/12): Colombo fecha a manhã quando a receção quiser; Buraca fecho único', () => {
  assert.equal(clinicHasTwoShifts('colombo'), true);
  assert.equal(clinicHasTwoShifts('buraca'), false);
  assert.equal(parseShift('manha', true), 'manha');
  assert.equal(parseShift('manha', false), 'dia');
  assert.equal(parseShift('x', true), 'dia');
  const dayStart = new Date('2026-12-03T00:00:00Z');
  const dayEnd = new Date('2026-12-04T00:00:00Z');
  const closedAt = new Date('2026-12-03T16:37:00Z'); // "às vezes passa"
  const now = new Date('2026-12-03T12:00:00Z');
  // sem fecho: manhã até agora, noite ainda não começou
  assert.deepEqual(shiftWindow({ shift: 'manha', dayStart, dayEnd, closedAt: null, now }), { from: dayStart, to: now });
  assert.equal(shiftWindow({ shift: 'noite', dayStart, dayEnd, closedAt: null, now }), null);
  // com fecho às 16:37: manhã até lá, noite daí ao fim do dia
  assert.deepEqual(shiftWindow({ shift: 'manha', dayStart, dayEnd, closedAt, now }), { from: dayStart, to: closedAt });
  assert.deepEqual(shiftWindow({ shift: 'noite', dayStart, dayEnd, closedAt, now }), { from: closedAt, to: dayEnd });
  assert.deepEqual(shiftWindow({ shift: 'dia', dayStart, dayEnd, closedAt, now }), { from: dayStart, to: dayEnd });
  // dia já passado sem fecho: manhã = dia todo
  const later = new Date('2026-12-05T10:00:00Z');
  assert.deepEqual(shiftWindow({ shift: 'manha', dayStart, dayEnd, closedAt: null, now: later }), { from: dayStart, to: dayEnd });
});

test('repartição por médico soma sempre o valor pago', () => {
  const r = splitByWeight(1000, [
    { doctorId: 'a', weight: 1 },
    { doctorId: 'b', weight: 2 },
  ]);
  assert.equal(r.a + r.b, 1000);
  assert.equal(r.b, 667);
  assert.deepEqual(splitByWeight(500, []), { '': 500 });
});

test('totais por meio e por médico', () => {
  const t = cashCloseTotals([
    { method: 'cash', amountCents: 2000, doctorWeights: [{ doctorId: 'a', weight: 1 }] },
    { method: 'card', amountCents: 3000, doctorWeights: [{ doctorId: 'b', weight: 1 }] },
    { method: 'cash', amountCents: 5000, doctorWeights: [{ doctorId: 'a', weight: 1 }] },
  ]);
  assert.equal(t.count, 3);
  assert.equal(t.totalCents, 10000);
  assert.deepEqual(t.byMethod, { cash: 7000, card: 3000 });
  assert.deepEqual(t.byDoctor, { a: 7000, b: 3000 });
});

test('página, PDF e menu do fecho de caixa', () => {
  assert.ok(existsSync(join(root, 'src/app/admin/caixa/page.tsx')));
  assert.ok(existsSync(join(root, 'src/app/admin/caixa/pdf/route.ts')));
  assert.ok(read('src/components/layout/AdminSidebar.tsx').includes("href: '/admin/caixa'"));
  assert.ok(existsSync(join(root, 'src/models/CashShiftClose.ts')));
  const act = read('src/actions/cash-close.ts');
  assert.ok(act.includes("if (g.role !== 'admin') return { ok: false, error: 'Só a gestão reabre o turno.' };"));
});

// --- 20: orçamento corrigido no próprio dia ----------------------------------
test('corrigir/apagar: rascunho sempre; apresentado só hoje e sem resposta', () => {
  const today = '2026-12-03';
  const at = (iso: string) => new Date(iso);
  assert.equal(canEditPlanSameDay({ status: 'draft' }, today), true);
  assert.equal(canEditPlanSameDay({ status: 'proposed', proposedAt: at('2026-12-03T10:00:00Z') }, today), true);
  // 23:30 de Lisboa no dia 2 (inverno = UTC) não é hoje
  assert.equal(canEditPlanSameDay({ status: 'proposed', proposedAt: at('2026-12-02T23:30:00Z') }, today), false);
  assert.equal(canEditPlanSameDay({ status: 'proposed', proposedAt: at('2026-12-03T10:00:00Z'), approvedAt: at('2026-12-03T11:00:00Z') }, today), false);
  assert.equal(canEditPlanSameDay({ status: 'approved', proposedAt: at('2026-12-03T10:00:00Z') }, today), false);
  assert.equal(canEditPlanSameDay({ status: 'draft', items: [{ procedureId: 'x' }] }, today), false);
});

test('médico vê quem fez o orçamento e os botões só quando a regra deixa', () => {
  const page = read('src/app/doutor/pacientes/[id]/plano/page.tsx');
  assert.ok(page.includes('feito por'));
  assert.ok(page.includes('String(p.doctorId) === doctorId && canEditPlanSameDay(p, today)'));
  assert.ok(page.includes('inactivatedAt: null'));
  const actions = read('src/actions/plans.ts');
  assert.ok(actions.includes('export async function updatePlanAction'));
  assert.ok(actions.includes('export async function deletePlanAction'));
  assert.equal((actions.match(/canEditPlanSameDay\(plan, todayLisbon\(\)\)/g) ?? []).length, 2);
});

// --- 23: portal do paciente ---------------------------------------------------
test('portal: orçamentos apresentados e não inativos; documentos com "Ver"', () => {
  assert.equal(isPlanVisibleToPatient({ status: 'proposed' }), true);
  assert.equal(isPlanVisibleToPatient({ status: 'draft' }), false);
  assert.equal(isPlanVisibleToPatient({ status: 'declined', inactivatedAt: new Date() }), false);
  assert.ok(existsSync(join(root, 'src/app/conta/orcamentos/[id]/pdf/route.ts')));
  const ver = read('src/app/conta/documentos/[id]/ver/route.ts');
  assert.ok(ver.includes('visibleToPatient: true') && ver.includes('voidedAt: null') && ver.includes('patientId,'));
  const pdf = read('src/lib/budget-pdf-data.ts');
  assert.ok(pdf.includes('String(plan.patientId) !== params.patientId'));
  assert.ok(pdf.includes('doctorHasRelation(params.doctorId'));
});

// --- 03, 11, 19, 21 -------------------------------------------------------------
test('03: a lista "Produção por dia" cobre o mês inteiro', () => {
  // Auditoria 12/12/2026: o cálculo passou para lib/doctor-month-finance
  const src = read('src/lib/doctor-month-finance.ts');
  assert.ok(src.includes('aggStart: monthStart < spark30Start ? monthStart : spark30Start'));
  assert.ok(src.includes('executedAt: { $gte: w.aggStart, $lt: w.dayEnd }'));
});

test('11: stock, próteses, relatórios e listagens abrem no posto/Colombo', () => {
  for (const p of [
    'src/app/admin/stock/page.tsx',
    'src/app/admin/proteses/page.tsx',
    'src/app/admin/relatorios/page.tsx',
    'src/app/admin/relatorios/ocupacao/page.tsx',
  ])
    assert.ok(read(p).includes('clinicsPostFirst'), p);
  const list = read('src/app/admin/listagens/[key]/page.tsx');
  assert.ok(list.includes("sp.clinica === 'ambas'"));
  assert.ok(list.includes("<option value='ambas'>Ambas</option>"));
});

test('19: foto do paciente na consulta do médico', () => {
  const src = read('src/app/doutor/consulta/[id]/page.tsx');
  assert.ok(src.includes("select('name processNumber birthDate kodakFolder photoPublicId')"));
  assert.ok(src.includes('src={photoUrl}'));
});

test('21: aviso com os dias que ainda têm marcações sem médico', () => {
  const src = read('src/app/admin/agenda/page.tsx');
  assert.ok(src.includes('doctorId: null,'));
  assert.ok(src.includes('sem médico'));
});

console.log(`\nauditoria-3-03-12: ${n} testes OK`);
