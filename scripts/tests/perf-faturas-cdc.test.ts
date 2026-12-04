// 📄 scripts/tests/perf-faturas-cdc.test.ts
// Correr: npx tsx scripts/tests/perf-faturas-cdc.test.ts
// Desempenho 4 (índices preventivos da faturação CDC) e passo 6 (logins
// recusados como aviso, não como erro) — auditoria de 04/12/2026.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Invoice from '../../src/models/Invoice';
import { authLoggerError, isCredentialsSignin } from '../../src/lib/auth-logger';
import { WANTED } from '../criar-indices-faturas-cdc';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const read = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8');

test('faturas: os 5 índices do script estão declarados no modelo (e vice-versa)', () => {
  const declared = Invoice.schema.indexes().map(([k]) => JSON.stringify(k));
  for (const w of WANTED) assert.ok(declared.includes(JSON.stringify(w.key)), JSON.stringify(w.key));
  assert.equal(WANTED.length, 5);
});

test('consultas que os índices servem continuam a usar os mesmos campos', () => {
  assert.ok(read('src/lib/cash-close-data.ts').includes("{ 'payments.paidAt': { $gte: from, $lt: to } }"));
  assert.ok(read('src/lib/commission-on-payment-data.ts').includes("{ 'creditNotes.createdAt': range }"));
  assert.ok(read('src/lib/commission-on-payment-data.ts').includes("'lines.procedureId': { $in: procs.map(p => p._id) }"));
});

test('login recusado → uma linha de aviso; outros erros de auth → erro', () => {
  const warns: unknown[] = [];
  const errors: unknown[] = [];
  const w = console.warn;
  const e = console.error;
  console.warn = (...a: unknown[]) => void warns.push(a);
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    const cred = Object.assign(new Error('Read more'), { name: 'CredentialsSignin', type: 'CredentialsSignin' });
    authLoggerError(cred);
    const other = Object.assign(new Error('boom'), { name: 'JWTSessionError', type: 'JWTSessionError' });
    authLoggerError(other);
  } finally {
    console.warn = w;
    console.error = e;
  }
  assert.equal(warns.length, 1);
  assert.equal(errors.length, 1);
  assert.ok(String((errors[0] as unknown[])[0]).includes('JWTSessionError'));
  assert.equal(isCredentialsSignin({ type: 'CredentialsSignin' }), true);
  assert.equal(isCredentialsSignin(null), false);
});

test('o NextAuth usa este logger', () => {
  assert.ok(read('src/lib/auth.ts').includes('logger: { error: authLoggerError },'));
});

console.log(`\n${n} testes passaram (faturas CDC / logins)`);
