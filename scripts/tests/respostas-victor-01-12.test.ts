// 📄 scripts/tests/respostas-victor-01-12.test.ts
// Respostas do Victor de 01/12/2026 (WhatsApp, 21:52) — regras puras
import assert from 'node:assert/strict';
import { executionClinicId } from '../../src/lib/plan-execution';
import { splitCheckoutPayments } from '../../src/lib/checkout-payments';

const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(2026, 11, 3, h, m);
};
const appt = (clinicId: string, status: string, a: string, b: string) => ({
  clinicId,
  status,
  startMs: at(a),
  endMs: at(b),
});

// --- Ato de orçamento: sai pela clínica onde é feito --------------------------
{
  // sem consulta hoje → fica a clínica do orçamento
  assert.equal(executionClinicId([], at('10:00')), null);

  // consulta em curso na Buraca → Buraca
  assert.equal(
    executionClinicId([appt('buraca', 'in-progress', '10:00', '10:40')], at('10:10')),
    'buraca',
  );

  // de manhã no Colombo (concluída) e à tarde na Buraca (em curso) → Buraca
  assert.equal(
    executionClinicId(
      [
        appt('colombo', 'completed', '09:00', '09:40'),
        appt('buraca', 'in-progress', '15:00', '15:40'),
      ],
      at('15:05'),
    ),
    'buraca',
  );

  // ninguém em consulta: ganha quem já chegou, mesmo com outra mais perto
  assert.equal(
    executionClinicId(
      [
        appt('colombo', 'confirmed', '10:00', '10:40'),
        appt('buraca', 'checked-in', '12:00', '12:40'),
      ],
      at('10:05'),
    ),
    'buraca',
  );

  // só marcadas ou concluídas: a mais próxima da hora atual
  assert.equal(
    executionClinicId(
      [
        appt('colombo', 'completed', '09:00', '09:40'),
        appt('buraca', 'completed', '15:00', '15:40'),
      ],
      at('15:50'),
    ),
    'buraca',
  );

  // faltas e canceladas não contam
  assert.equal(
    executionClinicId(
      [
        appt('buraca', 'cancelled', '10:00', '10:40'),
        appt('buraca', 'no-show', '11:00', '11:40'),
      ],
      at('10:10'),
    ),
    null,
  );
  assert.equal(
    executionClinicId(
      [
        appt('buraca', 'cancelled', '10:00', '10:40'),
        appt('colombo', 'confirmed', '16:00', '16:40'),
      ],
      at('10:10'),
    ),
    'colombo',
  );
}

// --- Pagamento em duas vezes: a entrada sozinha é sempre aceite ----------------
{
  // ato de 35 €, 20 € de entrada, um só meio (o que o Victor queria a 30/11)
  const entry = splitCheckoutPayments({
    paidNowCents: 2000,
    method: 'cash',
    secondMethod: null,
    secondCents: null,
  });
  assert.deepEqual(entry, { parts: [{ amountCents: 2000, method: 'cash' }] });

  // 20 € hoje em dois meios: o segundo tem de ser menor do que o valor de hoje
  const tooMuch = splitCheckoutPayments({
    paidNowCents: 2000,
    method: 'card',
    secondMethod: 'cash',
    secondCents: 2000,
  });
  assert.ok('error' in tooMuch && tooMuch.error.includes('valor pago hoje'));
}

console.log('✔ respostas-victor-01-12');
