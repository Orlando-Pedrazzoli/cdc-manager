// 📄 scripts/tests/perf-pacientes-processo.test.ts
// Correr: npx tsx scripts/tests/perf-pacientes-processo.test.ts
// Desempenho 2c (04/12/2026): consultas pelo n.º de processo com a condição
// { $type: 'number' }, para o MongoDB poder usar o índice PARCIAL do n.º.
// Explain em produção antes: listagem 99 769 fichas lidas (496 ms), pesquisa
// "1234" 99 811 (369 ms), próximo n.º COLLSCAN (188 ms), pesquisa do médico
// 99 769 (526 ms). Script: scripts/integracao/explain-processo-pacientes.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HAS_PROCESS_NUMBER,
  lastProcessNumberFilter,
  numberedPatientsFilter,
  processNumberClause,
} from '../../src/lib/patient-search-keys';
import { patientSearchOr } from '../../src/lib/patient-search';
import { doctorPatientSearchOr } from '../../src/lib/patient-access';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// Avaliador mínimo para comparar a condição antiga com a nova
type Doc = { processNumber: unknown; provisional?: boolean };
const isNum = (v: unknown) => typeof v === 'number';
const docs: Doc[] = [
  { processNumber: 1234 },
  { processNumber: 501234 },
  { processNumber: 987654 },
  { processNumber: 7 },
  { processNumber: null, provisional: true },
  { processNumber: undefined, provisional: true },
];

test('cláusula do n.º: a mesma condição + $type (o que o índice parcial exige)', () => {
  assert.deepEqual(processNumberClause(1234), { processNumber: { $eq: 1234, $type: 'number' } });
  assert.deepEqual(processNumberClause([1234, 501234]), {
    processNumber: { $in: [1234, 501234], $type: 'number' },
  });
  assert.deepEqual(HAS_PROCESS_NUMBER, { $type: 'number' });
});

test('mesmas fichas que antes (um n.º só existe em fichas numeradas)', () => {
  for (const target of [1234, 501234, 987654, 7, 42]) {
    const before = docs.filter(d => d.processNumber === target);
    const after = docs.filter(d => isNum(d.processNumber) && d.processNumber === target);
    assert.deepEqual(after, before);
  }
});

test('listagem e pesquisa: numeradas = não provisórias + $type', () => {
  assert.deepEqual(numberedPatientsFilter({ status: 'active' }), {
    status: 'active',
    provisional: { $ne: true },
    processNumber: { $type: 'number' },
  });
  // não pisa o filtro do chamador
  const f = numberedPatientsFilter({ status: { $ne: 'anonymized' }, $or: [{ a: 1 }] });
  assert.deepEqual(f.$or, [{ a: 1 }]);
});

test('próximo n.º: abaixo da faixa da Buraca, só fichas numeradas (antes: $ne null)', () => {
  assert.deepEqual(lastProcessNumberFilter(500000), {
    processNumber: { $type: 'number', $lt: 500000 },
  });
  const before = docs.filter(d => d.processNumber !== null && d.processNumber !== undefined && (d.processNumber as number) < 500000);
  const after = docs.filter(d => isNum(d.processNumber) && (d.processNumber as number) < 500000);
  assert.deepEqual(after, before);
});

test('pesquisas da receção e do médico geram a cláusula nova', () => {
  assert.ok(JSON.stringify(patientSearchOr('1234')).includes('"$type":"number"'));
  assert.ok(JSON.stringify(patientSearchOr('987654')).includes('"$type":"number"'));
  assert.deepEqual(doctorPatientSearchOr('1234'), [processNumberClause(1234)]);
  // médico: o nome usa os fragmentos indexados (já não só regex em `name`)
  assert.ok(JSON.stringify(doctorPatientSearchOr('silva')).includes('nameKeys'));
});

test('a aplicação usa as funções partilhadas (o script mede o mesmo)', () => {
  assert.ok(read('src/app/admin/pacientes/page.tsx').includes(': numberedPatientsFilter(filter);'));
  assert.ok(read('src/lib/patient-search.ts').includes('Patient.find(numberedPatientsFilter(base))'));
  assert.ok(read('src/actions/patients.ts').includes('Patient.findOne(lastProcessNumberFilter(PROCESS_NUMBER_RESERVED_FROM))'));
  const script = read('scripts/integracao/explain-processo-pacientes.ts');
  assert.equal((script.match(/numberedPatientsFilter\(/g) ?? []).length, 3);
  assert.ok(script.includes('lastProcessNumberFilter(500000)'));
  assert.ok(script.includes('{ autoIndex: false, autoCreate: false }'));
});

console.log(`\n${n} testes passaram (perf n.º de processo)`);
