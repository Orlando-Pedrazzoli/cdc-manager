// 📄 scripts/integracao/auditoria-tecnica-12-12.ts
// =============================================================================
// Teste de INTEGRAÇÃO da auditoria técnica de 12/12/2026 — com um MongoDB a
// sério (transações: replica set; o Atlas serve). Corre o CÓDIGO REAL das
// correções (lib/anamnesis-write, lib/assign-doctor, lib/availability).
//
// Como o concorrencia-marcacao.ts, liga-se SEMPRE a uma base de TESTE
// (`cdc_teste_auditoria_12_12`, ou MONGODB_DB_TESTE — tem de ter "teste" no
// nome), seja qual for a base escrita na ligação. Nunca toca na da clínica.
//
//   $env:MONGODB_URI_TESTE = '<ligação do .env.local>'
//   npm run test:integracao:auditoria-12-12
//
// Anamnese
//   A1  duas gravações em simultâneo sobre a mesma revisão → só uma grava,
//       a outra recebe conflito; revisão +1; uma entrada no histórico
//   A2  ficha antiga sem número de revisão → grava como revisão 0 e guarda
//       o retrato anterior no histórico
//   A3  receção e depois portal: os alertas das duas ficam ativos
//   A4  revisão antiga (outra pessoa gravou) → recusa, nada muda
//   A5  o paciente deixa de declarar uma alergia → continua ativa; o médico
//       retira-a no resumo clínico → sai, e fica no histórico
//   A6  10 gravações em paralelo, 5 rondas → nunca perde nem duplica revisões
// Atribuição de médico
//   B1  duas receções atribuem o mesmo médico à mesma hora (2 marcações
//       "Sem médico") → só uma; nenhuma sobreposição (20 rondas)
//   B2  o mesmo, com as marcações em clínicas diferentes
//   B3  marcação já atribuída por outro utilizador → recusa
//   B4  médico inativo → recusa
//   B5  médico sem a clínica na ficha → recusa
//   B6  marcação cancelada → atribui sem verificar horário (regra de antes)
//   B7  urgência por cima de outra marcação → atribui (regra de 02/12)
//   B8  atribuição e nova marcação do mesmo médico ao mesmo tempo → nunca
//       as duas (o fecho é o mesmo)
//   B9  5 atribuições em paralelo × 10 rondas → sem erros inesperados
//       (os WriteConflict são repetidos pelo withTransaction)
// Limpeza: apaga APENAS o que o próprio teste criou.
// =============================================================================

import mongoose from 'mongoose';
import { writeAnamnesisRevision, AnamnesisConflictError } from '../../src/lib/anamnesis-write';
import { mergeDeclaredIntoActive, activeAlertsOf, type AlertSet } from '../../src/lib/anamnesis-alerts';
import { assignDoctorInTransaction, AssignDoctorError } from '../../src/lib/assign-doctor';
import { isSlotAvailable } from '../../src/lib/availability';

const uri = process.env.MONGODB_URI_TESTE ?? '';
if (!uri) {
  console.error('Defina MONGODB_URI_TESTE (base de testes).');
  process.exit(1);
}
const testDbName = process.env.MONGODB_DB_TESTE || 'cdc_teste_auditoria_12_12';
if (!/teste/i.test(testDbName)) {
  console.error(`MONGODB_DB_TESTE="${testDbName}" não tem "teste" no nome — não corro aqui.`);
  process.exit(1);
}

