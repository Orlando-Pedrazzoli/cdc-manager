// 📄 scripts/tests/auditoria-tecnica-12-12.test.ts
// Auditoria técnica de 12/12/2026 — testes das partes PURAS das correções.
// (Os cenários com base de dados a sério — concorrência, transações — estão
// em scripts/integracao/auditoria-tecnica-12-12.ts.)
// Correr: npx tsx scripts/tests/auditoria-tecnica-12-12.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  unionStrings,
  mergeDeclaredIntoActive,
  staleActiveAlerts,
  alertsDiff,
  describeAlertSet,
  parseBaseRevision,
  currentRevisionOf,
  revisionFilter,
  declaredAlertsOf,
  activeAlertsOf,
  anamnesisOrigin,
  type AlertSet,
} from '../../src/lib/anamnesis-alerts';
import {
  draftKey,
  parseDraft,
  draftEntriesFrom,
  groupEntries,
  DRAFT_TTL_MS,
  DRAFT_VERSION,
} from '../../src/lib/anamnesis-draft';
import { assignmentNeedsSlotCheck } from '../../src/lib/assign-doctor';
import { rescheduleDurationMin } from '../../src/lib/booking-duration';
import {
  fitsWithinRanges,
  slotStartsInRanges,
  mergeRanges,
  intersectRanges,
} from '../../src/lib/availability';
import { monthWindows } from '../../src/lib/doctor-month-finance';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const src = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');
const set = (p: Partial<AlertSet>): AlertSet => ({
  allergies: [],
  medications: [],
  conditions: [],
  ...p,
});

// -----------------------------------------------------------------------------
// P0 · Anamnese — Problema A (revisão)
// -----------------------------------------------------------------------------
test('revisão: obrigatória e só números inteiros ≥ 0', () => {
  assert.equal(parseBaseRevision('0'), 0);
  assert.equal(parseBaseRevision(' 7 '), 7);
  assert.equal(parseBaseRevision(null), null);
  assert.equal(parseBaseRevision(''), null);
  assert.equal(parseBaseRevision('-1'), null);
  assert.equal(parseBaseRevision('1.5'), null);
  assert.equal(parseBaseRevision('abc'), null);
});

test('revisão: fichas antigas sem número contam como 0 (compatibilidade)', () => {
  assert.equal(currentRevisionOf(null), 0);
  assert.equal(currentRevisionOf({}), 0);
  assert.equal(currentRevisionOf({ anamnesisRevision: null }), 0);
  assert.equal(currentRevisionOf({ anamnesisRevision: 4 }), 4);
  // filtro da revisão 0 apanha documentos sem o campo (null = em falta)
  assert.deepEqual(revisionFilter(0), { anamnesisRevision: { $in: [0, null] } });
  assert.deepEqual(revisionFilter(3), { anamnesisRevision: 3 });
});

