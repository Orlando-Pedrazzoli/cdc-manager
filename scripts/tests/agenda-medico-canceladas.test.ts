// 📄 scripts/tests/agenda-medico-canceladas.test.ts
// 02/12/2026 — agenda do médico: canceladas e faltas fora da lista principal.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, '../../src/app/doutor/agenda/page.tsx'), 'utf8');
assert.match(src, /active\.map\(renderRow\)/, 'a lista principal só mostra as ativas');
assert.match(src, /inactive\.map\(renderRow\)/, 'as canceladas e faltas aparecem à parte');
assert.match(src, /Canceladas e faltas neste dia/);
assert.match(src, /a\.status !== 'cancelled' && a\.status !== 'no-show'/);
console.log('✔ agenda-medico-canceladas');
