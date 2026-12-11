// Receção, 11/12/2026: "tem horários livres na agenda, mas não conseguimos
// marcar". Turnos encostados (Colombo 09–16 + 16–23) partiam o dia às 16:00.
import assert from 'node:assert/strict';
import {
  intersectRanges,
  mergeRanges,
  slotStartsInRanges,
  workingRangesForDate,
} from '../../src/lib/availability';
import { slotStatus } from '../../src/lib/slot-status';

const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};
const clinicId = 'c1';
const clinic = {
  _id: clinicId,
  openingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
    weekday,
    ranges: [
      { start: '09:00', end: '16:00' },
      { start: '16:00', end: '23:00' },
    ],
  })),
} as never;
const doctor = (weekly: unknown[]) =>
  ({
    clinicSchedules: [{ clinicId, weeklySchedule: weekly }],
    exceptions: [],
  }) as never;

// 1. Médico "dia todo" no Colombo: um só período 09–23 (antes eram dois)
const dia = workingRangesForDate(
  doctor([{ weekday: 5, ranges: [{ start: '09:00', end: '23:00' }], biweeklyAnchor: null }]),
  clinic,
  '2026-12-11', // sexta
);
assert.deepEqual(dia, [{ start: hm('09:00'), end: hm('23:00') }]);
// 15:45 com 30 min (atravessa as 16:00) passa a ser oferecido
assert.ok(slotStartsInRanges(dia, 30, 5).includes(hm('15:45')));
assert.ok(slotStartsInRanges(dia, 60, 5).includes(hm('15:30')));

// 2. Manhã + tarde no mesmo dia como duas linhas (ou dois períodos)
const doisTurnos = workingRangesForDate(
  doctor([
    { weekday: 5, ranges: [{ start: '09:00', end: '16:00' }], biweeklyAnchor: null },
    { weekday: 5, ranges: [{ start: '16:00', end: '23:00' }], biweeklyAnchor: null },
  ]),
  clinic,
  '2026-12-11',
);
assert.deepEqual(doisTurnos, [{ start: hm('09:00'), end: hm('23:00') }]);

// 3. Pausa de almoço (Buraca 10–13 / 14–20) continua a separar
const buraca = mergeRanges(
  intersectRanges(
    [{ start: hm('08:00'), end: hm('22:00') }],
    [
      { start: hm('10:00'), end: hm('13:00') },
      { start: hm('14:00'), end: hm('20:00') },
    ],
  ),
);
assert.equal(buraca.length, 2);
assert.ok(!slotStartsInRanges(buraca, 30, 5).includes(hm('12:45')));

// 4. Mensagem certa quando o motivo é a capacidade da clínica
const st = slotStatus(
  { free: [], full: ['10:00'], busy: [], durationMin: 30, hours: '09:00–16:00' },
  '10:00',
);
assert.equal(st.kind, 'outside');
assert.match(st.text, /gabinetes ocupados/);
const fora = slotStatus(
  { free: [], busy: [], durationMin: 30, hours: '09:00–16:00' },
  '15:45',
);
assert.match(fora.text, /09:00–16:00/);

console.log('✔ agenda-horarios-livres-11-12');
