// 📄 scripts/tests/primeiro-dia-parte2.test.ts
// Correr: npx tsx scripts/tests/primeiro-dia-parte2.test.ts
// "Primeiro dia de uso — parte 2" do Victor (02/12/2026): faturação por
// médico, 2.ª via e quem lançou/faturou, prazos por médico, agenda e sala de
// espera.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  billingPeriodDays,
  invoiceDoctorCents,
  parseBillingPeriod,
} from '../../src/lib/invoice-doctor';
import { filterAlertsByDoctor, type ManagementAlert } from '../../src/lib/management-alerts';
import { slotStatus } from '../../src/lib/slot-status';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('01: valor de cada médico = só as suas linhas, tal como faturadas', () => {
  const doc = new Map<string, string | null>([
    ['p1', 'A'],
    ['p2', 'B'],
    ['p3', 'A'],
    ['p4', null],
  ]);
  const m = invoiceDoctorCents(
    [
      { procedureId: 'p1', priceCents: 3000 },
      { procedureId: 'p2', priceCents: 5000 },
      { procedureId: 'p3', priceCents: 1500 },
      { procedureId: 'p4', priceCents: 700 },
    ],
    doc,
  );
  assert.equal(m.get('A'), 4500);
  assert.equal(m.get('B'), 5000);
  assert.equal(m.get(''), 700);
});

test('02: período por dia, mês ou ano', () => {
  assert.deepEqual(parseBillingPeriod({ dia: '2026-12-02' }, '2026-12'), { kind: 'day', day: '2026-12-02' });
  assert.deepEqual(parseBillingPeriod({ ano: '2026', mes: '2026-11' }, '2026-12'), { kind: 'year', year: '2026' });
  assert.deepEqual(parseBillingPeriod({ mes: '2026-11' }, '2026-12'), { kind: 'month', month: '2026-11' });
  assert.deepEqual(parseBillingPeriod({ mes: 'x' }, '2026-12'), { kind: 'month', month: '2026-12' });
  assert.deepEqual(billingPeriodDays({ kind: 'day', day: '2026-12-31' }), ['2026-12-31', '2027-01-01']);
  assert.deepEqual(billingPeriodDays({ kind: 'month', month: '2026-12' }), ['2026-12-01', '2027-01-01']);
  assert.deepEqual(billingPeriodDays({ kind: 'year', year: '2026' }), ['2026-01-01', '2027-01-01']);
});

test('01/02: faturação com filtros, colunas e pesquisa no CDC e no Dentoral', () => {
  const src = read('src/app/admin/faturacao/page.tsx');
  for (const k of ["name='medico'", "name='emitiu'", "name='dia'", "name='ano'", "name='q'"])
    assert.ok(src.includes(k), k);
  assert.ok(src.includes("'Médico do ato'") && src.includes("'Faturou'"));
  assert.ok(src.includes('LegacyInvoice.find(legacyFilter)'));
  assert.ok(src.includes('Recebeu:'));
  // nunca se emite nada de novo para a 2.ª via: só o PDF do Moloni
  assert.ok(!src.includes('emitInvoice') && !src.includes('createMoloni'));
});

test('02: cobranças de hoje com o médico e quem faturou', () => {
  const src = read('src/app/admin/cobranca/page.tsx');
  assert.ok(src.includes('Médico: ${invDoctors}'));
  assert.ok(src.includes('Faturou: ${issuerName.get(String(inv.issuedByUserId))'));
});

test('03: filtro por médico nos avisos; "Todos" mostra tudo', () => {
  const alerts: ManagementAlert[] = [
    { kind: 'doctor-document', level: 'urgent', subject: 'x', text: 'x', date: '2026-12-01', days: -2, href: null, doctorId: 'A' },
    { kind: 'partner', level: 'warning', subject: 'Extintores', text: 'y', date: '2026-12-10', days: 7, href: null, doctorId: null },
    { kind: 'birthday', level: 'info', subject: 'Dra. B', text: 'z', date: '2026-12-04', days: 1, href: null, doctorId: 'B' },
  ];
  assert.equal(filterAlertsByDoctor(alerts, null).length, 3);
  assert.deepEqual(filterAlertsByDoctor(alerts, 'A').map(a => a.kind), ['doctor-document']);
  assert.deepEqual(filterAlertsByDoctor(alerts, 'B').map(a => a.kind), ['birthday']);
});

test('03: renovações das empresas parceiras com médico opcional', () => {
  const action = read('src/actions/expiry-items.ts');
  assert.ok(action.includes('doctorId: d.doctorId,'));
  assert.ok(read('src/components/prazos/ExpiryManager.tsx').includes("label='Médico (opcional)'"));
  const page = read('src/app/admin/prazos/page.tsx');
  assert.ok(page.includes("name='medico'"));
  assert.ok(page.includes('filterAlertsByDoctor(allAlerts, doctorFilter)'));
  // o painel do médico continua só com os documentos dele (scope doctor)
  assert.ok(read('src/lib/management-alerts-data.ts').includes("scope: 'doctor', doctorId: filter.doctorId"));
});

test('04: marcação que passa do fim do turno diz a hora e como resolver', () => {
  const day = { free: ['22:40'], busy: [], durationMin: 30 };
  const st = slotStatus({ ...day, free: [] }, '22:40');
  assert.equal(st.kind, 'outside');
  assert.ok(st.text.includes('22:40–23:10'));
  assert.ok(st.text.includes('Reduza a duração'));
  assert.equal(slotStatus({ ...day, durationMin: 15 }, '22:40').kind, 'free');
});

test('05: sala de espera com filtro por médico (já em produção)', () => {
  assert.ok(read('src/app/admin/sala-espera/page.tsx').includes('medico'));
});

test('03/12: marcações de médicos inativos visíveis na agenda (coluna e lista)', () => {
  const src = read('src/app/admin/agenda/page.tsx');
  assert.ok(src.includes('(inativo — remarcar)'));
  assert.ok(src.includes('inactiveFuture.length > 0') && src.includes('doctorId: { $in: inactiveDoctorDocs.map(d => d._id) }'));
});

test('03/12: ato "Encaixe" e junção das fichas apagadas no Dentoral (scripts)', () => {
  const enc = read('scripts/criar-ato-encaixe.ts');
  assert.ok(enc.includes("slug: 'encaixe'") && enc.includes('priceCents: 0') && enc.includes('durationMin: 15'));
  const j = read('scripts/juntar-fichas-apagadas.ts');
  assert.ok(j.includes('[16509, 34810, 60830, 65352, 88331, 90911]'));
  assert.ok(j.includes("process.argv.includes('--apply')"));
  assert.ok(j.includes("status: 'inactive'"));
});

test('03/12: atos criados no CDC sem código do Dentoral não colidem no índice único', () => {
  const m = read('src/models/TreatmentType.ts');
  const block = m.slice(m.indexOf('dentoralCode: {'), m.indexOf('dentoralCode: {') + 200);
  assert.ok(block.includes('sparse: true') && !block.includes('default: null'));
  assert.ok(read('scripts/criar-ato-encaixe.ts').includes("{ $unset: { dentoralCode: '' } }"));
});

console.log(`\nprimeiro-dia-parte2: ${n} testes OK`);
