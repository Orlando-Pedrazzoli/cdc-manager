// 📄 scripts/integracao/validacao-12-12.ts
// =============================================================================
// Validação independente das correções de 12/12/2026 (commit 21d734c) —
// cenários que o teste de integração da auditoria não cobria.
//
// SEGURANÇA (corrigido a 12/12/2026, auditoria do Orlando — a 1.ª versão
// fazia dropDatabase() a qualquer base com "teste" no nome):
//   · cria SEMPRE uma base NOVA com nome único
//     (cdc_teste_validacao_<data>_<aleatório>) — ignora qualquer nome dado;
//   · recusa se essa base já existir;
//   · recusa ligações que não sejam locais (localhost/127.0.0.1/::1), a não
//     ser com VALIDACAO_LIGACAO_ISOLADA=sim (cluster de testes dedicado);
//   · grava um marcador com o identificador desta execução e, no fim, só
//     apaga a base se o marcador lá estiver (é a base que ESTA execução
//     criou) — nunca toca noutra base.
//
//   $env:MONGODB_URI_TESTE = 'mongodb://127.0.0.1:27017/?replicaSet=rs0'
//   npm run test:integracao:validacao-12-12
//
// H1  falha ao gravar o histórico → a transação aborta: ficha e revisão
//     ficam exatamente como estavam
// H2  conteúdo do snapshot: ficha, alertas, autor/perfil/origem; sem notas
//     clínicas nem observações privadas do médico
// H3  revisões: 20 gravações em paralelo × 5 rondas → sequência 1..N sem
//     buracos nem repetidas no histórico
// R1  remarcação × atribuição do mesmo médico ao mesmo horário em
//     simultâneo → nunca as duas
// S1  "todo o horário mostrado como livre pode ser gravado": para cada
//     início devolvido por computeFreeSlots, a regra de horário da gravação
//     (workingRangesForDate + fitsWithinRanges) e isSlotAvailable aceitam.
//     Cenários: turnos encostados, várias linhas na semana-tipo, quinzenal,
//     exceção 'custom', férias, pausa de almoço (Buraca), capacidade cheia,
//     médico com marcação noutra clínica, duração estendida (remarcação).
// =============================================================================

import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import '../../src/models';
import Doctor from '../../src/models/Doctor';
import Clinic from '../../src/models/Clinic';
import { writeAnamnesisRevision, AnamnesisConflictError } from '../../src/lib/anamnesis-write';
import { assignDoctorInTransaction, AssignDoctorError } from '../../src/lib/assign-doctor';
import {
  computeFreeSlots,
  isSlotAvailable,
  workingRangesForDate,
  fitsWithinRanges,
  hhmmToMin,
  lisbonToUtc,
} from '../../src/lib/availability';
import { rescheduleDurationMin } from '../../src/lib/booking-duration';

const uri = process.env.MONGODB_URI_TESTE ?? '';
const runId = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${randomBytes(4).toString('hex')}`;
const dbName = `cdc_teste_validacao_${runId}`;

/** Ligação local? (todos os anfitriões da ligação) — puro, testado */
function isLocalMongoUri(u: string): boolean {
  const m = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/.exec(u.trim());
  if (!m || u.startsWith('mongodb+srv://')) return false;
  return m[1]
    .split(',')
    .map(h => h.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase())
    .every(h => h === 'localhost' || h === '127.0.0.1' || h === '::1');
}

if (!uri) {
  console.error('Defina MONGODB_URI_TESTE (ex.: mongodb://127.0.0.1:27017/?replicaSet=rs0).');
  process.exit(1);
}
if (!isLocalMongoUri(uri) && process.env.VALIDACAO_LIGACAO_ISOLADA !== 'sim') {
  console.error(
    'Recusado: a ligação não é local. Este teste cria e apaga uma base temporária; só corre num MongoDB local ou, num cluster de testes dedicado, com VALIDACAO_LIGACAO_ISOLADA=sim.',
  );
  process.exit(1);
}
const MARKER = '_validacao_marcador';
let createdByThisRun = false;

/** Apaga a base SÓ se for a que esta execução criou (marcador com o runId) */
async function dropOwnDatabase(db: mongoose.mongo.Db) {
  if (!createdByThisRun || db.databaseName !== dbName) return;
  const mark = await db.collection(MARKER).findOne({ _id: runId as never });
  if (!mark) {
    console.error(`Base ${db.databaseName} sem o marcador desta execução — NÃO apagada.`);
    return;
  }
  await db.dropDatabase();
}

const oid = () => new mongoose.Types.ObjectId();
let failures = 0;
const unexpected: string[] = [];
const check = (ok: boolean, label: string) => {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}`);
};

