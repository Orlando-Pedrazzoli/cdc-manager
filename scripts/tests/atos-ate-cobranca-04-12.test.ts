// 📄 scripts/tests/atos-ate-cobranca-04-12.test.ts
// Pedidos de 04/12 (11): acrescentar e corrigir atos depois de concluir,
// até à cobrança.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { actsEditable } from '../../src/lib/acts-until-billing';

assert.equal(actsEditable({ status: 'in-progress' }), true);
assert.equal(actsEditable({ status: 'completed', closedAt: null }), true);
assert.equal(actsEditable({ status: 'completed', closedAt: new Date() }), false);
assert.equal(actsEditable({ status: 'checked-in' }), false);
assert.equal(actsEditable({ status: 'cancelled' }), false);

const actions = readFileSync('src/actions/procedures.ts', 'utf8');
assert.ok(actions.includes('actsEditable({ status: appt.status, closedAt: appt.closedAt as Date | null })'));
const page = readFileSync('src/app/doutor/consulta/[id]/page.tsx', 'utf8');
assert.ok(page.includes('canEdit={canEditActs}'));
console.log('atos-ate-cobranca-04-12: ok');
