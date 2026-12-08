// 📄 scripts/reconciliacao/02-corrigir-0112.ts
// =============================================================================
// Correção dos atos de 01/12/2026 no CDC para ficarem iguais ao Dentoral
// (pedidos do Victor de 04/12: pontos 02, 03 e 04.1)
//
// Reconciliação de 07/12 (01-12-dentoral-vs-cdc.ts): o CDC tem os 117 atos do
// tratexec, iguais ao Dentoral, mas com o valor do REGISTO do ato e comissão
// 0 %. Os relatórios do Dentoral (e o Victor) usam o valor FATURADO de cada
// ato e deixam de fora os 3 atos sem fatura → 114 atos, 6 427,49 €, 2 571,00 €.
//
// Este script, para cada ato de 01/12 vindo do Dentoral:
//   · com fatura → valor faturado (com o desconto do documento), comissão
//     40 % fixa (regra antiga: conta no mês da execução, paga ou não) e o
//     n.º do documento do Dentoral em legacyData.documentoDentoral;
//   · sem fatura → conforme --sem-fatura anular | cobrar | manter (decisão do
//     Victor; ver regras-dentoral.plannedFix).
// Os valores anteriores ficam em legacyData.reconciliacao0112.antes e cada
// alteração tem uma linha na auditoria. Idempotente: um ato já corrigido não
// volta a ser alterado. Nunca toca em faturas (nem do CDC, nem do Dentoral).
//
// SIMULAÇÃO por omissão (só lê e mostra antes/depois). Gravar exige:
//   --apply --sem-fatura <anular|cobrar|manter> --backup-feito
//
// Correr (PowerShell, MySQL do Colombo a correr na porta 3308):
//   npx tsx --env-file=.env.local scripts/reconciliacao/02-corrigir-0112.ts --out C:\cdc\correcao-0112.csv
// =============================================================================

import { writeFileSync } from 'node:fs';
import { runScript, q, cents, str, lisbonDate, log, loadRefs, type Args } from '../migracao/lib/common';
import { safeCols } from '../migracao/lib/dyn';
import { matchActsToDocLines, plannedFix, type DentoralDocLine, type SemFatura } from './regras-dentoral';

const DAY = '2026-12-01';
const DOC_KIND: Record<number, string> = { 120: 'FR', 121: 'FT', 122: 'TV', 126: 'FR', 127: 'FT', 128: 'TV' };

const eur = (c: number) => (c / 100).toFixed(2);

