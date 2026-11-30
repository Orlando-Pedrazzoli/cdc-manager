// 📄 scripts/tests/migracao-buraca.test.ts
// Correr: npx tsx scripts/tests/migracao-buraca.test.ts
// -----------------------------------------------------------------------------
// Migração da Buraca (30/11/2026): regras de junção "só os seguros" e
// normalização de nomes (scripts/migracao/lib/buraca.ts).
// -----------------------------------------------------------------------------
import assert from 'node:assert/strict';
import { normName, firstLast, namesMatch, sameDay, decideMerge, csvLine, personName, hasDoctorTitle, type MergeCandidate } from '../migracao/lib/buraca';
import { PROCESS_NUMBER_RESERVED_FROM } from '../../src/lib/domain';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};

// meia-noite de Lisboa (como a migração grava) e 00:00Z (como a app grava)
const lisbonMidnight = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d) - (m >= 4 && m <= 10 ? 3600000 : 0));
const utcMidnight = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

const cand = (o: Partial<MergeCandidate>): MergeCandidate => ({ _id: 'x', name: 'MARIA SILVA', birthDate: null, processNumber: 10, status: 'active', ...o });

test('faixa reservada da Buraca é 500000', () => {
  assert.equal(PROCESS_NUMBER_RESERVED_FROM, 500000);
});

test('normName: acentos, maiúsculas, pontuação, espaços', () => {
  assert.equal(normName('  João  da  Conceição-Gonçalves. '), 'JOAO DA CONCEICAO GONCALVES');
  assert.equal(normName(null), '');
});

test('firstLast: primeiro + último nome', () => {
  assert.equal(firstLast('Maria da Silva Santos'), 'MARIA SANTOS');
  assert.equal(firstLast('Maria'), 'MARIA');
});

test('namesMatch: igual, ou primeiro + último iguais; nunca por um só nome', () => {
  assert.ok(namesMatch('José Pereira', 'JOSE PEREIRA'));
  assert.ok(namesMatch('Ana Maria Costa Lopes', 'Ana Lopes'));
  assert.ok(!namesMatch('Ana Lopes', 'Ana Costa'));
  assert.ok(!namesMatch('Ana', 'Ana Lopes'));
  assert.ok(!namesMatch('', ''));
});

test('sameDay: meia-noite de Lisboa (verão e inverno) = 00:00Z do mesmo dia', () => {
  assert.ok(sameDay(lisbonMidnight(1980, 7, 15), utcMidnight(1980, 7, 15)));
  assert.ok(sameDay(lisbonMidnight(1980, 1, 15), utcMidnight(1980, 1, 15)));
  assert.ok(!sameDay(utcMidnight(1980, 7, 15), utcMidnight(1980, 7, 16)));
  assert.ok(!sameDay(null, null));
});

test('personName: tira o título no início ou no fim (DRª, DRº, Dra., DR)', () => {
  assert.equal(personName('DRª JERUSA LEVANDOSKI'), 'JERUSA LEVANDOSKI');
  assert.equal(personName('Dra. Jerusa Levandoski'), 'JERUSA LEVANDOSKI');
  assert.equal(personName('VANESSA GRANDINI DRª'), 'VANESSA GRANDINI');
  assert.equal(personName('DRº JULIO SOUZA'), personName('Dr. JÚLIO SOUZA'));
  assert.equal(personName('DR'), 'DR');
});

test('hasDoctorTitle', () => {
  assert.ok(hasDoctorTitle('DRª LAYS NEGRISSOLI'));
  assert.ok(hasDoctorTitle('HERON EBER STRADIOTO DRº'));
  assert.ok(!hasDoctorTitle('CAROL PROBST'));
  assert.ok(!hasDoctorTitle('ADRIANA'));
});

test('junta: NIF igual + nome igual', () => {
  const d = decideMerge({ name: 'Maria Silva', birthDate: null, nif: '123456789' }, [cand({})], []);
  assert.equal(d.kind, 'merge');
  assert.equal(d.kind === 'merge' && d.by, 'nome');
});

test('junta: NIF igual + só a data de nascimento bate (nome escrito de outra forma)', () => {
  const b = utcMidnight(1970, 3, 2);
  const d = decideMerge({ name: 'M. Silva', birthDate: lisbonMidnight(1970, 3, 2), nif: '123456789' }, [cand({ birthDate: b })], []);
  assert.equal(d.kind === 'merge' && d.by, 'nascimento');
});

test('NÃO junta: NIF igual mas nome e data diferentes → nova + revisão', () => {
  const d = decideMerge({ name: 'Pedro Costa', birthDate: utcMidnight(1990, 1, 1), nif: '123456789' }, [cand({ birthDate: utcMidnight(1970, 1, 1) })], []);
  assert.equal(d.kind, 'new');
  assert.ok(d.kind === 'new' && d.review && /NIF igual/.test(d.review.reason));
});

test('NÃO junta: NIF em duas fichas do Colombo → nova + revisão', () => {
  const d = decideMerge({ name: 'Maria Silva', birthDate: null, nif: '123456789' }, [cand({ _id: 'a' }), cand({ _id: 'b' })], []);
  assert.equal(d.kind, 'new');
  assert.ok(d.kind === 'new' && d.review && d.review.others.length === 2);
});

test('NÃO junta a ficha anonimizada', () => {
  const d = decideMerge({ name: 'Maria Silva', birthDate: null, nif: '123456789' }, [cand({ status: 'anonymized' })], []);
  assert.deepEqual(d, { kind: 'new', review: null });
});

test('sem NIF: mesmo nome e data → nova + revisão (nunca junta sem NIF)', () => {
  const d = decideMerge({ name: 'Maria Silva', birthDate: utcMidnight(1970, 1, 1), nif: null }, [], [cand({ birthDate: utcMidnight(1970, 1, 1) })]);
  assert.equal(d.kind, 'new');
  assert.ok(d.kind === 'new' && d.review && /sem NIF/.test(d.review.reason));
});

test('sem NIF e sem semelhantes → nova, sem revisão', () => {
  assert.deepEqual(decideMerge({ name: 'X Y', birthDate: null, nif: null }, [], []), { kind: 'new', review: null });
});

test('csvLine: separador ; e aspas quando é preciso', () => {
  assert.equal(csvLine(['a', 1, null, 'b;c', 'd"e']), 'a;1;;"b;c";"d""e"');
});

console.log(`\nmigracao-buraca: ${n} testes OK`);
