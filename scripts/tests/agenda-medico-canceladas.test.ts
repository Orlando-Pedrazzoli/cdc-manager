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

// 02/12/2026: "ao cancelar, está ficando duplicado ainda" — na grelha da
// receção, canceladas sobrepostas do mesmo médico mostram só a mais recente
import { cancelledVisibleIds } from '../../src/lib/attendance';
{
  const h = (hh: number, mm = 0) => Date.UTC(2026, 11, 2, hh, mm);
  const base = { doctorId: 'D1', removedFromGrid: false, rescheduled: false };
  const ids = cancelledVisibleIds([
    { ...base, id: 'dentoral', startMs: h(12, 40), endMs: h(13, 20), status: 'cancelled', cancelledAtMs: h(9) - 86400000 },
    { ...base, id: 'cdc', startMs: h(12, 40), endMs: h(13, 20), status: 'cancelled', cancelledAtMs: h(12) },
    { ...base, id: 'outro-medico', doctorId: 'D2', startMs: h(12, 40), endMs: h(13, 20), status: 'cancelled', cancelledAtMs: h(8) },
    { ...base, id: 'livre-mais-tarde', startMs: h(14), endMs: h(14, 30), status: 'cancelled', cancelledAtMs: null },
    { ...base, id: 'ocupada', startMs: h(15), endMs: h(15, 30), status: 'cancelled', cancelledAtMs: h(10) },
    { ...base, id: 'ativa', startMs: h(15), endMs: h(15, 30), status: 'confirmed' },
  ]);
  assert.deepEqual([...ids].sort(), ['cdc', 'livre-mais-tarde', 'outro-medico']);
  console.log('✔ agenda: canceladas sobrepostas mostram só a mais recente');
}