test('revisão: as 3 gravações (médico/receção/portal e resumo clínico) exigem-na', () => {
  const a = src('src/actions/anamnesis.ts');
  assert.match(a, /parseBaseRevision\(params\.formData\.get\('anamnesisRevision'\)\)/);
  assert.match(a, /writeAnamnesisRevision\(/);
  // já não há $set às cegas da ficha fora da transação
  const persistBody = a.slice(a.indexOf('async function persist('), a.indexOf('function auditSuffix('));
  assert.doesNotMatch(persistBody, /ClinicalRecord\.updateOne/);
  const p = src('src/actions/procedures.ts');
  assert.match(p, /kind: 'clinical-summary'/);
  assert.match(p, /parseBaseRevision\(formData\.get\('anamnesisRevision'\)\)/);
  const w = src('src/lib/anamnesis-write.ts');
  assert.match(w, /withTransaction/);
  assert.match(w, /revisionFilter\(params\.baseRevision\)/);
  assert.match(w, /anamnesisRevision: next/);
  assert.match(w, /throw new AnamnesisConflictError\(\)/);
});

test('revisão: todos os formulários da ficha enviam a revisão que abriram', () => {
  const q = src('src/components/clinico/AnamnesisQuestionnaire.tsx');
  assert.match(q, /name='anamnesisRevision' value=\{baseRevision\}/);
  const f = src('src/components/clinico/AnamneseForm.tsx');
  assert.match(f, /name='anamnesisRevision' value=\{initial\.revision\}/);
  for (const page of [
    'src/app/admin/pacientes/[id]/page.tsx',
    'src/app/conta/anamnese/page.tsx',
    'src/app/doutor/consulta/[id]/page.tsx',
    'src/app/doutor/pacientes/[id]/page.tsx',
  ]) {
    assert.match(src(page), /currentRevisionOf\(/, page);
  }
});

// -----------------------------------------------------------------------------
// P0 · Anamnese — Problema B (alertas)
// -----------------------------------------------------------------------------
test('alertas: união sem duplicados (maiúsculas/espaços)', () => {
  assert.deepEqual(unionStrings(['Látex', 'Penicilina'], [' látex ', 'Iodo']), [
    'Látex',
    'Penicilina',
    'Iodo',
  ]);
});

test('alertas: a ficha acrescenta e NUNCA remove um alerta ativo', () => {
  const active = set({
    allergies: ['Penicilina'],
    medications: ['Varfarina'],
    conditions: [{ condition: 'Diabetes', detail: 'tipo 2' }],
  });
  // o paciente "corrigiu" e já não declara nada
  const merged = mergeDeclaredIntoActive(active, set({ allergies: ['Látex'] }));
  assert.deepEqual(merged.allergies, ['Penicilina', 'Látex']);
  assert.deepEqual(merged.medications, ['Varfarina']);
  assert.deepEqual(merged.conditions, [{ condition: 'Diabetes', detail: 'tipo 2' }]);
});

test('alertas: o que a declaração deixou de referir fica sinalizado ao médico', () => {
  const active = set({ allergies: ['Penicilina', 'Látex'], medications: ['Varfarina'] });
  const declared = set({ allergies: ['látex'] });
  const stale = staleActiveAlerts(active, declared);
  assert.deepEqual(stale.allergies, ['Penicilina']);
  assert.deepEqual(stale.medications, ['Varfarina']);
  // sem declaração registada (fichas antigas/migração) não se sinaliza nada
  assert.deepEqual(staleActiveAlerts(active, null), set({}));
});

test('alertas: remoção explícita do médico fica descrita (saiu/entrou)', () => {
  const d = alertsDiff(
    set({ allergies: ['Penicilina', 'Látex'] }),
    set({ allergies: ['Látex', 'Iodo'] }),
  );
  assert.deepEqual(d.removed.allergies, ['Penicilina']);
  assert.deepEqual(d.added.allergies, ['Iodo']);
  assert.equal(describeAlertSet(d.removed), 'alergias: Penicilina');
  assert.equal(describeAlertSet(set({})), '');
});

test('alertas: duas gravações seguidas — a 2.ª parte do resultado da 1.ª', () => {
  // Simula o que acontece dentro da transação: cada gravação funde com os
  // alertas LIDOS NA BASE nesse momento, não com os que a página tinha
  let base = set({});
  base = mergeDeclaredIntoActive(base, set({ allergies: ['Látex'] })); // receção
  base = mergeDeclaredIntoActive(base, set({ allergies: ['Iodo'] })); // portal
  assert.deepEqual(base.allergies, ['Látex', 'Iodo']);
});

test('alertas: leitura dos documentos (ativos, declarados)', () => {
  assert.deepEqual(
    activeAlertsOf({ allergies: ['A', null], currentMedications: [], systemicConditions: [{ condition: 'X' }] }),
    { allergies: ['A'], medications: [], conditions: [{ condition: 'X', detail: null }] },
  );
  assert.equal(declaredAlertsOf({ declaredAlerts: { allergies: ['A'] } }), null); // sem data = nunca declarado
  assert.deepEqual(
    declaredAlertsOf({ declaredAlerts: { allergies: ['A'], declaredAt: new Date() } })?.allergies,
    ['A'],
  );
});

test('alertas: o resumo clínico do médico guarda a lista CONFIRMADA', () => {
  const p = src('src/actions/procedures.ts');
  assert.match(p, /confirmedAlerts: \{/);
  assert.match(p, /REMOVIDO pelo médico/);
  const a = src('src/actions/anamnesis.ts');
  assert.match(a, /declaredAlerts: \{/);
  assert.match(a, /mergeDeclaredIntoActive\(active, declared\)/);
});

// -----------------------------------------------------------------------------
// P0 · Anamnese — Problema C (histórico)
// -----------------------------------------------------------------------------
test('histórico: origem médico/receção/paciente/gestão', () => {
  assert.equal(anamnesisOrigin('doctor'), 'medico');
  assert.equal(anamnesisOrigin('receptionist'), 'rececao');
  assert.equal(anamnesisOrigin('patient'), 'paciente');
  assert.equal(anamnesisOrigin('admin'), 'gestao');
});

test('histórico: escrito na mesma transação, com autor, perfil, data e versões', () => {
  const w = src('src/lib/anamnesis-write.ts');
  assert.match(w, /AnamnesisRevision\.create\(\s*\[/);
  assert.match(w, /\{ session \},\s*\);\s*out = /);
  for (const f of ['patientId', 'authorUserId', 'authorRole', 'origin', 'previousRevision', 'revision: next', 'snapshot:', 'previousSnapshot:']) {
    assert.ok(w.includes(f), f);
  }
  const m = src('src/models/AnamnesisRevision.ts');
  assert.doesNotMatch(m, /\.index\(/); // sem índices automáticos
  // notas privadas do médico não entram no histórico
  assert.doesNotMatch(w, /doctorPrivateNotes/);
});

// -----------------------------------------------------------------------------
// P1 · Anamnese — rascunho e perda de preenchimento
// -----------------------------------------------------------------------------
test('rascunho: chave isolada por utilizador e por paciente', () => {
  const u1 = 'a'.repeat(24);
  const u2 = 'b'.repeat(24);
  const p1 = 'c'.repeat(24);
  assert.notEqual(draftKey(u1, p1), draftKey(u2, p1));
  assert.notEqual(draftKey(u1, p1), draftKey(u1, 'd'.repeat(24)));
  assert.equal(draftKey(undefined, p1), null); // sem utilizador, sem rascunho
  assert.equal(draftKey('', p1), null);
  assert.match(draftKey(u1, undefined) ?? '', /:portal$/);
});

test('rascunho: expira e rejeita dados inválidos', () => {
  const now = 1_800_000_000_000;
  const ok = {
    v: DRAFT_VERSION,
    savedAt: now - 1000,
    baseRevision: 2,
    entries: [['g.reason', 'Dor']],
    req: { takesMedication: true },
    includePediatric: false,
    includeAesthetic: true,
  };
  assert.equal(parseDraft(JSON.stringify(ok), now)?.baseRevision, 2);
  assert.equal(parseDraft(JSON.stringify({ ...ok, savedAt: now - DRAFT_TTL_MS - 1 }), now), null);
  assert.equal(parseDraft(JSON.stringify({ ...ok, v: 99 }), now), null);
  assert.equal(parseDraft('{nope', now), null);
  assert.equal(parseDraft(null, now), null);
});

test('rascunho: guarda os campos livres, não os técnicos nem os controlados', () => {
  const fd = new FormData();
  fd.set('patientId', 'x');
  fd.set('anamnesisRevision', '3');
  fd.set('g.reason', 'Dor no 36');
  fd.append('g.conditions[]', 'diabetes');
  fd.append('g.conditions[]', 'asma');
  fd.append('g.allergies[]', 'latex'); // controlado (estado req)
  const e = draftEntriesFrom(fd);
  assert.deepEqual(e, [
    ['g.reason', 'Dor no 36'],
    ['g.conditions[]', 'diabetes'],
    ['g.conditions[]', 'asma'],
  ]);
  assert.deepEqual(groupEntries(e).get('g.conditions[]'), ['diabetes', 'asma']);
});

test('formulário: sem reset automático, sem duplo envio, sessionStorage e aviso de saída', () => {
  const q = src('src/components/clinico/AnamnesisQuestionnaire.tsx');
  assert.doesNotMatch(q, /<form[^>]*\baction=\{/); // o <form action> apagava os campos
  assert.match(q, /onSubmit=\{onSubmit\}/);
  assert.match(q, /if \(pending \|\| submitting\.current \|\| !complete\) return;/);
  assert.match(q, /beforeunload/);
  assert.match(q, /sessionStorage/);
  assert.doesNotMatch(q, /localStorage/);
  assert.match(q, /A gravar… não feche esta página\./);
  // a gravação só conta como feita depois da resposta positiva
  assert.match(q, /\/\/ Só aqui \(resposta positiva do servidor\)[\s\S]*clearDraft\(\);/);
});

// -----------------------------------------------------------------------------
// P0 · Agendamentos — atribuição de médico
// -----------------------------------------------------------------------------
test('atribuição: quando verificar e quando só fechar', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const fut = new Date(now + 3600_000);
  const past = new Date(now - 3600_000);
  assert.deepEqual(assignmentNeedsSlotCheck({ status: 'confirmed', endAt: fut }, now), { lock: true, check: true });
  // urgência: pode sobrepor, mas toma o fecho
  assert.deepEqual(assignmentNeedsSlotCheck({ status: 'checked-in', endAt: fut, isUrgent: true }, now), { lock: true, check: false });
  // cancelada / passada: não ocupa horário futuro
  assert.deepEqual(assignmentNeedsSlotCheck({ status: 'cancelled', endAt: fut }, now), { lock: false, check: false });
  assert.deepEqual(assignmentNeedsSlotCheck({ status: 'confirmed', endAt: past }, now), { lock: false, check: false });
});

test('atribuição: transação + fecho existente + gravação condicional + auditoria', () => {
  const lib = src('src/lib/assign-doctor.ts');
  assert.match(lib, /session\.withTransaction/);
  assert.match(lib, /isSlotAvailable\(\{[\s\S]*session,/);
  assert.match(lib, /lockBookingResources\(\{ doctorId: params\.doctorId, clinicId, session \}\)/);
  assert.match(lib, /doctorId: null,\s*status: appt\.status/);
  assert.doesNotMatch(lib, /bookinglocks/); // nenhum mecanismo novo de fecho
  const act = src('src/actions/appointments.ts');
  const fn = act.slice(act.indexOf('export async function assignDoctorAction'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /requireStaffForClinic/);
  assert.match(body, /assignDoctorInTransaction/);
  assert.match(body, /logAudit/);
  assert.match(body, /revalidatePath\('\/admin\/agenda'\)/);
  assert.doesNotMatch(body, /Appointment\.updateOne/); // a escrita só na transação
});

// -----------------------------------------------------------------------------
// P1 · Agenda — lista de horários livres = regras da gravação
// -----------------------------------------------------------------------------
test('horários: todo o início oferecido cabe na regra da gravação (propriedade)', () => {
  let seed = 12;
  const rnd = (k: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % k;
  };
  for (let i = 0; i < 2000; i++) {
    const doctor = [{ start: 480 + rnd(120), end: 900 + rnd(500) }];
    const clinic = [
      { start: 540, end: 960 },
      { start: 960, end: 1380 },
    ];
    const ranges = mergeRanges(intersectRanges(doctor, clinic));
    const total = 5 * (1 + rnd(48));
    const grid = [5, 15][rnd(2)];
    for (const s of slotStartsInRanges(ranges, total, grid)) {
      assert.ok(fitsWithinRanges(s, s + total, ranges), `${s}+${total}`);
    }
  }
  const act = src('src/actions/appointments.ts');
  assert.equal((act.match(/fitsWithinRanges\(startMin, startMin \+ totalMin, ranges\)/g) ?? []).length, 2);
});

test('remarcação: lista e gravação usam a mesma duração', () => {
  const s = new Date('2026-12-14T10:00:00Z');
  assert.equal(rescheduleDurationMin(s, new Date('2026-12-14T10:45:00Z'), { durationMin: 30 }), 45);
  // marcação antiga sem duração: a do catálogo (antes a lista usava 5 min)
  assert.equal(rescheduleDurationMin(s, s, { durationMin: 30, bufferMin: 10 }), 40);
  assert.equal(rescheduleDurationMin(s, s, null), 5);
  assert.match(src('src/actions/agenda.ts'), /rescheduleDurationMin\(/);
  assert.match(src('src/actions/appointments.ts'), /rescheduleDurationMin\(/);
});

// -----------------------------------------------------------------------------
// P1 · Dashboard do doutor
// -----------------------------------------------------------------------------
test('dashboard: janelas do mês iguais às de antes (fim de mês e janeiro)', () => {
  const mar31 = monthWindows('2026-03-31');
  assert.equal(mar31.prevEnd.toISOString(), new Date('2026-03-01T00:00:00Z').toISOString()); // fev. 28, 24h Lisboa
  assert.equal(mar31.spark30StartStr, '2026-03-02');
  assert.equal(mar31.aggStart.toISOString(), mar31.monthStart.toISOString());
  const jan5 = monthWindows('2026-01-05');
  assert.equal(jan5.prevStart.toISOString(), new Date('2025-12-01T00:00:00Z').toISOString());
  assert.ok(jan5.aggStart < jan5.monthStart); // 30 dias começam em dezembro
});

test('dashboard: financeiro em cache por médico e dia, com hora do cálculo', () => {
  const lib = src('src/lib/doctor-month-finance.ts');
  assert.match(lib, /\['doutor-dashboard-financas-v1', doctorId, today\]/);
  assert.match(lib, /revalidate: FINANCE_TTL_S/);
  const page = src('src/app/doutor/dashboard/page.tsx');
  assert.match(page, /getDoctorMonthFinance\(doctorId, today\)/);
  assert.match(page, /Valores calculados às/);
  assert.doesNotMatch(page, /Procedure\.aggregate/); // já não corre a cada 20 s
  assert.match(page, /questionnaire\.completedAt questionnaire\.completedByRole questionnaire\.reviewedAt/);
  assert.match(src('src/actions/procedures.ts'), /expireDoctorMonthFinance\(String\(doctorId\)\)/);
});

test('AutoRefresh: um só temporizador, sem sobreposição, pausa oculta', () => {
  const a = src('src/components/ui/AutoRefresh.tsx');
  assert.doesNotMatch(a, /setInterval/);
  assert.match(a, /if \(refreshingRef\.current\) return;/);
  assert.match(a, /visibilitychange/);
  assert.match(a, /if \(stopped \|\| !visible\(\)\) return;/);
  assert.match(a, /navigator\.onLine/);
});

test('decisões 12/12: "a rever" na consulta; valores recalculam em cada cobrança', () => {
  const c = src('src/app/doutor/consulta/[id]/page.tsx');
  assert.match(c, /staleActiveAlerts\(activeAlertsOf\(record\), declaredAlertsOf\(record\)\)/);
  assert.match(c, /declaredAlerts notes questionnaire/);
  const b = src('src/actions/billing.ts');
  assert.equal((b.match(/expireAllDoctorsMonthFinance\(\);/g) ?? []).length, 4);
  assert.equal((src('src/actions/legacy-debt.ts').match(/expireAllDoctorsMonthFinance\(\);/g) ?? []).length, 2);
  assert.match(src('src/actions/procedures.ts'), /expireAllDoctorsMonthFinance\(\);/);
  assert.match(src('src/lib/doctor-month-finance.ts'), /tags: \[doctorMonthFinanceTag\(doctorId\), ALL_DOCTORS_FINANCE_TAG\]/);
  assert.match(src('src/models/AnamnesisRevision.ts'), /MESMO ciclo de vida do ClinicalRecord/);
});

console.log(`\nauditoria-tecnica-12-12: ${n} testes OK`);
