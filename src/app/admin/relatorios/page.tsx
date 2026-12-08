// 📄 src/app/admin/relatorios/page.tsx
// =============================================================================
// CDC Clínicas — Admin: Relatórios do mês
// -----------------------------------------------------------------------------
// Server Component com navegação mensal (?mes=YYYY-MM, ‹ mês atual ›).
// Três blocos, todos calculados ao vivo por agregação:
//
//   1. PRODUÇÃO E COMISSÕES por profissional — lê os SNAPSHOTS congelados
//      nos atos (commissionCents fixado na execução): o acerto de contas
//      com os médicos sai daqui, imune a mudanças posteriores de taxas
//   2. RESUMO POR CLÍNICA — produção executada, valor cobrado, por cobrar
//   3. ATIVIDADE — consultas realizadas vs faltas/cancelamentos (taxa)
//
// "Produção" = atos executados no mês que estavam válidos no FECHO do mês
// (regra em lib/commission-accounting.ts) + estornos (CommissionAdjustment)
// com efeito no mês — Fase 1. "Cobrado" = cobranças do mês (por paidAt).
// A listagem detalhada por médico (E7) vive em /admin/relatorios/comissoes.
//
// 03/12/2026 (Victor): a comissão dos atos executados a partir de 03/12 conta
// no mês em que o paciente PAGA (lib/commission-on-payment.ts). A coluna
// "Comissão" soma a regra antiga (atos até 02/12) e os pagamentos do mês; a
// coluna "Por receber" é a comissão de atos já feitos que falta pagar (hoje).
//
// Dúvidas do Victor (03/12/2026, PDF "Relatórios e comissões"):
//   · "Recebido" por médico = pagamentos do mês divididos pelas linhas de cada
//     fatura (lib/received-by-doctor.ts); "Parte da clínica" = recebido −
//     comissão líquida (antes era produção − custo − comissão).
//   · "Cobrado no mês" passa a somar os PAGAMENTOS do mês (antes: o total de
//     cada fatura na data do 1.º pagamento, errado com pagamentos parciais).
//   · Contas de teste (Doctor.excludeFromReports) ficam fora de tudo aqui.
//   · Faltas: faltas ÷ (realizadas + faltas); as marcações futuras do mês não
//     entram na base (antes davam 8 % em vez de ~36 %).
// =============================================================================

import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import mongoose from 'mongoose';
import Procedure from '@/models/Procedure';
import Invoice from '@/models/Invoice';
import Appointment from '@/models/Appointment';
import Doctor from '@/models/Doctor';
import CommissionAdjustment from '@/models/CommissionAdjustment';
import {
  monthBoundsUtc,
  shiftMonth,
  producedProceduresMatch,
  adjustmentsMatch,
  OLD_RULE_COMMISSION_SUM,
} from '@/lib/commission-accounting';
import {
  loadPaidCommissionMovements,
  loadPendingCommission,
} from '@/lib/commission-on-payment-data';
import { getActiveClinics } from '@/models/Clinic';
import { clinicsPostFirst } from '@/lib/post-clinic';
import { clinicLabel } from '@/lib/branding';
import { formatCents } from '@/lib/commissions';
import {
  missRatePct,
  paymentsInRange,
  receivedByDoctor,
  type ReceivedInvoice,
} from '@/lib/received-by-doctor';
import { ExportCsvButton } from '@/components/relatorios/ExportCsvButton';
import LegacyInvoice from '@/models/LegacyInvoice';
import { lisbonToUtc } from '@/lib/availability';
import {
  LAST_DENTORAL_DAY,
  transitionReceivedByDoctorClinic,
} from '@/lib/transition-day';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Relatórios' };

const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

/** "YYYY-MM" atual em Lisboa */
function currentMonthLisbon(): string {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(new Date())) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return `${p.year}-${p.month}`;
}

