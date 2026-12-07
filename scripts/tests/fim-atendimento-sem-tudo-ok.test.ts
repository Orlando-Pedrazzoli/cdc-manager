// 📄 scripts/tests/fim-atendimento-sem-tudo-ok.test.ts
// Pedidos de 04/12 (10) + Victor C4 (07/12): retirar o "Tudo OK"; o fim do
// atendimento é a hora da fatura (sem fatura: o fim da consulta).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appointmentsToClose, attendanceExit } from '../../src/lib/attendance-close';
import { agendaColor } from '../../src/lib/agenda-colors';

const a = '6aee08c297c383eebc280788';
const b = '6aee08c297c383eebc280789';
assert.deepEqual(appointmentsToClose([{ appointmentId: a }, { appointmentId: a }, { appointmentId: b }, {}]), [a, b]);
assert.deepEqual(appointmentsToClose([{ appointmentId: null }]), []);

const billed = new Date('2026-12-08T11:20:00Z');
const done = new Date('2026-12-08T11:05:00Z');
assert.equal(attendanceExit({ closedAt: billed, completedAt: done }), billed);
assert.equal(attendanceExit({ closedAt: null, completedAt: done }), done);
assert.equal(attendanceExit({}), null);

assert.equal(agendaColor('completed', false).label, 'Por cobrar');
assert.equal(agendaColor('completed', true).label, 'Concluído');

// a cobrança fecha as consultas; o botão desapareceu da agenda
const billing = readFileSync('src/actions/billing.ts', 'utf8');
assert.ok(billing.includes("{ _id: { $in: apptIds }, status: 'completed', closedAt: null }"));
assert.ok(billing.includes('$set: { closedAt: now, closedByUserId: session.user.id }'));
const grid = readFileSync('src/components/agenda/AgendaGrid.tsx', 'utf8');
assert.ok(!grid.includes('Tudo OK — fechar atendimento'));
assert.ok(!grid.includes('setAttendanceClosedAction'));
assert.ok(grid.includes("{selected.status === 'completed' && newAppointment && ("));
console.log('fim-atendimento-sem-tudo-ok: ok');
