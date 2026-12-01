// 📄 scripts/tests/revisao-arranque-02-12.test.ts
// Revisão antes do arranque (01/12/2026) — regras puras das correções
import assert from 'node:assert/strict';
import { peakConcurrent } from '../../src/lib/appointment-overlap';
import {
  voidInvoiceFields,
  voidInvoiceSchema,
} from '../../src/lib/validations/billing';
import { canVoidOnDay } from '../../src/lib/credit-notes';

const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(2026, 11, 2, h, m);
};
const iv = (a: string, b: string) => ({ startMs: at(a), endMs: at(b) });

// --- Capacidade: marcações em simultâneo, não o total das que tocam a janela ---
{
  // Quatro médicos com duas consultas de 30 min seguidas, das 10:00 às 11:00
  const agenda = [0, 1, 2, 3].flatMap(() => [
    iv('10:00', '10:30'),
    iv('10:30', '11:00'),
  ]);
  // Marcação nova 10:00–10:40 para um quinto médico: tocam-lhe 8 marcações…
  const touching = agenda.filter(
    a => a.startMs < at('10:40') && a.endMs > at('10:00'),
  ).length;
  assert.equal(touching, 8);
  // …mas em simultâneo nunca há mais de 4: com capacidade 5 tem de caber
  assert.equal(peakConcurrent(agenda, at('10:00'), at('10:40')), 4);
  assert.ok(peakConcurrent(agenda, at('10:00'), at('10:40')) < 5);

  // Cinco em simultâneo → cheia com capacidade 5
  const full = [...agenda, iv('10:15', '10:45')];
  assert.equal(peakConcurrent(full, at('10:00'), at('10:40')), 5);

  // Encostadas não se somam (uma acaba quando a outra começa)
  assert.equal(
    peakConcurrent([iv('10:00', '10:30'), iv('10:30', '11:00')], at('10:00'), at('11:00')),
    1,
  );
  // Fora da janela não conta; a que só encosta à janela também não
  assert.equal(
    peakConcurrent([iv('09:00', '10:00'), iv('11:00', '12:00')], at('10:00'), at('11:00')),
    0,
  );
  // Marcação que começa antes e acaba depois da janela conta uma vez
  assert.equal(peakConcurrent([iv('09:00', '13:00')], at('10:00'), at('11:00')), 1);
  // Duas do mesmo médico em cima uma da outra (sobreposição do Dentoral) contam duas
  assert.equal(
    peakConcurrent([iv('10:00', '10:30'), iv('10:00', '10:30')], at('10:00'), at('10:30')),
    2,
  );
  // O pico é o da janela pedida, não o do dia
  const lateRush = [iv('10:00', '10:15'), iv('10:45', '11:00'), iv('10:45', '11:00'), iv('10:45', '11:00')];
  assert.equal(peakConcurrent(lateRush, at('10:00'), at('10:30')), 1);
  assert.equal(peakConcurrent(lateRush, at('10:00'), at('11:00')), 3);
  // Janela vazia ou invertida
  assert.equal(peakConcurrent(agenda, at('10:00'), at('10:00')), 0);
  assert.equal(peakConcurrent([], at('10:00'), at('11:00')), 0);
}

// --- Buraca (capacidade 1): consultas seguidas do médico do dia cabem ----------
{
  const day = [iv('10:00', '10:40'), iv('10:45', '11:25')];
  // uma marcação encostada às duas não encontra ninguém em simultâneo
  assert.equal(peakConcurrent(day, at('11:25'), at('12:05')), 0);
  // em cima de uma delas, já há uma
  assert.equal(peakConcurrent(day, at('10:30'), at('11:10')), 1);
}

// --- Nota de crédito total: o `mode` do formulário chega à validação -----------
{
  const form = (fields: Record<string, string>) => (name: string) =>
    fields[name] ?? null;
  const id = '0123456789abcdef01234567';

  // depois do dia da emissão o formulário envia mode=credit-total
  const total = voidInvoiceSchema.parse(
    voidInvoiceFields(
      form({ invoiceId: id, reason: 'valor errado', voidProcedures: 'true', mode: 'credit-total' }),
    ),
  );
  assert.equal(total.mode, 'credit-total');
  assert.equal(total.voidProcedures, true);

  // no próprio dia envia mode=void
  const sameDay = voidInvoiceSchema.parse(
    voidInvoiceFields(
      form({ invoiceId: id, reason: 'NIF errado', voidProcedures: 'false', mode: 'void' }),
    ),
  );
  assert.equal(sameDay.mode, 'void');
  assert.equal(sameDay.voidProcedures, false);

  // formulário antigo, sem o campo → anulação (só no próprio dia)
  const old = voidInvoiceSchema.parse(
    voidInvoiceFields(form({ invoiceId: id, reason: 'engano', voidProcedures: 'true' })),
  );
  assert.equal(old.mode, 'void');

  // a regra do dia: uma fatura de ontem não se "anula" — por isso o mode
  // tinha mesmo de chegar à action
  const issued = new Date('2026-12-02T15:00:00Z');
  assert.equal(canVoidOnDay(issued, new Date('2026-12-02T22:30:00Z')), true);
  assert.equal(canVoidOnDay(issued, new Date('2026-12-03T09:00:00Z')), false);
}

console.log('✔ revisao-arranque-02-12');
