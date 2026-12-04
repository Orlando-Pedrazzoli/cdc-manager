// 📄 scripts/integracao/explain-pesquisa-pacientes.ts
// =============================================================================
// Desempenho 2/7 (04/12/2026) — pesquisa de pacientes. SÓ LEITURA.
//
// Parte A — equivalência com os dados reais (em memória): para termos tirados
//   das próprias fichas (pedaços de nomes, várias palavras, sem acentos,
//   maiúsculas, pedaços de telemóveis), compara a regra ANTIGA com a NOVA.
//   A nova tem de encontrar todas as fichas da antiga. Não imprime nomes.
// Parte B — explain("executionStats") das consultas reais da pesquisa rápida
//   (as mesmas de findPatientsForSearch) e da contagem da listagem.
//   Correr antes e depois do preenchimento + índices para comparar.
//
//   npx tsx --env-file=.env.local scripts/integracao/explain-pesquisa-pacientes.ts
//   npx tsx --env-file=.env.local scripts/integracao/explain-pesquisa-pacientes.ts "silva" "zzqxw"
// =============================================================================

import mongoose from 'mongoose';
import {
  nameSearchClauses,
  nameSearchFields,
  normalizeForSearch,
  phoneSearchClauses,
  phoneSearchKeys,
} from '../../src/lib/patient-search-keys';
import { patientSearchOr } from '../../src/lib/patient-search';

type Plan = { stage?: string; indexName?: string; inputStage?: Plan; inputStages?: Plan[] };
type Stats = { nReturned: number; totalDocsExamined: number; totalKeysExamined: number; executionTimeMillis: number };
const stages = (p: Plan | undefined, out: string[] = []): string[] => {
  if (!p) return out;
  out.push(p.indexName ? `${p.stage}(${p.indexName})` : String(p.stage));
  stages(p.inputStage, out);
  for (const s of p.inputStages ?? []) stages(s, out);
  return out;
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Gerador determinístico (sem Math.random: resultados repetíveis)
let seed = 20261204;
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};

