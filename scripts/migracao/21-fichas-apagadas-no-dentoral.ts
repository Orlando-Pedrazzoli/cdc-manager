// 📄 scripts/migracao/21-fichas-apagadas-no-dentoral.ts
// =============================================================================
// Passo 21 — fichas que existem no CDC mas foram apagadas no Dentoral depois
// de 03/11/2026 (o 99 final de 02/12 deu 6). SÓ LÊ. Para o Victor decidir.
// Correr com o MySQL local do Colombo a correr (porta 3308):
//   npx tsx --env-file=.env.local scripts/migracao/21-fichas-apagadas-no-dentoral.ts
// =============================================================================

import { runScript, q, colomboOnly } from './lib/common';

void runScript('21-fichas-apagadas-no-dentoral', async () => {
  colomboOnly('21-fichas-apagadas-no-dentoral');
  const { Patient, Appointment, Procedure, Invoice } = await import('@/models');

  const mysql = await q<{ PMecano: number }>('SELECT PMecano FROM paciente');
  const inDentoral = new Set(mysql.map(r => String(Number(r.PMecano))));
  const cdc = await Patient.find({ legacyId: /^dentoral:\d+$/ })
    .select('legacyId name processNumber status createdAt')
    .lean();
  const gone = cdc.filter(p => !inDentoral.has(String(p.legacyId).slice('dentoral:'.length)));

  console.log(`\nFichas do Dentoral no CDC: ${cdc.length} · no MySQL: ${inDentoral.size} · apagadas no Dentoral: ${gone.length}\n`);
  for (const p of gone) {
    const [appts, future, procs, invs] = await Promise.all([
      Appointment.countDocuments({ patientId: p._id }),
      Appointment.countDocuments({ patientId: p._id, startAt: { $gte: new Date() }, status: { $in: ['pending', 'confirmed'] } }),
      Procedure.countDocuments({ patientId: p._id }),
      Invoice.countDocuments({ patientId: p._id }),
    ]);
    console.log(
      `  n.º ${p.processNumber}  ${p.name}  (${p.status}) · marcações ${appts} (futuras ${future}) · atos ${procs} · faturas CDC ${invs}`,
    );
  }
  console.log('\nNada foi gravado.');
});
