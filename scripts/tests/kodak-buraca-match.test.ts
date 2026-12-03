// 📄 scripts/tests/kodak-buraca-match.test.ts
// Correr: npx tsx scripts/tests/kodak-buraca-match.test.ts
import assert from 'node:assert/strict';
import {
  firstLastKey,
  isTestEntry,
  parseKodakLine,
  plainName,
  proposeMatch,
} from '../../src/lib/kodak-buraca-match';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};

test('lista do PATIENTS.DBF: lê pasta e nome (formato do PowerShell)', () => {
  assert.deepEqual(parseKodakLine('L0000005LUIS SILVA 19000101 L0000005'), {
    folder: 'L0000005',
    name: 'LUIS SILVA',
  });
  assert.deepEqual(parseKodakLine('  J0000004JOÃO CLEMEMNTE 19000101 J0000004 '), {
    folder: 'J0000004',
    name: 'JOÃO CLEMEMNTE',
  });
  assert.deepEqual(parseKodakLine('M0000004MARIA DE FATIMA JOSE 19000101 M0000004'), {
    folder: 'M0000004',
    name: 'MARIA DE FATIMA JOSE',
  });
});

test('lista: linhas que não são pacientes ficam de fora', () => {
  for (const bad of [
    '',
    'tamanho 9602 | registos 32 | cabecalho 513 | registo 284',
    'PS C:\\WINDOWS\\system32>',
    'L0000005LUIS SILVA 19000101 L0000006', // pastas diferentes
  ]) {
    assert.equal(parseKodakLine(bad), null, bad);
  }
});

test('nomes: 1.ª e última palavra, sem acentos (como o Dentoral enviava -N/-F)', () => {
  assert.equal(plainName('Luís Filipe  Freitas da Silva'), 'LUIS FILIPE FREITAS DA SILVA');
  assert.equal(firstLastKey('LUÍS FILIPE FREITAS DA SILVA'), 'LUIS|SILVA');
  assert.equal(firstLastKey('LUIS SILVA'), 'LUIS|SILVA');
  assert.equal(firstLastKey('Niza Todja Fernandes Seidi'), 'NIZA|SEIDI');
  assert.equal(firstLastKey(''), null);
});

test('fichas de teste do Kodak não se ligam', () => {
  assert.equal(isTestEntry({ folder: 'T0000001', name: 'TESTE DENTALTECH' }), true);
  assert.equal(isTestEntry({ folder: 'T0000003', name: 'TARCISIO MULLER' }), false);
});

test('proposta só quando é inequívoca (um único candidato da Buraca)', () => {
  assert.deepEqual(proposeMatch([]), { status: 'SEM FICHA', processNumber: null });
  assert.deepEqual(
    proposeMatch([
      { processNumber: 510763, name: 'NIZA TODJA FERNANDES SEIDI', buraca: true },
      { processNumber: 89963, name: 'NIZA TODJA FERNANDES SEIDI', buraca: false },
    ]),
    { status: 'PROPOSTO', processNumber: 510763 },
  );
  assert.equal(
    proposeMatch([
      { processNumber: 508797, name: 'A', buraca: true },
      { processNumber: 501111, name: 'B', buraca: true },
    ]).status,
    'REVER',
  );
  assert.equal(proposeMatch([{ processNumber: 1, name: 'A', buraca: false }]).status, 'REVER');
});

console.log(`\n${n} testes OK (kodak-buraca-match)`);
