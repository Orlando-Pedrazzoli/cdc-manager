// 📄 scripts/tests/pedidos-victor-02-12.test.ts
// Correr: npx tsx scripts/tests/pedidos-victor-02-12.test.ts
// Pedidos do Victor de 02/12/2026 (WhatsApp, 12:55–14:34): encaixes e grelha
// de 5 min, "dia todo", médico + OMD na fatura.
import assert from 'node:assert/strict';
import {
  doctorDayLabel,
  isFullDay,
  mergeRanges,
  slotStartsInRanges,
  STAFF_SLOT_GRID_MIN,
} from '../../src/lib/availability';
import {
  doctorLabelForInvoice,
  invoiceNotesWithDoctors,
} from '../../src/lib/moloni-payloads';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const h = (hh: number, mm = 0) => hh * 60 + mm;

test('Balcão: horários de 5 em 5 minutos', () => {
  const starts = slotStartsInRanges([{ start: h(18), end: h(19) }], 30, STAFF_SLOT_GRID_MIN);
  assert.equal(starts[0], h(18));
  assert.equal(starts[1], h(18, 5));
  assert.equal(starts[starts.length - 1], h(18, 30));
  assert.equal(starts.length, 7);
  // A grelha de 15 min continua a ser a omissão
  assert.deepEqual(slotStartsInRanges([{ start: h(18), end: h(19) }], 30), [h(18), h(18, 15), h(18, 30)]);
});

test('Dia todo: Colombo 09–16 + 16–23', () => {
  const open = [{ start: h(9), end: h(23) }];
  assert.equal(isFullDay([{ start: h(9), end: h(16) }, { start: h(16), end: h(23) }], open), true);
  assert.equal(isFullDay([{ start: h(9), end: h(16) }], open), false);
  assert.equal(isFullDay([{ start: h(16), end: h(23) }], open), false);
  assert.equal(
    doctorDayLabel([{ start: h(9), end: h(16) }, { start: h(16), end: h(23) }], open),
    'Dia todo · 09:00–23:00',
  );
  assert.equal(doctorDayLabel([{ start: h(9), end: h(16) }], open), '09:00–16:00');
});

test('Dia todo: Buraca 10–13 + 14–20 (pausa de almoço)', () => {
  const open = [{ start: h(10), end: h(13) }, { start: h(14), end: h(20) }];
  assert.equal(isFullDay(open, open), true);
  assert.equal(isFullDay([{ start: h(14), end: h(20) }], open), false);
  assert.equal(isFullDay([{ start: h(10), end: h(13) }], open), false);
  assert.equal(doctorDayLabel(open, open), 'Dia todo · 10:00–13:00 · 14:00–20:00');
  assert.equal(isFullDay([], open), false);
  assert.equal(isFullDay(open, []), false);
});

test('mergeRanges junta intervalos seguidos', () => {
  assert.deepEqual(mergeRanges([{ start: 960, end: 1380 }, { start: 540, end: 960 }]), [{ start: 540, end: 1380 }]);
});

test('Fatura: nome e OMD do médico nas observações', () => {
  assert.equal(doctorLabelForInvoice({ name: 'Dra. Ana Borges', licenseNumber: '12345' }), 'Dra. Ana Borges · OMD n.º 12345');
  assert.equal(doctorLabelForInvoice({ name: 'Dra. Ana Borges', licenseNumber: 'OMD n.º 12345' }), 'Dra. Ana Borges · OMD n.º 12345');
  assert.equal(doctorLabelForInvoice({ name: 'Dr. Rui', licenseNumber: null }), 'Dr. Rui');
  assert.equal(
    invoiceNotesWithDoctors([
      { name: 'Dra. Ana Borges', licenseNumber: '12345' },
      { name: 'Dra. Ana Borges', licenseNumber: '12345' },
    ]),
    'Médico(a): Dra. Ana Borges · OMD n.º 12345',
  );
  assert.equal(
    invoiceNotesWithDoctors(
      [
        { name: 'Dra. Ana Borges', licenseNumber: '12345' },
        { name: 'Dr. Rui Sá', licenseNumber: '777' },
      ],
      'Seguradora: Médis',
    ),
    'Médicos: Dra. Ana Borges · OMD n.º 12345; Dr. Rui Sá · OMD n.º 777\nSeguradora: Médis',
  );
  assert.equal(invoiceNotesWithDoctors([], null), null);
  assert.equal(invoiceNotesWithDoctors([], 'Seguradora: X'), 'Seguradora: X');
});

console.log(`\n${n} testes OK (pedidos-victor-02-12)`);
