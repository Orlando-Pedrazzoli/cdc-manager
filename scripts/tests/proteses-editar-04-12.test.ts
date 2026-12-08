// 📄 scripts/tests/proteses-editar-04-12.test.ts
// Pedidos de 04/12 (14) + Victor C9: próteses — editar, pesquisar, exportar.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { updateLabCaseSchema } from '../../src/lib/validations/lab';

const ok = updateLabCaseSchema.safeParse({
  id: '6aee08c297c383eebc280788', doctorId: '', supplierId: '6aee08c297c383eebc280789', workType: 'coroa',
  workDescription: '', toothNotes: '16', shade: 'A2', notes: '', costEuros: undefined, costCents: '120,50',
  sentDate: '2026-12-07', dueDate: '2026-12-14',
});
assert.ok(ok.success);
assert.equal(ok.success && ok.data.costCents, 12050);
assert.equal(ok.success && ok.data.doctorId, null);
const bad = updateLabCaseSchema.safeParse({
  id: '6aee08c297c383eebc280788', supplierId: '6aee08c297c383eebc280789', workType: 'outro', workDescription: '',
  sentDate: '2026-12-07', dueDate: '2026-12-01',
});
assert.ok(!bad.success);

const actions = readFileSync('src/actions/lab-cases.ts', 'utf8');
assert.ok(actions.includes('export async function updateLabCaseAction'));
assert.ok(actions.includes("if (lab.status === 'cancelled')"));
const page = readFileSync('src/app/admin/proteses/page.tsx', 'utf8');
assert.ok(page.includes('patientSearchOr(q)'));
assert.ok(page.includes("'Nascimento', 'NIF'"));
assert.ok(page.includes('<EditLabCaseButton'));
console.log('proteses-editar-04-12: ok');
