// 📄 scripts/integracao/explain-dentoral-caixa.ts
// =============================================================================
// Desempenho 3 (04/12/2026) — consultas ao histórico Dentoral (legacyinvoices,
// ~360 mil documentos). SÓ LEITURA (find/count/explain; liga com autoIndex e
// autoCreate desligados). Não imprime nomes nem valores de pacientes.
//
// Hipótese: o fecho de caixa (lib/cash-close-data.ts) e o diário de caixa
// (lib/listagens.ts) procuravam os pagamentos de dívidas do Dentoral do dia por
// { clinicId, 'cdcPayments.paidAt' } — sem índice nesse campo, cada fecho lê
// todos os documentos Dentoral da clínica.
//
// As consultas usam legacyPaidBetween() — a mesma condição da aplicação.
//
//   npx tsx --env-file=.env.local scripts/integracao/explain-dentoral-caixa.ts
// =============================================================================

import mongoose from 'mongoose';
import { legacyPaidBetween } from '../../src/models/LegacyInvoice';

type Plan = { stage?: string; indexName?: string; inputStage?: Plan; inputStages?: Plan[] };
type Ex = {
  queryPlanner: { winningPlan: Plan };
  executionStats: { nReturned: number; totalDocsExamined: number; totalKeysExamined: number; executionTimeMillis: number };
};
const stages = (p: Plan | undefined, out: string[] = []): string[] => {
  if (!p) return out;
  out.push(p.indexName ? `${p.stage}(${p.indexName})` : String(p.stage));
  stages(p.inputStage, out);
  for (const s of p.inputStages ?? []) stages(s, out);
  return out;
};

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  const col = db.collection('legacyinvoices');

  const run = async (label: string, cursor: mongoose.mongo.FindCursor) => {
    const ex = (await cursor.explain('executionStats')) as unknown as Ex;
    const st = ex.executionStats;
    console.log(
      `${label}: devolvidos ${st.nReturned} · documentos lidos ${st.totalDocsExamined} · chaves ${st.totalKeysExamined} · ${st.executionTimeMillis} ms\n` +
        `   plano: ${[...new Set(stages(ex.queryPlanner.winningPlan))].join(' ← ')}`,
    );
  };

  const total = await col.estimatedDocumentCount();
  const withPayments = await col.countDocuments({ 'cdcPayments.0': { $exists: true } });
  console.log(`Documentos Dentoral: ${total} · com pagamentos registados no CDC: ${withPayments}`);
  console.log(`Índices: ${(await col.indexes()).map(i => i.name).join(', ')}\n`);

  const clinics = await db.collection('clinics').find({}).project({ _id: 1, slug: 1 }).toArray();
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

  // 1. Fecho de caixa do dia, por clínica (lib/cash-close-data.ts)
  for (const c of clinics) {
    await run(
      `Fecho de caixa hoje (${c.slug})`,
      col.find({ clinicId: c._id, ...legacyPaidBetween(dayStart, dayEnd) }).project({ patientId: 1, displayNumber: 1, cdcPayments: 1, lines: 1 }),
    );
  }
  // 2. Diário de caixa do mês: todas as clínicas e por clínica (lib/listagens.ts)
  await run(
    'Diário de caixa do mês (todas)',
    col.find({ ...legacyPaidBetween(monthStart, monthEnd) }).project({ cdcPayments: 1 }),
  );
  for (const c of clinics) {
    await run(
      `Diário de caixa do mês (${c.slug})`,
      col.find({ clinicId: c._id, ...legacyPaidBetween(monthStart, monthEnd) }).project({ cdcPayments: 1 }),
    );
  }

  // 3. Histórico de um paciente (LegacyHistoryPanel / dívida): por patientId
  const top = await col
    .aggregate<{ _id: unknown; count: number }>([{ $match: { patientId: { $ne: null } } }, { $sortByCount: '$patientId' }, { $limit: 1 }])
    .toArray();
  if (top[0]) {
    console.log(`\n(paciente com mais documentos Dentoral: ${top[0].count})`);
    await run('Histórico do paciente', col.find({ patientId: top[0]._id }).sort({ issuedAt: -1 }));
    await run('Dívida do paciente (FT/NC)', col.find({ patientId: top[0]._id, kind: { $in: ['FT', 'NC'] } }));
  }

  // 4. Faturação: pesquisa por número com filtro de médico (page.tsx)
  const doc = await col.findOne({ 'lines.doctorId': { $exists: true } }, { projection: { clinicId: 1, number: 1, lines: 1 } });
  const doctorId = (doc?.lines as { doctorId?: unknown }[] | undefined)?.find(l => l.doctorId)?.doctorId;
  if (doc && doctorId) {
    await run(
      'Faturação: pesquisa por n.º + médico',
      col.find({ clinicId: doc.clinicId, $or: [{ number: doc.number }], 'lines.doctorId': doctorId }).sort({ issuedAt: -1 }).limit(100),
    );
  }

  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
