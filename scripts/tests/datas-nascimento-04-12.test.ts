// 📄 scripts/tests/datas-nascimento-04-12.test.ts
// Pedidos de 04/12 (09): data de nascimento com um dia a menos e pesquisa falhada.
import assert from 'node:assert/strict';
import { birthDateInput, birthDayRange, canonicalBirthDate, isCanonicalBirthDate } from '../../src/lib/birth-date';
import { lisbonDate } from '../migracao/lib/common';
import { compareWithDentoral } from '../migracao/lib/datas-nascimento';
import { patientSearchOr } from '../../src/lib/patient-search';

// Como a migração gravou: meia-noite de Lisboa
const verao = lisbonDate('1980-07-15')!; // hora de verão → 23:00Z do dia 14
assert.equal(verao.toISOString(), '1980-07-14T23:00:00.000Z');
assert.equal(verao.toISOString().slice(0, 10), '1980-07-14'); // o erro que o Victor viu
assert.equal(birthDateInput(verao), '1980-07-15'); // corrigido
const anos90 = lisbonDate('1993-01-10')!; // inverno 1992–96 em UTC+1
assert.equal(anos90.toISOString(), '1993-01-09T23:00:00.000Z');
assert.equal(birthDateInput(anos90), '1993-01-10');
const inverno = lisbonDate('1980-01-10')!;
assert.equal(inverno.toISOString(), '1980-01-10T00:00:00.000Z');

// Forma canónica: 00:00Z do mesmo dia; nunca muda o dia
assert.equal(canonicalBirthDate(verao).toISOString(), '1980-07-15T00:00:00.000Z');
assert.equal(canonicalBirthDate(anos90).toISOString(), '1993-01-10T00:00:00.000Z');
assert.equal(isCanonicalBirthDate(inverno), true);
assert.equal(isCanonicalBirthDate(verao), false);
const app = new Date('1980-07-15T00:00:00.000Z'); // como o formulário grava
assert.equal(canonicalBirthDate(app).getTime(), app.getTime());
assert.equal(birthDateInput(app), '1980-07-15');

// Pesquisa: apanha as duas formas e não o dia seguinte nem o anterior
const r = birthDayRange(1980, 7, 15);
const inR = (d: Date) => d >= r.$gte && d < r.$lt;
assert.ok(inR(verao));
assert.ok(inR(app));
assert.ok(!inR(new Date('1980-07-16T00:00:00.000Z')));
assert.ok(!inR(lisbonDate('1980-07-16')!));
assert.ok(!inR(new Date('1980-07-14T00:00:00.000Z')));
const or = patientSearchOr('15/07/1980') as { birthDate: { $gte: Date; $lt: Date } }[];
assert.equal(or[0].birthDate.$gte.toISOString(), '1980-07-14T22:00:00.000Z');

// Comparação com o Dentoral
assert.equal(compareWithDentoral('1980-07-15', '1980-07-15'), 'igual');
assert.equal(compareWithDentoral('1980-07-14', '1980-07-15'), 'menos-um-dia');
assert.equal(compareWithDentoral('1980-03-01', '1980-03-02'), 'menos-um-dia');
assert.equal(compareWithDentoral('1981-07-15', '1980-07-15'), 'diferente');

// dias impossíveis no Dentoral não rebentam o passo 23 (08/12)
assert.equal(compareWithDentoral('1990-02-28', '1990-02-30'), 'diferente');
assert.equal(compareWithDentoral('1985-01-11', '1985-00-12'), 'diferente');
console.log('datas-nascimento-04-12: ok');
