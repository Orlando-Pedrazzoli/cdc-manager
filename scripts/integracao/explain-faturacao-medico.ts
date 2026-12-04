// 📄 scripts/integracao/explain-faturacao-medico.ts
// =============================================================================
// Auditoria de desempenho (04/12/2026), passo 1 — Faturação por médico.
// Compara, com base real, a consulta ANTIGA e a NOVA do filtro por médico:
//   - documentos/chaves lidos e tempo (explain executionStats) em procedures;
//   - faturas encontradas por cada uma (a nova tem de conter todas as da
//     antiga; a diferença esperada são só faturas anuladas cujos atos
//     voltaram à cobrança — invoiceId passou a null).
// SÓ LEITURA: find/distinct/explain. Não cria índices nem grava nada.
// Não imprime nomes de pacientes; os médicos aparecem pelo fim do _id.
//
//   npx tsx --env-file=.env.local scripts/integracao/explain-faturacao-medico.ts
//   npx tsx --env-file=.env.local scripts/integracao/explain-faturacao-medico.ts 2026-12
// =============================================================================

import mongoose from 'mongoose';
import { invoiceCandidatesFilter } from '../../src/lib/invoice-doctor';

type Stats = { nReturned: number; totalDocsExamined: number; totalKeysExamined: number; executionTimeMillis: number };

async function main() {
  const uri = process.env.MONGODB_URI_TESTE || process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  const month = process.argv[2] ?? new Date().toISOString().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  // Intervalo largo (UTC) — chega para comparar as duas estratégias
  const periods: [string, Record<string, unknown>][] = [
    [`mês ${month}`, { createdAt: { $gte: new Date(Date.UTC(y, m - 1, 1)), $lt: new Date(Date.UTC(y, m, 1)) } }],
    [`ano ${y}`, { createdAt: { $gte: new Date(Date.UTC(y, 0, 1)), $lt: new Date(Date.UTC(y + 1, 0, 1)) } }],
  ];

  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  // (04/12: com o modelo Patient importado, o Mongoose criou os índices
  // declarados ao ligar-se — um script de leitura não pode escrever)
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  const procedures = db.collection('procedures');
  const invoicesCol = db.collection('invoices');
  const clinics = await db.collection('clinics').find({}).project({ _id: 1, slug: 1 }).toArray();
  const clinicIds = clinics.map(c => c._id);
  const doctors = await db.collection('doctors').find({ active: true }).project({ _id: 1 }).toArray();

  console.log(`procedures: ${await procedures.estimatedDocumentCount()} · invoices: ${await invoicesCol.estimatedDocumentCount()} · médicos ativos: ${doctors.length}\n`);

  let worstOld = 0;
  let worstNew = 0;
  let missing = 0;
  for (const [label, base] of periods) {
    console.log(`=== ${label} ===`);
    const candFilter = invoiceCandidatesFilter(clinicIds, base);
    for (const d of doctors) {
      const tag = `…${String(d._id).slice(-6)}`;

      // ANTIGA
      const oldQ = { doctorId: d._id, invoiceId: { $ne: null } };
      const oldEx = (await procedures.find(oldQ).project({ _id: 1 }).explain('executionStats')) as { executionStats: Stats };
      const oldIds = (await procedures.find(oldQ).project({ _id: 1 }).toArray()).map(p => p._id);

      // NOVA
      const t0 = Date.now();
      const candidates = await invoicesCol.distinct('lines.procedureId', candFilter);
      const distinctMs = Date.now() - t0;
      const newQ = { _id: { $in: candidates }, doctorId: d._id };
      const newEx = candidates.length
        ? ((await procedures.find(newQ).project({ _id: 1 }).explain('executionStats')) as { executionStats: Stats })
        : { executionStats: { nReturned: 0, totalDocsExamined: 0, totalKeysExamined: 0, executionTimeMillis: 0 } };
      const newIds = candidates.length
        ? (await procedures.find(newQ).project({ _id: 1 }).toArray()).map(p => p._id)
        : [];

      // Faturas que cada uma encontra no período
      const inv = async (ids: unknown[]) =>
        new Set(
          (await invoicesCol.find({ ...candFilter, 'lines.procedureId': { $in: ids } }).project({ _id: 1 }).toArray()).map(i =>
            String(i._id),
          ),
        );
      const oldInv = await inv(oldIds);
      const newInv = await inv(newIds);
      const lost = [...oldInv].filter(x => !newInv.has(x));
      const gained = [...newInv].filter(x => !oldInv.has(x));
      missing += lost.length;

      const o = oldEx.executionStats;
      const nw = newEx.executionStats;
      worstOld = Math.max(worstOld, o.totalDocsExamined);
      worstNew = Math.max(worstNew, nw.totalDocsExamined);
      if (o.totalDocsExamined === 0 && oldInv.size === 0 && newInv.size === 0) continue;
      console.log(
        `médico ${tag}: ANTIGA lidos ${o.totalDocsExamined} (chaves ${o.totalKeysExamined}) ${o.executionTimeMillis} ms · ` +
          `NOVA lidos ${nw.totalDocsExamined} (chaves ${nw.totalKeysExamined}) ${nw.executionTimeMillis} ms + distinct ${distinctMs} ms ` +
          `(${candidates.length} atos candidatos) · faturas antiga ${oldInv.size} / nova ${newInv.size}` +
          (lost.length ? ` · ✖ PERDIDAS ${lost.length}` : '') +
          (gained.length ? ` · + a mais ${gained.length} (confirmar: anuladas com atos devolvidos à cobrança)` : ''),
      );
      if (gained.length) {
        const g = await invoicesCol
          .find({ _id: { $in: gained.map(x => new mongoose.Types.ObjectId(x)) } })
          .project({ status: 1, creditNotes: { $size: { $ifNull: ['$creditNotes', []] } } })
          .toArray();
        for (const x of g) console.log(`     fatura …${String(x._id).slice(-6)} estado=${x.status} notasDeCrédito=${x.creditNotes}`);
      }
    }
    console.log('');
  }
  console.log(`Pior caso ANTIGA: ${worstOld} documentos lidos · pior caso NOVA: ${worstNew}`);
  console.log(missing ? `✖ ${missing} faturas encontradas pela antiga e não pela nova — NÃO publicar` : '✔ Nenhuma fatura perdida pela consulta nova');
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
