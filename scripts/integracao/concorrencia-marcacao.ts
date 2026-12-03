// 📄 scripts/integracao/concorrencia-marcacao.ts
// =============================================================================
// Teste de INTEGRAÇÃO (auditoria 2, 02/12/2026; revisto na auditoria 3,
// 03/12/2026): várias receções a marcar o mesmo médico à mesma hora, ao mesmo
// tempo. Só uma pode gravar, e as outras têm de receber uma RECUSA normal
// ("médico ocupado") — nunca um erro inesperado (ex.: chave duplicada).
//
// Precisa de um MongoDB a sério com transações (replica set — o Atlas serve).
// A ligação pode ser a mesma do .env.local, tal como está: o script liga-se
// SEMPRE à base `cdc_teste_concorrencia` (ou à de MONGODB_DB_TESTE, que tem
// de ter "teste" no nome), seja qual for a base escrita na ligação — nunca
// toca na base da clínica.
//
//   $env:MONGODB_URI_TESTE = '<ligação do .env.local>'
//   npm run test:integracao
//
// Cenários (cada ronda usa um médico NOVO, por isso o documento de fecho
// desse médico ainda não existe — é a 1.ª criação em simultâneo):
//   A. 20 rondas com 2 receções em paralelo
//   B. 20 rondas com 5 receções em paralelo
//   C. 10 rondas com 5 receções, horários que se sobrepõem em parte
//      (10:00–10:30 contra 10:15–10:45 …) — também só uma pode gravar
//
// Limpeza: apaga APENAS o que o próprio teste criou (a clínica, as marcações
// dessa clínica e os documentos de fecho dos médicos/clínica do teste). Não
// apaga a base de dados nem outras coleções.
// =============================================================================

import mongoose from 'mongoose';
import { isSlotAvailable } from '../../src/lib/availability';

const uri = process.env.MONGODB_URI_TESTE ?? '';
if (!uri) {
  console.error('Defina MONGODB_URI_TESTE (base de testes, com "teste" no nome).');
  process.exit(1);
}
// Base de teste forçada (sobrepõe-se à que vier na ligação)
const testDbName = process.env.MONGODB_DB_TESTE || 'cdc_teste_concorrencia';
if (!/teste/i.test(testDbName)) {
  console.error(`MONGODB_DB_TESTE="${testDbName}" não tem "teste" no nome — não corro aqui.`);
  process.exit(1);
}

type Outcome = 'ok' | 'recusada' | 'erro';

const unexpected: string[] = [];

async function book(params: {
  clinicId: mongoose.Types.ObjectId;
  doctorId: mongoose.Types.ObjectId;
  startAt: Date;
  endAt: Date;
}): Promise<Outcome> {
  const session = await mongoose.startSession();
  try {
    let result: Outcome = 'recusada';
    await session.withTransaction(async () => {
      result = 'recusada';
      const free = await isSlotAvailable({
        clinicId: String(params.clinicId),
        doctorId: String(params.doctorId),
        startAt: params.startAt,
        endAt: params.endAt,
        session,
        allowDoctorOverlap: false,
      });
      if (!free.ok) return; // recusa normal: nada a gravar
      await mongoose.connection.db!.collection('appointments').insertOne(
        {
          clinicId: params.clinicId,
          doctorId: params.doctorId,
          patientId: new mongoose.Types.ObjectId(),
          treatmentTypeId: new mongoose.Types.ObjectId(),
          startAt: params.startAt,
          endAt: params.endAt,
          status: 'pending',
          testeConcorrencia: true,
        },
        { session },
      );
      result = 'ok';
    });
    return result;
  } catch (err) {
    const e = err as { code?: number; codeName?: string; message?: string };
    unexpected.push(`${e.codeName ?? e.code ?? ''} ${e.message ?? String(err)}`);
    return 'erro';
  } finally {
    await session.endSession();
  }
}

async function main() {
  await mongoose.connect(uri, { dbName: testDbName });
  const db = mongoose.connection.db!;
  const dbName = db.databaseName;
  console.log(`Base de teste: ${dbName}\n`);
  if (!/teste/i.test(dbName)) {
    console.error(`A base "${dbName}" não tem "teste" no nome — não corro aqui.`);
    await mongoose.disconnect();
    process.exit(1);
  }

  const clinicId = new mongoose.Types.ObjectId();
  const doctorIds: mongoose.Types.ObjectId[] = [];
  await db.collection('clinics').insertOne({
    _id: clinicId,
    name: 'Clínica de teste (concorrência)',
    maxConcurrentAppointments: 50,
    isActive: true,
    testeConcorrencia: true,
  });
  await db.createCollection('appointments').catch(() => undefined);

  let failures = 0;
  try {
    const scenarios: { label: string; parallel: number; rounds: number; offsetMin: number }[] = [
      { label: 'A', parallel: 2, rounds: 20, offsetMin: 0 },
      { label: 'B', parallel: 5, rounds: 20, offsetMin: 0 },
      { label: 'C', parallel: 5, rounds: 10, offsetMin: 15 },
    ];
    for (const sc of scenarios) {
      for (let round = 0; round < sc.rounds; round++) {
        const doctorId = new mongoose.Types.ObjectId();
        doctorIds.push(doctorId);
        const base = Date.UTC(2030, 0, 1, 9 + (round % 8), 0);
        const results = await Promise.all(
          Array.from({ length: sc.parallel }, (_, i) => {
            const startAt = new Date(base + i * sc.offsetMin * 60_000);
            const endAt = new Date(startAt.getTime() + 30 * 60_000);
            return book({ clinicId, doctorId, startAt, endAt });
          }),
        );
        const saved = await db
          .collection('appointments')
          .countDocuments({ doctorId, clinicId });
        const ok = results.filter(r => r === 'ok').length;
        const errors = results.filter(r => r === 'erro').length;
        const pass = saved === 1 && ok === 1 && errors === 0;
        if (!pass) failures++;
        console.log(
          `${pass ? '✓' : '✗'} ${sc.label}: ${sc.parallel} em paralelo, ronda ${round + 1}: gravadas ${saved}, aceites ${ok}, recusadas ${results.filter(r => r === 'recusada').length}, erros ${errors}`,
        );
      }
    }
  } finally {
    // Só o que o teste criou
    await db.collection('appointments').deleteMany({ clinicId });
    await db.collection('clinics').deleteOne({ _id: clinicId });
    await db.collection('bookinglocks').deleteMany({
      _id: {
        $in: [
          `clinic:${clinicId}`,
          ...doctorIds.map(d => `doctor:${d}`),
        ],
      } as never,
    });
    await mongoose.disconnect();
  }

  if (unexpected.length) {
    console.error('\nErros inesperados (deviam ser recusas normais):');
    for (const u of [...new Set(unexpected)]) console.error(`  - ${u}`);
  }
  if (failures) {
    console.error(`\n${failures} ronda(s) falharam — a proteção NÃO está a funcionar.`);
    process.exit(1);
  }
  console.log('\nOK: em todas as rondas gravou exatamente uma marcação, sem erros inesperados.');
}

void main();
