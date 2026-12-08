// 📄 scripts/reconciliacao/01-12-dentoral-vs-cdc.ts
// =============================================================================
// Reconciliação do dia 01/12/2026 (último dia no Dentoral) — SÓ LEITURA
//
// Pedidos do Victor de 04/12 (pontos 02, 03, 04 e 19a). Compara, ato a ato e
// documento a documento, a cópia MySQL do Dentoral de 01/12 (porta 3308) com a
// base do CDC. NÃO ESCREVE NADA: nem no Mongo, nem no MySQL. Não há --apply.
//
// Correr (PowerShell, numa linha, na pasta do repositório, com o MySQL do
// Colombo a correr na porta 3308):
//   npx tsx --env-file=.env.local scripts/reconciliacao/01-12-dentoral-vs-cdc.ts --out C:\cdc\reconciliacao-0112
//
// Opções:
//   --dia AAAA-MM-DD   dia a reconciliar (por omissão 2026-12-01)
//   --out PASTA        pasta dos CSV (por omissão ./reconciliacao-0112)
//   --fatura TEXTO     fatura do CDC a rastrear (por omissão "COL2026/56")
//
// Saída (sem nomes de pacientes — só o n.º de processo):
//   atos.csv        um ato por linha: Dentoral × CDC e o estado
//   documentos.csv  um documento do Dentoral por linha: existe no CDC? total igual?
//   resumo.csv      por médico: atos, produção, comissão (Dentoral × CDC)
//   + no ecrã: o resumo e o rastreio da fatura indicada em --fatura
//
// Estados de um ato: matched · amount mismatch · commission mismatch ·
//   doctor mismatch · clinic mismatch · missing in CDC · missing in Dentoral ·
//   duplicate · sem fatura no Dentoral (fora do apuramento do Dentoral)
// Valor do Dentoral = o FATURADO (doclin), como nos relatórios do Dentoral.
// =============================================================================

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Types } from 'mongoose';
import { runScript, q, cents, str, lisbonDate, log, loadRefs, type Args } from '../migracao/lib/common';
import { safeCols } from '../migracao/lib/dyn';
import { dentoralCommissionCents, matchActsToDocLines, type DentoralDocLine } from './regras-dentoral';

type TratRow = {
  AuxAuto: number;
  Pac: number;
  Dia: string;
  Time: string;
  Trat: string;
  Clinico: number;
  ValuePac: string;
  ValueEnt: string;
  SitFac: number;
  Dente: string;
};
type HeadRow = {
  TipDoc: number;
  Terc: number;
  DocPri: number;
  Anulado: string;
  Valor: string;
  ValorPago: string;
  PrcDesc: string;
  RelacionaTipo: number;
  RelacionaDoc: number;
};
type LineRow = {
  TipDoc: number;
  Terc: number;
  NDoc: number;
  CodTT: string;
  Clinico: number;
  ValPac: string;
  Desconto: string;
  DiaTrt: string;
  Anul: string;
};

const DOC_KIND: Record<number, string> = {
  120: 'FR', 121: 'FT', 122: 'TV', 123: 'RECIBO', 124: 'NC', 125: 'NC',
  126: 'FR', 127: 'FT', 128: 'TV', 129: 'NC',
};

function eur(c: number | null | undefined): string {
  return c === null || c === undefined ? '' : (c / 100).toFixed(2);
}

function csv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // ";" porque o Excel em português abre assim sem perguntar
  return '\uFEFF' + [cols.join(';'), ...rows.map(r => cols.map(c => esc(r[c])).join(';'))].join('\n');
}

