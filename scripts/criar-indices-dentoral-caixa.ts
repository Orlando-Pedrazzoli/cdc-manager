// 📄 scripts/criar-indices-dentoral-caixa.ts
// =============================================================================
// Desempenho 3 (04/12/2026): índice PARCIAL dos pagamentos de dívidas do
// Dentoral recebidos no CDC (fecho de caixa e diário de caixa).
//
//   legacyinvoices { 'cdcPayments.paidAt': 1, clinicId: 1 }
//     parcial: { 'cdcPayments.paidAt': { $exists: true } }
//
// Só CRIA (idempotente). Não apaga nem altera índices ou documentos.
// Simulação por omissão (só leitura).
//
//   npx tsx --env-file=.env.local scripts/criar-indices-dentoral-caixa.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/criar-indices-dentoral-caixa.ts --apply   (cria)
// =============================================================================

import mongoose from 'mongoose';

const KEY = { 'cdcPayments.paidAt': 1, clinicId: 1 } as const;
const NAME = 'cdcPayments.paidAt_1_clinicId_1_parcial';
const PARTIAL = { 'cdcPayments.paidAt': { $exists: true } };

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const col = mongoose.connection.db!.collection('legacyinvoices');
  console.log(apply ? '\n*** A CRIAR ***\n' : '\nSIMULAÇÃO (nada é criado). Para criar: --apply\n');
  console.log(`Documentos que o índice vai conter: ${await col.countDocuments(PARTIAL)} (de ${await col.estimatedDocumentCount()})`);

  const found = (await col.indexes()).find(i => i.name === NAME);
  if (found) console.log(`✓ já existe: ${NAME}`);
  else if (!apply) console.log(`→ seria criado: ${NAME} ${JSON.stringify(KEY)} parcial ${JSON.stringify(PARTIAL)}`);
  else {
    const t0 = Date.now();
    await col.createIndex(KEY, { name: NAME, partialFilterExpression: PARTIAL });
    console.log(`✔ criado: ${NAME} em ${Date.now() - t0} ms`);
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
