// 📄 scripts/integracao/concorrencia-marcacao.ts
// =============================================================================
// Teste de INTEGRAÇÃO (auditoria 2, 02/12/2026): duas receções a marcar o
// mesmo médico à mesma hora, ao mesmo tempo. Só uma pode gravar.
//
// Precisa de um MongoDB a sério com transações (replica set — o Atlas serve)
// e de uma base de dados SÓ PARA TESTES: o script recusa correr se o nome da
// base não tiver "teste" e apaga-a no fim. Nunca usa a MONGODB_URI da app.
//
//   $env:MONGODB_URI_TESTE = 'mongodb+srv://…/cdc_teste_concorrencia?…'
//   npx tsx scripts/integracao/concorrencia-marcacao.ts
//
// O que faz: 20 rondas; em cada uma, 2 (e depois 5) "receções" correm em
// paralelo a mesma transação das actions (isSlotAvailable + inserir) para o
// mesmo médico e hora. Em todas as rondas tem de gravar exatamente uma.
// =============================================================================

import mongoose from 'mongoose';
import { isSlotAvailable } from '../../src/lib/availability';

const uri = process.env.MONGODB_URI_TESTE ?? '';
if (!uri) {
  console.error('Defina MONGODB_URI_TESTE (base de testes, com "teste" no nome).');
  process.exit(1);
}
if (uri === process.env.MONGODB_URI) {
  console.error('MONGODB_URI_TESTE não pode ser a base da aplicação.');
  process.exit(1);
}

async function book(params: {
  clinicId: mongoose.Types.ObjectId;
  doctorId: mongoose.Types.ObjectId;
  startAt: Date;
  endAt: Date;
}): Promise<'ok' | 'recusada'> {
  const session = await mongoose.startSession();
  try {
    let result: 'ok' | 'recusada' = 'recusada';
    await session.withTransaction(async () => {
      const free = await isSlotAvailable({
        clinicId: String(params.clinicId),
        doctorId: String(params.doctorId),
        startAt: params.startAt,
        endAt: params.endAt,
        session,
        allowDoctorOverlap: false,
      });
      if (!free.ok) throw new Error(free.reason);
      await mongoose.connection.db!.collection('appointments').insertOne(
        {
          clinicId: params.clinicId,
          doctorId: params.doctorId,
          patientId: new mongoose.Types.ObjectId(),
          treatmentTypeId: new mongoose.Types.ObjectId(),
          startAt: params.startAt,
          endAt: params.endAt,
          status: 'pending',
        },
        { session },
      );
      result = 'ok';
    });
    return result;
  } catch {
    return 'recusada';
  } finally {
    await session.endSession();
  }
}

async function main() {
  await mongoose.connect(uri);
  const dbName = mongoose.connection.db!.databaseName;
  if (!/teste/i.test(dbName)) {
    console.error(`A base "${dbName}" não tem "teste" no nome — não corro aqui.`);
    await mongoose.disconnect();
    process.exit(1);
  }
  const db = mongoose.connection.db!;
  const clinicId = new mongoose.Types.ObjectId();
  await db.collection('clinics').insertOne({
    _id: clinicId,
    maxConcurrentAppointments: 50,
    isActive: true,
  });
  await db.createCollection('appointments').catch(() => undefined);

  let failures = 0;
  for (const parallel of [2, 5]) {
    for (let round = 0; round < 20; round++) {
      const doctorId = new mongoose.Types.ObjectId();
      const startAt = new Date(Date.UTC(2030, 0, 1, 9 + (round % 8), 0));
      const endAt = new Date(startAt.getTime() + 30 * 60_000);
      const results = await Promise.all(
        Array.from({ length: parallel }, () =>
          book({ clinicId, doctorId, startAt, endAt }),
        ),
      );
      const saved = await db
        .collection('appointments')
        .countDocuments({ doctorId, startAt });
      const ok = results.filter(r => r === 'ok').length;
      const pass = saved === 1 && ok === 1;
      if (!pass) failures++;
      console.log(
        `${pass ? '✓' : '✗'} ${parallel} em paralelo, ronda ${round + 1}: gravadas ${saved}, aceites ${ok}`,
      );
    }
  }
  await db.dropDatabase();
  await mongoose.disconnect();
  if (failures) {
    console.error(`\n${failures} ronda(s) com sobreposição — a correção NÃO está a funcionar.`);
    process.exit(1);
  }
  console.log('\nOK: em todas as rondas gravou exatamente uma marcação.');
}

void main();
