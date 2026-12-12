// 📄 scripts/tests/validacao-12-12.test.ts
// Validação independente de 12/12/2026 (commit 21d734c) — regressões dos
// três problemas encontrados e corrigidos nesta validação.
// Correr: npx tsx scripts/tests/validacao-12-12.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  sanitizeDraftPayload,
  DRAFT_PREFIX,
  DRAFT_VERSION,
  draftKey,
  purgeAnamnesisDrafts,
} from '../../src/lib/anamnesis-draft';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const src = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');

/** sessionStorage em memória, com a mesma interface usada */
function memStorage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}
const draft = (savedAt: number) =>
  JSON.stringify({ v: DRAFT_VERSION, savedAt, baseRevision: 0, entries: [['g.reason', 'x']], req: {} });

// --- V1: rascunhos clínicos que ficavam no browser depois de "Sair" ----------
test('V1 login: apaga TODOS os rascunhos de anamnese do separador', () => {
  const now = Date.now();
  const s = memStorage({
    [`${DRAFT_PREFIX}v1:${'a'.repeat(24)}:${'b'.repeat(24)}`]: draft(now),
    [`${DRAFT_PREFIX}v1:${'c'.repeat(24)}:portal`]: draft(now),
    'outra-coisa': '1',
  });
  assert.equal(purgeAnamnesisDrafts(s, null, now), 2);
  assert.deepEqual(s.keys(), ['outra-coisa']);
  const login = src('src/app/(auth)/login/page.tsx');
  assert.match(login, /purgeAnamnesisDrafts\(window\.sessionStorage\)/);
});

test('V1 ficha aberta: fica só o rascunho válido deste utilizador/paciente', () => {
  const now = Date.now();
  const mine = draftKey('a'.repeat(24), 'b'.repeat(24))!;
  const s = memStorage({
    [mine]: draft(now),
    [`${DRAFT_PREFIX}v1:${'c'.repeat(24)}:${'b'.repeat(24)}`]: draft(now), // outro utilizador
    [`${DRAFT_PREFIX}v1:${'a'.repeat(24)}:${'d'.repeat(24)}`]: draft(now), // outro paciente
  });
  assert.equal(purgeAnamnesisDrafts(s, mine, now), 2);
  assert.deepEqual(s.keys(), [mine]);
  // o próprio rascunho, se expirado, também sai
  const old = memStorage({ [mine]: draft(now - 9 * 3600_000) });
  assert.equal(purgeAnamnesisDrafts(old, mine, now), 1);
  assert.equal(purgeAnamnesisDrafts(null, mine, now), 0);
  // (desde a correção seguinte, o componente já não grava no browser —
  //  só apaga o que versões anteriores lá deixaram: ver V4)
  assert.match(
    src('src/components/clinico/AnamnesisQuestionnaire.tsx'),
    /purgeAnamnesisDrafts\(window\.sessionStorage\)/,
  );
});

// --- V2: "O meu mês" sem invalidação em 3 ações que mudam a produção ---------
test('V2 registar ato, executar item do orçamento e alterar valor do ato invalidam a cache', () => {
  const proc = src('src/actions/procedures.ts');
  const add = proc.slice(proc.indexOf('export async function addProcedureAction'));
  assert.match(add.slice(0, add.indexOf('\n}\n')), /expireDoctorMonthFinance\(String\(doctorId\)\)/);
  const plans = src('src/actions/plans.ts');
  const exec = plans.slice(plans.indexOf('export async function executePlanItemAction'));
  assert.match(exec.slice(0, exec.indexOf('\n}\n')), /expireAllDoctorsMonthFinance\(\)/);
  const notes = src('src/actions/procedure-notes.ts');
  const price = notes.slice(notes.indexOf('export async function updateProcedurePriceAction'));
  assert.match(price.slice(0, price.indexOf('\n}\n')), /expireAllDoctorsMonthFinance\(\)/);
});

// --- V3: agenda da receção sem clinicId nas marcações ------------------------
test('V3 agenda: a consulta das marcações pede clinicId (a grelha usa-o)', () => {
  const page = src('src/app/admin/agenda/page.tsx');
  const q = page.slice(page.indexOf('const appts = await Appointment.find(apptQuery)'));
  const fields = /\.select\(\s*'([^']*)'/.exec(q)?.[1].split(/\s+/) ?? [];
  assert.ok(page.includes('clinicId: String(a.clinicId)'));
  assert.ok(fields.includes('clinicId'), 'clinicId em falta no .select da agenda');
});

