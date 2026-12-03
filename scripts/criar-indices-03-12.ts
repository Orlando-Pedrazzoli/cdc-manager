// 📄 scripts/criar-indices-03-12.ts
// =============================================================================
// Índices novos de 03/12/2026. O Mongoose tenta criar os índices em segundo
// plano quando o modelo é usado, mas numa função serverless (Vercel) isso não
// é garantido — sobretudo num índice grande, que pode não chegar ao fim antes
// de a função parar. Em 03/12 o índice pequeno do fecho de caixa apareceu
// sozinho e o do Dentoral (360 mil documentos) não. Por isso cada índice novo
// cria-se por script — como os fix-*-index.ts anteriores.
//
//   1. legacyinvoices { clinicId: 1, number: 1, issuedAt: -1 }
//      Pesquisa dos documentos do Dentoral por número na Faturação
//      (auditoria 4). Sem ele, o explain de 03/12 leu 330 784 documentos.
//   2. cashshiftcloses { clinicId: 1, day: 1 } ÚNICO
//      Um fecho do turno da manhã por clínica e por dia (fecho de caixa).
//
// Só CRIA índices (createIndex é idempotente). Não apaga nem altera nenhum
// índice ou documento — de propósito não usa syncIndexes, que apaga os
// índices que não estejam no schema.
//
// Correr (PowerShell, pasta do projeto):
//   npx tsx --env-file=.env.local scripts/criar-indices-03-12.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/criar-indices-03-12.ts --apply   (cria)
// =============================================================================

import mongoose from 'mongoose';

const WANTED: {
  collection: string;
  key: Record<string, 1 | -1>;
  options: { name: string; unique?: boolean };
}[] = [
  {
    collection: 'legacyinvoices',
    key: { clinicId: 1, number: 1, issuedAt: -1 },
    options: { name: 'clinicId_1_number_1_issuedAt_-1' },
  },
  {
    collection: 'cashshiftcloses',
    key: { clinicId: 1, day: 1 },
    options: { name: 'clinicId_1_day_1', unique: true },
  },
];

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  console.log(apply ? '\n*** A CRIAR ***\n' : '\nSIMULAÇÃO (nada é criado). Para criar: --apply\n');

  for (const w of WANTED) {
    const exists = (await db.listCollections({ name: w.collection }).toArray()).length > 0;
    const indexes = exists ? await db.collection(w.collection).indexes() : [];
    const found = indexes.find(i => JSON.stringify(i.key) === JSON.stringify(w.key));
    const label = `${w.collection} ${JSON.stringify(w.key)}${w.options.unique ? ' (único)' : ''}`;
    if (found) {
      // Auditoria 5 (03/12): não basta a chave — confirmar que é ÚNICO
      if (w.options.unique && !found.unique) {
        const dups = await db
          .collection(w.collection)
          .aggregate([
            { $group: { _id: Object.fromEntries(Object.keys(w.key).map(k => [k, `$${k}`])), n: { $sum: 1 } } },
            { $match: { n: { $gt: 1 } } },
          ])
          .toArray();
        console.log(
          `✖ existe mas NÃO é único: ${label} (índice "${found.name}"). Repetidos: ${dups.length}. ` +
            'Nada foi alterado: tratar os repetidos à mão e recriar o índice como único.',
        );
        process.exitCode = 1;
        continue;
      }
      console.log(`✓ já existe${w.options.unique ? ' e é único' : ''}: ${label} (índice "${found.name}")`);
      continue;
    }
    if (!apply) {
      console.log(`→ seria criado: ${label}${exists ? '' : ' (coleção ainda vazia/inexistente)'}`);
      continue;
    }
    const t0 = Date.now();
    await db.collection(w.collection).createIndex(w.key, w.options);
    console.log(`✔ criado: ${label} em ${Date.now() - t0} ms`);
  }
  await mongoose.disconnect();
}

main().catch(async err => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