async function main() {
  // autoCreate/autoIndex desligados: ligar-se não pode criar a base antes
  // da verificação de que ela ainda não existe
  await mongoose.connect(uri, { dbName, autoCreate: false, autoIndex: false });
  const db = mongoose.connection.db!;
  const existing = await db.admin().listDatabases({ nameOnly: true });
  if (existing.databases.some(d => d.name === dbName)) {
    throw new Error(`A base ${dbName} já existe — não corro (nunca reutilizo uma base).`);
  }
  await db.collection(MARKER).insertOne({ _id: runId as never, at: new Date(), script: 'validacao-12-12' });
  createdByThisRun = true;
  console.log(`Base temporária desta execução: ${dbName}\n`);
  try {
  for (const c of ['clinicalrecords', 'anamnesisrevisions', 'appointments', 'clinics', 'doctors', 'bookinglocks', 'treatmenttypes']) {
    await db.createCollection(c).catch(() => undefined);
  }
  const records = db.collection('clinicalrecords');
  const history = db.collection('anamnesisrevisions');
  const save = (pid: mongoose.Types.ObjectId, base: number, allergies: string[], role: 'receptionist' | 'patient' | 'doctor' | 'admin' = 'receptionist', userId = String(oid())) =>
    writeAnamnesisRevision({
      patientId: String(pid),
      baseRevision: base,
      kind: 'questionnaire',
      author: { userId, role, doctorId: role === 'doctor' ? String(oid()) : null },
      build: () => ({
        set: {
          'questionnaire.data': { general: { reason: `base ${base}` } },
          'questionnaire.completedAt': new Date(),
          allergies,
          declaredAlerts: { allergies, medications: [], conditions: [], declaredAt: new Date(), declaredByRole: role },
        },
        extra: null,
      }),
    });

  // --- H1 ------------------------------------------------------------------
  {
    const pid = oid();
    await records.insertOne({ patientId: pid, anamnesisRevision: 3, allergies: ['Penicilina'], questionnaire: { data: { general: { reason: 'antes' } } } });
    const before = await records.findOne({ patientId: pid });
    // o histórico passa a recusar qualquer documento (validador da coleção)
    await db.command({ collMod: 'anamnesisrevisions', validator: { revision: { $lt: -1 } }, validationAction: 'error' });
    let err = '';
    try {
      await save(pid, 3, ['Látex']);
    } catch (e) {
      err = (e as { code?: number; codeName?: string }).codeName ?? String((e as Error).message);
    }
    await db.command({ collMod: 'anamnesisrevisions', validator: {}, validationLevel: 'off' });
    const after = await records.findOne({ patientId: pid });
    check(
      err !== '' && JSON.stringify(before) === JSON.stringify(after) && (await history.countDocuments({ patientId: pid })) === 0,
      `H1 histórico falha (${err || 'sem erro!'}) → ficha intacta, revisão ${after?.anamnesisRevision}, alergias ${JSON.stringify(after?.allergies)}`,
    );
  }

  // --- H2 ------------------------------------------------------------------
  {
    const pid = oid();
    const user = String(oid());
    await records.insertOne({
      patientId: pid,
      allergies: ['Iodo'],
      doctorPrivateNotes: 'SEGREDO-PRIVADO',
      notes: [{ _id: oid(), doctorId: oid(), text: 'NOTA-CLINICA-XYZ', createdAt: new Date() }],
      anamnesisNotes: 'resumo',
    });
    await save(pid, 0, ['Látex'], 'patient', user);
    const h = await history.findOne({ patientId: pid });
    const json = JSON.stringify(h);
    check(
      !!h &&
        h.revision === 1 &&
        h.previousRevision === 0 &&
        String(h.authorUserId) === user &&
        h.authorRole === 'patient' &&
        h.origin === 'paciente' &&
        h.kind === 'questionnaire' &&
        h.at instanceof Date &&
        h.snapshot?.questionnaire?.data?.general?.reason === 'base 0' &&
        JSON.stringify(h.snapshot?.declaredAlerts?.allergies) === '["Látex"]' &&
        h.previousSnapshot?.activeAlerts?.allergies?.[0] === 'Iodo' &&
        !json.includes('SEGREDO-PRIVADO') &&
        !json.includes('NOTA-CLINICA-XYZ'),
      `H2 snapshot: autor/perfil/origem/data ok, ficha e alertas presentes, retrato anterior guardado, sem notas privadas nem clínicas`,
    );
  }

  // --- H3 ------------------------------------------------------------------
  {
    let bad = 0;
    for (let round = 0; round < 5; round++) {
      const pid = oid();
      let rev = 0;
      for (let k = 0; k < 4; k++) {
        const r = await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            save(pid, rev, [`A${k}-${i}`]).then(
              () => 'ok',
              e => (e instanceof AnamnesisConflictError ? 'conflito' : (unexpected.push((e as Error).message), 'erro')),
            ),
          ),
        );
        rev += r.filter(x => x === 'ok').length;
      }
      const revs = (await history.find({ patientId: pid }).sort({ revision: 1 }).toArray()).map(h => h.revision as number);
      const doc = await records.findOne({ patientId: pid });
      const seq = revs.every((r, i) => r === i + 1);
      if (!(rev === 4 && revs.length === 4 && seq && doc?.anamnesisRevision === 4)) bad++;
    }
    const dups = await history.aggregate([{ $group: { _id: { p: '$patientId', r: '$revision' }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]).toArray();
    check(bad === 0 && dups.length === 0, `H3 20 em paralelo × 4 passos × 5 rondas: sequência 1..4 sem buracos; revisões repetidas no histórico: ${dups.length}`);
  }

  // --- Agenda: clínicas e médicos -------------------------------------------
  const colombo = oid();
  const buraca = oid();
  const allDays = [0, 1, 2, 3, 4, 5, 6];
  await db.collection('clinics').insertMany([
    {
      _id: colombo, name: 'Colombo teste', slug: 'colombo-teste', isActive: true, maxConcurrentAppointments: 2,
      onlineMinNoticeHours: 0, onlineMaxAdvanceDays: 365,
      openingHours: allDays.map(w => ({ weekday: w, ranges: [{ start: '09:00', end: '16:00' }, { start: '16:00', end: '23:00' }] })),
    },
    {
      _id: buraca, name: 'Buraca teste', slug: 'buraca-teste', isActive: true, maxConcurrentAppointments: 1,
      onlineMinNoticeHours: 0, onlineMaxAdvanceDays: 365,
      openingHours: [1, 2, 3, 4, 5].map(w => ({ weekday: w, ranges: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '20:00' }] })),
    },
  ]);
  const tt = oid();
  await db.collection('treatmenttypes').insertOne({ _id: tt, name: 'Consulta teste', durationMin: 30, bufferMin: 0, active: true });
  // Datas futuras fixas (2031): segunda 2031-03-03 … domingo 2031-03-09
  const day = (i: number) => `2031-03-0${3 + i}`; // i=0 segunda
  const doctors: { id: mongoose.Types.ObjectId; label: string }[] = [];
  const mkDoctor = async (label: string, clinicSchedules: unknown[], exceptions: unknown[] = []) => {
    const id = oid();
    doctors.push({ id, label });
    await db.collection('doctors').insertOne({ _id: id, name: label, active: true, clinicSchedules, exceptions });
    return id;
  };
  const row = (weekday: number, ranges: [string, string][], biweeklyAnchor: string | null = null) => ({
    weekday, ranges: ranges.map(([start, end]) => ({ start, end })), biweeklyAnchor,
  });
  const dEncostados = await mkDoctor('turnos encostados', [{ clinicId: colombo, weeklySchedule: [row(1, [['09:00', '16:00']]), row(1, [['16:00', '23:00']])] }]);
  const dLinhas = await mkDoctor('várias linhas + quinzenal', [
    { clinicId: colombo, weeklySchedule: [row(2, [['09:00', '13:00']], '2031-03-04'), row(2, [['16:00', '20:00']], '2031-03-11')] },
  ]);
  const dExcecao = await mkDoctor('exceção custom + férias', [
    { clinicId: colombo, weeklySchedule: [row(3, [['09:00', '23:00']]), row(4, [['09:00', '23:00']])] },
  ], [
    { date: day(2), clinicId: colombo, type: 'custom', ranges: [{ start: '15:00', end: '17:00' }] },
    { date: day(3), clinicId: null, type: 'unavailable', ranges: [] },
  ]);
  const dBuraca = await mkDoctor('Buraca (almoço) + Colombo', [
    { clinicId: buraca, weeklySchedule: [row(1, [['10:00', '20:00']])] },
    { clinicId: colombo, weeklySchedule: [row(5, [['09:00', '23:00']])] },
  ]);
  const dCap1 = await mkDoctor('capacidade A', [{ clinicId: buraca, weeklySchedule: [row(2, [['10:00', '20:00']])] }]);
  const dCap2 = await mkDoctor('capacidade B', [{ clinicId: buraca, weeklySchedule: [row(2, [['10:00', '20:00']])] }]);

  const appts = db.collection('appointments');
  const at = (date: string, hhmm: string, min: number) => {
    const s = lisbonToUtc(date, hhmmToMin(hhmm));
    return { startAt: s, endAt: new Date(s.getTime() + min * 60_000) };
  };
  // Ocupações: dBuraca tem marcação na Buraca na segunda 15:00 (conta no Colombo? não: outro dia) e
  // no Colombo na sexta 10:00; capacidade da Buraca (1) cheia na terça 11:00–12:00 pelo dCap1
  await appts.insertMany([
    { clinicId: colombo, doctorId: dBuraca, patientId: oid(), treatmentTypeId: tt, status: 'confirmed', ...at(day(4), '10:00', 60) },
    { clinicId: buraca, doctorId: dBuraca, patientId: oid(), treatmentTypeId: tt, status: 'confirmed', ...at(day(0), '15:00', 30) },
    { clinicId: buraca, doctorId: dCap1, patientId: oid(), treatmentTypeId: tt, status: 'confirmed', ...at(day(1), '11:00', 60) },
    { clinicId: colombo, doctorId: dEncostados, patientId: oid(), treatmentTypeId: tt, status: 'cancelled', ...at(day(0), '12:00', 30) },
  ]);

  const cases: { label: string; doctor: mongoose.Types.ObjectId; clinic: mongoose.Types.ObjectId; date: string; durationMin?: number; expect?: (starts: string[]) => boolean }[] = [
    { label: 'turnos encostados 09–16+16–23 (15:45 com 30 min oferecido)', doctor: dEncostados, clinic: colombo, date: day(0), expect: s => s.includes('15:45') && s.includes('12:00') },
    { label: 'várias linhas + quinzenal (só a manhã nesta semana)', doctor: dLinhas, clinic: colombo, date: day(1), expect: s => s.includes('09:00') && !s.some(x => x >= '16:00') },
    { label: 'exceção custom 15–17', doctor: dExcecao, clinic: colombo, date: day(2), expect: s => s[0] === '15:00' && s[s.length - 1] === '16:30' },
    { label: 'férias (unavailable global)', doctor: dExcecao, clinic: colombo, date: day(3), expect: s => s.length === 0 },
    { label: 'Buraca com almoço 13–14 + marcação às 15:00', doctor: dBuraca, clinic: buraca, date: day(0), expect: s => !s.some(x => x >= '12:35' && x < '14:00') && !s.includes('15:00') && !s.includes('14:45') },
    { label: 'médico com marcação NA OUTRA clínica (Colombo sexta 10:00)', doctor: dBuraca, clinic: colombo, date: day(4), expect: s => !s.includes('10:00') && !s.includes('10:30') && s.includes('11:00') },
    { label: 'capacidade da Buraca cheia 11–12 (outro médico)', doctor: dCap2, clinic: buraca, date: day(1), expect: s => !s.includes('11:00') && s.includes('12:00') },
    { label: 'duração estendida 75 min (remarcação)', doctor: dEncostados, clinic: colombo, date: day(0), durationMin: rescheduleDurationMin(new Date(0), new Date(75 * 60_000), { durationMin: 30 }), expect: s => s.includes('21:45') && !s.includes('22:00') },
  ];
  for (const c of cases) {
    const slots = await computeFreeSlots({
      clinicId: String(c.clinic), doctorId: String(c.doctor), treatmentTypeId: String(tt),
      dateFrom: c.date, dateTo: c.date, gridMin: 5, allowDoctorOverlap: false,
      ...(c.durationMin ? { durationMin: c.durationMin } : {}),
    });
    const doctor = await Doctor.findById(c.doctor);
    const clinic = await Clinic.findById(c.clinic);
    const ranges = workingRangesForDate(doctor!, clinic!, c.date);
    let rejected = 0;
    for (const s of slots) {
      const startMin = hhmmToMin(s.start);
      const total = Math.round((s.endAt.getTime() - s.startAt.getTime()) / 60_000);
      const fits = fitsWithinRanges(startMin, startMin + total, ranges);
      const free = await isSlotAvailable({ clinicId: String(c.clinic), doctorId: String(c.doctor), startAt: s.startAt, endAt: s.endAt, allowDoctorOverlap: false });
      if (!fits || !free.ok) rejected++;
    }
    const starts = slots.map(s => s.start);
    const shapeOk = c.expect ? c.expect(starts) : true;
    check(rejected === 0 && shapeOk, `S1 ${c.label}: ${slots.length} horários livres, recusados pela gravação ${rejected}${shapeOk ? '' : ' — FORMA INESPERADA ' + starts.slice(0, 6).join(',') + '…'}`);
  }

  // --- R1: remarcação × atribuição ------------------------------------------
  {
    let bad = 0;
    for (let round = 0; round < 15; round++) {
      const doc = oid();
      await db.collection('doctors').insertOne({ _id: doc, name: `R1-${round}`, active: true, clinicSchedules: [{ clinicId: colombo, weeklySchedule: [] }], exceptions: [] });
      const slot = at('2031-04-0' + (1 + (round % 8)), '10:00', 30);
      const noDoctor = oid();
      await appts.insertOne({ _id: noDoctor, clinicId: colombo, doctorId: null, patientId: oid(), treatmentTypeId: tt, status: 'confirmed', ...slot });
      const original = oid(); // marcação deste médico noutro dia, a remarcar para o mesmo horário
      await appts.insertOne({ _id: original, clinicId: colombo, doctorId: doc, patientId: oid(), treatmentTypeId: tt, status: 'confirmed', ...at('2031-05-05', '10:00', 30) });
      const reschedule = async () => {
        const session = await mongoose.startSession();
        try {
          let ok = false;
          await session.withTransaction(async () => {
            ok = false;
            const free = await isSlotAvailable({ clinicId: String(colombo), doctorId: String(doc), ...slot, session, excludeAppointmentId: String(original), allowDoctorOverlap: false });
            if (!free.ok) return;
            const [created] = await mongoose.model('Appointment').create([{ clinicId: colombo, doctorId: doc, patientId: oid(), treatmentTypeId: tt, status: 'pending', ...slot, confirmToken: String(oid()), channel: 'front-desk', createdByUserId: oid() }], { session });
            await appts.updateOne({ _id: original }, { $set: { status: 'cancelled', rescheduledToId: created._id } }, { session });
            ok = true;
          });
          return ok ? 'ok' : 'busy';
        } catch (e) {
          unexpected.push((e as Error).message);
          return 'erro';
        } finally {
          await session.endSession();
        }
      };
      const assign = assignDoctorInTransaction({ appointmentId: String(noDoctor), doctorId: String(doc) }).then(
        () => 'ok',
        e => (e instanceof AssignDoctorError ? e.code : (unexpected.push((e as Error).message), 'erro')),
      );
      const r = await Promise.all([assign, reschedule()]);
      const active = await appts.find({ doctorId: doc, status: { $in: ['pending', 'confirmed'] }, startAt: slot.startAt }).toArray();
      if (r.filter(x => x === 'ok').length !== 1 || active.length !== 1 || r.includes('erro')) bad++;
    }
    check(bad === 0, `R1 remarcação × atribuição do mesmo médico/horário, 15 rondas: sempre exatamente uma (falhas ${bad})`);
  }

  if (unexpected.length) {
    console.error('\nErros inesperados:');
    for (const u of [...new Set(unexpected)]) console.error('  - ' + u);
    failures++;
  }
  } finally {
    await dropOwnDatabase(db);
    await mongoose.disconnect();
  }
  if (failures) {
    console.error(`\n${failures} verificação(ões) falharam.`);
    process.exit(1);
  }
  console.log('\nOK: validação 12/12 — histórico, snapshots, revisões, remarcação × atribuição e horários livres = gravação.');
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
