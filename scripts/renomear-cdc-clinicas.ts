// 📄 scripts/renomear-cdc-clinicas.ts
// =============================================================================
// CDC Clínicas — "CDC Manager" → "CDC Clínicas" nos textos gravados (one-off)
// -----------------------------------------------------------------------------
// O software passou a chamar-se CDC Clínicas (v1.0.0, 28/11/2026). O código já
// usa o nome novo e o nome da app gravado na Organização é trocado na leitura
// (normalizeAppName em src/lib/app-info.ts). Este script limpa o nome antigo
// dos TEXTOS gravados na base:
//   · Organização     — nome da app, rodapé dos emails, texto RGPD…
//   · Treinamento / Protocolos (KnowledgeArticle)
//   · Modelos de documentos (DocumentTemplate)
// Percorre todos os campos de texto destes documentos (incluindo listas e
// subdocumentos). Documentos já emitidos (PDF) e registos de auditoria NÃO
// são alterados. Não mexe no nome da base ("cdc-manager").
//
// Por omissão é SIMULAÇÃO. Correr (PowerShell, na pasta do projeto):
//   npx tsx --env-file=.env.local scripts/renomear-cdc-clinicas.ts
//   npx tsx --env-file=.env.local scripts/renomear-cdc-clinicas.ts --apply
// =============================================================================

import mongoose from 'mongoose';
import Organization from '../src/models/Organization';
import KnowledgeArticle from '../src/models/KnowledgeArticle';
import DocumentTemplate from '../src/models/DocumentTemplate';

const OLD = /CDC Manager/g;
const NEW = 'CDC Clínicas';

type Change = { path: string; before: string; after: string };

/** Devolve o valor com o nome trocado e regista cada campo alterado */
function rename(value: unknown, path: string, changes: Change[]): unknown {
  if (typeof value === 'string') {
    if (!OLD.test(value)) return value;
    OLD.lastIndex = 0;
    const after = value.replace(OLD, NEW);
    changes.push({ path, before: value, after });
    return after;
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => rename(v, `${path}.${i}`, changes));
  }
  if (
    value &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof mongoose.Types.ObjectId) &&
    !Buffer.isBuffer(value)
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = rename(v, path ? `${path}.${k}` : k, changes);
    }
    return out;
  }
  return value;
}

function excerpt(s: string): string {
  const i = s.indexOf('CDC Manager');
  const from = Math.max(0, i - 40);
  return (from > 0 ? '…' : '') + s.slice(from, i + 60).replace(/\s+/g, ' ') + '…';
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file).');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(uri);
  console.log(
    apply
      ? '⚠ MODO GRAVAÇÃO (--apply)'
      : 'SIMULAÇÃO — nada é gravado (usar --apply para gravar)',
  );

  const targets = [
    { label: 'Organização', model: Organization },
    { label: 'Treinamento/Protocolos', model: KnowledgeArticle },
    { label: 'Modelos de documentos', model: DocumentTemplate },
  ] as const;

  let total = 0;
  for (const { label, model } of targets) {
    const col = (model as unknown as mongoose.Model<unknown>).collection;
    const docs = await col.find({}).toArray();
    let changedDocs = 0;
    for (const doc of docs) {
      const changes: Change[] = [];
      const { _id, ...rest } = doc;
      rename(rest, '', changes);
      if (changes.length === 0) continue;
      changedDocs++;
      const title = String(doc.title ?? doc.name ?? _id);
      console.log(`  [${label}] ${title}`);
      const $set: Record<string, string> = {};
      for (const c of changes) {
        $set[c.path] = c.after;
        console.log(`      ${c.path}: ${excerpt(c.before)}`);
      }
      if (apply) await col.updateOne({ _id }, { $set });
    }
    console.log(`${label}: ${docs.length} documentos · a alterar: ${changedDocs}`);
    total += changedDocs;
  }

  console.log(
    `\n${apply ? '✓ atualizados' : 'a atualizar'}: ${total} documento(s)`,
  );
  await mongoose.disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
