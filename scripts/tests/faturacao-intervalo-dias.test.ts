// 📄 scripts/tests/faturacao-intervalo-dias.test.ts
// =============================================================================
// Victor (04/12/2026): na Faturação, ver um dia OU vários dias seguidos
// ("de dia 10 até dia 15"), os dois extremos incluídos.
// =============================================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { billingPeriodDays, parseBillingPeriod } from '../../src/lib/invoice-doctor';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

test('intervalo: de dia 10 até dia 15 inclui o dia 15 inteiro', () => {
  const p = parseBillingPeriod({ dia: '2026-12-10', ate: '2026-12-15' }, '2026-12');
  assert.deepEqual(p, { kind: 'range', from: '2026-12-10', to: '2026-12-15' });
  assert.deepEqual(billingPeriodDays(p), ['2026-12-10', '2026-12-16']);
});

test('intervalo: datas trocadas ordenam-se; atravessa meses e anos', () => {
  assert.deepEqual(parseBillingPeriod({ dia: '2026-12-15', ate: '2026-12-10' }, '2026-12'), {
    kind: 'range',
    from: '2026-12-10',
    to: '2026-12-15',
  });
  const p = parseBillingPeriod({ dia: '2026-12-28', ate: '2027-01-03' }, '2026-12');
  assert.deepEqual(billingPeriodDays(p), ['2026-12-28', '2027-01-04']);
});

test('um só dia continua como antes', () => {
  assert.deepEqual(parseBillingPeriod({ dia: '2026-12-10' }, '2026-12'), { kind: 'day', day: '2026-12-10' });
  assert.deepEqual(parseBillingPeriod({ dia: '2026-12-10', ate: '2026-12-10' }, '2026-12'), {
    kind: 'day',
    day: '2026-12-10',
  });
  assert.deepEqual(parseBillingPeriod({ dia: '2026-12-10', ate: 'lixo' }, '2026-12'), {
    kind: 'day',
    day: '2026-12-10',
  });
  // só «Até» preenchido vale como esse dia
  assert.deepEqual(parseBillingPeriod({ ate: '2026-12-15' }, '2026-12'), { kind: 'day', day: '2026-12-15' });
});

test('datas que não existem não passam', () => {
  assert.deepEqual(parseBillingPeriod({ dia: '2026-02-31', mes: '2026-02' }, '2026-12'), {
    kind: 'month',
    month: '2026-02',
  });
});

test('a página tem o campo «Até» e mantém o intervalo ao mudar de clínica/estado', () => {
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(src.includes("name='ate'"));
  assert.ok(src.includes("params.set('ate', period.to)"));
  assert.ok(src.includes('${periodParams}'));
});

test('mobile (04/12): menu fixo em baixo também na Administração/Receção', () => {
  const src = read('src/components/layout/AppShell.tsx');
  for (const href of ['/admin/dashboard', '/admin/agenda', '/admin/pacientes', '/admin/cobranca'])
    assert.ok(src.includes(`href: '${href}'`), href);
  assert.ok(src.includes("data-bottom-nav='on'"));
  // o que fica preso ao fundo não pode ficar escondido atrás do menu
  assert.ok(read('src/components/stock/CountForm.tsx').includes("bottom: 'var(--cdc-bottom-nav-h, 0px)'"));
});

test('botões (04/12): chips sem forma de cápsula e botão-base com classe própria', () => {
  const css = read('src/app/globals.css');
  assert.ok(css.includes(':is(a, button)[style*="999px"]'));
  assert.ok(css.includes('.cdc-btn'));
  assert.ok(read('src/components/ui/Button.tsx').includes("className='cdc-btn"));
});
