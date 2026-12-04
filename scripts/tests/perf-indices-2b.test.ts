// 📄 scripts/tests/perf-indices-2b.test.ts
// Correr: npx tsx scripts/tests/perf-indices-2b.test.ts
// Desempenho 2b (04/12/2026): índices só por script, nunca criados sozinhos.
// verificar-indices.ts (só leitura) encontrou em produção o índice "um estorno
// de comissão por ato" SEM ser único — a idempotência dos estornos dependia
// dele. Passa a parcial único com nome próprio, criado por script.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import mongoose from 'mongoose';
import CommissionAdjustment from '../../src/models/CommissionAdjustment';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('estornos: índice único PARCIAL por ato (não sparse — os null gravados não contam)', () => {
  const idx = CommissionAdjustment.schema.indexes().find(([k]) => JSON.stringify(k) === '{"procedureId":1}');
  assert.ok(idx, 'índice declarado');
  const opts = idx![1] as { unique?: boolean; sparse?: boolean; name?: string; partialFilterExpression?: unknown };
  assert.equal(opts.unique, true);
  assert.equal(opts.sparse, undefined);
  assert.equal(opts.name, 'procedureId_1_unico_por_ato');
  assert.deepEqual(opts.partialFilterExpression, { procedureId: { $type: 'objectId' } });
});

test('o script cria o mesmo índice e recusa com duplicados', () => {
  const src = read('scripts/criar-indice-estornos-comissao.ts');
  assert.ok(src.includes("const NAME = 'procedureId_1_unico_por_ato';"));
  assert.ok(src.includes("const PARTIAL = { procedureId: { $type: 'objectId' } };"));
  assert.ok(src.includes('O índice NÃO pode ser criado enquanto houver duplicados.'));
  assert.ok(src.includes('{ autoIndex: false, autoCreate: false }'));
});

test('autoIndex desligado: basta importar um modelo (aplicação e scripts)', () => {
  assert.equal(mongoose.get('autoIndex'), false);
});

test('TODOS os modelos importam o módulo que desliga o autoIndex', () => {
  const dir = join(root, 'src', 'models');
  const files = readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'index.ts' && !f.startsWith('_'));
  assert.ok(files.length >= 38);
  for (const f of files) {
    assert.ok(read(`src/models/${f}`).includes("import './_sem-indices-automaticos';"), f);
  }
});

test('a ligação da aplicação também pede autoIndex: false', () => {
  assert.ok(read('src/lib/mongodb.ts').includes('autoIndex: false,'));
});

console.log(`\n${n} testes passaram (índices 2b)`);
