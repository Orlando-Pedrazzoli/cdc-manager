// 📄 scripts/integracao/verificar-indices.ts
// =============================================================================
// Desempenho 2b (04/12/2026) — índices DECLARADOS nos modelos vs índices que
// EXISTEM na base. SÓ LEITURA: Model.diffIndexes() só lista e compara
// (listIndexes); liga com autoIndex/autoCreate desligados, por isso não cria
// nem apaga nada.
//
// Porquê: a ligação da aplicação tem o autoIndex do Mongoose ligado — cada
// índice declarado num modelo é criado em produção, sem controlo, quando uma
// função da Vercel (ou um script) se liga. Antes de o desligar é preciso
// saber se falta algum índice declarado (a aplicação pode depender dele,
// sobretudo os ÚNICOS) — esses criam-se depois por script, com simulação.
//
//   npx tsx --env-file=.env.local scripts/integracao/verificar-indices.ts
// =============================================================================

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');

  // Todos os ficheiros de modelos (não só os do index.ts)
  const dir = join(__dirname, '..', '..', 'src', 'models');
  for (const f of readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'index.ts')) {
    // Windows: import() de caminho absoluto exige URL file://
    await import(pathToFileURL(join(dir, f)).href);
  }

  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));

  let missing = 0;
  let missingUnique = 0;
  const extras: string[] = [];
  for (const name of mongoose.modelNames().sort()) {
    const model = mongoose.model(name);
    const coll = model.collection.collectionName;
    if (!existing.has(coll)) {
      console.log(`· ${name} (${coll}): coleção ainda não existe — índices criam-se quando existir`);
      continue;
    }
    const diff = await model.diffIndexes();
    const declared = model.schema.indexes();
    for (const spec of diff.toCreate) {
      const key = JSON.stringify(spec);
      const opts = declared.find(([k]) => JSON.stringify(k) === key)?.[1] ?? {};
      const unique = Boolean((opts as { unique?: boolean }).unique);
      missing++;
      if (unique) missingUnique++;
      console.log(`✖ EM FALTA ${name} (${coll}) ${key}${unique ? ' — ÚNICO' : ''}${(opts as { partialFilterExpression?: unknown }).partialFilterExpression ? ` parcial ${JSON.stringify((opts as { partialFilterExpression?: unknown }).partialFilterExpression)}` : ''}`);
    }
    for (const idx of diff.toDrop) extras.push(`${coll}.${idx}`);
  }

  console.log(`\nÍndices declarados em falta na base: ${missing}${missingUnique ? ` (${missingUnique} únicos)` : ''}`);
  console.log(
    `Índices na base que nenhum modelo declara (só informação — NÃO apagar sem análise): ${extras.length}` +
      (extras.length ? `\n   ${extras.join('\n   ')}` : ''),
  );
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
