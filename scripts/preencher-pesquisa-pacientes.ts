// 📄 scripts/preencher-pesquisa-pacientes.ts
// =============================================================================
// Desempenho 2/7 (04/12/2026): preenche searchName / nameKeys / phoneKeys nas
// fichas que ainda não os têm (ou que estão desatualizados).
//
// Só escreve esses TRÊS campos derivados — não altera nome, telemóvel, nem
// nenhum outro campo, e não mexe em updatedAt (timestamps: false).
// Idempotente: correr de novo só acerta o que estiver diferente.
// Pode correr com a aplicação a funcionar: as fichas por preencher continuam
// a ser encontradas pelo caminho antigo da pesquisa.
//
// Correr (PowerShell, pasta do projeto):
//   npx tsx --env-file=.env.local scripts/preencher-pesquisa-pacientes.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/preencher-pesquisa-pacientes.ts --apply   (grava)
// =============================================================================

import mongoose from 'mongoose';
import { nameSearchFields, phoneSearchKeys } from '../src/lib/patient-search-keys';

const sameArr = (a: unknown, b: string[]) =>
  Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  // (04/12: com o modelo Patient importado, o Mongoose criou os índices
  // declarados ao ligar-se — um script de leitura não pode escrever)
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const col = mongoose.connection.db!.collection('patients');
  console.log(apply ? '\n*** A GRAVAR ***\n' : '\nSIMULAÇÃO (nada é gravado). Para gravar: --apply\n');

  const total = await col.estimatedDocumentCount();
  const cursor = col.find({}, { projection: { name: 1, phone: 1, searchName: 1, nameKeys: 1, phoneKeys: 1 } }).batchSize(2000);
  let seen = 0;
  let missing = 0;
  let outdated = 0;
  let keys = 0;
  let written = 0;
  let ops: mongoose.mongo.AnyBulkWriteOperation[] = [];
  const t0 = Date.now();

  const flush = async () => {
    if (!ops.length) return;
    if (apply) {
      const r = await col.bulkWrite(ops, { ordered: false });
      written += r.modifiedCount;
    }
    ops = [];
  };

  for await (const p of cursor) {
    seen++;
    const f = nameSearchFields(p.name as string);
    const ph = phoneSearchKeys(p.phone as string | null);
    keys += f.nameKeys.length + ph.length;
    const has = p.nameKeys !== undefined && p.phoneKeys !== undefined && p.searchName !== undefined;
    const ok = has && p.searchName === f.searchName && sameArr(p.nameKeys, f.nameKeys) && sameArr(p.phoneKeys, ph);
    if (ok) continue;
    if (has) outdated++;
    else missing++;
    // Só os campos derivados; o filtro confirma o nome/telemóvel lidos
    // (se a ficha mudou entretanto, o hook do modelo já tratou dela)
    ops.push({
      updateOne: {
        filter: { _id: p._id, name: p.name, phone: p.phone ?? null },
        update: { $set: { searchName: f.searchName, nameKeys: f.nameKeys, phoneKeys: ph } },
      },
    });
    if (ops.length >= 1000) await flush();
    if (seen % 20000 === 0) console.log(`  … ${seen}/${total}`);
  }
  await flush();

  console.log(`\nFichas lidas: ${seen}`);
  console.log(`Sem fragmentos: ${missing} · desatualizadas: ${outdated} · já certas: ${seen - missing - outdated}`);
  console.log(`Fragmentos no total (≈ chaves dos dois índices): ${keys} (${(keys / Math.max(1, seen)).toFixed(1)} por ficha)`);
  console.log(apply ? `✔ Gravadas: ${written} em ${Date.now() - t0} ms` : `→ Seriam gravadas: ${missing + outdated}`);
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