// --- V4: rascunho no servidor (dados clínicos fora do browser) --------------
test('V4 o formulário não escreve dados clínicos no browser; usa o servidor', () => {
  const q = src('src/components/clinico/AnamnesisQuestionnaire.tsx');
  assert.doesNotMatch(q, /sessionStorage\.setItem|localStorage|indexedDB/);
  assert.match(q, /saveAnamnesisDraftAction\(draftPatient, baseRevision,/);
  assert.match(q, /loadAnamnesisDraftAction\(draftPatient\)/);
  assert.match(q, /deleteAnamnesisDraftAction\(draftPatient\)/);
  const a = src('src/actions/anamnesis.ts');
  // só o próprio autor, com acesso à ficha; expira; apagado depois de gravar
  assert.match(a, /AnamnesisDraft\.findOne\(\{\s*userId: owner\.userId,\s*patientId: owner\.patientId/);
  assert.match(a, /doctorCanAccessPatient\(session\.user\.doctorId, patientId\)/);
  assert.match(a, /expiresAt: new Date\(now\.getTime\(\) \+ DRAFT_TTL_MS\)/);
  assert.equal((a.match(/await dropDraftAfterSave\(/g) ?? []).length, 2);
  assert.doesNotMatch(src('src/models/AnamnesisDraft.ts'), /\.index\(/);
});

test('V4 o servidor valida e limita o rascunho', () => {
  const ok = sanitizeDraftPayload({
    entries: [['g.reason', 'Dor'], ['g.conditions[]', 'asma']],
    req: { takesMedication: true, medicationWhich: 'Varfarina', allergies: ['latex'], noKnownAllergies: false },
    includePediatric: true,
  });
  assert.deepEqual(ok?.entries, [['g.reason', 'Dor'], ['g.conditions[]', 'asma']]);
  assert.equal(ok?.req.medicationWhich, 'Varfarina');
  assert.equal(ok?.includePediatric, true);
  assert.equal(ok?.includeAesthetic, false);
  // nomes de campos fora do formulário, campos técnicos ou tipos errados → recusado
  assert.equal(sanitizeDraftPayload({ entries: [['$where', 'x']] }), null);
  assert.equal(sanitizeDraftPayload({ entries: [['patientId', 'x']] }), null);
  assert.equal(sanitizeDraftPayload({ entries: [['g.reason', 5]] }), null);
  assert.equal(sanitizeDraftPayload({ entries: [], req: { takesMedication: 'sim' } }), null);
  assert.equal(sanitizeDraftPayload({ entries: Array.from({ length: 401 }, () => ['g.reason', 'x']) }), null);
  assert.equal(sanitizeDraftPayload(null), null);
  // texto longo cortado
  assert.equal(sanitizeDraftPayload({ entries: [['g.reason', 'x'.repeat(5000)]] })?.entries[0][1].length, 2000);
});

// --- V5: segurança dos scripts de teste e diagnóstico ------------------------
test('V5 o teste de integração só apaga a base temporária que ele próprio criou', () => {
  const v = src('scripts/integracao/validacao-12-12.ts');
  assert.match(v, /const dbName = `cdc_teste_validacao_\$\{runId\}`;/);
  assert.doesNotMatch(v, /MONGODB_DB_TESTE/);
  assert.match(v, /listDatabases\(\{ nameOnly: true \}\)/);
  assert.match(v, /autoCreate: false, autoIndex: false/);
  assert.match(v, /VALIDACAO_LIGACAO_ISOLADA !== 'sim'/);
  assert.equal((v.match(/dropDatabase\(\)/g) ?? []).length, 2); // comentário + dropOwnDatabase
  const drop = v.slice(v.indexOf('async function dropOwnDatabase'));
  assert.match(drop.slice(0, drop.indexOf('\n}\n')), /findOne\(\{ _id: runId/);
});

test('V5 o diagnóstico das remarcações só lê', () => {
  const d = src('scripts/diagnostico/remarcacoes-clinica-medico.ts');
  assert.doesNotMatch(d, /\.(insert\w*|update\w*|delete\w*|drop\w*|bulkWrite|createIndex\w*|findOneAndUpdate|replaceOne)\(/);
  assert.match(d, /autoCreate: false, autoIndex: false/);
});

console.log(`\nvalidacao-12-12: ${n} testes OK`);
