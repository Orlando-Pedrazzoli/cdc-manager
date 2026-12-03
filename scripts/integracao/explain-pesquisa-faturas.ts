// 📄 scripts/integracao/explain-pesquisa-faturas.ts
// =============================================================================
// Auditoria 4 (03/12/2026): confirma, com explain(), que a pesquisa dos
// documentos do Dentoral na Faturação usa índices e quantos documentos lê.
// SÓ LEITURA: não cria índices nem grava nada (explain corre a consulta em
// modo de leitura). Pode correr contra a base da clínica.
//
//   npx tsx --env-file=.env.local scripts/integracao/explain-pesquisa-faturas.ts 156
//   npx tsx --env-file=.env.local scripts/integracao/explain-pesquisa-faturas.ts "FT CL/156" colombo
//
// O índice { clinicId: 1, number: 1, issuedAt: -1 } é criado pelo Mongoose ao arrancar a
// versão nova da aplicação (autoIndex). Antes disso, este script avisa.
// =============================================================================

import mongoose from 'mongoose';
import { parseLegacyDocQuery } from '../../src/lib/invoice-doctor';

type Plan = { stage?: string; indexName?: string; inputStage?: Plan; inputStages?: Plan[] };

function stages(p: Plan | undefined, out: string[] = []): string[] {
  if (!p) return out;
  out.push(p.indexName ? `${p.stage}(${p.indexName})` : String(p.stage));
  stages(p.inputStage, out);
  for (const s of p.inputStages ?? []) stages(s, out);
  return out;
}

async function main() {
  const uri = process.env.MONGODB_URI_TESTE || process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  const term = process.argv[2] ?? '156';
  const slug = process.argv[3] ?? 'colombo';
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  const clinic = await db.collection('clinics').findOne({ slug });
  if (!clinic) throw new Error(`Clínica "${slug}" não encontrada.`);
  const col = db.collection('legacyinvoices');

  const indexes = await col.indexes();
  const has = indexes.some(i => JSON.stringify(i.key) === JSON.stringify({ clinicId: 1, number: 1, issuedAt: -1 }));
  console.log(`Documentos do Dentoral: ${await col.estimatedDocumentCount()}`);
  console.log(`Índice { clinicId, number, issuedAt }: ${has ? 'existe' : 'AINDA NÃO EXISTE (é criado ao arrancar a versão nova)'}\n`);

  const q = parseLegacyDocQuery(term);
  if (!q) throw new Error(`"${term}" não tem número de documento.`);
  const newFilter = { clinicId: clinic._id, number: q.number, ...(q.series ? { series: q.series } : {}) };
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const oldFilter = { clinicId: clinic._id, displayNumber: { $regex: esc, $options: 'i' } };

  for (const [label, filter] of [
    ['NOVA  (número)', newFilter],
    ['ANTIGA (regex)', oldFilter],
  ] as const) {
    const ex = (await col.find(filter).sort({ issuedAt: -1 }).limit(100).explain('executionStats')) as {
      queryPlanner: { winningPlan: Plan };
      executionStats: { nReturned: number; totalDocsExamined: number; totalKeysExamined: number; executionTimeMillis: number };
    };
    const st = ex.executionStats;
    console.log(
      `${label}: ${stages(ex.queryPlanner.winningPlan).join(' ← ')}\n` +
        `   devolvidos ${st.nReturned} · documentos lidos ${st.totalDocsExamined} · chaves lidas ${st.totalKeysExamined} · ${st.executionTimeMillis} ms\n`,
    );
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
