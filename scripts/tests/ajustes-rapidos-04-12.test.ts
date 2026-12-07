// 📄 scripts/tests/ajustes-rapidos-04-12.test.ts
// Pedidos do Victor de 04/12: 06 (ficha nova abre), 12 (aviso do médico fora
// do conteúdo), 18 (falta marcada pelo médico na agenda).
import assert from 'node:assert/strict';
import { newPatientPath } from '../../src/lib/patient-links';
import { placementActive } from '../../src/lib/doctor-alert-placement';
import { canDoctorMarkNoShow } from '../../src/lib/doctor-no-show';

// 06 — depois de criar, abre a ficha criada
assert.equal(newPatientPath('6aee08c297c383eebc280788'), '/admin/pacientes/6aee08c297c383eebc280788');
assert.equal(newPatientPath(''), '/admin/pacientes');
assert.equal(newPatientPath(null), '/admin/pacientes');
assert.equal(newPatientPath('../outra'), '/admin/pacientes');

// 12 — só uma das duas instâncias trabalha em cada ecrã
assert.equal(placementActive('topbar', true), true);
assert.equal(placementActive('content', true), false);
assert.equal(placementActive('topbar', false), false);
assert.equal(placementActive('content', false), true);

// 18 — falta: por iniciar e depois da hora
const now = new Date('2026-12-07T15:00:00Z');
const before = new Date('2026-12-07T14:30:00Z');
const after = new Date('2026-12-07T15:30:00Z');
for (const st of ['pending', 'confirmed', 'checked-in']) {
  assert.equal(canDoctorMarkNoShow(st, before, now), true, st);
  assert.equal(canDoctorMarkNoShow(st, after, now), false, `${st} antes da hora`);
}
for (const st of ['in-progress', 'completed', 'cancelled', 'no-show']) {
  assert.equal(canDoctorMarkNoShow(st, before, now), false, st);
}
assert.equal(canDoctorMarkNoShow('confirmed', now, now), true); // à hora certa
// dias anteriores também (consulta esquecida sem falta)
assert.equal(canDoctorMarkNoShow('confirmed', new Date('2026-12-01T10:00:00Z'), now), true);

console.log('ajustes-rapidos-04-12: ok');

// 08 — sala de espera: os últimos a chegar em cima; "#" = ordem de chegada
import { arrivalNumber, sortWaitingRoomNewestFirst } from '../../src/lib/waiting-room-order';
const sala = sortWaitingRoomNewestFirst([
  { id: 'a', orderKey: 1000 },
  { id: 'c', orderKey: 3000 },
  { id: 'b', orderKey: 2000 },
]);
assert.deepEqual(sala.map(r => r.id), ['c', 'b', 'a']);
assert.deepEqual(sala.map((_, i) => arrivalNumber(i, sala.length)), [3, 2, 1]);

// 19c — os quadros da Faturação dizem "Faturado" e "não é a comissão"
import { readFileSync } from 'node:fs';
const fat = readFileSync('src/app/admin/faturacao/page.tsx', 'utf8');
assert.ok(!fat.includes('Cobrado no conjunto'));
assert.ok(fat.includes('Faturado pelo médico'));
assert.ok(fat.includes('não é a comissão'));

console.log('ajustes-rapidos-04-12 (08, 19c): ok');