async function main() {
  const uri = process.env.MONGODB_URI_TESTE || process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  // (04/12: com o modelo Patient importado, o Mongoose criou os índices
  // declarados ao ligar-se — um script de leitura não pode escrever)
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const col = mongoose.connection.db!.collection('patients');

  // ---------------- Parte A ----------------
  console.log('Parte A — equivalência com os dados reais (em memória)\n');
  const rows = await col.find({}, { projection: { name: 1, phone: 1 } }).toArray();
  const docs = rows.map(r => {
    const name = String(r.name ?? '');
    const phone = (r.phone as string | null) ?? null;
    return { name, phone, ...nameSearchFields(name), phoneKeys: phoneSearchKeys(phone) };
  });
  const keyCount = docs.reduce((s, d) => s + d.nameKeys.length + d.phoneKeys.length, 0);
  console.log(`Fichas: ${docs.length} · fragmentos: ${keyCount} (${(keyCount / docs.length).toFixed(1)} por ficha)`);

  const nameTerms: string[] = [];
  for (let i = 0; i < 300; i++) {
    const d = docs[rnd(docs.length)];
    const words = d.name.split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const w = words[rnd(words.length)];
    const start = rnd(Math.max(1, w.length - 2));
    const piece = w.slice(start, start + 3 + rnd(4));
    if (i % 5 === 0 && words.length > 1) nameTerms.push(`${words[words.length - 1].slice(0, 4)} ${words[0].slice(0, 3)}`);
    else if (i % 5 === 1) nameTerms.push(normalizeForSearch(piece));
    else if (i % 5 === 2) nameTerms.push(piece.toUpperCase());
    else nameTerms.push(piece);
  }
  nameTerms.push('zzqxw', 'jo', 'da silva');
  const phoneTerms: string[] = [];
  for (let i = 0; i < 100; i++) {
    const d = docs[rnd(docs.length)];
    const digits = (d.phone ?? '').replace(/\D/g, '');
    if (digits.length < 6) continue;
    const len = 6 + rnd(Math.max(1, digits.length - 5));
    const start = rnd(Math.max(1, digits.length - len + 1));
    phoneTerms.push(digits.slice(start, start + len));
  }

  // Avaliação em memória das cláusulas (só os operadores que elas usam),
  // compilada uma vez por termo
  type D = (typeof docs)[number];
  const compile = (q: Record<string, unknown>): ((d: D) => boolean) => {
    const tests = Object.entries(q).map(([k, c]): ((d: D) => boolean) => {
      if (k === '$and') {
        const subs = (c as Record<string, unknown>[]).map(compile);
        return d => subs.every(f => f(d));
      }
      const get = (d: D) => (d as unknown as Record<string, unknown>)[k];
      if (c && typeof c === 'object') {
        const o = c as Record<string, unknown>;
        if ('$exists' in o) return d => (get(d) !== undefined) === o.$exists;
        if ('$all' in o) return d => (o.$all as string[]).every(x => (get(d) as string[]).includes(x));
        if ('$regex' in o) {
          const re = new RegExp(o.$regex as string, (o.$options as string) ?? '');
          return d => {
            const v = get(d);
            return typeof v === 'string' && re.test(v);
          };
        }
      }
      return d => {
        const v = get(d);
        return Array.isArray(v) ? v.includes(c as string) : v === c;
      };
    });
    return d => tests.every(t => t(d));
  };

  let lost = 0;
  let extra = 0;
  let compared = 0;
  for (const t of nameTerms) {
    const words = t.split(/\s+/).filter(Boolean).map(w => new RegExp(esc(w), 'i'));
    const cl = nameSearchClauses(t).map(compile);
    for (const d of docs) {
      const before = words.every(re => re.test(d.name));
      const after = cl.some(f => f(d));
      if (before && !after) lost++;
      if (!before && after) extra++;
      compared++;
    }
  }
  for (const t of phoneTerms) {
    const cl = phoneSearchClauses(t).map(compile);
    for (const d of docs) {
      const before = !!d.phone && d.phone.includes(t);
      const after = cl.some(f => f(d));
      if (before && !after) lost++;
      if (!before && after) extra++;
      compared++;
    }
  }
  console.log(`Termos: ${nameTerms.length} de nome + ${phoneTerms.length} de telemóvel · comparações: ${compared}`);
  console.log(`Perdidas pela regra nova: ${lost} · a mais (sem acentos/pontuação): ${extra}`);
  console.log(lost ? '✖ A regra nova PERDE resultados — NÃO avançar\n' : '✔ Nenhum resultado perdido\n');

  // ---------------- Parte B ----------------
  console.log('Parte B — explain das consultas reais da pesquisa rápida\n');
  const filled = await col.countDocuments({ nameKeys: { $exists: true } });
  const idx = (await col.indexes()).map(i => i.name);
  console.log(
    `Fichas com fragmentos: ${filled}/${docs.length} · índices: nameKeys ${idx.includes('nameKeys_1_processNumber_-1') ? 'sim' : 'NÃO'}, phoneKeys ${idx.includes('phoneKeys_1_processNumber_-1') ? 'sim' : 'NÃO'}\n`,
  );
  const terms = process.argv.slice(2).length ? process.argv.slice(2) : ['zzqxw', 'silva', 'conceição', 'maria silva', '987654', '912345678'];
  let worstDocs = 0;
  let worstMs = 0;
  for (const term of terms) {
    const or = patientSearchOr(term);
    if (!or.length) continue;
    const filter = { status: { $ne: 'anonymized' }, provisional: { $ne: true }, $or: or };
    const ex = (await col.find(filter).sort({ processNumber: -1 }).limit(8).explain('executionStats')) as {
      queryPlanner: { winningPlan: Plan };
      executionStats: Stats;
    };
    const st = ex.executionStats;
    worstDocs = Math.max(worstDocs, st.totalDocsExamined);
    worstMs = Math.max(worstMs, st.executionTimeMillis);
    // contagem da listagem /admin/pacientes (estado "ativos")
    const t0 = Date.now();
    const count = await col.countDocuments({ status: 'active', provisional: { $ne: true }, $or: or });
    console.log(
      `"${term}": devolvidos ${st.nReturned} · documentos lidos ${st.totalDocsExamined} · chaves ${st.totalKeysExamined} · ${st.executionTimeMillis} ms` +
        ` · contagem da listagem ${Date.now() - t0} ms (${count})\n   plano: ${[...new Set(stages(ex.queryPlanner.winningPlan))].join(' ← ')}`,
    );
  }
  console.log(`\nPior caso: ${worstDocs} documentos lidos · ${worstMs} ms`);
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
