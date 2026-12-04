// 📄 scripts/integracao/explain-faturas-cdc.ts
// =============================================================================
// Desempenho 4 (04/12/2026) — consultas à faturação do CDC (invoices). SÓ
// LEITURA (count/explain; autoIndex e autoCreate desligados). Não imprime
// nomes nem valores.
//
// A coleção ainda é pequena (116 faturas a 04/12), por isso os tempos não
// dizem nada: o sinal é a PROPORÇÃO documentos lidos / devolvidos e o plano
// (COLLSCAN, ou um índice que não limita o campo da consulta). Com ~100
// faturas por dia, ao fim de um ano cada uma destas consultas lê dezenas de
// milhares de documentos.
//
//   npx tsx --env-file=.env.local scripts/integracao/explain-faturas-cdc.ts
// =============================================================================

import mongoose from 'mongoose';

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
  const col = db.collection('invoices');
  const total = await col.estimatedDocumentCount();
  console.log(`Faturas CDC: ${total}`);
  console.log(`Índices: ${(await col.indexes()).map(i => i.name).join(', ')}\n`);

  const run = async (label: string, cursor: mongoose.mongo.FindCursor) => {
    const ex = (await cursor.explain('executionStats')) as unknown as Ex;
    const st = ex.executionStats;
    const flag = st.totalDocsExamined > Math.max(5, st.nReturned * 3) ? '  ⚠' : '';
    console.log(
      `${label}: devolvidos ${st.nReturned} · documentos lidos ${st.totalDocsExamined} · chaves ${st.totalKeysExamined} · ${st.executionTimeMillis} ms${flag}\n` +
        `   plano: ${[...new Set(stages(ex.queryPlanner.winningPlan))].join(' ← ')}`,
    );
  };

  const clinic = await db.collection('clinics').findOne({ slug: 'colombo' });
  const clinicId = clinic?._id;
  const now = new Date();
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayEnd = new Date(day.getTime() + 86_400_000);
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const anyProc = (await col.findOne({}, { projection: { 'lines.procedureId': 1 } }))?.lines?.[0]?.procedureId;

  // Fecho de caixa do dia (lib/cash-close-data.ts) e diário (lib/listagens.ts)
  await run(
    'Fecho de caixa do dia (Colombo)',
    col.find({
      clinicId,
      status: { $ne: 'voided' },
      $or: [{ 'payments.paidAt': { $gte: day, $lt: dayEnd } }, { payments: null, paidAt: { $gte: day, $lt: dayEnd } }],
    }),
  );
  // Relatórios: pagamentos do mês (app/admin/relatorios)
  await run(
    'Relatórios: pagamentos do mês',
    col.find({
      status: { $ne: 'voided' },
      $or: [{ 'payments.paidAt': { $gte: month, $lt: monthEnd } }, { payments: { $exists: false }, paidAt: { $gte: month, $lt: monthEnd } }],
    }),
  );
  // Faturação do mês por clínica (app/admin/faturacao) e documentos emitidos
  await run('Faturação do mês (Colombo)', col.find({ clinicId, createdAt: { $gte: month, $lt: monthEnd } }).sort({ createdAt: -1 }).limit(200));
  // Cobranças de hoje (app/admin/cobranca)
  await run('Cobranças de hoje (Colombo)', col.find({ clinicId, paidAt: { $gte: day, $lt: dayEnd } }).sort({ paidAt: -1 }));
  // Anuladas hoje: cobranças e dashboard do médico (cada abertura do dashboard)
  await run('Anuladas hoje (dashboard do médico)', col.find({ status: 'voided', voidedAt: { $gte: day, $lt: dayEnd } }).sort({ voidedAt: -1 }));
  // Comissão ao receber: faturas que contêm certos atos (lib/commission-on-payment-data.ts)
  if (anyProc) await run('Comissão: faturas de um ato', col.find({ 'lines.procedureId': { $in: [anyProc] } }));
  // Movimentos de comissão do mês
  await run(
    'Comissão: movimentos do mês',
    col.find({
      createdAt: { $gte: new Date('2026-12-03T00:00:00Z') },
      $or: [{ 'payments.paidAt': { $gte: month, $lt: monthEnd } }, { 'creditNotes.createdAt': { $gte: month, $lt: monthEnd } }, { voidedAt: { $gte: month, $lt: monthEnd } }],
    }),
  );
  // Ficha do paciente (PatientAccount)
  const anyPatient = (await col.findOne({}, { projection: { patientId: 1 } }))?.patientId;
  if (anyPatient) await run('Conta do paciente', col.find({ patientId: anyPatient }).sort({ createdAt: -1 }));

  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
