// 📄 scripts/criar-indices-pesquisa-pacientes.ts
// =============================================================================
// Desempenho 2/7 (04/12/2026): índices da pesquisa de pacientes por parte do
// nome / telemóvel. Correr DEPOIS de scripts/preencher-pesquisa-pacientes.ts.
//
//   patients { nameKeys: 1, processNumber: -1 }
//   patients { phoneKeys: 1, processNumber: -1 }
//
// Só CRIA (createIndex é idempotente). Não apaga nem altera nenhum índice ou
// documento — de propósito não usa syncIndexes. Mostra antes o espaço ocupado
// pela coleção e pelos índices atuais, para confirmar margem no plano do Atlas.
// A criação é feita em segundo plano pelo MongoDB, sem bloquear a aplicação.
//
// Correr (PowerShell, pasta do projeto):
//   npx tsx --env-file=.env.local scripts/criar-indices-pesquisa-pacientes.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/criar-indices-pesquisa-pacientes.ts --apply   (cria)
// =============================================================================

import mongoose from 'mongoose';

const WANTED: { key: Record<string, 1 | -1>; name: string }[] = [
  { key: { nameKeys: 1, processNumber: -1 }, name: 'nameKeys_1_processNumber_-1' },
  { key: { phoneKeys: 1, processNumber: -1 }, name: 'phoneKeys_1_processNumber_-1' },
];
const MB = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  // (04/12: com o modelo Patient importado, o Mongoose criou os índices
  // declarados ao ligar-se — um script de leitura não pode escrever)
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  const col = db.collection('patients');
  console.log(apply ? '\n*** A CRIAR ***\n' : '\nSIMULAÇÃO (nada é criado). Para criar: --apply\n');

  const dbs = await db.stats();
  console.log(`Base: dados ${MB(dbs.dataSize)} · armazenamento ${MB(dbs.storageSize)} · índices ${MB(dbs.indexSize)}`);
  const [cs] = await col.aggregate<{ storageStats: { size: number; totalIndexSize: number; count: number } }>([
    { $collStats: { storageStats: {} } },
  ]).toArray();
  console.log(`patients: ${cs.storageStats.count} fichas · dados ${MB(cs.storageStats.size)} · índices ${MB(cs.storageStats.totalIndexSize)}`);

  const total = await col.estimatedDocumentCount();
  const filled = await col.countDocuments({ nameKeys: { $exists: true } });
  console.log(`Fichas com fragmentos: ${filled}/${total}`);
  if (filled < total) {
    console.log('⚠ Ainda há fichas por preencher — correr primeiro scripts/preencher-pesquisa-pacientes.ts --apply');
    if (apply) {
      process.exitCode = 1;
      await mongoose.disconnect();
      return;
    }
  }

  const indexes = await col.indexes();
  for (const w of WANTED) {
    const found = indexes.find(i => JSON.stringify(i.key) === JSON.stringify(w.key));
    const label = `patients ${JSON.stringify(w.key)}`;
    if (found) {
      console.log(`✓ já existe: ${label} (índice "${found.name}")`);
      continue;
    }
    if (!apply) {
      console.log(`→ seria criado: ${label}`);
      continue;
    }
    const t0 = Date.now();
    await col.createIndex(w.key, { name: w.name });
    console.log(`✔ criado: ${label} em ${Date.now() - t0} ms`);
  }
  if (apply) {
    const [after] = await col.aggregate<{ storageStats: { indexSizes: Record<string, number> } }>([
      { $collStats: { storageStats: {} } },
    ]).toArray();
    for (const w of WANTED) {
      const size = after.storageStats.indexSizes[w.name];
      if (size !== undefined) console.log(`   tamanho ${w.name}: ${MB(size)}`);
    }
  }
  await mongoose.disconnect();
}

main().catch(async err => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
