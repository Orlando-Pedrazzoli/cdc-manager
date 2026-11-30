// 📄 scripts/migracao/18-precheck-final.ts
// =============================================================================
// Passo 18 — conferência ANTES da migração final (30/11/2026). SÓ LÊ.
// -----------------------------------------------------------------------------
// O n.º de processo no CDC Clínicas é o PMecano do Dentoral, e as fichas
// criadas no CDC recebem "o maior número + 1". Desde a cópia de 03/11 o
// Dentoral continuou a criar pacientes com esses mesmos números: uma ficha
// criada no CDC (testes) pode estar a ocupar o número de um paciente real
// novo, e esse paciente não entra (o número é único).
//
// Este script mostra, sem alterar nada:
//   · quantos pacientes novos há no Dentoral (cópia atual) que faltam no CDC;
//   · as fichas criadas no CDC (sem origem Dentoral) e quais colidem;
//   · o maior número de cada lado.
// Correr com o MySQL local já a apontar para a CÓPIA FINAL:
//   npx tsx --env-file=.env.local scripts/migracao/18-precheck-final.ts
// =============================================================================

import { runScript, q, log, loadLegacyMap, colomboOnly } from './lib/common';

void runScript('18-precheck-final', async () => {
  colomboOnly('18-precheck-final');
  const { Patient } = await import('@/models');

  const mysql = await q<{ PMecano: number; PNome: string | null }>(
    'SELECT PMecano, PNome FROM paciente ORDER BY PMecano',
  );
  const migrated = await loadLegacyMap(Patient);
  const missing = mysql.filter(p => !migrated.has(`dentoral:${Number(p.PMecano)}`));
  const maxMysql = mysql.reduce((m, p) => Math.max(m, Number(p.PMecano)), 0);
  log(`Dentoral (cópia atual): ${mysql.length} pacientes, maior n.º ${maxMysql}`);
  log(`Já no CDC: ${migrated.size}; novos por importar: ${missing.length}`);

  const local = await Patient.find({ $or: [{ legacyId: null }, { legacyId: { $exists: false } }] })
    .select('name processNumber status createdAt')
    .sort({ processNumber: 1 })
    .lean();
  const numbered = local.filter(p => p.processNumber != null);
  log(`Fichas criadas no CDC (não vieram do Dentoral): ${local.length}, das quais ${numbered.length} com n.º de processo`);

  const missingNumbers = new Set(missing.map(p => Number(p.PMecano)));
  const collisions = numbered.filter(p => missingNumbers.has(Number(p.processNumber)));
  if (collisions.length === 0) {
    log('Sem colisões de n.º de processo — o passo 03 pode correr.');
  } else {
    log(`COLISÕES: ${collisions.length} fichas do CDC ocupam o número de um paciente novo do Dentoral.`);
    log('Resolver ANTES do passo 03 (apagar as de teste ou dar-lhes outro número):');
    const byNumber = new Map(missing.map(p => [Number(p.PMecano), p.PNome]));
    for (const p of collisions) {
      log(`  n.º ${p.processNumber}: CDC "${p.name}" (${p.status}, criada ${new Date(p.createdAt as Date).toISOString().slice(0, 10)}) × Dentoral "${byNumber.get(Number(p.processNumber)) ?? ''}"`);
    }
  }
  const above = numbered.filter(p => Number(p.processNumber) > maxMysql);
  log(`Fichas do CDC com n.º acima do maior do Dentoral (não colidem): ${above.length}`);
  for (const p of numbered.slice(0, 40)) log(`  CDC n.º ${p.processNumber} — ${p.name} (${p.status})`);
});
