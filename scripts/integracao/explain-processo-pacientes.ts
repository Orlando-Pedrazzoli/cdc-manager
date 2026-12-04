// 📄 scripts/integracao/explain-processo-pacientes.ts
// =============================================================================
// Desempenho 2c (04/12/2026) — consultas de pacientes ordenadas/filtradas pelo
// n.º de processo, construídas com as MESMAS funções da aplicação
// (lib/patient-search-keys). Antes da correção:
// n.º de processo. SÓ LEITURA (find/count/explain; liga com autoIndex e
// autoCreate desligados — não cria índices nem coleções). Não imprime nomes.
//
// Hipótese a confirmar: o índice do n.º de processo é PARCIAL
// ({ processNumber: { $type: 'number' } }) e o MongoDB só o usa quando a
// consulta garante essa condição. `processNumber: 1234` ou a ordenação da
// listagem não a garantem → leitura da coleção inteira.
//
//   npx tsx --env-file=.env.local scripts/integracao/explain-processo-pacientes.ts
// =============================================================================

import mongoose from 'mongoose';
import { patientSearchOr } from '../../src/lib/patient-search';
import { doctorPatientSearchOr } from '../../src/lib/patient-access';
import { lastProcessNumberFilter, numberedPatientsFilter } from '../../src/lib/patient-search-keys';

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
  const uri = process.env.MONGODB_URI_TESTE || process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const col = mongoose.connection.db!.collection('patients');

  const idx = (await col.indexes()).find(i => JSON.stringify(i.key) === JSON.stringify({ processNumber: 1 }));
  console.log(`Índice do n.º de processo: ${idx ? `${idx.name} · parcial ${JSON.stringify(idx.partialFilterExpression ?? null)} · único ${!!idx.unique}` : 'NÃO EXISTE'}`);

  // Dados: fichas numeradas = não provisórias? (condição para poder acrescentar
  // { $type: 'number' } às consultas sem esconder nenhuma ficha)
  const naoProvSemNumero = await col.countDocuments({ provisional: { $ne: true }, processNumber: { $not: { $type: 'number' } } });
  const provComNumero = await col.countDocuments({ provisional: true, processNumber: { $type: 'number' } });
  console.log(`Fichas NÃO provisórias sem n.º: ${naoProvSemNumero} · provisórias com n.º: ${provComNumero}\n`);

  const run = async (label: string, cursor: mongoose.mongo.FindCursor) => {
    const ex = (await cursor.explain('executionStats')) as unknown as Ex;
    const st = ex.executionStats;
    console.log(
      `${label}: devolvidos ${st.nReturned} · documentos lidos ${st.totalDocsExamined} · chaves ${st.totalKeysExamined} · ${st.executionTimeMillis} ms\n` +
        `   plano: ${[...new Set(stages(ex.queryPlanner.winningPlan))].join(' ← ')}`,
    );
  };

  // 1. Listagem /admin/pacientes (ativos, 1.ª página de 25, sem pesquisa)
  await run(
    'Listagem, 1.ª página',
    col.find(numberedPatientsFilter({ status: 'active' })).sort({ processNumber: -1 }).limit(25),
  );
  await run(
    'Listagem, página 100',
    col.find(numberedPatientsFilter({ status: 'active' })).sort({ processNumber: -1 }).skip(99 * 25).limit(25),
  );

  // 2. Pesquisa rápida por n.º de processo (como findPatientsForSearch)
  for (const term of ['1234', '501234', '987654']) {
    const or = patientSearchOr(term);
    await run(
      `Pesquisa "${term}"`,
      col.find(numberedPatientsFilter({ status: { $ne: 'anonymized' }, $or: or })).sort({ processNumber: -1 }).limit(8),
    );
  }

  // 3. Próximo n.º de processo (criação de ficha)
  await run(
    'Próximo n.º de processo',
    col.find(lastProcessNumberFilter(500000)).sort({ processNumber: -1 }).limit(1),
  );

  // 4. Pesquisa do médico (odontograma): nome e n.º
  for (const term of ['silva', 'zzqxw', '1234']) {
    const or = doctorPatientSearchOr(term);
    if (!or.length) continue;
    await run(
      `Pesquisa do médico "${term}"`,
      col.find({ status: 'active', $or: or }).sort({ processNumber: -1 }).limit(10),
    );
  }

  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
