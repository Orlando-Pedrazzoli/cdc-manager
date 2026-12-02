// 📄 scripts/migracao/19-renumerar-fichas-cdc.ts
// =============================================================================
// Passo 19 — migração final: resolve as COLISÕES que o passo 18 mostra.
// -----------------------------------------------------------------------------
// Uma ficha criada no CDC Clínicas (sem origem Dentoral) que ocupa o n.º de
// processo de um paciente NOVO do Dentoral impede esse paciente de entrar (o
// número é único). Este passo dá a essas fichas — e só a essas — o primeiro
// número livre acima do maior do Dentoral e do maior do CDC (sempre abaixo da
// faixa da Buraca). Nada é apagado; a ficha mantém tudo o resto e a mudança
// fica no registo de auditoria.
//
// SIMULAÇÃO por omissão: só lê e mostra o que faria. `--apply` grava.
// Correr depois do 18 e ANTES do 03:
//   npx tsx --env-file=.env.local scripts/migracao/19-renumerar-fichas-cdc.ts
//   npx tsx --env-file=.env.local scripts/migracao/19-renumerar-fichas-cdc.ts --apply
// =============================================================================

import { runScript, q, log, loadLegacyMap, colomboOnly, SYSTEM_USER_EMAIL } from './lib/common';
import { PROCESS_NUMBER_RESERVED_FROM } from '@/lib/domain';

void runScript('19-renumerar-fichas-cdc', async args => {
  colomboOnly('19-renumerar-fichas-cdc');
  const { Patient } = await import('@/models');
  const { default: AuditLog } = await import('@/models/AuditLog');
  const { default: User } = await import('@/models/User');
  const apply = args.flags['apply'] === true && !args.dryRun;

  // As mesmas contas do passo 18
  const mysql = await q<{ PMecano: number; PNome: string | null }>(
    'SELECT PMecano, PNome FROM paciente ORDER BY PMecano',
  );
  const migrated = await loadLegacyMap(Patient);
  const missing = mysql.filter(p => !migrated.has(`dentoral:${Number(p.PMecano)}`));
  const maxMysql = mysql.reduce((m, p) => Math.max(m, Number(p.PMecano)), 0);
  const dentoralName = new Map(missing.map(p => [Number(p.PMecano), p.PNome]));

  const local = await Patient.find({
    $or: [{ legacyId: null }, { legacyId: { $exists: false } }],
    processNumber: { $ne: null },
  })
    .select('name processNumber status')
    .sort({ processNumber: 1 })
    .lean();
  const collisions = local.filter(p => dentoralName.has(Number(p.processNumber)));
  if (collisions.length === 0) {
    log('Sem colisões de n.º de processo — nada a renumerar. O passo 03 pode correr.');
    return;
  }

  // 1.º número livre: acima do maior do Dentoral E do maior do CDC (fora da
  // faixa reservada à Buraca)
  const top = await Patient.findOne({
    processNumber: { $ne: null, $lt: PROCESS_NUMBER_RESERVED_FROM },
  })
    .sort({ processNumber: -1 })
    .select('processNumber')
    .lean();
  let next = Math.max(maxMysql, Number(top?.processNumber ?? 0)) + 1;
  log(`Maior n.º no Dentoral: ${maxMysql}; maior no CDC (abaixo de ${PROCESS_NUMBER_RESERVED_FROM}): ${top?.processNumber ?? '—'}; 1.º livre: ${next}`);

  const system = apply
    ? await User.findOne({ email: SYSTEM_USER_EMAIL }).select('_id').lean()
    : null;

  let changed = 0;
  for (const p of collisions) {
    const from = Number(p.processNumber);
    const to = next++;
    if (to >= PROCESS_NUMBER_RESERVED_FROM) {
      throw new Error(`Sem números livres abaixo de ${PROCESS_NUMBER_RESERVED_FROM}.`);
    }
    log(`  n.º ${from} → ${to}: "${p.name}" (${p.status}) — liberta o ${from} para "${(dentoralName.get(from) ?? '').trim()}" (Dentoral)`);
    if (!apply) continue;

    // só muda se a ficha ainda for a mesma: criada no CDC e com o número antigo
    const res = await Patient.updateOne(
      {
        _id: p._id,
        processNumber: from,
        $or: [{ legacyId: null }, { legacyId: { $exists: false } }],
      },
      { $set: { processNumber: to } },
    );
    if (res.modifiedCount !== 1) {
      throw new Error(`A ficha "${p.name}" (n.º ${from}) mudou entretanto — nada foi alterado nela. Voltar a correr o passo 18.`);
    }
    changed++;
    await AuditLog.create({
      userId: system?._id ?? null,
      action: 'update',
      entityType: 'Patient',
      entityId: p._id,
      patientId: p._id,
      summary: `N.º de processo ${from} → ${to} (migração final: o ${from} pertence a um paciente do Dentoral)`,
      changedFields: ['processNumber'],
    }).catch(e => log(`  aviso: registo de auditoria não gravado (${e instanceof Error ? e.message : e})`));
  }

  if (!apply) {
    log(`SIMULAÇÃO — nada foi gravado. Com --apply seriam renumeradas ${collisions.length} fichas.`);
  } else {
    log(`Renumeradas ${changed} fichas. Correr o passo 18 outra vez: tem de dizer "Sem colisões".`);
  }
});
