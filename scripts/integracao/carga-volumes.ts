// 📄 scripts/integracao/carga-volumes.ts
// =============================================================================
// Auditoria 04/12/2026, passo 7 — teste de carga com volumes ACIMA dos atuais,
// numa base de TESTE isolada (dados fictícios, nenhum dado real).
//
//   · 200 000 pacientes (o dobro dos atuais), com fragmentos de pesquisa
//   · 60 000 faturas CDC (~2 anos a ~80/dia) e 120 000 atos
//
// Mede as consultas otimizadas na auditoria com AS MESMAS funções da
// aplicação (patientSearchOr, numberedPatientsFilter, invoiceCandidatesFilter):
// plano, documentos/chaves lidos e tempos médio / P95 / P99 de 30 execuções.
//
// SEGURANÇA
//   · só escreve numa base cujo nome tem "teste" (MONGODB_DB_TESTE, por
//     omissão cdc_teste_carga) — verificado antes de qualquer escrita;
//   · simulação por omissão: mostra o plano e o espaço livre, não escreve;
//   · recusa escrever se o espaço livre conhecido for < 2 GB, ou se não for
//     possível saber o espaço livre (forçar com --sem-verificar-espaco);
//   · no fim apaga APENAS as 3 coleções que criou nessa base de teste
//     (--manter para as deixar e repetir as medições).
//   · CORRER FORA DO HORÁRIO DA CLÍNICA: é o mesmo cluster da produção.
//
//   npx tsx --env-file=.env.local scripts/integracao/carga-volumes.ts            (simulação)
//   npx tsx --env-file=.env.local scripts/integracao/carga-volumes.ts --apply    (gera, mede, apaga)
// =============================================================================

import mongoose from 'mongoose';
import Patient from '../../src/models/Patient';
import Invoice from '../../src/models/Invoice';
import Procedure from '../../src/models/Procedure';
import { nameSearchFields, numberedPatientsFilter, phoneSearchKeys } from '../../src/lib/patient-search-keys';
import { patientSearchOr } from '../../src/lib/patient-search';
import { invoiceCandidatesFilter } from '../../src/lib/invoice-doctor';

const N_PATIENTS = 200_000;
const N_INVOICES = 60_000;
const DAYS = 730;
const RUNS = 30;
const GB = 1024 ** 3;

// Gerador determinístico (resultados repetíveis)
let seed = 20261204;
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};
const FIRST = ['Maria', 'José', 'Ana', 'João', 'Manuel', 'Francisco', 'António', 'Rita', 'Inês', 'Sofia', 'Pedro', 'Tiago', 'Beatriz', 'Carla', 'Paulo', 'Rui', 'Helena', 'Luís', 'Marta', 'Diana', 'Conceição', 'Fátima', 'Gonçalo', 'Xavier', 'Leonor'];
const LAST = ['Silva', 'Santos', 'Ferreira', 'Pereira', 'Oliveira', 'Costa', 'Rodrigues', 'Martins', 'Jesus', 'Sousa', 'Fernandes', 'Gonçalves', 'Gomes', 'Lopes', 'Marques', 'Alves', 'Almeida', 'Ribeiro', 'Pinto', 'Carvalho', 'Teixeira', 'Moreira', 'Correia', 'Mendes', 'Nunes', 'Soares', 'Vieira', 'Monteiro', 'Cardoso', 'Rocha', 'Valério', 'Domingues', 'Simões', 'Antunes', 'Vasques'];
const pick = <T>(a: T[]) => a[rnd(a.length)];

type Plan = { stage?: string; indexName?: string; inputStage?: Plan; inputStages?: Plan[] };
const stages = (p: Plan | undefined, out: string[] = []): string[] => {
  if (!p) return out;
  out.push(p.indexName ? `${p.stage}(${p.indexName})` : String(p.stage));
  stages(p.inputStage, out);
  for (const s of p.inputStages ?? []) stages(s, out);
  return out;
};
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

