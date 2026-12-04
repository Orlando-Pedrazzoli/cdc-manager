// 📄 scripts/tests/carga-volumes-seguranca.test.ts
// Correr: npx tsx scripts/tests/carga-volumes-seguranca.test.ts
// Passo 7 (04/12/2026): o teste de carga escreve no MESMO cluster da produção,
// por isso as proteções do script têm de estar lá sempre.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, '..', 'integracao', 'carga-volumes.ts'), 'utf8');
let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};

test('só numa base com "teste" no nome (antes e depois de ligar)', () => {
  assert.ok(src.includes("if (!/teste/i.test(dbName)) throw new Error("));
  assert.ok(src.includes("if (!/teste/i.test(db.databaseName)) throw new Error("));
  assert.ok(src.includes("mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false })"));
});

test('simulação por omissão; escrita só com --apply e com espaço livre', () => {
  assert.ok(src.includes("const apply = process.argv.includes('--apply');"));
  assert.ok(src.includes('if (!apply) {'));
  assert.ok(src.includes("if (free !== null && free < 2 * GB) throw new Error("));
});

test('a base de produção só é lida (estatísticas), nunca escrita', () => {
  const prodUses = src.match(/db\('cdc-manager'\)[^\n]*/g) ?? [];
  assert.equal(prodUses.length, 1);
  assert.ok(prodUses[0].includes('.stats()'));
});

console.log(`\n${n} testes passaram (carga — segurança)`);
