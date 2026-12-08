// 📄 scripts/tests/auditoria-4-faturas.test.ts
// Correr: npx tsx scripts/tests/auditoria-4-faturas.test.ts
// Auditoria 4 (03/12/2026): pesquisa dos documentos do Dentoral sem regex,
// filtro por médico e operador no Dentoral, filtros na consulta (antes da
// paginação), paginação, e quem registou o ato. O explain() com base real é
// `scripts/integracao/explain-pesquisa-faturas.ts` (só leitura).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BILLING_PAGE_SIZE,
  legacyDoctorCents,
  legacyOperatorKeys,
  pageWindow,
  parseLegacyDocQuery,
} from '../../src/lib/invoice-doctor';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('1. pesquisa do Dentoral por número: tipo, série e número', () => {
  assert.deepEqual(parseLegacyDocQuery('FT CL/156'), { kind: 'FT', series: 'CL', number: 156 });
  assert.deepEqual(parseLegacyDocQuery('ft bu1 / 156'), { kind: 'FT', series: 'BU1', number: 156 });
  assert.deepEqual(parseLegacyDocQuery('CL/156'), { kind: null, series: 'CL', number: 156 });
  assert.deepEqual(parseLegacyDocQuery('FR 45678'), { kind: 'FR', series: null, number: 45678 });
  assert.deepEqual(parseLegacyDocQuery(' 156 '), { kind: null, series: null, number: 156 });
  assert.equal(parseLegacyDocQuery('Maria Silva'), null);
  assert.equal(parseLegacyDocQuery('0'), null);
});

test('1. a página usa { clinicId, number } com índice — sem regex em displayNumber', () => {
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(!/displayNumber:\s*\{\s*\$regex/.test(src));
  assert.ok(src.includes('number: legacyQuery.number'));
  assert.ok(read('src/models/LegacyInvoice.ts').includes('LegacyInvoiceSchema.index({ clinicId: 1, number: 1, issuedAt: -1 });'));
});

test('2/3. Dentoral por médico: só as linhas dele, mesmo com vários médicos', () => {
  const lines = [
    { doctorId: 'A', patientCents: 3000 },
    { doctorId: 'B', patientCents: 5000 },
    { doctorId: 'A', patientCents: 1000, voided: true },
    { doctorId: null, patientCents: 700 },
  ];
  assert.equal(legacyDoctorCents(lines, 'A'), 3000);
  assert.equal(legacyDoctorCents(lines, 'B'), 5000);
  assert.equal(legacyDoctorCents(lines, 'C'), 0);
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(src.includes("'lines.doctorId': new mongoose.Types.ObjectId(doctorFilter)"));
});

test('4/5. operador do Dentoral: chave por clínica; sem dado não se inventa', () => {
  assert.deepEqual(legacyOperatorKeys('colombo', '12'), { legacyId: 'dentoral:12', buracaCode: null });
  assert.deepEqual(legacyOperatorKeys('buraca', 3), { legacyId: 'buraca:dentoral:3', buracaCode: 3 });
  assert.equal(legacyOperatorKeys('colombo', null), null);
  assert.equal(legacyOperatorKeys('colombo', ''), null);
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(src.includes("operatorLabel(l.issuedByLegacyOperator) ?? '—'"));
  assert.ok(src.includes('`operador n.º ${String(op)} do Dentoral`'));
});

test('11. tudo na clínica escolhida (CDC e Dentoral)', () => {
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(src.includes('? { clinicId, $and: [base, extraFilter] }'));
  assert.ok(src.includes('clinicId: clinic._id,\n          $or: legacyOr,'));
});

test('12. paginação: nada fica escondido acima de 500/2000', () => {
  assert.deepEqual(pageWindow(4321, '1', 200), { page: 1, pages: 22, skip: 0, from: 1, to: 200 });
  assert.deepEqual(pageWindow(4321, '22', 200), { page: 22, pages: 22, skip: 4200, from: 4201, to: 4321 });
  assert.deepEqual(pageWindow(4321, '99', 200).page, 22);
  assert.deepEqual(pageWindow(0, 'x', 200), { page: 1, pages: 1, skip: 0, from: 0, to: 0 });
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(!src.includes('.limit(period.kind === \'year\' || searchTerm ? 2000 : 500)'));
  assert.ok(src.includes('.skip(pg.skip)') && src.includes(`.limit(BILLING_PAGE_SIZE)`));
  assert.equal(BILLING_PAGE_SIZE, 200);
  // filtros de médico e de quem faturou na consulta, antes da paginação
  assert.ok(src.includes("'lines.procedureId': { $in: doctorProcIds }"));
  assert.ok(src.includes('issuedByUserId: new mongoose.Types.ObjectId(issuerFilter)'));
  // totais de todo o conjunto, não só da página
  // (07/12: o grupo também soma o que já foi pago — lib/billing-summary)
  assert.ok(src.includes("_id: '$status',") && src.includes("cents: { $sum: '$totalCents' }"));
  assert.ok(src.includes("paid: { $sum: { $ifNull: ['$paidCents', '$totalCents'] } }"));
});

test('quem registou o ato ≠ médico do ato (createdByUserId)', () => {
  assert.ok(read('src/models/Procedure.ts').includes('createdByUserId: {'));
  assert.ok(read('src/actions/procedures.ts').includes('createdByUserId: userId'));
  assert.ok(read('src/actions/plans.ts').includes('createdByUserId: userId'));
  assert.ok(read('src/app/admin/faturacao/page.tsx').includes('Registado por:'));
});

console.log(`\nauditoria-4-faturas: ${n} testes OK`);
