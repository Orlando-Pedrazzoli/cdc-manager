// 📄 scripts/migracao/17-sync-agenda.ts
// =============================================================================
// Passo 17 — migração final: retirar da agenda do CDC Clínicas as marcações
// importadas que JÁ NÃO EXISTEM no Dentoral (30/11/2026)
// -----------------------------------------------------------------------------
// A importação (04) só insere e atualiza: nunca apaga. Entre a cópia de
// 03/11 e a cópia final, a clínica continuou a trabalhar no Dentoral:
// marcações foram remarcadas, apagadas ou passaram a falta/cancelada (no
// Dentoral a linha SAI da tabela `agenda`). Sem este passo, essas marcações
// antigas ficavam na agenda do CDC ao lado das novas — pacientes em dois
// horários, horários ocupados que afinal estão livres.
//
// O que faz: para as marcações importadas da agenda (legacyId "agenda:…")
// com data a partir de --since, calcula com a MESMA lógica do passo 04 quais
// deviam existir hoje e lista as que sobram.
//
// Segurança:
//   · SIMULAÇÃO por omissão: só lê e conta. `--apply` apaga.
//   · Só toca em marcações importadas da agenda do Dentoral. Marcações
//     criadas no CDC (sem legacyId) e faltas/canceladas importadas não entram.
//   · Uma marcação com trabalho feito no CDC (atos, pedidos de raio-X,
//     trabalhos de laboratório, ou já em curso) NUNCA é apagada: é listada
//     para ver à mão.
//   · Se o Dentoral devolver zero marcações no período, o script para: é
//     sinal de que a base MySQL não é a certa.
//
// Correr DEPOIS de `04-appointments.ts --since <data> --update` sobre a
// cópia final:
//   npx tsx --env-file=.env.local scripts/migracao/17-sync-agenda.ts --since 2026-11-01
//   npx tsx --env-file=.env.local scripts/migracao/17-sync-agenda.ts --since 2026-11-01 --apply
// =============================================================================

import { runScript, q, lisbonDate, log, loadLegacyMap, colomboOnly } from './lib/common';
import { mergeSlots, type SlotItem } from './lib/slots';

type Row = { Medico: number; Dia: string; Hora: string; Mecano: number };

void runScript('17-sync-agenda', async args => {
  colomboOnly('17-sync-agenda');
  const { Appointment, Patient, Procedure } = await import('@/models');
  const { default: RxRequest } = await import('@/models/RxRequest');
  const { default: LabCase } = await import('@/models/LabCase');
  const since = args.since;
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    throw new Error('Indique --since AAAA-MM-DD (o 1.º dia a conferir; normalmente o mês da cópia anterior).');
  }
  const apply = args.flags['apply'] === true && !args.dryRun;
  const sinceDate = lisbonDate(since, '00:00:00');
  if (!sinceDate) throw new Error('Data --since inválida.');

  // 1. O que DEVE existir: as marcações da agenda atual, juntas como no 04
  const patientMap = await loadLegacyMap(Patient);
  const months = await q<{ ym: string }>(
    `SELECT DISTINCT DATE_FORMAT(Dia, '%Y-%m') ym FROM agenda WHERE Mecano > 0 AND Dia >= ? ORDER BY ym`,
    [since],
  );
  const expected = new Set<string>();
  let lines = 0;
  for (const m of months) {
    const rows = await q<Row>(
      `SELECT Medico, Dia, Hora, Mecano FROM agenda WHERE Mecano > 0 AND DATE_FORMAT(Dia, '%Y-%m') = ? ORDER BY Dia, Hora`,
      [m.ym],
    );
    const items: SlotItem<Row>[] = [];
    for (const r of rows) {
      lines++;
      if (!patientMap.get(`dentoral:${Number(r.Mecano)}`)) continue;
      const startAt = lisbonDate(r.Dia, r.Hora);
      if (!startAt) continue;
      items.push({
        doctor: String(Number(r.Medico)),
        day: String(r.Dia).slice(0, 10),
        startMs: startAt.getTime(),
        patient: String(Number(r.Mecano)),
        kind: 'agenda',
        ref: r,
      });
    }
    for (const mrg of mergeSlots(items)) {
      const r = mrg.first.ref;
      expected.add(`agenda:${r.Medico}:${r.Dia}:${r.Hora}:${r.Mecano}`);
    }
  }
  log(`Dentoral: ${lines} linhas de agenda desde ${since} → ${expected.size} marcações esperadas`);
  if (expected.size === 0) {
    throw new Error('O Dentoral não devolveu nenhuma marcação neste período — confirme a base MySQL. Nada foi alterado.');
  }

  // 2. O que EXISTE no CDC, importado da agenda, no mesmo período
  const existing = await Appointment.find({ legacyId: /^agenda:/, startAt: { $gte: sinceDate } })
    .select('legacyId startAt status patientId doctorId')
    .lean();
  const stale = existing.filter(a => !expected.has(String(a.legacyId)));
  log(`CDC: ${existing.length} marcações importadas da agenda desde ${since}; ${stale.length} já não existem no Dentoral`);

  // 3. Nunca apagar o que tem trabalho feito no CDC
  const ids = stale.map(a => a._id);
  const used = new Set<string>();
  if (ids.length) {
    const filter = { appointmentId: { $in: ids } };
    const refs: unknown[] = [
      ...(await Procedure.distinct('appointmentId', filter)),
      ...(await RxRequest.distinct('appointmentId', filter)),
      ...(await LabCase.distinct('appointmentId', filter)),
    ];
    for (const id of refs) used.add(String(id));
  }
  const inUse = (a: (typeof stale)[number]) =>
    used.has(String(a._id)) || a.status === 'checked-in' || a.status === 'in-progress';
  const keep = stale.filter(inUse);
  const remove = stale.filter(a => !inUse(a));

  const byMonth = new Map<string, number>();
  for (const a of remove) {
    const ym = new Date(a.startAt).toISOString().slice(0, 7);
    byMonth.set(ym, (byMonth.get(ym) ?? 0) + 1);
  }
  log('A retirar, por mês', Object.fromEntries([...byMonth].sort()));
  for (const a of remove.slice(0, 15)) log(`  ex.: ${a.legacyId} (${a.status})`);
  if (keep.length) {
    log(`NÃO retiradas por terem trabalho no CDC (ver à mão): ${keep.length}`);
    for (const a of keep.slice(0, 30)) log(`  ${a.legacyId} (${a.status}) _id=${String(a._id)}`);
  }

  if (!apply) {
    log(`SIMULAÇÃO — nada foi apagado. Com --apply seriam retiradas ${remove.length} marcações.`);
    return;
  }
  const res = await Appointment.deleteMany({ _id: { $in: remove.map(a => a._id) }, legacyId: /^agenda:/ });
  log(`Retiradas: ${res.deletedCount} marcações que já não existem no Dentoral.`);
});
