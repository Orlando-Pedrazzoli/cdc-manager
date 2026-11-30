// 📄 scripts/migracao/99-verify.ts
// =============================================================================
// Passo 99 — verificação: contagens MySQL vs MongoDB + amostras de integridade
// Não escreve nada. Corre no fim (e pode correr a meio, a qualquer altura).
// =============================================================================

import { runScript, q, log, lkRe, loadPatientMap, loadDoctorMap, loadRefs, originLegacyFilter, IS_BURACA } from './lib/common';

void runScript('99-verify', async () => {
  const M = await import('@/models');
  const one = async (sql: string) => Number((await q<any>(sql))[0]?.n ?? 0);
  const row = (label: string, mysql: number, mongo: number, note = '') => console.log(`${label.padEnd(34)} MySQL ${String(mysql).padStart(9)}   Mongo ${String(mongo).padStart(9)}   ${mongo === mysql ? '✓' : note || `Δ ${mongo - mysql}`}`);

  const patientMap = await loadPatientMap();
  const patientIds = [...new Set([...patientMap.values()].map(String))];
  const doctorMap = await loadDoctorMap();
  const employees = await M.Employee.countDocuments(IS_BURACA
    ? { $or: [{ legacyId: lkRe('dentoral') }, { 'legacyData.buraca.codigo': { $type: 'number' } }] }
    : { legacyId: lkRe('dentoral') });
  const inv = originLegacyFilter();

  console.log(`\n=== Contagens (${IS_BURACA ? 'BURACA' : 'COLOMBO'}) ===`);
  row('pacientes', await one('SELECT COUNT(*) n FROM paciente'), patientMap.size, IS_BURACA ? 'inclui os juntados ao Colombo' : '');
  if (IS_BURACA) log('pacientes da Buraca juntados a fichas do Colombo', { n: await M.Patient.countDocuments({ legacyId: { $not: /^buraca:/ }, 'legacyData.buraca.processo': { $type: 'number' } }) });
  row('médicos (medicos)', await one('SELECT COUNT(*) n FROM medicos'), [...doctorMap.keys()].filter(k => !/:0$/.test(k)).length + employees, 'médicos + funcionários');
  row('agenda com paciente', await one('SELECT COUNT(*) n FROM agenda WHERE Mecano > 0'), await M.Appointment.countDocuments({ legacyId: lkRe('agenda') }), 'ver 04 (duplicados de slot)');
  row('faltas com paciente', await one('SELECT COUNT(*) n FROM faltas WHERE Mecano > 0'), await M.Appointment.countDocuments({ legacyId: lkRe('faltas') }));
  row('tratexec (não inicial)', await one("SELECT COUNT(*) n FROM tratexec WHERE Inicial <> 'Sim'"), await M.Procedure.countDocuments({ legacyId: lkRe('tratexec') }));
  row('planos (planotrat)', await one('SELECT COUNT(DISTINCT Pac, NumGeral) n FROM planotrat'), await M.TreatmentPlan.countDocuments({ legacyId: lkRe('planotrat') }));
  row('orçamentos livres', await one('SELECT COUNT(*) n FROM orclivre'), await M.TreatmentPlan.countDocuments({ legacyId: lkRe('orclivre') }));
  const notes = await M.ClinicalRecord.aggregate([{ $unwind: '$notes' }, { $match: { 'notes.legacyId': lkRe('obsger') } }, { $count: 'n' }]);
  row('obsger', await one("SELECT COUNT(*) n FROM obsger WHERE Obs IS NOT NULL AND Obs <> ''"), notes[0]?.n ?? 0);
  row('faturação (ccorrentes)', await one('SELECT COUNT(*) n FROM ccorrentes'), await M.LegacyInvoice.countDocuments(inv));
  row('documentos', await one('SELECT COUNT(*) n FROM documents'), await M.Document.countDocuments({ legacyId: lkRe('documents') }), 'só ligados a paciente');
  row('fotos', await one('SELECT COUNT(*) n FROM paciente WHERE PFoto IS NOT NULL AND LENGTH(PFoto) > 0'), await M.Patient.countDocuments({ photoPublicId: { $type: 'string' }, _id: { $in: patientIds } }), 'só pacientes ativos nos últimos 5 anos (10 sem --all)');

  console.log('\n=== Integridade ===');
  const orphanProc = await M.Procedure.countDocuments({ legacyId: lkRe('tratexec'), patientId: null });
  // decisão 30/11/2026: nenhum ato importado pode ficar "por cobrar"
  const pendentes = await M.Procedure.countDocuments({ legacyId: lkRe('tratexec'), status: 'completed', invoiceId: null });
  const placeholderDoc = await M.Doctor.findOne({ legacyId: 'dentoral:0' }, { _id: 1 }).lean();
  const procPlaceholder = placeholderDoc ? await M.Procedure.countDocuments({ doctorId: placeholderDoc._id }) : 0;
  const apptPlaceholder = placeholderDoc ? await M.Appointment.countDocuments({ doctorId: placeholderDoc._id }) : 0;
  const plansLinked = await M.Procedure.countDocuments({ legacyId: lkRe('tratexec'), treatmentPlanId: { $ne: null } });
  const invNoPatient = await M.LegacyInvoice.countDocuments({ ...inv, patientId: null });
  const invVoided = await M.LegacyInvoice.countDocuments({ ...inv, voided: true });
  // soma por tipo de documento (não anulados): MySQL vs Mongo
  const myByType = new Map<number, number>();
  for (const r of await q<any>("SELECT TipDoc, ROUND(SUM(Valor)*100) AS c FROM ccorrentes WHERE Anulado='Não' GROUP BY TipDoc")) myByType.set(Number(r.TipDoc), Number(r.c));
  const moByType = new Map<number, { t: number; name: string }>();
  for (const r of await M.LegacyInvoice.aggregate([{ $match: { ...inv, voided: false } }, { $group: { _id: '$docTypeCode', t: { $sum: '$totalCents' }, name: { $first: '$docTypeName' } } }])) moByType.set(Number(r._id), { t: r.t, name: r.name });
  let sumOk = true;
  for (const [code, c] of [...myByType.entries()].sort((a, b) => a[0] - b[0])) {
    const m = moByType.get(code);
    const ok = m && m.t === c;
    if (!ok) sumOk = false;
    console.log(`  tipo ${String(code).padStart(3)} ${(m?.name ?? '?').padEnd(36).slice(0, 36)} MySQL ${(c / 100).toFixed(2).padStart(14)} €   Mongo ${((m?.t ?? 0) / 100).toFixed(2).padStart(14)} €  ${ok ? '✓' : '✗'}`);
  }
  const sumMy = [...myByType.values()].reduce((a, b) => a + b, 0);
  const sumMo = [...moByType.values()].reduce((a, b) => a + b.t, 0);
  const recsNoNotes = await M.ClinicalRecord.countDocuments({ patientId: { $in: patientIds }, notes: { $size: 0 }, anamnesisNotes: null });
  const patientsNoRecord = patientIds.length - (await M.ClinicalRecord.countDocuments({ patientId: { $in: patientIds } }));
  log('procedures sem paciente', { n: orphanProc });
  log('atos importados por cobrar (tem de ser 0)', { n: pendentes, ok: pendentes === 0 });
  log('procedures/consultas com médico placeholder', { procedures: procPlaceholder, consultas: apptPlaceholder });
  log('procedures ligados a plano', { n: plansLinked });
  log('faturas sem paciente / anuladas', { semPaciente: invNoPatient, anuladas: invVoided });
  log('soma de todos os documentos não anulados', { mysql: (sumMy / 100).toFixed(2) + ' €', mongo: (sumMo / 100).toFixed(2) + ' €', ok: sumOk && sumMy === sumMo });
  log('clinicalrecords vazios / pacientes sem record', { vazios: recsNoNotes, semRecord: Math.max(0, patientsNoRecord) });

  // Marcações FUTURAS importadas por médico: o médico tem horário nesta clínica?
  // (sem horário na clínica, a agenda dessa clínica pode não mostrar a coluna dele)
  const refs = await loadRefs();
  const future = await M.Appointment.aggregate([
    { $match: { legacyId: lkRe('agenda'), clinicId: refs.clinicId, startAt: { $gte: new Date() } } },
    { $group: { _id: '$doctorId', n: { $sum: 1 }, first: { $min: '$startAt' } } },
    { $sort: { n: -1 } },
  ]);
  console.log('\n=== Marcações futuras importadas, por médico ===');
  for (const f of future) {
    const d = (await M.Doctor.findById(f._id, { name: 1, active: 1, clinicSchedules: 1 }).lean()) as any;
    const hasSchedule = (d?.clinicSchedules ?? []).some((c: any) => String(c.clinicId) === String(refs.clinicId) && (c.weeklySchedule ?? []).length);
    console.log(`  ${String(f.n).padStart(5)}  ${(d?.name ?? '?').padEnd(40).slice(0, 40)} ${d?.active ? 'ativo  ' : 'INATIVO'} ${hasSchedule ? 'com horário nesta clínica' : 'SEM HORÁRIO NESTA CLÍNICA'}  (1.ª: ${new Date(f.first).toISOString().slice(0, 10)})`);
  }

  console.log('\n=== Amostra (3 pacientes com mais histórico) ===');
  const top = await M.Procedure.aggregate([{ $match: { legacyId: lkRe('tratexec') } }, { $group: { _id: '$patientId', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 3 }]);
  for (const t of top) {
    const p = await M.Patient.findById(t._id, { processNumber: 1, firstName: 1, lastName: 1, name: 1 }).lean() as any;
    const [appts, plans, invs, docs] = await Promise.all([
      M.Appointment.countDocuments({ patientId: t._id }), M.TreatmentPlan.countDocuments({ patientId: t._id }),
      M.LegacyInvoice.countDocuments({ ...inv, patientId: t._id }), M.Document.countDocuments({ patientId: t._id }),
    ]);
    console.log(`  #${p?.processNumber ?? '?'} ${p?.name ?? [p?.firstName, p?.lastName].filter(Boolean).join(' ')}: procedures ${t.n} · consultas ${appts} · planos ${plans} · faturas ${invs} · docs ${docs}`);
  }
  console.log();
});