const oid = () => new mongoose.Types.ObjectId();
let failures = 0;
const unexpected: string[] = [];
const check = (ok: boolean, label: string) => {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}`);
};
const created = {
  patients: [] as mongoose.Types.ObjectId[],
  clinics: [] as mongoose.Types.ObjectId[],
  doctors: [] as mongoose.Types.ObjectId[],
};

// --- Anamnese ----------------------------------------------------------------
function questionnaireSave(patientId: string, base: number, declared: AlertSet, role: 'receptionist' | 'patient' | 'doctor' = 'receptionist') {
  return writeAnamnesisRevision({
    patientId,
    baseRevision: base,
    kind: 'questionnaire',
    author: { userId: String(oid()), role, doctorId: role === 'doctor' ? String(oid()) : null },
    build: current => {
      const merged = mergeDeclaredIntoActive(activeAlertsOf(current as never), declared);
      return {
        set: {
          'questionnaire.data': { general: { reason: `rev ${base}` } },
          'questionnaire.completedAt': new Date(),
          'questionnaire.completedByRole': role,
          allergies: merged.allergies,
          currentMedications: merged.medications,
          systemicConditions: merged.conditions,
          declaredAlerts: { ...declared, declaredAt: new Date(), declaredByRole: role },
        },
        extra: null,
      };
    },
  });
}
const alerts = (allergies: string[]): AlertSet => ({ allergies, medications: [], conditions: [] });

async function outcome(p: Promise<unknown>): Promise<'ok' | 'conflito' | 'erro'> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    if (e instanceof AnamnesisConflictError) return 'conflito';
    unexpected.push(`${(e as { codeName?: string }).codeName ?? ''} ${(e as Error).message}`);
    return 'erro';
  }
}

async function anamnesisScenarios(db: mongoose.mongo.Db) {
  const records = db.collection('clinicalrecords');
  const history = db.collection('anamnesisrevisions');

  // A1
  {
    const pid = oid();
    created.patients.push(pid);
    await records.insertOne({ patientId: pid, anamnesisRevision: 0, allergies: [] });
    const r = await Promise.all([
      outcome(questionnaireSave(String(pid), 0, alerts(['Látex']))),
      outcome(questionnaireSave(String(pid), 0, alerts(['Iodo']), 'patient')),
    ]);
    const doc = await records.findOne({ patientId: pid });
    const h = await history.countDocuments({ patientId: pid });
    check(
      r.filter(x => x === 'ok').length === 1 && r.filter(x => x === 'conflito').length === 1 && doc?.anamnesisRevision === 1 && h === 1,
      `A1 duas gravações simultâneas: ${r.join(' / ')} · revisão ${doc?.anamnesisRevision} · histórico ${h}`,
    );
  }
  // A2
  {
    const pid = oid();
    created.patients.push(pid);
    await records.insertOne({ patientId: pid, allergies: ['Penicilina'], currentMedications: [] }); // sem revisão
    const r = await outcome(questionnaireSave(String(pid), 0, alerts([])));
    const doc = await records.findOne({ patientId: pid });
    const h = await history.findOne({ patientId: pid });
    check(
      r === 'ok' && doc?.anamnesisRevision === 1 && (doc?.allergies ?? []).includes('Penicilina') && h?.previousSnapshot != null,
      `A2 ficha antiga sem revisão: ${r} · alergias ${JSON.stringify(doc?.allergies)} · retrato anterior ${h?.previousSnapshot ? 'guardado' : 'EM FALTA'}`,
    );
  }
  // A3
  {
    const pid = oid();
    created.patients.push(pid);
    await questionnaireSave(String(pid), 0, alerts(['Látex']));
    await questionnaireSave(String(pid), 1, alerts(['Iodo']), 'patient');
    const doc = await records.findOne({ patientId: pid });
    check(
      JSON.stringify(doc?.allergies) === JSON.stringify(['Látex', 'Iodo']) && doc?.anamnesisRevision === 2,
      `A3 receção + portal: alergias ativas ${JSON.stringify(doc?.allergies)}`,
    );
  }
  // A4
  {
    const pid = oid();
    created.patients.push(pid);
    await questionnaireSave(String(pid), 0, alerts(['Látex']));
    const before = await records.findOne({ patientId: pid });
    const r = await outcome(questionnaireSave(String(pid), 0, alerts(['Outra'])));
    const after = await records.findOne({ patientId: pid });
    check(
      r === 'conflito' && JSON.stringify(before) === JSON.stringify(after),
      `A4 revisão antiga: ${r} · ficha ${JSON.stringify(before) === JSON.stringify(after) ? 'intacta' : 'ALTERADA'}`,
    );
  }
  // A5
  {
    const pid = oid();
    created.patients.push(pid);
    await questionnaireSave(String(pid), 0, alerts(['Penicilina']), 'patient');
    await questionnaireSave(String(pid), 1, alerts([]), 'patient'); // deixou de declarar
    const mid = await records.findOne({ patientId: pid });
    await writeAnamnesisRevision({
      patientId: String(pid),
      baseRevision: 2,
      kind: 'clinical-summary',
      author: { userId: String(oid()), role: 'doctor', doctorId: String(oid()) },
      build: () => ({
        set: { allergies: [], confirmedAlerts: { allergies: [], medications: [], conditions: [], confirmedAt: new Date() } },
        extra: null,
      }),
    });
    const end = await records.findOne({ patientId: pid });
    const kinds = (await history.find({ patientId: pid }).sort({ revision: 1 }).toArray()).map(h => h.kind);
    check(
      (mid?.allergies ?? []).includes('Penicilina') && (end?.allergies ?? []).length === 0 && kinds.join(',') === 'questionnaire,questionnaire,clinical-summary',
      `A5 alerta só sai pelo médico: depois da ficha ${JSON.stringify(mid?.allergies)} · depois do médico ${JSON.stringify(end?.allergies)} · histórico ${kinds.join(',')}`,
    );
  }
  // A6
  for (let round = 0; round < 5; round++) {
    const pid = oid();
    created.patients.push(pid);
    let rev = 0;
    for (let k = 0; k < 3; k++) {
      const r = await Promise.all(Array.from({ length: 10 }, (_, i) => outcome(questionnaireSave(String(pid), rev, alerts([`A${k}-${i}`])))));
      const ok = r.filter(x => x === 'ok').length;
      if (ok !== 1 || r.includes('erro')) failures++;
      rev += ok;
    }
    const doc = await records.findOne({ patientId: pid });
    const revs = (await history.find({ patientId: pid }).sort({ revision: 1 }).toArray()).map(h => h.revision);
    check(
      doc?.anamnesisRevision === 3 && revs.join(',') === '1,2,3' && (doc?.allergies ?? []).length === 3,
      `A6 ronda ${round + 1}: 3×10 em paralelo → revisão ${doc?.anamnesisRevision}, histórico [${revs.join(',')}], alergias ${(doc?.allergies ?? []).length}`,
    );
  }
}

// --- Atribuição de médico ----------------------------------------------------
async function assignOutcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    if (e instanceof AssignDoctorError) return e.code;
    unexpected.push(`${(e as { codeName?: string }).codeName ?? ''} ${(e as Error).message}`);
    return 'erro';
  }
}

async function assignScenarios(db: mongoose.mongo.Db) {
  const appts = db.collection('appointments');
  const clinicA = oid();
  const clinicB = oid();
  created.clinics.push(clinicA, clinicB);
  await db.collection('clinics').insertMany([
    { _id: clinicA, name: 'Teste A', slug: 'teste-a', maxConcurrentAppointments: 50, isActive: true, openingHours: [], testeAuditoria: true },
    { _id: clinicB, name: 'Teste B', slug: 'teste-b', maxConcurrentAppointments: 50, isActive: true, openingHours: [], testeAuditoria: true },
  ]);
  const newDoctor = async (clinics: mongoose.Types.ObjectId[], active = true) => {
    const id = oid();
    created.doctors.push(id);
    await db.collection('doctors').insertOne({
      _id: id,
      name: `Médico teste ${String(id).slice(-4)}`,
      active,
      clinicSchedules: clinics.map(c => ({ clinicId: c, weeklySchedule: [] })),
      exceptions: [],
      testeAuditoria: true,
    });
    return id;
  };
  const newAppt = async (clinicId: mongoose.Types.ObjectId, start: Date, extra: Record<string, unknown> = {}) => {
    const id = oid();
    await appts.insertOne({
      _id: id,
      clinicId,
      doctorId: null,
      patientId: oid(),
      treatmentTypeId: oid(),
      startAt: start,
      endAt: new Date(start.getTime() + 30 * 60_000),
      status: 'confirmed',
      isUrgent: false,
      testeAuditoria: true,
      ...extra,
    });
    return id;
  };
  const future = (h: number) => new Date(Date.UTC(2030, 5, 1, h, 0));
  const overlapsFor = async (doctorId: mongoose.Types.ObjectId) => {
    const list = await appts.find({ doctorId, status: { $in: ['pending', 'confirmed', 'checked-in', 'in-progress'] } }).sort({ startAt: 1 }).toArray();
    return list.some((d, i) => i > 0 && (d.startAt as Date) < (list[i - 1].endAt as Date));
  };

  // B1 / B2
  for (const [label, clinics] of [['B1 mesma clínica', [clinicA, clinicA]], ['B2 clínicas diferentes', [clinicA, clinicB]]] as const) {
    let bad = 0;
    for (let round = 0; round < 20; round++) {
      const doc = await newDoctor([clinicA, clinicB]);
      const start = future(9 + (round % 8));
      const a1 = await newAppt(clinics[0], start);
      const a2 = await newAppt(clinics[1], new Date(start.getTime() + 15 * 60_000));
      const r = await Promise.all([
        assignOutcome(assignDoctorInTransaction({ appointmentId: String(a1), doctorId: String(doc) })),
        assignOutcome(assignDoctorInTransaction({ appointmentId: String(a2), doctorId: String(doc) })),
      ]);
      const ok = r.filter(x => x === 'ok').length;
      if (ok !== 1 || !r.includes('doctor-busy') || (await overlapsFor(doc))) bad++;
    }
    check(bad === 0, `${label}: 20 rondas, 2 receções em paralelo → sempre 1 atribuída e 1 recusada, sem sobreposição (falhas ${bad})`);
  }
  // B3
  {
    const doc = await newDoctor([clinicA]);
    const other = await newDoctor([clinicA]);
    const a = await newAppt(clinicA, future(14));
    await appts.updateOne({ _id: a }, { $set: { doctorId: other } }); // outro posto
    const r = await assignOutcome(assignDoctorInTransaction({ appointmentId: String(a), doctorId: String(doc) }));
    const after = await appts.findOne({ _id: a });
    check(r === 'already-assigned' && String(after?.doctorId) === String(other), `B3 já atribuída por outro: ${r}`);
  }
  // B4 / B5
  {
    const inactive = await newDoctor([clinicA], false);
    const elsewhere = await newDoctor([clinicB]);
    const a = await newAppt(clinicA, future(15));
    const r4 = await assignOutcome(assignDoctorInTransaction({ appointmentId: String(a), doctorId: String(inactive) }));
    const r5 = await assignOutcome(assignDoctorInTransaction({ appointmentId: String(a), doctorId: String(elsewhere) }));
    const after = await appts.findOne({ _id: a });
    check(r4 === 'doctor-invalid' && r5 === 'doctor-not-at-clinic' && after?.doctorId == null, `B4 inativo: ${r4} · B5 sem vínculo: ${r5} · marcação sem alteração`);
  }
  // B6
  {
    const doc = await newDoctor([clinicA]);
    const busy = await newAppt(clinicA, future(16));
    await appts.updateOne({ _id: busy }, { $set: { doctorId: doc } });
    const cancelled = await newAppt(clinicA, future(16), { status: 'cancelled' });
    const r = await assignOutcome(assignDoctorInTransaction({ appointmentId: String(cancelled), doctorId: String(doc) }));
    check(r === 'ok', `B6 cancelada no mesmo horário de outra: ${r} (não ocupa horário)`);
  }
  // B7
  {
    const doc = await newDoctor([clinicA]);
    const busy = await newAppt(clinicA, future(17));
    await appts.updateOne({ _id: busy }, { $set: { doctorId: doc } });
    const urgent = await newAppt(clinicA, future(17), { isUrgent: true, status: 'checked-in' });
    const r = await assignOutcome(assignDoctorInTransaction({ appointmentId: String(urgent), doctorId: String(doc) }));
    check(r === 'ok', `B7 urgência por cima de outra marcação: ${r} (regra de 02/12 mantida)`);
  }
  // B8
  {
    let bad = 0;
    for (let round = 0; round < 15; round++) {
      const doc = await newDoctor([clinicA]);
      const start = future(10 + (round % 6));
      const a = await newAppt(clinicA, start);
      const book = async () => {
        const session = await mongoose.startSession();
        try {
          let ok = false;
          await session.withTransaction(async () => {
            ok = false;
            const free = await isSlotAvailable({ clinicId: String(clinicA), doctorId: String(doc), startAt: start, endAt: new Date(start.getTime() + 30 * 60_000), session, allowDoctorOverlap: false });
            if (!free.ok) return;
            await appts.insertOne({ clinicId: clinicA, doctorId: doc, patientId: oid(), treatmentTypeId: oid(), startAt: start, endAt: new Date(start.getTime() + 30 * 60_000), status: 'pending', testeAuditoria: true }, { session });
            ok = true;
          });
          return ok ? 'ok' : 'doctor-busy';
        } catch (e) {
          unexpected.push((e as Error).message);
          return 'erro';
        } finally {
          await session.endSession();
        }
      };
      const r = await Promise.all([assignOutcome(assignDoctorInTransaction({ appointmentId: String(a), doctorId: String(doc) })), book()]);
      if (r.filter(x => x === 'ok').length !== 1 || (await overlapsFor(doc))) bad++;
    }
    check(bad === 0, `B8 atribuição × nova marcação em simultâneo: 15 rondas, nunca as duas (falhas ${bad})`);
  }
  // B9
  {
    let bad = 0;
    for (let round = 0; round < 10; round++) {
      const doc = await newDoctor([clinicA]);
      const start = future(8 + round);
      const ids = await Promise.all(Array.from({ length: 5 }, () => newAppt(clinicA, start)));
      const r = await Promise.all(ids.map(id => assignOutcome(assignDoctorInTransaction({ appointmentId: String(id), doctorId: String(doc) }))));
      if (r.filter(x => x === 'ok').length !== 1 || r.includes('erro') || (await overlapsFor(doc))) bad++;
    }
    check(bad === 0, `B9 5 receções em paralelo × 10 rondas: 1 atribuída por ronda, sem erros inesperados (falhas ${bad})`);
  }
}

async function main() {
  await mongoose.connect(uri, { dbName: testDbName });
  const db = mongoose.connection.db!;
  console.log(`Base de teste: ${db.databaseName}\n`);
  if (!/teste/i.test(db.databaseName)) {
    console.error('A base não tem "teste" no nome — não corro aqui.');
    await mongoose.disconnect();
    process.exit(1);
  }
  for (const c of ['clinicalrecords', 'anamnesisrevisions', 'appointments', 'clinics', 'doctors', 'bookinglocks']) {
    await db.createCollection(c).catch(() => undefined); // transações não criam coleções em versões antigas
  }
  try {
    await anamnesisScenarios(db);
    await assignScenarios(db);
  } finally {
    await db.collection('clinicalrecords').deleteMany({ patientId: { $in: created.patients } });
    await db.collection('anamnesisrevisions').deleteMany({ patientId: { $in: created.patients } });
    await db.collection('appointments').deleteMany({ testeAuditoria: true });
    await db.collection('clinics').deleteMany({ _id: { $in: created.clinics } });
    await db.collection('doctors').deleteMany({ _id: { $in: created.doctors } });
    await db.collection('bookinglocks').deleteMany({
      _id: { $in: [...created.clinics.map(c => `clinic:${c}`), ...created.doctors.map(d => `doctor:${d}`)] } as never,
    });
    await mongoose.disconnect();
  }
  if (unexpected.length) {
    console.error('\nErros inesperados:');
    for (const u of [...new Set(unexpected)]) console.error(`  - ${u}`);
    failures++;
  }
  if (failures) {
    console.error(`\n${failures} verificação(ões) falharam.`);
    process.exit(1);
  }
  console.log('\nOK: auditoria técnica 12/12 — anamnese e atribuição de médico sem perdas nem sobreposições.');
}

void main();