void runScript('reconciliacao-01-12', async (args: Args) => {
  const day = typeof args.flags['dia'] === 'string' ? args.flags['dia'] : '2026-12-01';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`--dia inválido: ${day}`);
  const outDir = typeof args.flags['out'] === 'string' ? args.flags['out'] : './reconciliacao-0112';
  const traceInvoice = typeof args.flags['fatura'] === 'string' ? args.flags['fatura'] : 'COL2026/56';

  const { Procedure, LegacyInvoice, Doctor, Patient, Clinic, Invoice, Appointment, AuditLog } = await import('@/models');
  const refs = await loadRefs();
  const dayStart = lisbonDate(day)!;
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);

  // ---------------------------------------------------------------------------
  // Nomes (médicos e clínicas) e n.º de processo dos pacientes
  // ---------------------------------------------------------------------------
  const doctors = await Doctor.find({}, { name: 1, legacyId: 1 }).lean();
  const doctorName = new Map<string, string>(doctors.map(d => [String(d._id), String(d.name)]));
  const doctorByLegacy = new Map<string, string>();
  for (const d of doctors) if (typeof d.legacyId === 'string') doctorByLegacy.set(d.legacyId, String(d._id));
  const clinics = await Clinic.find({}, { slug: 1 }).lean();
  const clinicSlug = new Map<string, string>(clinics.map(c => [String(c._id), String(c.slug)]));
  const dentoralDoctor = (code: number) => doctorByLegacy.get(`dentoral:${Number(code)}`) ?? null;
  const nameOf = (id: unknown) => (id ? doctorName.get(String(id)) ?? `? ${String(id)}` : '—');

  // ---------------------------------------------------------------------------
  // 1) Dentoral: atos e documentos do dia
  // ---------------------------------------------------------------------------
  const trat = await q<TratRow>(
    `SELECT ${await safeCols('tratexec', 'AuxAuto, Pac, Dia, Time, Trat, Clinico, ValuePac, ValueEnt, SitFac, Dente')}
     FROM tratexec WHERE Inicial = 'Não' AND Dia >= ? AND Dia < DATE_ADD(?, INTERVAL 1 DAY) ORDER BY Clinico, Pac, AuxAuto`,
    [day, day],
  );
  const heads = await q<HeadRow>(
    `SELECT ${await safeCols('ccorrentes', 'TipDoc, Terc, DocPri, Anulado, Valor, ValorPago, PrcDesc, RelacionaTipo, RelacionaDoc')}
     FROM ccorrentes WHERE Dia >= ? AND Dia < DATE_ADD(?, INTERVAL 1 DAY) ORDER BY TipDoc, DocPri`,
    [day, day],
  );
  const lines = heads.length
    ? await q<LineRow>(
        `SELECT ${await safeCols('doclin', 'TipDoc, Terc, NDoc, CodTT, Clinico, ValPac, Desconto, DiaTrt, Anul')}
         FROM doclin WHERE (TipDoc, Terc, NDoc) IN (?)`,
        [heads.map(h => [Number(h.TipDoc), Number(h.Terc), Number(h.DocPri)])],
      )
    : [];
  log(`Dentoral ${day}: ${trat.length} atos, ${heads.length} documentos, ${lines.length} linhas de documento`);

  // Linha da fatura de cada ato (só FR/FT/TV não anuladas — recibos e NC não
  // faturam atos). doclin.ValPac já vem líquido; doclin.Desconto é a percentagem.
  const BILLING_KIND: Record<number, string> = { 120: 'FR', 121: 'FT', 122: 'TV', 126: 'FR', 127: 'FT', 128: 'TV' };
  const billingLines: DentoralDocLine[] = lines
    .filter(l => BILLING_KIND[Number(l.TipDoc)] && String(l.Anul ?? '').toLowerCase() !== 'sim')
    .filter(l => {
      const h = heads.find(x => Number(x.TipDoc) === Number(l.TipDoc) && Number(x.Terc) === Number(l.Terc) && Number(x.DocPri) === Number(l.NDoc));
      return h && String(h.Anulado ?? '').toLowerCase() !== 'sim';
    })
    .map(l => ({
      terc: Number(l.Terc),
      code: str(l.CodTT) ?? '',
      clinico: Number(l.Clinico),
      doc: `${BILLING_KIND[Number(l.TipDoc)]} ${Number(l.NDoc)}`,
      netCents: cents(l.ValPac),
      discountPct: Number(l.Desconto) || 0,
    }));
  const lineOf = matchActsToDocLines(
    trat.map(t => ({ aux: Number(t.AuxAuto), pac: Number(t.Pac), code: str(t.Trat) ?? '', clinico: Number(t.Clinico) })),
    billingLines,
  );

  // ---------------------------------------------------------------------------
  // 2) CDC: atos do dia (pela chave legacy E pela data — para apanhar extras)
  // ---------------------------------------------------------------------------
  const legacyKeys = trat.map(t => `tratexec:${Number(t.AuxAuto)}`);
  const cdcByLegacy = await Procedure.find({ legacyId: { $in: legacyKeys } }).lean();
  const cdcOnDay = await Procedure.find({ executedAt: { $gte: dayStart, $lt: dayEnd }, status: { $ne: 'void' } }).lean();
  const cdcMap = new Map<string, any[]>();
  for (const p of cdcByLegacy) (cdcMap.get(String(p.legacyId)) ?? cdcMap.set(String(p.legacyId), []).get(String(p.legacyId))!).push(p);

  const patientIds = new Set<string>([...cdcByLegacy, ...cdcOnDay].map(p => String(p.patientId)));
  const pats = await Patient.find({ _id: { $in: [...patientIds].map(id => new Types.ObjectId(id)) } }, { processNumber: 1 }).lean();
  const procNo = new Map<string, string>(pats.map(p => [String(p._id), p.processNumber != null ? String(p.processNumber) : '—']));

  // ---------------------------------------------------------------------------
  // 3) Ato a ato
  // ---------------------------------------------------------------------------
  type Agg = { dAtos: number; dProd: number; dCom: number; cAtos: number; cProd: number; cCom: number; cComCalc: number };
  const byDoctor = new Map<string, Agg>();
  const agg = (name: string) => byDoctor.get(name) ?? byDoctor.set(name, { dAtos: 0, dProd: 0, dCom: 0, cAtos: 0, cProd: 0, cCom: 0, cComCalc: 0 }).get(name)!;

  const actRows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const t of trat) {
    const key = `tratexec:${Number(t.AuxAuto)}`;
    // Valor do Dentoral = o FATURADO (como nos relatórios do Dentoral); os atos
    // sem fatura não contam na produção nem na comissão do Dentoral
    const registered = cents(t.ValuePac) + cents(t.ValueEnt);
    const docLine = lineOf.get(Number(t.AuxAuto)) ?? null;
    const dPrice = docLine ? docLine.netCents : registered;
    const dDoctorId = dentoralDoctor(t.Clinico);
    const dDoctor = dDoctorId ? nameOf(dDoctorId) : `Dentoral ${Number(t.Clinico)}`;
    const a = agg(dDoctor);
    if (docLine) {
      a.dAtos++;
      a.dProd += dPrice;
      a.dCom += dentoralCommissionCents(dPrice);
    }

    const found = cdcMap.get(key) ?? [];
    const p = found[0];
    let estado = 'matched';
    if (found.length === 0) estado = 'missing in CDC';
    else if (found.length > 1) estado = 'duplicate';
    else if (!docLine) estado = p.status === 'void' ? 'sem fatura (anulado no CDC)' : 'sem fatura no Dentoral';
    else if (p.status === 'void') estado = 'missing in CDC (anulado no CDC)';
    else if (String(p.doctorId) !== String(dDoctorId)) estado = 'doctor mismatch';
    else if (p.priceCents !== dPrice) estado = 'amount mismatch';
    else if (p.commissionCents !== dentoralCommissionCents(dPrice)) estado = 'commission mismatch';
    else if (String(p.clinicId) !== String(refs.clinicId)) estado = 'clinic mismatch';

    if (p) {
      seen.add(String(p._id));
      if (p.status !== 'void') {
        const c = agg(nameOf(p.doctorId));
        c.cAtos++;
        c.cProd += p.priceCents ?? 0;
        c.cCom += p.commissionCents ?? 0;
        c.cComCalc += dentoralCommissionCents(p.priceCents ?? 0);
      }
    }
    actRows.push({
      estado,
      processo: Number(t.Pac),
      codigo: str(t.Trat),
      hora: str(t.Time),
      medico_dentoral: dDoctor,
      valor_registado_dentoral: eur(registered),
      valor_faturado_dentoral: docLine ? eur(docLine.netCents) : '',
      comissao_dentoral_40: docLine ? eur(dentoralCommissionCents(dPrice)) : '',
      documento_dentoral: docLine?.doc ?? '',
      desconto_pct: docLine ? String(docLine.discountPct) : '',
      sitfac_dentoral: Number(t.SitFac),
      cdc_id: p ? String(p._id) : '',
      medico_cdc: p ? nameOf(p.doctorId) : '',
      clinica_cdc: p ? clinicSlug.get(String(p.clinicId)) ?? '' : '',
      ato_cdc: p ? p.nameSnapshot : '',
      estado_cdc: p ? p.status : '',
      valor_cdc: p ? eur(p.priceCents) : '',
      desconto_cdc: p ? eur(p.discountCents) : '',
      comissao_cdc: p ? eur(p.commissionCents) : '',
      regra_comissao_cdc: p ? `${p.commissionMode ?? ''} ${p.commissionRate ?? ''}`.trim() : '',
      fatura_cdc: p?.invoiceId ? String(p.invoiceId) : '',
      diferenca: p && docLine ? eur((p.priceCents ?? 0) - dPrice) : '',
    });
  }

  // Atos do CDC no dia que não vêm do tratexec desse dia (lançados no CDC,
  // de outra data no Dentoral, ou da Buraca)
  for (const p of cdcOnDay) {
    if (seen.has(String(p._id))) continue;
    const c = agg(nameOf(p.doctorId));
    c.cAtos++;
    c.cProd += p.priceCents ?? 0;
    c.cCom += p.commissionCents ?? 0;
    c.cComCalc += dentoralCommissionCents(p.priceCents ?? 0);
    actRows.push({
      estado: 'missing in Dentoral',
      processo: procNo.get(String(p.patientId)) ?? '',
      codigo: p.legacyData?.dentoralCode ?? '',
      hora: '',
      medico_dentoral: '',
      valor_registado_dentoral: '',
      valor_faturado_dentoral: '',
      comissao_dentoral_40: '',
      documento_dentoral: '',
      desconto_pct: '',
      sitfac_dentoral: '',
      cdc_id: String(p._id),
      medico_cdc: nameOf(p.doctorId),
      clinica_cdc: clinicSlug.get(String(p.clinicId)) ?? '',
      ato_cdc: p.nameSnapshot,
      estado_cdc: p.status,
      valor_cdc: eur(p.priceCents),
      desconto_cdc: eur(p.discountCents),
      comissao_cdc: eur(p.commissionCents),
      regra_comissao_cdc: `${p.commissionMode ?? ''} ${p.commissionRate ?? ''}`.trim(),
      fatura_cdc: p.invoiceId ? String(p.invoiceId) : '',
      diferenca: eur(p.priceCents ?? 0),
      legacy_cdc: p.legacyId ?? '(lançado no CDC)',
    });
  }

  // ---------------------------------------------------------------------------
  // 4) Documento a documento
  // ---------------------------------------------------------------------------
  const headKeys = heads.map(h => `${Number(h.TipDoc)}-${Number(h.Terc)}-${Number(h.DocPri)}`);
  const legacyDocs = await LegacyInvoice.find({ legacyId: { $in: headKeys } }, { legacyId: 1, totalCents: 1, paidCents: 1, voided: 1, displayNumber: 1, lines: 1 }).lean();
  const legacyDocMap = new Map<string, any>(legacyDocs.map(d => [String(d.legacyId), d]));
  const docRows = heads.map(h => {
    const key = `${Number(h.TipDoc)}-${Number(h.Terc)}-${Number(h.DocPri)}`;
    const d = legacyDocMap.get(key);
    const total = cents(h.Valor);
    const kind = DOC_KIND[Number(h.TipDoc)] ?? `T${Number(h.TipDoc)}`;
    return {
      estado: !d ? 'missing in CDC' : d.totalCents !== total ? 'amount mismatch' : 'matched',
      documento: `${kind} ${Number(h.DocPri)}`,
      tipo: Number(h.TipDoc),
      processo: Number(h.Terc),
      anulado: str(h.Anulado),
      total_dentoral: eur(total),
      pago_dentoral: eur(cents(h.ValorPago)),
      desconto_pct: str(h.PrcDesc),
      relaciona: Number(h.RelacionaDoc) ? `${Number(h.RelacionaTipo)}/${Number(h.RelacionaDoc)}` : '',
      no_cdc: d ? d.displayNumber : '',
      total_cdc: d ? eur(d.totalCents) : '',
      pago_cdc: d ? eur(d.paidCents) : '',
      linhas_cdc: d ? (d.lines ?? []).length : '',
    };
  });

  // ---------------------------------------------------------------------------
  // 5) Resumo por médico
  // ---------------------------------------------------------------------------
  const summary = [...byDoctor.entries()]
    .sort((a, b) => b[1].dProd - a[1].dProd)
    .map(([medico, s]) => ({
      medico,
      atos_dentoral: s.dAtos,
      producao_dentoral: eur(s.dProd),
      comissao_dentoral: eur(s.dCom),
      atos_cdc: s.cAtos,
      producao_cdc: eur(s.cProd),
      comissao_cdc_gravada: eur(s.cCom),
      comissao_cdc_se_40: eur(s.cComCalc),
      diferenca_producao: eur(s.cProd - s.dProd),
    }));
  const tot = [...byDoctor.values()].reduce(
    (t, s) => ({ dAtos: t.dAtos + s.dAtos, dProd: t.dProd + s.dProd, dCom: t.dCom + s.dCom, cAtos: t.cAtos + s.cAtos, cProd: t.cProd + s.cProd, cCom: t.cCom + s.cCom }),
    { dAtos: 0, dProd: 0, dCom: 0, cAtos: 0, cProd: 0, cCom: 0 },
  );

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'atos.csv'), csv(actRows), 'utf8');
  writeFileSync(join(outDir, 'documentos.csv'), csv(docRows), 'utf8');
  writeFileSync(join(outDir, 'resumo.csv'), csv(summary), 'utf8');

  console.log('\n=== Resumo por médico ===');
  console.table(summary);
  console.log(`TOTAL Dentoral: ${tot.dAtos} atos · ${eur(tot.dProd)} € · comissão ${eur(tot.dCom)} €`);
  console.log(`TOTAL CDC:      ${tot.cAtos} atos · ${eur(tot.cProd)} € · comissão gravada ${eur(tot.cCom)} €`);
  const count = (rows: Record<string, unknown>[]) =>
    rows.reduce<Record<string, number>>((m, r) => ((m[String(r.estado)] = (m[String(r.estado)] ?? 0) + 1), m), {});
  console.log('Atos por estado:', count(actRows));
  console.log('Documentos por estado:', count(docRows));
  console.log(`(referência dos relatórios do Victor: 114 atos · 6427.49 € · comissão 2571.00 €; 64 FR + FT 2838 + 3 recibos)`);

  // ---------------------------------------------------------------------------
  // 6) Rastreio da fatura do CDC (ex.: FT COL2026/56)
  // ---------------------------------------------------------------------------
  const esc = traceInvoice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inv = await Invoice.findOne({ moloniDocumentNumber: { $regex: `${esc}$` } }).lean();
  console.log(`\n=== Rastreio da fatura ${traceInvoice} ===`);
  if (!inv) {
    console.log('Não encontrada pelo número Moloni.');
  } else {
    const pat = await Patient.findById(inv.patientId, { processNumber: 1 }).lean();
    console.log(`Fatura ${inv.moloniDocumentNumber} · paciente n.º ${pat?.processNumber ?? '—'} · ${eur(inv.totalCents)} € · estado ${inv.status} · criada ${inv.createdAt?.toISOString?.()}`);
    const procIds = (inv.lines ?? []).map((l: any) => l.procedureId);
    const procs = await Procedure.find({ _id: { $in: procIds } }).lean();
    const apptIds = procs.map(p => p.appointmentId).filter((id): id is Types.ObjectId => Boolean(id));
    const appts = await Appointment.find({ _id: { $in: apptIds } }, { doctorId: 1, startAt: 1, status: 1 }).lean();
    const apptMap = new Map<string, any>(appts.map(a => [String(a._id), a]));
    for (const l of inv.lines ?? []) {
      const p = procs.find(x => String(x._id) === String((l as any).procedureId));
      const a = p?.appointmentId ? apptMap.get(String(p.appointmentId)) : null;
      console.log(
        `  · ${(l as any).description} ${eur((l as any).priceCents)} € | médico do ato: ${nameOf(p?.doctorId)} | executado ${p?.executedAt?.toISOString?.() ?? '—'} | criado ${p?.createdAt?.toISOString?.() ?? '—'} por ${p?.createdByUserId ?? '—'} | consulta: ${a ? `${nameOf(a.doctorId)} ${a.startAt?.toISOString?.()} (${a.status})` : 'nenhuma'} | origem: ${p?.legacyId ?? 'CDC'} | plano: ${p?.treatmentPlanId ?? '—'}`,
      );
    }
    const audits = await AuditLog.find({ entityId: { $in: [inv._id, ...procIds] } }, { action: 1, entityType: 1, summary: 1, userId: 1, createdAt: 1 })
      .sort({ createdAt: 1 })
      .lean();
    for (const e of audits) console.log(`  [auditoria] ${e.createdAt?.toISOString?.()} ${e.entityType} ${e.action} — ${e.summary ?? ''} (utilizador ${e.userId ?? '—'})`);
  }

  console.log(`\nCSV em ${outDir} (atos.csv, documentos.csv, resumo.csv). Nada foi escrito na base.`);
});