async function measure(label: string, make: () => mongoose.mongo.FindCursor) {
  const ex = (await make().explain('executionStats')) as unknown as {
    queryPlanner: { winningPlan: Plan };
    executionStats: { nReturned: number; totalDocsExamined: number; totalKeysExamined: number };
  };
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    await make().toArray();
    times.push(performance.now() - t0);
  }
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const st = ex.executionStats;
  console.log(
    `${label}: devolvidos ${st.nReturned} · lidos ${st.totalDocsExamined} · chaves ${st.totalKeysExamined} · ` +
      `médio ${avg.toFixed(1)} ms · P95 ${pct(times, 95).toFixed(1)} ms · P99 ${pct(times, 99).toFixed(1)} ms (ida e volta incluída)\n` +
      `   plano: ${[...new Set(stages(ex.queryPlanner.winningPlan))].join(' ← ')}`,
  );
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  const dbName = process.env.MONGODB_DB_TESTE || 'cdc_teste_carga';
  if (!/teste/i.test(dbName)) throw new Error(`A base "${dbName}" não tem "teste" no nome — não corro.`);
  const apply = process.argv.includes('--apply');
  const keep = process.argv.includes('--manter');

  // autoIndex/autoCreate desligados; a ligação aponta para a base de TESTE
  await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  if (!/teste/i.test(db.databaseName)) throw new Error(`Ligado a "${db.databaseName}" — não é uma base de teste.`);
  console.log(`Base de teste: ${db.databaseName}`);

  // Espaço: a produção e o disco do cluster (só leitura)
  const prod = await mongoose.connection.getClient().db('cdc-manager').stats();
  const fs = (await db.command({ dbStats: 1, freeStorage: 1 })) as { fsTotalSize?: number; fsUsedSize?: number };
  const free = fs.fsTotalSize && fs.fsUsedSize !== undefined ? fs.fsTotalSize - fs.fsUsedSize : null;
  console.log(
    `Produção (cdc-manager): dados ${(prod.dataSize / GB).toFixed(2)} GB · índices ${(prod.indexSize / GB).toFixed(2)} GB · ` +
      `disco livre ${free === null ? 'desconhecido' : `${(free / GB).toFixed(1)} GB`}`,
  );
  console.log(`A gerar: ${N_PATIENTS} pacientes, ${N_INVOICES} faturas, ${N_INVOICES * 2} atos (estimativa ~0,3 GB com índices)\n`);
  if (!apply) {
    console.log('SIMULAÇÃO: nada foi escrito. Para gerar e medir: --apply (fora do horário da clínica).');
    await mongoose.disconnect();
    return;
  }
  if (free === null && !process.argv.includes('--sem-verificar-espaco')) {
    throw new Error('Espaço livre desconhecido — confirmar no Atlas e usar --sem-verificar-espaco.');
  }
  if (free !== null && free < 2 * GB) throw new Error('Menos de 2 GB livres no cluster — não escrevo.');

  const P = db.collection('patients');
  const I = db.collection('invoices');
  const R = db.collection('procedures');
  for (const c of [P, I, R]) await c.deleteMany({}); // só nesta base de teste
  const clinics = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  const doctors = Array.from({ length: 20 }, () => new mongoose.Types.ObjectId());
  const staff = Array.from({ length: 6 }, () => new mongoose.Types.ObjectId());

  // Pacientes
  let t0 = Date.now();
  const patientIds: mongoose.Types.ObjectId[] = [];
  for (let i = 0; i < N_PATIENTS; i += 5000) {
    const batch = [];
    for (let j = i; j < Math.min(N_PATIENTS, i + 5000); j++) {
      const name = `${pick(FIRST)} ${pick(FIRST)} ${pick(LAST)} ${pick(LAST)}`;
      const phone = `+3519${1 + rnd(6)}${String(rnd(10_000_000)).padStart(7, '0')}`;
      const _id = new mongoose.Types.ObjectId();
      patientIds.push(_id);
      batch.push({
        _id,
        processNumber: j + 1,
        name,
        phone,
        status: 'active',
        provisional: false,
        ...nameSearchFields(name),
        phoneKeys: phoneSearchKeys(phone),
      });
    }
    await P.insertMany(batch, { ordered: false });
  }
  console.log(`✔ pacientes em ${Date.now() - t0} ms`);

  // Faturas e atos (2 linhas por fatura)
  t0 = Date.now();
  const start = Date.now() - DAYS * 86_400_000;
  for (let i = 0; i < N_INVOICES; i += 2000) {
    const invs = [];
    const procs: Record<string, unknown>[] = [];
    for (let j = i; j < Math.min(N_INVOICES, i + 2000); j++) {
      const _id = new mongoose.Types.ObjectId();
      const createdAt = new Date(start + Math.floor((j / N_INVOICES) * DAYS * 86_400_000) + rnd(36_000_000));
      const clinicId = clinics[rnd(10) < 8 ? 0 : 1];
      const voided = rnd(50) === 0;
      const lines = [0, 1].map(() => {
        const pid = new mongoose.Types.ObjectId();
        const price = 2000 + rnd(30000);
        procs.push({
          _id: pid,
          clinicId,
          doctorId: pick(doctors),
          patientId: pick(patientIds),
          status: voided ? 'completed' : 'invoiced',
          invoiceId: voided ? null : _id,
          executedAt: createdAt,
          priceCents: price,
          commissionCents: Math.round(price * 0.4),
        });
        return { procedureId: pid, description: 'Ato fictício', priceCents: price, discountCents: 0 };
      });
      const total = lines.reduce((s, l) => s + l.priceCents, 0);
      invs.push({
        _id,
        clinicId,
        patientId: pick(patientIds),
        status: voided ? 'voided' : 'issued',
        lines,
        totalCents: total,
        paidCents: total,
        paidAt: createdAt,
        payments: [{ amountCents: total, method: 'card', paidAt: createdAt }],
        voidedAt: voided ? new Date(createdAt.getTime() + 3_600_000) : null,
        creditNotes: [],
        issuedByUserId: pick(staff),
        createdAt,
        updatedAt: createdAt,
      });
    }
    await R.insertMany(procs, { ordered: false });
    await I.insertMany(invs, { ordered: false });
  }
  console.log(`✔ faturas e atos em ${Date.now() - t0} ms`);

  // Índices declarados nos modelos — criados explicitamente, NESTA base de teste
  t0 = Date.now();
  for (const m of [Patient, Invoice, Procedure]) await m.createIndexes();
  console.log(`✔ índices dos modelos em ${Date.now() - t0} ms\n`);

  // ---------------------------------------------------------------- medições
  const numbered = (term: string) => numberedPatientsFilter({ status: { $ne: 'anonymized' }, $or: patientSearchOr(term) });
  console.log('— Pacientes (200 000) —');
  await measure('Pesquisa nome raro "zzqxw"', () => P.find(numbered('zzqxw')).sort({ processNumber: -1 }).limit(8));
  await measure('Pesquisa "silva"', () => P.find(numbered('silva')).sort({ processNumber: -1 }).limit(8));
  await measure('Pesquisa "maria vasques"', () => P.find(numbered('maria vasques')).sort({ processNumber: -1 }).limit(8));
  await measure('Pesquisa telemóvel 9 dígitos', () => P.find(numbered('912345678')).sort({ processNumber: -1 }).limit(8));
  await measure('Pesquisa n.º de processo "1234"', () => P.find(numbered('1234')).sort({ processNumber: -1 }).limit(8));
  await measure('Listagem 1.ª página', () => P.find(numberedPatientsFilter({ status: 'active' })).sort({ processNumber: -1 }).limit(25));

  const now = Date.now();
  const day = new Date(now - (now % 86_400_000) - 86_400_000);
  const dayEnd = new Date(day.getTime() + 86_400_000);
  const month = new Date(now - 30 * 86_400_000);
  console.log('\n— Faturação CDC (60 000 faturas) —');
  await measure('Fecho de caixa de um dia', () =>
    I.find({
      clinicId: clinics[0],
      status: { $ne: 'voided' },
      $or: [{ 'payments.paidAt': { $gte: day, $lt: dayEnd } }, { payments: null, paidAt: { $gte: day, $lt: dayEnd } }],
    }),
  );
  await measure('Faturação dos últimos 30 dias (página)', () =>
    I.find({ clinicId: clinics[0], createdAt: { $gte: month, $lt: new Date(now) } }).sort({ createdAt: -1 }).limit(200),
  );
  // Filtro por médico (passo 1): faturas do período → atos pelo _id
  const t1 = performance.now();
  const cand = await I.distinct('lines.procedureId', invoiceCandidatesFilter(clinics, { createdAt: { $gte: month, $lt: new Date(now) } }));
  const mine = await R.find({ _id: { $in: cand }, doctorId: doctors[0] }).project({ _id: 1 }).toArray();
  console.log(`Filtro por médico (30 dias): ${cand.length} atos candidatos → ${mine.length} do médico em ${(performance.now() - t1).toFixed(1)} ms`);
  await measure('Comissão: faturas de um ato', () => I.find({ 'lines.procedureId': { $in: [mine[0]?._id ?? cand[0]] } }));
  await measure('Anuladas de um dia', () => I.find({ status: 'voided', voidedAt: { $gte: day, $lt: dayEnd } }).sort({ voidedAt: -1 }));

  if (!keep) {
    for (const c of [P, I, R]) await c.drop().catch(() => undefined); // só nesta base de teste
    console.log('\n✔ coleções de teste apagadas (base de produção intacta)');
  } else {
    console.log('\n(--manter: coleções de teste mantidas em', db.databaseName + ')');
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
