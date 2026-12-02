// 📄 scripts/dividas-dentoral-resumo.ts
// =============================================================================
// CDC Clínicas — Resumo da dívida do Dentoral (02/12/2026). SÓ LEITURA.
// -----------------------------------------------------------------------------
// Antes de mostrar a "Dívida do Dentoral" à receção, confirma os números:
// totais por clínica e por ano, quantos pacientes, os maiores devedores.
// Regras iguais às da ficha (src/lib/legacy-debt.ts).
//
//   npx tsx --env-file=.env.local scripts/dividas-dentoral-resumo.ts
//   npx tsx --env-file=.env.local scripts/dividas-dentoral-resumo.ts --csv C:\cdc\dividas-dentoral.csv
//
// O CSV tem nomes de pacientes: guardar fora do repositório.
// =============================================================================

import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import Procedure from '../src/models/Procedure';
import LegacyInvoice from '../src/models/LegacyInvoice';
import Patient from '../src/models/Patient';
import {
  LEGACY_DEBT_SITFAC,
  isLegacyCreditNote,
  isLegacyDebtAct,
  legacyActDebtCents,
  legacyInvoiceDueCents,
  legacyOrigin,
} from '../src/lib/legacy-debt';

const eur = (c: number) => (c / 100).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

type Acc = { count: number; cents: number };
const add = (m: Map<string, Acc>, k: string, c: number) => {
  const a = m.get(k) ?? { count: 0, cents: 0 };
  a.count++;
  a.cents += c;
  m.set(k, a);
};

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file).');
  const csvIdx = process.argv.indexOf('--csv');
  const csvPath = csvIdx > 0 ? process.argv[csvIdx + 1] : null;
  await mongoose.connect(uri);
  console.log('SÓ LEITURA — nada é gravado.\n');

  // 1. Atos feitos e por faturar (SitFac 0) ou em parte (SitFac 2)
  const actsByYear = new Map<string, Acc>();
  const partial = new Map<string, Acc>();
  const perPatient = new Map<string, { acts: number; actsCents: number; ftCents: number; origin: Set<string>; last: Date | null }>();
  const pp = (id: string) => {
    let x = perPatient.get(id);
    if (!x) perPatient.set(id, (x = { acts: 0, actsCents: 0, ftCents: 0, origin: new Set(), last: null }));
    return x;
  };
  const cur = Procedure.find({
    status: 'invoiced',
    invoiceId: null,
    legacyId: { $ne: null },
    executedAt: { $ne: null },
    'legacyData.sitFac': { $in: [...LEGACY_DEBT_SITFAC] },
  })
    .select('patientId status invoiceId legacyId executedAt priceCents legacyData.sitFac legacyData.valuePac')
    .lean()
    .cursor();
  for await (const p of cur) {
    if (!isLegacyDebtAct(p as Parameters<typeof isLegacyDebtAct>[0])) continue;
    const c = legacyActDebtCents(p as Parameters<typeof legacyActDebtCents>[0]);
    const origin = legacyOrigin(p.legacyId as string);
    const year = new Date(p.executedAt as Date).getFullYear();
    add(actsByYear, `${origin} ${year}`, c);
    if (Number((p.legacyData as { sitFac?: unknown }).sitFac) === 2) add(partial, origin, c);
    const x = pp(String(p.patientId));
    x.acts++;
    x.actsCents += c;
    x.origin.add(origin);
    const d = p.executedAt as Date;
    if (!x.last || d > x.last) x.last = d;
  }

  // 2. Faturas (FT) por pagar, menos as notas de crédito ligadas
  const docs = await LegacyInvoice.find({ kind: { $in: ['FT', 'NC'] } })
    .select('patientId legacyId kind docTypeName voided totalCents paidCents relatedLegacyIds issuedAt')
    .lean();
  const ncByTarget = new Map<string, typeof docs>();
  for (const d of docs) {
    if (!isLegacyCreditNote(d)) continue;
    for (const t of d.relatedLegacyIds ?? []) ncByTarget.set(t, [...(ncByTarget.get(t) ?? []), d]);
  }
  const ftByYear = new Map<string, Acc>();
  for (const d of docs) {
    if (d.kind !== 'FT') continue;
    const due = legacyInvoiceDueCents(d, ncByTarget.get(d.legacyId) ?? []);
    if (due <= 0) continue;
    const origin = legacyOrigin(d.legacyId);
    add(ftByYear, `${origin} ${new Date(d.issuedAt as Date).getFullYear()}`, due);
    const x = pp(String(d.patientId));
    x.ftCents += due;
    x.origin.add(origin);
    const dt = d.issuedAt as Date;
    if (!x.last || dt > x.last) x.last = dt;
  }

  const print = (title: string, m: Map<string, Acc>) => {
    console.log(title);
    let n = 0;
    let t = 0;
    for (const [k, v] of [...m.entries()].sort()) {
      console.log(`  ${k.padEnd(14)} ${String(v.count).padStart(7)}  ${eur(v.cents).padStart(16)}`);
      n += v.count;
      t += v.cents;
    }
    console.log(`  ${'TOTAL'.padEnd(14)} ${String(n).padStart(7)}  ${eur(t).padStart(16)}\n`);
  };
  print('Atos feitos e não faturados no Dentoral (clínica, ano, n.º, valor do paciente):', actsByYear);
  print('  … dos quais faturados em parte (o valor mostrado é o do ato inteiro):', partial);
  print('Faturas (FT) por pagar (clínica, ano, n.º, por pagar):', ftByYear);

  const rows = [...perPatient.entries()]
    .map(([id, x]) => ({ id, ...x, total: x.actsCents + x.ftCents }))
    .filter(r => r.total > 0)
    .sort((a, b) => b.total - a.total);
  const total = rows.reduce((a, r) => a + r.total, 0);
  console.log(`Pacientes com dívida: ${rows.length} · total ${eur(total)}`);
  const bands = [[0, 5000], [5000, 20000], [20000, 100000], [100000, 500000], [500000, Infinity]] as const;
  for (const [lo, hi] of bands) {
    const r = rows.filter(x => x.total > lo && x.total <= hi);
    console.log(`  ${hi === Infinity ? `> ${eur(lo)}` : `${eur(lo)} – ${eur(hi)}`}: ${r.length} pacientes, ${eur(r.reduce((a, x) => a + x.total, 0))}`);
  }

  const top = rows.slice(0, 25);
  const pats = await Patient.find({ _id: { $in: (csvPath ? rows : top).map(r => r.id) } })
    .select('name processNumber')
    .lean();
  const pat = new Map(pats.map(p => [String(p._id), p]));
  console.log('\n25 maiores (n.º processo · atos · faturas · total · último movimento):');
  for (const r of top) {
    const p = pat.get(r.id);
    console.log(`  ${String(p?.processNumber ?? '?').padStart(7)}  ${String(r.acts).padStart(4)} atos  ${eur(r.actsCents).padStart(12)}  ${eur(r.ftCents).padStart(12)}  ${eur(r.total).padStart(12)}  ${r.last ? r.last.toISOString().slice(0, 10) : '—'}`);
  }

  if (csvPath) {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['processo;nome;clinica;atos;atos_eur;faturas_eur;total_eur;ultimo_movimento'];
    for (const r of rows) {
      const p = pat.get(r.id);
      lines.push([
        p?.processNumber ?? '',
        esc(p?.name),
        [...r.origin].join('+'),
        r.acts,
        (r.actsCents / 100).toFixed(2).replace('.', ','),
        (r.ftCents / 100).toFixed(2).replace('.', ','),
        (r.total / 100).toFixed(2).replace('.', ','),
        r.last ? r.last.toISOString().slice(0, 10) : '',
      ].join(';'));
    }
    writeFileSync(csvPath, '\uFEFF' + lines.join('\r\n'), 'utf8');
    console.log(`\nCSV gravado em ${csvPath} (${rows.length} pacientes). Tem nomes: não partilhar.`);
  }
  await mongoose.disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
