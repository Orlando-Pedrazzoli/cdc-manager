// 📄 scripts/dividas-dentoral-resumo.ts
// =============================================================================
// CDC Clínicas — Resumo da dívida do Dentoral (02/12/2026). SÓ LEITURA.
// -----------------------------------------------------------------------------
// Dívida do Dentoral = faturas (FT) por pagar (regras em src/lib/legacy-debt.ts).
// Mostra totais por clínica e ano, pacientes por escalão e os maiores; com
// --csv grava a lista completa (uma linha por fatura) para o Victor conferir.
//
//   npx tsx --env-file=.env.local scripts/dividas-dentoral-resumo.ts
//   npx tsx --env-file=.env.local scripts/dividas-dentoral-resumo.ts --csv C:\cdc\dividas-dentoral.csv
//
// O CSV tem nomes de pacientes: guardar fora do repositório.
// =============================================================================

import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import LegacyInvoice from '../src/models/LegacyInvoice';
import Patient from '../src/models/Patient';
import { isLegacyCreditNote, legacyInvoiceDueCents, legacyOrigin } from '../src/lib/legacy-debt';

const eur = (c: number) => (c / 100).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const csvEur = (c: number) => (c / 100).toFixed(2).replace('.', ',');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file).');
  const csvIdx = process.argv.indexOf('--csv');
  const csvPath = csvIdx > 0 ? process.argv[csvIdx + 1] : null;
  await mongoose.connect(uri);
  console.log('SÓ LEITURA — nada é gravado.\n');

  const docs = await LegacyInvoice.find({ kind: { $in: ['FT', 'NC'] } })
    .select('patientId legacyId kind docTypeName voided totalCents paidCents relatedLegacyIds issuedAt displayNumber cdcPayments.amountCents cdcResolved')
    .lean();
  const ncByTarget = new Map<string, typeof docs>();
  for (const d of docs) {
    if (!isLegacyCreditNote(d)) continue;
    for (const t of d.relatedLegacyIds ?? []) ncByTarget.set(t, [...(ncByTarget.get(t) ?? []), d]);
  }

  type Row = { patientId: string; origin: string; date: Date; number: string; total: number; paid: number; due: number };
  const rows: Row[] = [];
  for (const d of docs) {
    if (d.kind !== 'FT') continue;
    const due = legacyInvoiceDueCents(d, ncByTarget.get(d.legacyId) ?? []);
    if (due <= 0) continue;
    rows.push({
      patientId: String(d.patientId),
      origin: legacyOrigin(d.legacyId),
      date: d.issuedAt as Date,
      number: d.displayNumber,
      total: d.totalCents,
      paid: d.paidCents ?? 0,
      due,
    });
  }

  const byYear = new Map<string, { n: number; c: number }>();
  for (const r of rows) {
    const k = `${r.origin} ${r.date.getFullYear()}`;
    const a = byYear.get(k) ?? { n: 0, c: 0 };
    a.n++;
    a.c += r.due;
    byYear.set(k, a);
  }
  console.log('Faturas (FT) por pagar (clínica, ano, n.º, por pagar):');
  for (const [k, v] of [...byYear.entries()].sort()) console.log(`  ${k.padEnd(14)} ${String(v.n).padStart(5)}  ${eur(v.c).padStart(14)}`);
  const total = rows.reduce((a, r) => a + r.due, 0);
  console.log(`  ${'TOTAL'.padEnd(14)} ${String(rows.length).padStart(5)}  ${eur(total).padStart(14)}\n`);

  const perPatient = new Map<string, { n: number; due: number; last: Date }>();
  for (const r of rows) {
    const x = perPatient.get(r.patientId) ?? { n: 0, due: 0, last: r.date };
    x.n++;
    x.due += r.due;
    if (r.date > x.last) x.last = r.date;
    perPatient.set(r.patientId, x);
  }
  const pats = [...perPatient.entries()].sort((a, b) => b[1].due - a[1].due);
  console.log(`Pacientes com dívida: ${pats.length} · total ${eur(total)}`);
  for (const [lo, hi] of [[0, 5000], [5000, 20000], [20000, 100000], [100000, 500000], [500000, Infinity]] as const) {
    const s = pats.filter(([, x]) => x.due > lo && x.due <= hi);
    console.log(`  ${hi === Infinity ? `> ${eur(lo)}` : `${eur(lo)} – ${eur(hi)}`}: ${s.length} pacientes, ${eur(s.reduce((a, [, x]) => a + x.due, 0))}`);
  }

  const patients = await Patient.find({ _id: { $in: (csvPath ? pats : pats.slice(0, 25)).map(([id]) => id) } })
    .select('name processNumber')
    .lean();
  const pat = new Map(patients.map(p => [String(p._id), p]));
  console.log('\n25 maiores (n.º processo · faturas · por pagar · última fatura):');
  for (const [id, x] of pats.slice(0, 25)) {
    console.log(`  ${String(pat.get(id)?.processNumber ?? '?').padStart(7)}  ${String(x.n).padStart(3)} FT  ${eur(x.due).padStart(13)}  ${x.last.toISOString().slice(0, 10)}`);
  }

  if (csvPath) {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['processo;nome;clinica;data;fatura;total_eur;pago_eur;por_pagar_eur'];
    for (const r of [...rows].sort((a, b) => (perPatient.get(b.patientId)!.due - perPatient.get(a.patientId)!.due) || a.date.getTime() - b.date.getTime())) {
      const p = pat.get(r.patientId);
      lines.push([p?.processNumber ?? '', esc(p?.name), r.origin, r.date.toISOString().slice(0, 10), esc(r.number), csvEur(r.total), csvEur(r.paid), csvEur(r.due)].join(';'));
    }
    writeFileSync(csvPath, '\uFEFF' + lines.join('\r\n'), 'utf8');
    console.log(`\nCSV gravado em ${csvPath} (${rows.length} faturas, ${pats.length} pacientes). Tem nomes: não partilhar fora da clínica.`);
  }
  await mongoose.disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