void runScript('corrigir-0112', async (args: Args) => {
  const apply = args.flags['apply'] === true && !args.dryRun;
  const semFaturaFlag = args.flags['sem-fatura'];
  const semFatura: SemFatura | null =
    semFaturaFlag === 'anular' || semFaturaFlag === 'cobrar' || semFaturaFlag === 'manter' ? semFaturaFlag : null;
  if (apply && !semFatura) throw new Error('--apply exige --sem-fatura anular|cobrar|manter (decisão do Victor)');
  if (apply && args.flags['backup-feito'] !== true) throw new Error('--apply exige --backup-feito (mongodump da coleção procedures antes de gravar)');
  const out = typeof args.flags['out'] === 'string' ? args.flags['out'] : null;

  const { Procedure, Doctor, AuditLog } = await import('@/models');
  const refs = await loadRefs();

  // --- Dentoral: atos do dia e linhas das faturas do dia -----------------------
  const trat = await q<any>(
    `SELECT ${await safeCols('tratexec', 'AuxAuto, Pac, Trat, Clinico, ValuePac, ValueEnt')}
     FROM tratexec WHERE Inicial = 'Não' AND Dia >= ? AND Dia < DATE_ADD(?, INTERVAL 1 DAY)`,
    [DAY, DAY],
  );
  const heads = await q<any>(
    `SELECT ${await safeCols('ccorrentes', 'TipDoc, Terc, DocPri, Anulado')}
     FROM ccorrentes WHERE Dia >= ? AND Dia < DATE_ADD(?, INTERVAL 1 DAY)`,
    [DAY, DAY],
  );
  // Só documentos que FATURAM atos (FR/FT/TV), não anulados — recibos e NC ficam de fora
  const billing = heads.filter(h => DOC_KIND[Number(h.TipDoc)] && String(h.Anulado ?? '').toLowerCase() !== 'sim');
  const rawLines = billing.length
    ? await q<any>(
        `SELECT ${await safeCols('doclin', 'TipDoc, Terc, NDoc, CodTT, Clinico, ValPac, Desconto, Anul')}
         FROM doclin WHERE (TipDoc, Terc, NDoc) IN (?)`,
        [billing.map(h => [Number(h.TipDoc), Number(h.Terc), Number(h.DocPri)])],
      )
    : [];
  const lines: DentoralDocLine[] = rawLines
    .filter(l => String(l.Anul ?? '').toLowerCase() !== 'sim')
    .map(l => ({
      terc: Number(l.Terc),
      code: str(l.CodTT) ?? '',
      clinico: Number(l.Clinico),
      doc: `${DOC_KIND[Number(l.TipDoc)]} ${Number(l.NDoc)}`,
      netCents: cents(l.ValPac),
      discountPct: Number(l.Desconto) || 0,
    }));
  const match = matchActsToDocLines(
    trat.map(t => ({ aux: Number(t.AuxAuto), pac: Number(t.Pac), code: str(t.Trat) ?? '', clinico: Number(t.Clinico) })),
    lines,
  );
  log(`Dentoral ${DAY}: ${trat.length} atos, ${billing.length} documentos de faturação, ${lines.length} linhas`);

  // --- CDC ------------------------------------------------------------------
  const procs = await Procedure.find({ legacyId: { $in: trat.map(t => `tratexec:${Number(t.AuxAuto)}`) } }).lean();
  const byLegacy = new Map(procs.map(p => [String(p.legacyId), p]));
  const doctors = await Doctor.find({ _id: { $in: [...new Set(procs.map(p => String(p.doctorId)))] } }, { name: 1 }).lean();
  const docName = new Map(doctors.map(d => [String(d._id), String(d.name)]));

  type Tot = { atos: number; prod: number; com: number };
  const before = new Map<string, Tot>();
  const after = new Map<string, Tot>();
  const add = (m: Map<string, Tot>, k: string, prod: number, com: number) => {
    const t = m.get(k) ?? m.set(k, { atos: 0, prod: 0, com: 0 }).get(k)!;
    t.atos++;
    t.prod += prod;
    t.com += com;
  };
  const csvRows = ['processo;ato;medico;documento;valor_antes;valor_depois;comissao_antes;comissao_depois;estado_antes;estado_depois;acao'];
  const ops: { proc: any; fix: ReturnType<typeof plannedFix> }[] = [];
  let missing = 0, alreadyDone = 0;
  const semFat = semFatura ?? 'anular'; // a simulação mostra o resultado com "anular" (o do Dentoral)

  for (const t of trat) {
    const p = byLegacy.get(`tratexec:${Number(t.AuxAuto)}`);
    if (!p) { missing++; continue; }
    const name = docName.get(String(p.doctorId)) ?? '—';
    const registered = cents(t.ValuePac) + cents(t.ValueEnt);
    const line = match.get(Number(t.AuxAuto)) ?? null;
    const fix = plannedFix(registered, line, semFat);
    if (p.status !== 'void') add(before, name, p.priceCents ?? 0, p.commissionCents ?? 0);
    if (fix.status !== 'void') add(after, name, fix.priceCents, fix.commissionCents);
    const same = p.priceCents === fix.priceCents && p.commissionCents === fix.commissionCents && p.status === fix.status;
    const done = (p as any).legacyData?.reconciliacao0112 != null;
    const acao = same ? 'igual' : done ? 'já corrigido' : 'corrigir';
    if (done && !same) alreadyDone++;
    if (!same && !done) ops.push({ proc: p, fix });
    csvRows.push([t.Pac, p.nameSnapshot, name, fix.documento ?? 'SEM FATURA', eur(p.priceCents ?? 0), eur(fix.priceCents), eur(p.commissionCents ?? 0), eur(fix.commissionCents), p.status, fix.status, acao].join(';'));
  }

  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  console.table(
    names.map(n => ({
      medico: n,
      atos_antes: before.get(n)?.atos ?? 0,
      producao_antes: eur(before.get(n)?.prod ?? 0),
      comissao_antes: eur(before.get(n)?.com ?? 0),
      atos_depois: after.get(n)?.atos ?? 0,
      producao_depois: eur(after.get(n)?.prod ?? 0),
      comissao_depois: eur(after.get(n)?.com ?? 0),
    })),
  );
  const sum = (m: Map<string, Tot>) => [...m.values()].reduce((a, t) => ({ atos: a.atos + t.atos, prod: a.prod + t.prod, com: a.com + t.com }), { atos: 0, prod: 0, com: 0 });
  const b = sum(before), a = sum(after);
  console.log(`ANTES:  ${b.atos} atos · ${eur(b.prod)} € · comissão ${eur(b.com)} €`);
  console.log(`DEPOIS: ${a.atos} atos · ${eur(a.prod)} € · comissão ${eur(a.com)} €   (sem fatura: ${semFat}${semFatura ? '' : ' — simulação'})`);
  console.log('Referência dos relatórios do Victor: 114 atos · 6427.49 € · comissão 2571.00 €');
  log(`a corrigir: ${ops.length} · já corrigidos antes: ${alreadyDone} · sem ato no CDC: ${missing}`);
  if (out) {
    writeFileSync(out, '\uFEFF' + csvRows.join('\n'), 'utf8');
    log(`CSV: ${out}`);
  }

  if (!apply) {
    log('SIMULAÇÃO — nada foi gravado. Para gravar: --apply --sem-fatura <anular|cobrar|manter> --backup-feito');
    return;
  }

  // --- Gravar (um ato de cada vez, com o estado anterior na condição) ------------
  const now = new Date();
  let written = 0;
  for (const { proc: p, fix } of ops) {
    const set: Record<string, unknown> = {
      priceCents: fix.priceCents,
      discountMode: fix.discountMode,
      discountPct: fix.discountPct,
      discountCents: fix.discountCents,
      commissionMode: 'percent',
      commissionRate: fix.commissionRate,
      commissionFixedCents: null,
      commissionBaseCents: fix.commissionBaseCents,
      commissionCents: fix.commissionCents,
      status: fix.status,
      'legacyData.documentoDentoral': fix.documento,
      'legacyData.reconciliacao0112': {
        em: now,
        semFatura: semFatura,
        antes: { priceCents: p.priceCents, discountCents: p.discountCents ?? 0, commissionRate: p.commissionRate, commissionCents: p.commissionCents, status: p.status },
      },
    };
    if (fix.status === 'void') {
      set.voidedAt = lisbonDate(DAY, '23:59:59');
      set.voidedByUserId = refs.systemUserId;
      set.voidReason = 'Não faturado no Dentoral a 01/12 — fora do apuramento (reconciliação 07/12, decisão da gestão)';
    }
    const res = await Procedure.updateOne(
      { _id: p._id, priceCents: p.priceCents, commissionCents: p.commissionCents, status: p.status, 'legacyData.reconciliacao0112': { $exists: false } },
      { $set: set },
      { timestamps: false },
    );
    if (res.modifiedCount !== 1) {
      log(`⚠ ato ${String(p._id)} mudou entretanto — não alterado`);
      continue;
    }
    written++;
    await AuditLog.create({
      userId: refs.systemUserId,
      action: fix.status === 'void' ? 'delete' : 'update',
      entityType: 'Procedure',
      entityId: p._id,
      patientId: p.patientId,
      clinicId: p.clinicId,
      summary: `Reconciliação 01/12 com o Dentoral: ${eur(p.priceCents)} € → ${eur(fix.priceCents)} €, comissão ${eur(p.commissionCents)} € → ${eur(fix.commissionCents)} €, ${p.status} → ${fix.status}${fix.documento ? ` (${fix.documento})` : ''}`.slice(0, 500),
      changedFields: Object.keys(set).filter(k => !k.startsWith('legacyData')),
    });
  }
  log(`gravado: ${written} de ${ops.length} atos. Volte a correr 01-12-dentoral-vs-cdc.ts para conferir.`);
});
