// 📄 scripts/criar-indice-estornos-comissao.ts
// =============================================================================
// Desempenho 2b (04/12/2026) — índice ÚNICO "um estorno de comissão por ato"
// em commissionadjustments.
//
// Encontrado por scripts/integracao/verificar-indices.ts: o modelo declara
// { procedureId: 1 } único, mas em produção só existe `procedureId_1` SIMPLES.
// createVoidAdjustment (anulação de atos e de faturas) conta com esse índice
// para não lançar o mesmo estorno duas vezes (E11000 = já lançado). Sem ele,
// uma repetição grava dois estornos e desconta duas vezes a comissão.
//
// SIMULAÇÃO (por omissão, só leitura): conta estornos, estornos sem ato e
// atos com MAIS DE UM estorno (duplicados), com o valor em causa. Não mostra
// nomes de pacientes; médicos pelo fim do _id.
// --apply: cria o índice PARCIAL único (só onde há procedureId) — e só se não
// houver duplicados. Não apaga nem altera nenhum documento nem o índice antigo.
//
// Correr (PowerShell, pasta do projeto):
//   npx tsx --env-file=.env.local scripts/criar-indice-estornos-comissao.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/criar-indice-estornos-comissao.ts --apply   (cria)
// =============================================================================

import mongoose from 'mongoose';

const KEY = { procedureId: 1 } as const;
const NAME = 'procedureId_1_unico_por_ato';
const PARTIAL = { procedureId: { $type: 'objectId' } };
const eur = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const col = mongoose.connection.db!.collection('commissionadjustments');
  console.log(apply ? '\n*** A CRIAR ***\n' : '\nSIMULAÇÃO (nada é criado). Para criar: --apply\n');

  const total = await col.countDocuments();
  const semAto = await col.countDocuments({ procedureId: { $not: { $type: 'objectId' } } });
  console.log(`Estornos de comissão: ${total} · sem ato associado: ${semAto}`);

  const dups = await col
    .aggregate<{ _id: unknown; n: number; ids: unknown[]; doctorId: unknown; cents: number[]; when: Date[] }>([
      { $match: PARTIAL },
      {
        $group: {
          _id: '$procedureId',
          n: { $sum: 1 },
          ids: { $push: '$_id' },
          doctorId: { $first: '$doctorId' },
          cents: { $push: '$commissionCents' },
          when: { $push: '$createdAt' },
        },
      },
      { $match: { n: { $gt: 1 } } },
    ])
    .toArray();
  if (dups.length) {
    let extraCents = 0;
    console.log(`\n✖ Atos com MAIS DE UM estorno: ${dups.length}`);
    for (const d of dups) {
      // o 1.º estorno é o legítimo; os seguintes descontaram a mais
      const extra = d.cents.slice(1).reduce((s, c) => s + (c ?? 0), 0);
      extraCents += extra;
      console.log(
        `   ato …${String(d._id).slice(-6)} · médico …${String(d.doctorId).slice(-6)} · ${d.n} estornos · ` +
          `a mais ${eur(extra)} · estornos ${d.ids.map(i => `…${String(i).slice(-6)}`).join(', ')} · ` +
          `criados ${d.when.map(w => new Date(w).toISOString().slice(0, 16).replace('T', ' ')).join(' / ')}`,
      );
    }
    console.log(`   Comissão descontada a mais no total: ${eur(extraCents)}`);
    console.log('\nO índice NÃO pode ser criado enquanto houver duplicados. Nada foi alterado.');
    console.log('Tratar os duplicados com a gestão (anular o estorno repetido) e correr de novo.');
    process.exitCode = 1;
    await mongoose.disconnect();
    return;
  }
  console.log('✔ Nenhum ato com mais de um estorno');

  const indexes = await col.indexes();
  for (const i of indexes) {
    if (JSON.stringify(i.key) === JSON.stringify(KEY)) {
      console.log(`   índice atual: ${i.name} · único ${!!i.unique} · parcial ${JSON.stringify(i.partialFilterExpression ?? null)}`);
    }
  }
  const done = indexes.find(i => i.name === NAME);
  if (done) {
    console.log(`✓ já existe: ${NAME} (único ${!!done.unique})`);
  } else if (!apply) {
    console.log(`→ seria criado: ${NAME} ${JSON.stringify(KEY)} único, parcial ${JSON.stringify(PARTIAL)}`);
  } else {
    const t0 = Date.now();
    await col.createIndex(KEY, { name: NAME, unique: true, partialFilterExpression: PARTIAL });
    console.log(`✔ criado: ${NAME} em ${Date.now() - t0} ms`);
  }
  console.log('(o índice antigo procedureId_1, simples, fica — não é apagado por este script)');
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