export default async function RelatoriosPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string }>;
}) {
  const { mes: mesParam } = await searchParams;
  const session = await auth();
  if (!session?.user) return null;
  // Produção e comissões POR MÉDICO só para administração; a receção fica
  // com o resumo por clínica (produção, faturado, a cobrar, atividade).
  const isAdmin = session.user.role === 'admin';

  const current = currentMonthLisbon();
  const mes = /^\d{4}-(0[1-9]|1[0-2])$/.test(mesParam ?? '')
    ? (mesParam as string)
    : current;
  const [start, end] = monthBoundsUtc(mes);
  const [y, m] = mes.split('-').map(Number);
  const mesLabel = `${MONTH_NAMES[m - 1].charAt(0).toUpperCase()}${MONTH_NAMES[m - 1].slice(1)} de ${y}`;

  await dbConnect();

  // Contas de teste (Dr. Testanto, Dr. Teste…): fora de todos os blocos
  const testDoctorIds = (await Doctor.find({ excludeFromReports: true }).distinct(
    '_id',
  )) as mongoose.Types.ObjectId[];
  const notTest = testDoctorIds.length
    ? { doctorId: { $nin: testDoctorIds } }
    : {};
  const isTestDoctor = new Set(testDoctorIds.map(String));

  const [
    clinics,
    prodByDoctorRaw,
    adjByDoctor,
    prodByClinic,
    invByClinic,
    toCollect,
    activityByClinic,
    doctors,
  ] = await Promise.all([
    // Auditoria 3 (03/12, ponto 11): clínica do posto (ou Colombo) primeiro
    getActiveClinics().then(clinicsPostFirst),
    // 1. Produção + comissões por profissional (snapshots, regra de fecho)
    // Pedidos de 04/12 (04.4, Victor A7): por médico E por clínica — uma
    // tabela para cada clínica
    Procedure.aggregate<{
      _id: { d: mongoose.Types.ObjectId; c: mongoose.Types.ObjectId };
      n: number;
      producedCents: number;
      costCents: number;
      commissionCents: number;
    }>([
      { $match: producedProceduresMatch(start, end, notTest) },
      {
        $group: {
          _id: { d: '$doctorId', c: '$clinicId' },
          n: { $sum: 1 },
          producedCents: { $sum: '$priceCents' },
          costCents: { $sum: { $ifNull: ['$costCents', 0] } },
          // Só a regra antiga; os atos de 03/12 em diante contam ao receber
          commissionCents: OLD_RULE_COMMISSION_SUM,
        },
      },
      { $sort: { producedCents: -1 } },
    ]),
    // 1b. Estornos com efeito neste mês (anulações de meses já fechados)
    CommissionAdjustment.aggregate<{
      _id: { d: mongoose.Types.ObjectId; c: mongoose.Types.ObjectId };
      n: number;
      priceCents: number;
      commissionCents: number;
    }>([
      { $match: adjustmentsMatch(start, end, notTest) },
      {
        $group: {
          _id: { d: '$doctorId', c: '$clinicId' },
          n: { $sum: 1 },
          priceCents: { $sum: '$priceCents' },
          commissionCents: { $sum: '$commissionCents' },
        },
      },
    ]),
    // 2a. Produção por clínica
    Procedure.aggregate<{
      _id: mongoose.Types.ObjectId;
      n: number;
      cents: number;
    }>([
      { $match: producedProceduresMatch(start, end, notTest) },
      {
        $group: {
          _id: '$clinicId',
          n: { $sum: 1 },
          cents: { $sum: '$priceCents' },
        },
      },
    ]),
    // 2b. Faturas com pagamentos no mês (cobrado por clínica e por médico)
    Invoice.find({
      status: { $ne: 'voided' },
      $or: [
        { 'payments.paidAt': { $gte: start, $lt: end } },
        { payments: { $exists: false }, paidAt: { $gte: start, $lt: end } },
      ],
    })
      .select('clinicId totalCents status lines payments paidCents paidAt')
      .lean(),
    // 2c. Por cobrar (snapshot atual, sem filtro de mês)
    Procedure.aggregate<{ _id: mongoose.Types.ObjectId; cents: number }>([
      { $match: { status: 'completed', invoiceId: null, ...notTest } },
      { $group: { _id: '$clinicId', cents: { $sum: '$priceCents' } } },
    ]),
    // 3. Atividade: consultas do mês por clínica × estado
    Appointment.aggregate<{
      _id: { clinicId: mongoose.Types.ObjectId; status: string };
      n: number;
    }>([
      { $match: { startAt: { $gte: start, $lt: end }, ...notTest } },
      {
        $group: {
          _id: { clinicId: '$clinicId', status: '$status' },
          n: { $sum: 1 },
        },
      },
    ]),
    Doctor.find({}).select('name color').lean(),
  ]);

  const doctorById = new Map(doctors.map(d => [String(d._id), d]));

  // Recebido no mês: cada pagamento dividido pelas linhas da fatura
  const monthInvoices = invByClinic as unknown as (ReceivedInvoice & {
    clinicId: mongoose.Types.ObjectId;
  })[];
  const lineProcIds = [
    ...new Set(monthInvoices.flatMap(i => i.lines.map(l => String(l.procedureId)))),
  ];
  const lineProcs = lineProcIds.length
    ? await Procedure.find({ _id: { $in: lineProcIds } }).select('doctorId').lean()
    : [];
  const doctorOfProc = new Map(lineProcs.map(p => [String(p._id), String(p.doctorId)]));
  // chave "médico|clínica" (04.4)
  const dc = (doctorId: unknown, clinicId: unknown) => `${String(doctorId)}|${String(clinicId)}`;
  const receivedByDoc = new Map<string, number>();
  for (const c of new Set(monthInvoices.map(i => String(i.clinicId)))) {
    const perDoc = receivedByDoctor(
      monthInvoices.filter(i => String(i.clinicId) === c),
      id => doctorOfProc.get(id) ?? null,
      start,
      end,
    );
    for (const [d, cents] of perDoc) if (d) receivedByDoc.set(dc(d, c), cents);
  }
  // Faturas do Dentoral de 01/12 (último dia no Dentoral): o recebido delas
  // conta para os médicos — pago no Dentoral só no mês que inclui 01/12;
  // pagamentos de dívidas feitos depois no CDC, no mês em que entram.
  {
    const dayStart = lisbonToUtc(LAST_DENTORAL_DAY, 0);
    const dayEnd = lisbonToUtc(LAST_DENTORAL_DAY, 24 * 60);
    const includesDay = start <= dayStart && dayStart < end;
    const legacy = await LegacyInvoice.find({
      issuedAt: { $gte: dayStart, $lt: dayEnd },
      voided: false,
      ...(includesDay ? {} : { 'cdcPayments.paidAt': { $gte: start, $lt: end } }),
    })
      .select('clinicId kind totalCents paidCents voided lines.doctorId lines.patientCents lines.voided cdcPayments legacyId')
      .lean();
    const extra = transitionReceivedByDoctorClinic(
      legacy as unknown as Parameters<typeof transitionReceivedByDoctorClinic>[0],
      start,
      end,
      includesDay,
    );
    for (const [k, cents] of extra) {
      if (isTestDoctor.has(k.split('|')[0])) continue;
      receivedByDoc.set(k, (receivedByDoc.get(k) ?? 0) + cents);
    }
  }
  // Por clínica: o mesmo, sem a parte das contas de teste
  const invClinicCalc = new Map<string, { n: number; cents: number }>();
  for (const inv of monthInvoices) {
    const perDoc = receivedByDoctor([inv], id => doctorOfProc.get(id) ?? null, start, end);
    let cents = 0;
    for (const [d, c] of perDoc) if (!isTestDoctor.has(d)) cents += c;
    if (cents === 0 && paymentsInRange(inv, start, end).length === 0) continue;
    const k = String(inv.clinicId);
    const e = invClinicCalc.get(k) ?? { n: 0, cents: 0 };
    e.n += 1;
    e.cents += cents;
    invClinicCalc.set(k, e);
  }

  // Comissão ao receber (03/12/2026): pagamentos do mês e por receber hoje
  const [paidMovements, pendingRows] = await Promise.all([
    loadPaidCommissionMovements({ from: start, to: end }),
    loadPendingCommission({}),
  ]);
  const paidByDoctor = new Map<string, number>();
  for (const x of paidMovements) {
    if (isTestDoctor.has(String(x.proc.doctorId))) continue;
    const k = dc(x.proc.doctorId, x.proc.clinicId);
    paidByDoctor.set(k, (paidByDoctor.get(k) ?? 0) + x.commissionCents);
  }
  const pendingByDoctor = new Map<string, number>();
  for (const p of pendingRows) {
    if (isTestDoctor.has(String(p.proc.doctorId))) continue;
    const k = dc(p.proc.doctorId, p.proc.clinicId);
    pendingByDoctor.set(k, (pendingByDoctor.get(k) ?? 0) + p.pendingCents);
  }

  // Junta produção + estornos por médico (um médico só com estornos no mês
  // também tem de aparecer — a negativo)
  const adjMap = new Map(adjByDoctor.map(a => [dc(a._id.d, a._id.c), a]));
  const prodByDoctor = prodByDoctorRaw.map(r => {
    const key = dc(r._id.d, r._id.c);
    const a = adjMap.get(key);
    adjMap.delete(key);
    return {
      ...r,
      _id: r._id.d,
      clinicId: String(r._id.c),
      key,
      adjN: a?.n ?? 0,
      adjCommissionCents: a?.commissionCents ?? 0,
      adjPriceCents: a?.priceCents ?? 0,
      pendingCents: 0,
      receivedCents: 0,
    };
  });
  for (const [key, a] of adjMap) {
    const [id, clinicId] = key.split('|');
    prodByDoctor.push({
      _id: new mongoose.Types.ObjectId(id),
      clinicId,
      key,
      n: 0,
      producedCents: 0,
      costCents: 0,
      commissionCents: 0,
      adjN: a.n,
      adjCommissionCents: a.commissionCents,
      adjPriceCents: a.priceCents,
      pendingCents: 0,
      receivedCents: 0,
    });
  }
  // Quem só tem pagamentos, recebido ou comissão por receber também aparece
  for (const key of new Set([
    ...paidByDoctor.keys(),
    ...pendingByDoctor.keys(),
    ...[...receivedByDoc.keys()].filter(k => !isTestDoctor.has(k.split('|')[0])),
  ])) {
    if (prodByDoctor.some(r => r.key === key)) continue;
    const [id, clinicId] = key.split('|');
    if (!/^[0-9a-f]{24}$/i.test(id)) continue;
    prodByDoctor.push({
      _id: new mongoose.Types.ObjectId(id),
      clinicId,
      key,
      n: 0,
      producedCents: 0,
      costCents: 0,
      commissionCents: 0,
      adjN: 0,
      adjCommissionCents: 0,
      adjPriceCents: 0,
      pendingCents: 0,
      receivedCents: 0,
    });
  }
  for (const r of prodByDoctor) {
    r.commissionCents += paidByDoctor.get(r.key) ?? 0;
    r.pendingCents = pendingByDoctor.get(r.key) ?? 0;
    r.receivedCents = receivedByDoc.get(r.key) ?? 0;
  }
  prodByDoctor.sort((a, b) => b.producedCents - a.producedCents);
  const clinicName = new Map(clinics.map(c => [String(c._id), clinicLabel(c)]));
  const prodClinic = new Map(prodByClinic.map(r => [String(r._id), r]));
  const invClinic = invClinicCalc;
  const collectClinic = new Map(toCollect.map(r => [String(r._id), r.cents]));

  const activity = new Map<string, Record<string, number>>();
  for (const row of activityByClinic) {
    const key = String(row._id.clinicId);
    const e = activity.get(key) ?? {};
    e[row._id.status] = row.n;
    activity.set(key, e);
  }


  // Pedidos de 04/12 (04.4, Victor A7): uma tabela por clínica
  type DoctorRow = (typeof prodByDoctor)[number];
  const doctorTable = (rows: DoctorRow[], title: string) => {
    const adj = rows.reduce((s, r) => s + r.adjCommissionCents, 0);
    const tot = {
      produced: rows.reduce((s, r) => s + r.producedCents, 0),
      received: rows.reduce((s, r) => s + r.receivedCents, 0),
      pending: rows.reduce((s, r) => s + r.pendingCents, 0),
      adj,
      commission: rows.reduce((s, r) => s + r.commissionCents, 0) + adj,
    };
    return (
              <div className='cdc-table-scroll'>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={th}>Profissional</th>
                      <th style={thNum}>Atos</th>
                      <th style={thNum}>Produção</th>
                      <th style={thNum}>Recebido</th>
                      <th style={thNum}>Custo direto</th>
                      <th style={thNum}>Comissão</th>
                      <th style={thNum}>Estornos</th>
                      <th style={thNum}>A pagar</th>
                      <th style={thNum}>Parte da clínica</th>
                      <th style={thNum}>Por receber</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(r => {
                      const d = doctorById.get(String(r._id));
                      return (
                        <tr key={r.key}>
                          <td style={td}>
                            <span
                              style={{
                                display: 'inline-block',
                                width: 9,
                                height: 9,
                                borderRadius: '50%',
                                backgroundColor:
                                  (d?.color as string) ?? '#C7CEE0',
                                marginRight: 8,
                              }}
                            />
                            {d ? (
                              <Link
                                href={`/admin/medicos/${String(r._id)}`}
                                style={{
                                  color: '#1B2A6B',
                                  textDecoration: 'none',
                                }}
                              >
                                {d.name}
                              </Link>
                            ) : (
                              '(profissional removido)'
                            )}
                          </td>
                          <td style={tdNum}>{r.n}</td>
                          <td style={tdNum}>{formatCents(r.producedCents)}</td>
                          <td style={{ ...tdNum, color: '#0F7B4D' }}>
                            {formatCents(r.receivedCents)}
                          </td>
                          <td style={tdNum}>{formatCents(r.costCents)}</td>
                          <td style={tdNum}>{formatCents(r.commissionCents)}</td>
                          <td
                            style={{
                              ...tdNum,
                              color:
                                r.adjCommissionCents < 0 ? '#B3261E' : '#9AA1B4',
                            }}
                          >
                            {r.adjN > 0 ? formatCents(r.adjCommissionCents) : '—'}
                          </td>
                          <td style={{ ...tdNum, fontWeight: 700 }}>
                            {formatCents(
                              r.commissionCents + r.adjCommissionCents,
                            )}
                          </td>
                          <td style={tdNum}>
                            {formatCents(
                              r.receivedCents -
                                (r.commissionCents + r.adjCommissionCents),
                            )}
                          </td>
                          <td
                            style={{
                              ...tdNum,
                              color: r.pendingCents > 0 ? '#B26A00' : '#9AA1B4',
                            }}
                          >
                            {r.pendingCents > 0 ? formatCents(r.pendingCents) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                    <tr>
                      <td style={{ ...td, fontWeight: 700 }}>Total {title}</td>
                      <td style={{ ...tdNum, fontWeight: 700 }}>
                        {rows.reduce((s, r) => s + r.n, 0)}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700 }}>
                        {formatCents(tot.produced)}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700, color: '#0F7B4D' }}>
                        {formatCents(tot.received)}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700 }}>
                        {formatCents(
                          rows.reduce((s, r) => s + r.costCents, 0),
                        )}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700 }}>
                        {formatCents(tot.commission - tot.adj)}
                      </td>
                      <td
                        style={{
                          ...tdNum,
                          fontWeight: 700,
                          color: tot.adj < 0 ? '#B3261E' : '#9AA1B4',
                        }}
                      >
                        {tot.adj !== 0 ? formatCents(tot.adj) : '—'}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700 }}>
                        {formatCents(tot.commission)}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700 }}>
                        {formatCents(tot.received - tot.commission)}
                      </td>
                      <td style={{ ...tdNum, fontWeight: 700, color: '#B26A00' }}>
                        {tot.pending > 0 ? formatCents(tot.pending) : '—'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
    );
  };
  const clinicTables = clinics
    .map(c => ({
      id: String(c._id),
      name: clinicName.get(String(c._id)) ?? '—',
      rows: prodByDoctor.filter(r => r.clinicId === String(c._id)),
    }))
    .filter(t => t.rows.length > 0);

  const card: React.CSSProperties = {
    backgroundColor: '#FFFFFF',
    border: '1px solid #EEF1F8',
    borderRadius: '14px',
    overflow: 'hidden',
  };
  const th: React.CSSProperties = {
    textAlign: 'left',
    padding: '10px 20px',
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.6px',
    color: '#6A7186',
    borderBottom: '1px solid #EEF1F8',
  };
  const thNum: React.CSSProperties = { ...th, textAlign: 'right' };
  const td: React.CSSProperties = {
    padding: '10px 20px',
    fontSize: '14px',
    color: '#1B2A6B',
    borderBottom: '1px solid #F4F6FB',
  };
  const tdNum: React.CSSProperties = {
    ...td,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
  };
  const navBtn: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    border: '1px solid #D8DEEF',
    borderRadius: '10px',
    padding: '8px 12px',
    fontSize: '13px',
    fontWeight: 600,
    color: '#1B2A6B',
    backgroundColor: '#FFFFFF',
    textDecoration: 'none',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Cabeçalho + navegação mensal */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: '22px',
              fontWeight: 700,
              color: '#1B2A6B',
            }}
          >
            Relatórios
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '14px', color: '#6A7186' }}>
            {mesLabel}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '6px' }}>
          <Link
            href={`/admin/relatorios?mes=${shiftMonth(mes, -1)}`}
            style={navBtn}
            aria-label='Mês anterior'
          >
            <ChevronLeft size={16} />
          </Link>
          <Link
            href='/admin/relatorios'
            style={{
              ...navBtn,
              backgroundColor: mes === current ? '#2743A6' : '#FFFFFF',
              color: mes === current ? '#FFFFFF' : '#1B2A6B',
            }}
          >
            Mês atual
          </Link>
          <Link
            href={`/admin/relatorios?mes=${shiftMonth(mes, 1)}`}
            style={navBtn}
            aria-label='Mês seguinte'
          >
            <ChevronRight size={16} />
          </Link>
        </div>
      </div>

      {/* 1. Produção e comissões por profissional — só administração */}
      {isAdmin && (
        <div style={card}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              padding: '14px 20px',
              borderBottom: '1px solid #EEF1F8',
              fontSize: '14px',
              fontWeight: 700,
              color: '#1B2A6B',
            }}
          >
            Produção e comissões por profissional
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              {/* 8.ª ronda/15: ocupação da agenda por médico */}
              <Link
                href={`/admin/relatorios/ocupacao?mes=${mes}`}
                style={{
                  ...navBtn,
                  padding: '7px 12px',
                  fontSize: '12px',
                }}
              >
                Ocupação por médico
              </Link>
              {/* 9.ª ronda/08: quem abriu cada ficha e quando */}
              <Link
                href='/admin/relatorios/acessos'
                style={{
                  ...navBtn,
                  padding: '7px 12px',
                  fontSize: '12px',
                }}
              >
                Acessos às fichas
              </Link>
              {/* Respostas de 25/11 (A3): tempo para lá do fim marcado */}
              <Link
                href='/admin/relatorios/atrasos'
                style={{
                  ...navBtn,
                  padding: '7px 12px',
                  fontSize: '12px',
                }}
              >
                Atrasos das consultas
              </Link>
              <Link
                href={`/admin/relatorios/comissoes?mes=${mes}`}
                style={{
                  ...navBtn,
                  padding: '7px 12px',
                  fontSize: '12px',
                }}
              >
                Listagem detalhada
              </Link>
              {/* Mapa mensal para contabilidade/acerto — valores com vírgula PT */}
              <ExportCsvButton
                filename={`comissoes-${mes}.csv`}
                headers={[
                  'Clínica',
                  'Profissional',
                  'Atos',
                  'Produção (€)',
                  'Recebido (€)',
                  'Custo direto (€)',
                  'Comissão (€)',
                  'Estornos (€)',
                  'Comissão líquida (€)',
                  'Parte da clínica (€)',
                  'Comissão por receber hoje (€)',
                ]}
                rows={prodByDoctor.map(r => {
                  const d = doctorById.get(String(r._id));
                  const eur = (c: number) =>
                    (c / 100).toFixed(2).replace('.', ',');
                  const net = r.commissionCents + r.adjCommissionCents;
                  return [
                    clinicName.get(r.clinicId) ?? '—',
                    d?.name ?? '(profissional removido)',
                    String(r.n),
                    eur(r.producedCents),
                    eur(r.receivedCents),
                    eur(r.costCents),
                    eur(r.commissionCents),
                    eur(r.adjCommissionCents),
                    eur(net),
                    eur(r.receivedCents - net),
                    eur(r.pendingCents),
                  ];
                })}
              />
            </div>
          </div>
          {prodByDoctor.length === 0 ? (
            <p
              style={{
                margin: 0,
                padding: '20px',
                fontSize: '14px',
                color: '#6A7186',
              }}
            >
              Sem atos executados neste mês.
            </p>
          ) : (
            clinicTables.map(ct => (
              <div key={ct.id}>
                <p
                  style={{
                    margin: 0,
                    padding: '12px 20px 6px',
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#2743A6',
                    backgroundColor: '#F9FAFD',
                    borderBottom: '1px solid #EEF1F8',
                  }}
                >
                  {ct.name}
                </p>
                {doctorTable(ct.rows, ct.name)}
              </div>
            ))
          )}
          <p
            style={{
              margin: 0,
              padding: '10px 20px',
              fontSize: '12px',
              color: '#9AA1B4',
              backgroundColor: '#F9FAFD',
            }}
          >
            Comissões congeladas na execução de cada ato (base = valor cobrado −
            custo direto). Atos até 02/12/2026: a comissão conta no mês da
            execução; anulações de meses já fechados aparecem como estornos no
            mês em que foram feitas. Atos a partir de 03/12/2026: a comissão
            conta no mês em que o paciente paga, na proporção do que pagou;
            &quot;Por receber&quot; é a comissão de atos já feitos que ainda
            falta pagar (hoje). &quot;Recebido&quot; = pagamentos do mês divididos
            pelos atos de cada fatura; &quot;Parte da clínica&quot; = recebido −
            comissão a pagar. O recebido inclui as faturas do Dentoral de
            01/12/2026 (último dia no Dentoral), pelos médicos dos atos. Contas de teste não
            entram.
          </p>
        </div>
      )}

      {/* 2. Resumo por clínica */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: '12px',
        }}
      >
        {clinics.map(c => {
          const key = String(c._id);
          const prod = prodClinic.get(key);
          const inv = invClinic.get(key);
          const collect = collectClinic.get(key) ?? 0;
          const act = activity.get(key) ?? {};
          const done = act['completed'] ?? 0;
          const missed = (act['cancelled'] ?? 0) + (act['no-show'] ?? 0);
          const totalAppts = Object.values(act).reduce((s, n) => s + n, 0);
          // Base = realizadas + faltas; as marcações ainda por acontecer não contam
          const missRate = missRatePct(done, missed);
          return (
            <div key={key} style={card}>
              <div
                style={{
                  padding: '13px 20px',
                  borderBottom: '1px solid #EEF1F8',
                  fontSize: '14px',
                  fontWeight: 700,
                  color: '#1B2A6B',
                }}
              >
                {c.name}
              </div>
              <div
                style={{
                  padding: '14px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '7px',
                  fontSize: '14px',
                  color: '#3D4257',
                }}
              >
                <p style={{ margin: 0 }}>
                  Produção:{' '}
                  <strong style={{ color: '#1B2A6B' }}>
                    {formatCents(prod?.cents ?? 0)}
                  </strong>{' '}
                  ({prod?.n ?? 0} ato{(prod?.n ?? 0) === 1 ? '' : 's'})
                </p>
                <p style={{ margin: 0 }}>
                  Cobrado no mês:{' '}
                  <strong style={{ color: '#0F7B4D' }}>
                    {formatCents(inv?.cents ?? 0)}
                  </strong>{' '}
                  ({inv?.n ?? 0} cobrança{(inv?.n ?? 0) === 1 ? '' : 's'})
                </p>
                <p style={{ margin: 0 }}>
                  Por cobrar (atual):{' '}
                  <strong
                    style={{ color: collect > 0 ? '#8A5A00' : '#1B2A6B' }}
                  >
                    {formatCents(collect)}
                  </strong>
                </p>
                <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
                  Consultas: {done} realizadas · {missed} faltas/canceladas
                  {done + missed > 0 ? ` (${missRate}%)` : ''}
                  {totalAppts - done - missed > 0
                    ? ` · ${totalAppts - done - missed} ainda por acontecer`
                    : ''}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      <p style={{ margin: 0, fontSize: '12px', color: '#9AA1B4' }}>
        {clinics.map(c => clinicName.get(String(c._id))).join(' e ')} — mesma
        sociedade, relatórios separados por casa. Exportações e mais relatórios
        (produção por ato, recalls) chegam com os próximos módulos.
      </p>
    </div>
  );
}
