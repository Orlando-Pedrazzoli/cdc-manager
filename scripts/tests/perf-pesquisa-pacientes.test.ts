// 📄 scripts/tests/perf-pesquisa-pacientes.test.ts
// Correr: npx tsx scripts/tests/perf-pesquisa-pacientes.test.ts
// Auditoria de desempenho (04/12/2026), passo 2: pesquisa de pacientes por
// parte do nome / telemóvel com fragmentos indexados. Prova, em memória, que
// a regra nova encontra TUDO o que a antiga encontrava (e só acrescenta os
// casos sem acento), e que os hooks do modelo mantêm os fragmentos certos.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import mongoose from 'mongoose';
import {
  derivedSearchSet,
  nameSearchClauses,
  nameSearchFields,
  normalizeForSearch,
  phoneSearchClauses,
  phoneSearchKeys,
  selectiveGram,
} from '../../src/lib/patient-search-keys';
import { patientSearchOr } from '../../src/lib/patient-search';

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  n++;
  console.log(`  ✓ ${name}`);
};
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// ---------------------------------------------------------------------------
// Avaliador mínimo das cláusulas (igualdade em array, $all, $regex, $exists,
// $and, $or) — o suficiente para comparar a regra antiga com a nova
// ---------------------------------------------------------------------------
type Doc = Record<string, unknown>;
function matches(doc: Doc, q: Record<string, unknown>): boolean {
  return Object.entries(q).every(([k, cond]) => {
    if (k === '$and') return (cond as Doc[]).every(c => matches(doc, c));
    if (k === '$or') return (cond as Doc[]).some(c => matches(doc, c));
    const v = doc[k];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      const c = cond as Doc;
      if ('$exists' in c) return (v !== undefined) === c.$exists;
      if ('$all' in c) return Array.isArray(v) && (c.$all as unknown[]).every(x => v.includes(x));
      if ('$regex' in c) {
        if (typeof v !== 'string') return false;
        return new RegExp(c.$regex as string, (c.$options as string) ?? '').test(v);
      }
      if ('$in' in c) return (c.$in as unknown[]).includes(v);
      if ('$gte' in c) return false;
      throw new Error(`operador não suportado no teste: ${JSON.stringify(c)}`);
    }
    return Array.isArray(v) ? v.includes(cond) : v === cond;
  });
}

const NAMES = [
  'PAULA ALEXANDRA SOUSA VALÉRIO',
  'João Gonçalves da Silva',
  'Maria José Conceição',
  'Ana-Maria Lopes',
  "Joana d'Arc Ferreira",
  'Li Wu',
  'ÂNGELA MÜLLER',
  'Xavier Vasques',
  'José António Simões Antunes',
  'Inês Sá',
];
const PHONES = ['+351969752671', '+351912345678', null, '+351214716066', '+5511987654321', '+35193'];
const docs: Doc[] = NAMES.map((name, i) => {
  const phone = PHONES[i % PHONES.length];
  return { name, phone, ...nameSearchFields(name), phoneKeys: phoneSearchKeys(phone) };
});

// Regra antiga (antes de 04/12): todas as palavras contidas, sem distinguir
// maiúsculas; telemóvel: dígitos contidos
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oldName = (d: Doc, term: string) =>
  term
    .split(/\s+/)
    .filter(Boolean)
    .every(w => new RegExp(escape(w), 'i').test(d.name as string));
const oldPhone = (d: Doc, digits: string) => typeof d.phone === 'string' && (d.phone as string).includes(digits);

