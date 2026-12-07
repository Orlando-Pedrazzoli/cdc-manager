// 📄 scripts/diagnostico/fichas-almoco.ts
// =============================================================================
// Fichas "ALMOÇO ALMOÇO" (pedidos de 04/12, 07; Victor C2 de 07/12)
// A receção bloqueava o almoço com pré-marcações de um paciente falso. Já há
// o botão próprio de almoço, por isso estas fichas só enchem a lista.
// SIMULAÇÃO por omissão: conta as fichas e as marcações delas (passadas e
// futuras). Com --apply desativa as FICHAS (a app nunca apaga pacientes); as
// marcações não são tocadas — as futuras continuam a bloquear a agenda até
// serem trocadas pelo botão de almoço.
//
//   npx tsx --env-file=.env.local scripts/diagnostico/fichas-almoco.ts
// =============================================================================

import mongoose from 'mongoose';

const NAME = /^\s*almo[cç]o(\s+almo[cç]o)?\s*$/i;

async function main() {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI em falta (.env.local)');
  await mongoose.connect(uri);
  const { Patient, Appointment } = await import('@/models');
  const fichas = await Patient.find({ name: NAME, provisional: true }, { _id: 1, name: 1, status: 1 }).lean();
  const ids = fichas.map(f => f._id);
  const now = new Date();
  const [passadas, futuras] = await Promise.all([
    Appointment.countDocuments({ patientId: { $in: ids }, startAt: { $lt: now } }),
    Appointment.countDocuments({ patientId: { $in: ids }, startAt: { $gte: now }, status: { $nin: ['cancelled', 'no-show'] } }),
  ]);
  const ativas = fichas.filter(f => f.status !== 'inactive').length;
  console.log(`Fichas "ALMOÇO": ${fichas.length} (${ativas} ativas) · marcações passadas ${passadas} · futuras ${futuras}`);
  if (!apply) {
    console.log('SIMULAÇÃO — nada foi gravado. Para desativar as fichas: --apply');
  } else {
    const res = await Patient.updateMany({ _id: { $in: ids }, status: { $ne: 'inactive' } }, { $set: { status: 'inactive' } });
    console.log(`Fichas desativadas: ${res.modifiedCount}`);
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
