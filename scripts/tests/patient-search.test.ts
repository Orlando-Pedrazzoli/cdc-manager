// 📄 scripts/tests/patient-search.test.ts
// Correr: npx tsx scripts/tests/patient-search.test.ts
// -----------------------------------------------------------------------------
// Apontamento 02 (2.ª reunião): pesquisa inequívoca — o filtro único tem de
// cobrir processo, telemóvel, NIF, nº de utente, data de nascimento e nome,
// e não fazer regex de nome com termos puramente numéricos.
// -----------------------------------------------------------------------------
import assert from 'node:assert/strict';
import {
  patientSearchOr,
  toPatientSearchHit,
} from '../../src/lib/patient-search';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};

const keys = (or: Record<string, unknown>[]) =>
  or.map(c => Object.keys(c)[0]).sort();

test('termo curto → sem cláusulas', () => {
  assert.deepEqual(patientSearchOr('a'), []);
  assert.deepEqual(patientSearchOr('  '), []);
});

test('nome: todas as palavras, sem cláusulas numéricas', () => {
  // Desempenho 2/7 (04/12): caminho indexado + caminho antigo (fichas ainda
  // sem fragmentos) — os dois exigem as duas palavras
  const or = patientSearchOr('joão silva');
  assert.deepEqual(keys(or), ['nameKeys', 'nameKeys']);
  const indexed = or[0] as { $and: Record<string, unknown>[] };
  assert.equal(indexed.$and.length, 2);
  const legacy = or[1] as { $and: Record<string, unknown>[] };
  assert.equal(legacy.$and.length, 2);
});

test('nº de processo (até 6 dígitos): processo e o mesmo n.º da Buraca (500000+n), sem nome', () => {
  const or = patientSearchOr('1234');
  assert.deepEqual(keys(or), ['processNumber']);
  // Desempenho 2c (04/12): com $type para usar o índice parcial
  assert.deepEqual(or[0], { processNumber: { $in: [1234, 501234], $type: 'number' } });
});

test('nº de processo já na faixa da Buraca: só esse número (6 dígitos também tenta telefone)', () => {
  const or = patientSearchOr('501234');
  assert.deepEqual(keys(or), ['phoneKeys', 'phoneKeys', 'processNumber']);
  assert.deepEqual(or.find(c => 'processNumber' in c), { processNumber: { $eq: 501234, $type: 'number' } });
});

test('9 dígitos: telemóvel + NIF + utente (sem nome, sem processo)', () => {
  const or = patientSearchOr('912345678');
  assert.deepEqual(keys(or), ['nif', 'phoneKeys', 'phoneKeys', 'snsNumber']);
  assert.deepEqual(
    or.find(c => 'nif' in c),
    { nif: '912345678' },
  );
});

test('telemóvel com espaços/prefixo: contido nos dígitos', () => {
  const or = patientSearchOr('+351 912 345 678');
  const phone = or.filter(c => 'phone' in c) as { phoneKeys: unknown; phone: { $regex: string } }[];
  assert.equal(phone.length, 2);
  for (const c of phone) assert.equal(c.phone.$regex, '351912345678');
  assert.equal(phone[0].phoneKeys, '345678');
});

test('data dd/mm/aaaa → intervalo do dia (apanha 00:00Z e a meia-noite de Lisboa)', () => {
  const or = patientSearchOr('10/10/1980');
  assert.deepEqual(keys(or), ['birthDate']);
  const r = (or[0] as { birthDate: { $gte: Date; $lt: Date } }).birthDate;
  // pedidos de 04/12 (09): [D − 2 h, D + 22 h) — lib/birth-date.birthDayRange
  assert.equal(r.$gte.toISOString(), '1980-10-09T22:00:00.000Z');
  assert.equal(r.$lt.toISOString(), '1980-10-10T22:00:00.000Z');
});

test('data aaaa-mm-dd e dd-mm-aaaa também', () => {
  assert.deepEqual(keys(patientSearchOr('1980-10-10')), ['birthDate']);
  assert.deepEqual(keys(patientSearchOr('10-10-1980')), ['birthDate']);
});

test('data inválida (31/02) não gera cláusula de nascimento', () => {
  const or = patientSearchOr('31/02/1980');
  assert.equal(
    or.some(c => 'birthDate' in c),
    false,
  );
});

const testAsync = async (name: string, fn: () => Promise<void>) => {
  await fn();
  n++;
  console.log(`  ✓ ${name}`);
};

void (async () => {
await testAsync('hit: label com processo · nome · nascimento · telemóvel; sem foto', async () => {
  const hit = await toPatientSearchHit({
    _id: 'abc',
    processNumber: 42,
    name: 'João Silva',
    phone: '+351912345678',
    nif: '123456789',
    snsNumber: null,
    birthDate: new Date('1980-10-10T00:00:00.000Z'),
    photoPublicId: null,
  });
  assert.equal(hit.id, 'abc');
  assert.equal(hit.label, '42 · João Silva · 10/10/1980 · +351912345678');
  assert.equal(hit.birth, '10/10/1980');
  assert.equal(hit.photoUrl, null);
  assert.equal(hit.snsNumber, null);
});

console.log(`\n${n} testes OK`);
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
