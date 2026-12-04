// 📄 scripts/tests/perf-faturacao-medico.test.ts
// Correr: npx tsx scripts/tests/perf-faturacao-medico.test.ts
// Auditoria de desempenho (04/12/2026), passo 1: filtro da Faturação por
// médico. A consulta antiga lia todo o histórico do médico em procedures
// (explain em produção: 44 211 documentos lidos, 0 devolvidos, 2,2 s). A nova
// parte das faturas do filtro e confirma o médico de cada ato pelo _id.
// A comparação com base real é scripts/integracao/explain-faturacao-medico.ts
// (só leitura).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { invoiceCandidatesFilter } from '../../src/lib/invoice-doctor';

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('filtro das faturas candidatas: clínicas + filtro da página', () => {
  const base = { createdAt: { $gte: 1, $lt: 2 }, status: 'paid' };
  assert.deepEqual(invoiceCandidatesFilter(['C', 'B'], base), {
    clinicId: { $in: ['C', 'B'] },
    createdAt: { $gte: 1, $lt: 2 },
    status: 'paid',
  });
});

test('com "quem faturou": $and, sem misturar com o $or das anuladas/pesquisa', () => {
  const base = { $or: [{ status: 'voided' }, { 'creditNotes.createdAt': 1 }] };
  const extra = { issuedByUserId: 'U' };
  const f = invoiceCandidatesFilter(['C'], base, extra);
  assert.deepEqual(f, { clinicId: { $in: ['C'] }, $and: [base, extra] });
  // o $or de base continua intacto dentro do $and
  assert.equal((f.$and as unknown[])[0], base);
});

// ---------------------------------------------------------------------------
// Equivalência das duas estratégias com dados em memória (mesmas regras das
// consultas): a fatura entra no filtro do médico se tiver pelo menos uma linha
// de um ato desse médico.
// ---------------------------------------------------------------------------
type Proc = { _id: string; doctorId: string; invoiceId: string | null };
type Inv = { _id: string; inPeriod: boolean; lines: { procedureId: string }[] };

const procs: Proc[] = [
  { _id: 'p1', doctorId: 'A', invoiceId: 'f1' }, // fatura normal do A
  { _id: 'p2', doctorId: 'B', invoiceId: 'f1' }, // mesma fatura, médico B
  { _id: 'p3', doctorId: 'A', invoiceId: null }, // ato do A numa fatura anulada que voltou à cobrança
  { _id: 'p4', doctorId: 'A', invoiceId: 'f9' }, // fatura do A fora do período
  { _id: 'p5', doctorId: 'B', invoiceId: 'f3' },
  // histórico do Dentoral: nunca faturado no CDC
  ...Array.from({ length: 500 }, (_, i) => ({ _id: `h${i}`, doctorId: 'A', invoiceId: null })),
];
const invoices: Inv[] = [
  { _id: 'f1', inPeriod: true, lines: [{ procedureId: 'p1' }, { procedureId: 'p2' }] },
  { _id: 'f2', inPeriod: true, lines: [{ procedureId: 'p3' }] }, // anulada (nota de crédito "Não")
  { _id: 'f3', inPeriod: true, lines: [{ procedureId: 'p5' }] },
  { _id: 'f9', inPeriod: false, lines: [{ procedureId: 'p4' }] },
];

function oldStrategy(doctor: string) {
  let read = 0;
  const ids = new Set<string>();
  for (const p of procs) {
    if (p.doctorId !== doctor) continue;
    read++; // índice doctorId: todos os atos do médico são lidos
    if (p.invoiceId !== null) ids.add(p._id);
  }
  const found = invoices.filter(i => i.inPeriod && i.lines.some(l => ids.has(l.procedureId)));
  return { found: found.map(i => i._id), read };
}

function newStrategy(doctor: string) {
  const candidates = new Set(
    invoices.filter(i => i.inPeriod).flatMap(i => i.lines.map(l => l.procedureId)),
  );
  let read = 0;
  const ids = new Set<string>();
  for (const id of candidates) {
    read++; // índice _id: só os atos das faturas do período
    const p = procs.find(x => x._id === id);
    if (p && p.doctorId === doctor) ids.add(p._id);
  }
  const found = invoices.filter(i => i.inPeriod && i.lines.some(l => ids.has(l.procedureId)));
  return { found: found.map(i => i._id), read };
}

test('médico B: mesmas faturas nas duas estratégias', () => {
  assert.deepEqual(newStrategy('B').found, oldStrategy('B').found);
  assert.deepEqual(newStrategy('B').found, ['f1', 'f3']);
});

test('médico A: a anulada que voltou à cobrança passa a aparecer; nada se perde', () => {
  const o = oldStrategy('A');
  const nw = newStrategy('A');
  assert.deepEqual(o.found, ['f1']); // bug antigo: f2 escondida
  assert.deepEqual(nw.found, ['f1', 'f2']);
  for (const f of o.found) assert.ok(nw.found.includes(f));
});

test('o custo deixa de depender do histórico do médico', () => {
  assert.equal(oldStrategy('A').read, 503); // 500 atos do Dentoral + 3
  assert.equal(newStrategy('A').read, 4); // só as linhas das faturas do período
});

test('a página já não percorre os atos do médico por invoiceId ≠ null', () => {
  const src = read('src/app/admin/faturacao/page.tsx');
  assert.ok(!/doctorId:\s*doctorFilter,\s*invoiceId:\s*\{\s*\$ne:\s*null\s*\}/.test(src));
  assert.ok(src.includes("Invoice.distinct(\n          'lines.procedureId',"));
  assert.ok(src.includes('Procedure.find({ _id: { $in: candidateIds }, doctorId: doctorFilter })'));
  // o filtro e o valor do médico continuam a usar os mesmos ids
  assert.ok(src.includes("'lines.procedureId': { $in: doctorProcIds }"));
  assert.ok(src.includes("{ $match: { 'lines.procedureId': { $in: doctorProcIds } } }"));
});

console.log(`\n${n} testes passaram (perf faturação por médico)`);
