// 📄 scripts/tests/kodak-pastas-calculadas.test.ts
// Pedidos de 04/12 (16): fichas do Dentoral com a pasta Kodak calculada.
import assert from 'node:assert/strict';
import { classifyKodakFolder } from '../migracao/lib/kodak-pastas';
import { kodakNewFolder } from '../../src/lib/rx-launch';

const calc = kodakNewFolder(89148, 'JENIFFER ROMANA DOS SANTOS ALVES');
assert.equal(calc, 'J5089148'); // a pasta que o Victor viu no erro

const per = new Map<string, number>([['J0002369', 1], ['M0001111', 3]]);
const c = (current: string | null, raw: string | null) =>
  classifyKodakFolder({ current, calculated: calc, dentoralRaw: raw, patientsPerFolder: per }).motivo;

assert.equal(c('J5089148', 'Z:\\J.RVG\\J0002369'), 'repor');
assert.equal(c(null, 'j0002369'), 'repor');
assert.equal(c('J5089148', 'M0001111'), 'partilhada');
assert.equal(c('J5089148', 'lixo'), 'formato inválido');
assert.equal(c('J5089148', null), 'sem pasta no Dentoral');
assert.equal(c(null, null), 'ok');
// pasta própria (migrada ou escolhida) nunca é mexida
assert.equal(c('J0002369', 'M0001111'), 'ok');
assert.equal(classifyKodakFolder({ current: 'J5089148', calculated: calc, dentoralRaw: 'J0002369', patientsPerFolder: per }).dentoralFolder, 'J0002369');

console.log('kodak-pastas-calculadas: ok');