async function main() {
  await test('normalização: minúsculas, sem acentos, pontuação vira espaço', () => {
    assert.equal(normalizeForSearch('  JOÃO   Gonçalves '), 'joao goncalves');
    assert.equal(normalizeForSearch("Joana d'Arc"), 'joana d arc');
    assert.equal(normalizeForSearch('Ana-Maria'), 'ana maria');
    assert.equal(normalizeForSearch('ÂNGELA MÜLLER'), 'angela muller');
    assert.equal(normalizeForSearch(null), '');
  });

  await test('fragmentos do nome: trigramas de cada palavra, sem repetidos', () => {
    const f = nameSearchFields('Ana Anabela');
    assert.equal(f.searchName, 'ana anabela');
    assert.deepEqual(f.nameKeys.sort(), ['abe', 'ana', 'bel', 'ela', 'nab'].sort());
    assert.deepEqual(nameSearchFields('Li Wu').nameKeys, []); // palavras curtas
  });

  await test('fragmentos do telemóvel: janelas de 6 dígitos', () => {
    assert.deepEqual(phoneSearchKeys('+351912345678'), [
      '351912', '519123', '191234', '912345', '123456', '234567', '345678',
    ]);
    assert.deepEqual(phoneSearchKeys('+35193'), []);
    assert.deepEqual(phoneSearchKeys(null), []);
  });

  await test('fragmento escolhido para o índice: o de letras mais raras', () => {
    assert.ok(['vas', 'asq', 'squ', 'que'].includes(selectiveGram('vasques'))); // todos com uma letra rara; nunca 'ues'
    assert.equal(selectiveGram('xavier'), 'xav');
    assert.equal(selectiveGram('ana'), 'ana');
  });

  await test('cláusulas: caminho indexado + caminho antigo só para fichas sem fragmentos', () => {
    const c = nameSearchClauses('João Silva');
    assert.equal(c.length, 2);
    assert.ok('nameKeys' in c[0]);
    assert.deepEqual((c[1] as Doc).nameKeys, { $exists: false });
    // só palavras curtas: só o caminho antigo
    assert.deepEqual(nameSearchClauses('jo'), [{ name: { $regex: 'jo', $options: 'i' } }]);
    const p = phoneSearchClauses('912345678');
    assert.equal((p[0] as Doc).phoneKeys, '345678'); // os últimos 6
    assert.deepEqual((p[1] as Doc).phoneKeys, { $exists: false });
    assert.deepEqual(phoneSearchClauses('12345'), []);
  });

  // Termos a comparar: pedaços de nomes e telemóveis, maiúsculas, sem
  // acentos, várias palavras, palavras curtas, termos sem resultado
  const nameTerms = [
    'silva', 'SILVA', 'joão', 'joao', 'gonç', 'gonc', 'sousa val', 'val sousa', 'lér', 'ler',
    'ana', 'ana-maria', 'maria lopes', "d'arc", 'arc', 'jo', 'li', 'li wu', 'müller', 'muller',
    'xav', 'vasq', 'simões ant', 'simoes', 'inês', 'ines sá', 'zzqxw', 'conceição', 'ção',
  ];
  const phoneTerms = ['969752', '912345678', '351912', '345678', '987654', '4716066', '123457'];

  await test('nome: a regra nova encontra tudo o que a antiga encontrava', () => {
    for (const term of nameTerms) {
      const clauses = nameSearchClauses(term);
      for (const d of docs) {
        if (oldName(d, term)) {
          assert.ok(clauses.some(c => matches(d, c)), `perdeu "${d.name}" com "${term}"`);
        }
      }
    }
  });

  await test('nome: a mais, só por acentos/pontuação (nunca por palavras em falta)', () => {
    for (const term of nameTerms) {
      const clauses = nameSearchClauses(term);
      const words = normalizeForSearch(term).split(' ').filter(Boolean);
      for (const d of docs) {
        if (clauses.some(c => matches(d, c)) && !oldName(d, term)) {
          assert.ok(
            words.every(w => (d.searchName as string).includes(w)),
            `"${d.name}" a mais com "${term}" sem conter todas as palavras`,
          );
        }
      }
    }
    // exemplos concretos do ganho
    const joao = nameSearchClauses('joao');
    assert.ok(joao.some(c => matches(docs[1], c)), '"joao" encontra "João"');
  });

  await test('telemóvel: exatamente os mesmos resultados', () => {
    for (const t of phoneTerms) {
      const clauses = phoneSearchClauses(t);
      for (const d of docs) {
        assert.equal(clauses.some(c => matches(d, c)), oldPhone(d, t), `"${d.phone}" com "${t}"`);
      }
    }
  });

  await test('fichas ainda sem fragmentos continuam a ser encontradas (caminho antigo)', () => {
    const semFragmentos: Doc = { name: 'João Gonçalves da Silva', phone: '+351912345678' };
    assert.ok(nameSearchClauses('silva').some(c => matches(semFragmentos, c)));
    assert.ok(nameSearchClauses('gonç').some(c => matches(semFragmentos, c)));
    assert.ok(phoneSearchClauses('912345').some(c => matches(semFragmentos, c)));
  });

  await test('patientSearchOr usa as cláusulas novas; processo/NIF/utente/data inalterados', () => {
    const or = patientSearchOr('912345678');
    assert.ok(or.some(c => 'phoneKeys' in c));
    assert.ok(or.some(c => (c as Doc).nif === '912345678'));
    assert.ok(or.some(c => (c as Doc).snsNumber === '912345678'));
    assert.ok(patientSearchOr('1234').some(c => 'processNumber' in c));
    assert.ok(patientSearchOr('10/10/1980').some(c => 'birthDate' in c));
    assert.ok(patientSearchOr('Maria').some(c => 'nameKeys' in c));
    assert.deepEqual(patientSearchOr('a'), []);
  });

  await test('updates: nome e/ou telemóvel recalculam os derivados', () => {
    assert.equal(derivedSearchSet({ $set: { notes: 'x' } }), null);
    assert.deepEqual(derivedSearchSet({ $set: { phone: '+351912345678' } }), {
      phoneKeys: phoneSearchKeys('+351912345678'),
    });
    assert.deepEqual(derivedSearchSet({ name: 'Inês Sá' }), nameSearchFields('Inês Sá'));
    assert.deepEqual(derivedSearchSet({ $unset: { phone: 1 } }), { phoneKeys: [] });
    const both = derivedSearchSet({ $set: { name: 'Ana', phone: null } })!;
    assert.equal(both.searchName, 'ana');
    assert.deepEqual(both.phoneKeys, []);
  });

  // Hooks reais do modelo, sem base de dados (as mesmas funções registadas)
  await test('modelo: save e updateOne gravam os derivados', async () => {
    const mod = await import('../../src/models/Patient');
    const Patient = mod.default;
    const doc = new Patient({ name: 'José Simões', phone: '+351912345678', status: 'active' });
    mod.patientSearchSaveHook.call(doc);
    assert.equal(doc.get('searchName'), 'jose simoes');
    assert.ok((doc.get('nameKeys') as string[]).includes('moe'));
    assert.ok((doc.get('phoneKeys') as string[]).includes('912345'));

    const q = Patient.updateOne({ _id: new mongoose.Types.ObjectId() }, { $set: { name: 'Inês Sá', notes: 'n' } });
    mod.patientSearchUpdateHook.call(q as unknown as mongoose.Query<unknown, unknown>);
    const u = q.getUpdate() as Doc;
    assert.equal((u.$set as Doc).searchName, 'ines sa');
    assert.equal((u.$set as Doc).notes, 'n');
    assert.deepEqual((u.$set as Doc).nameKeys, ['ine', 'nes']);

    const q2 = Patient.updateOne({ _id: new mongoose.Types.ObjectId() }, { $set: { notes: 'só notas' } });
    mod.patientSearchUpdateHook.call(q2 as unknown as mongoose.Query<unknown, unknown>);
    assert.deepEqual(q2.getUpdate(), { $set: { notes: 'só notas' } });

    // registados no schema
    const src = read('src/models/Patient.ts');
    assert.ok(src.includes("PatientSchema.pre('save', patientSearchSaveHook);"));
    assert.ok(src.includes("PatientSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], patientSearchUpdateHook);"));
  });

  await test('índices declarados e criação por script; import do Dentoral grava os derivados', () => {
    const model = read('src/models/Patient.ts');
    assert.ok(model.includes('PatientSchema.index({ nameKeys: 1, processNumber: -1 });'));
    assert.ok(model.includes('PatientSchema.index({ phoneKeys: 1, processNumber: -1 });'));
    assert.ok(read('src/lib/migration/import-patients.ts').includes('...nameSearchFields(op.row.name),'));
    assert.ok(read('scripts/criar-indices-pesquisa-pacientes.ts').includes("{ nameKeys: 1, processNumber: -1 }"));
    assert.ok(read('scripts/preencher-pesquisa-pacientes.ts').includes('timestamps: false'));
  });

  await test('scripts de leitura/manutenção nunca criam índices ao ligar-se (autoIndex: false)', () => {
    for (const f of [
      'scripts/integracao/explain-pesquisa-pacientes.ts',
      'scripts/integracao/explain-faturacao-medico.ts',
      'scripts/preencher-pesquisa-pacientes.ts',
      'scripts/criar-indices-pesquisa-pacientes.ts',
      'scripts/integracao/explain-processo-pacientes.ts',
      'scripts/integracao/verificar-indices.ts',
      'scripts/criar-indice-estornos-comissao.ts',
      'scripts/integracao/explain-dentoral-caixa.ts',
      'scripts/criar-indices-dentoral-caixa.ts',
      'scripts/integracao/explain-faturas-cdc.ts',
      'scripts/integracao/resumo-logins-falhados.ts',
      'scripts/criar-indices-faturas-cdc.ts',
    ]) {
      const src = read(f);
      assert.ok(src.includes('mongoose.connect(uri, { autoIndex: false, autoCreate: false })'), f);
      assert.ok(!/mongoose\.connect\(uri\)/.test(src), f);
    }
  });

  console.log(`\n${n} testes passaram (perf pesquisa de pacientes)`);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
