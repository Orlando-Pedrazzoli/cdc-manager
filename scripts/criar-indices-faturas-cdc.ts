// 📄 scripts/criar-indices-faturas-cdc.ts
// =============================================================================
// Desempenho 4 (04/12/2026): índices preventivos da faturação do CDC
// (invoices), criados enquanto a coleção é pequena. Os mesmos que o modelo
// declara (src/models/Invoice.ts). Só CRIA (idempotente); não apaga nem
// altera índices ou documentos. Simulação por omissão (só leitura).
//
//   npx tsx --env-file=.env.local scripts/criar-indices-faturas-cdc.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/criar-indices-faturas-cdc.ts --apply   (cria)
// =============================================================================

import mongoose from 'mongoose';

export const WANTED: { key: Record<string, 1 | -1>; name: string }[] = [
  { key: { 'payments.paidAt': 1, clinicId: 1 }, name: 'payments.paidAt_1_clinicId_1' },
  { key: { clinicId: 1, createdAt: -1 }, name: 'clinicId_1_createdAt_-1' },
  { key: { 'lines.procedureId': 1 }, name: 'lines.procedureId_1' },
  { key: { 'creditNotes.createdAt': 1 }, name: 'creditNotes.createdAt_1' },
  { key: { voidedAt: 1 }, name: 'voidedAt_1' },
];

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const col = mongoose.connection.db!.collection('invoices');
  console.log(apply ? '\n*** A CRIAR ***\n' : '\nSIMULAÇÃO (nada é criado). Para criar: --apply\n');
  console.log(`Faturas CDC: ${await col.estimatedDocumentCount()}`);

  const indexes = await col.indexes();
  for (const w of WANTED) {
    const found = indexes.find(i => JSON.stringify(i.key) === JSON.stringify(w.key));
    const label = `invoices ${JSON.stringify(w.key)}`;
    if (found) console.log(`✓ já existe: ${label} (${found.name})`);
    else if (!apply) console.log(`→ seria criado: ${label}`);
    else {
      const t0 = Date.now();
      await col.createIndex(w.key, { name: w.name });
      console.log(`✔ criado: ${label} em ${Date.now() - t0} ms`);
    }
  }
  await mongoose.disconnect();
}

// Só corre quando chamado diretamente (o teste importa WANTED)
if (/criar-indices-faturas-cdc/.test(process.argv[1] ?? '')) main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
