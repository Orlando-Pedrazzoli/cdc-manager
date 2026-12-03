// 📄 src/app/admin/relatorios/comissoes/page.tsx
// =============================================================================
// CDC Clínicas — Admin: Listagem detalhada de remuneração (Fase 1, E7)
// -----------------------------------------------------------------------------
// Pedido da Isabel: "listagens detalhadas do cálculo da remuneração dos
// médicos, onde deve aparecer o nº paciente, nome, categoria do tratamento,
// descrição da linha do tratamento, valor tratamento, valor custo, valor
// real, valor da remuneração".
//
// Colunas: Data · Nº proc. · Paciente · Categoria · Descrição · PVP ·
// Desconto · Valor cobrado · Custo · Valor real (base) · Regra · Remuneração
// Estornos do mês entram como linhas a negativo (fundo vermelho claro).
// Filtros: ?mes=YYYY-MM  ?medico=<id>  ?clinica=<id>. CSV por médico.
// Regra de fecho de mês: lib/commission-accounting.ts.
//
// 03/12/2026 (Victor): atos executados a partir de 03/12 dão comissão quando
// o paciente paga (lib/commission-on-payment.ts). Aparecem aqui como linhas
// de PAGAMENTO (data do pagamento, valor recebido, comissão dessa parte) e,
// por baixo de cada profissional, a lista "Comissão por receber" (hoje).
// Os atos até 02/12 continuam como antes (comissão no mês da execução).
// =============================================================================

import Link from 'next/link';
import mongoose from 'mongoose';
import { ChevronLeft, ChevronRight, FileDown } from 'lucide-react';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Procedure from '@/models/Procedure';
import CommissionAdjustment from '@/models/CommissionAdjustment';
import DoctorPayAdjustment from '@/models/DoctorPayAdjustment';
import Doctor from '@/models/Doctor';
import Patient from '@/models/Patient';
import { getActiveClinics } from '@/models/Clinic';
import { formatCents } from '@/lib/commissions';
import {
  lisbonMonthOf,
  monthBoundsUtc,
  shiftMonth,
  oldRuleCommissionMatch,
  adjustmentsMatch,
} from '@/lib/commission-accounting';
import {
  loadPaidCommissionMovements,
  loadPendingCommission,
  movementRow,
} from '@/lib/commission-on-payment-data';
import { ExportCsvButton } from '@/components/relatorios/ExportCsvButton';
import { processLabel } from '@/lib/domain';
import { payTotals, signedEuros } from '@/lib/pay-statement';
import {
  PayAdjustmentForm,
  RemovePayAdjustmentButton,
} from '@/components/relatorios/PayAdjustments';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Remuneração detalhada' };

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

const SOURCE_LABEL: Record<string, string> = {
  'treatment-override': 'Override do ato',
  'category-override': 'Override da categoria',
  'doctor-rate': 'Taxa base',
  'treatment-rate': 'Taxa do ato',
  'clinic-default': 'Default clínica',
};

function lisbonDate(d: Date): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  }).format(d);
}

interface Row {
  key: string;
  date: Date;
  processNumber: string;
  patientName: string;
  category: string;
  description: string;
  listPriceCents: number;
  discountCents: number;
  priceCents: number;
  costCents: number;
  baseCents: number;
  rule: string;
  commissionCents: number;
  isAdjustment: boolean;
  note: string | null;
}

export default async function ComissoesDetalhePage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string; medico?: string; clinica?: string }>;
}) {
  const sp = await searchParams;
  const session = await auth();
  if (!session?.user || session.user.role !== 'admin') return null;

  const current = lisbonMonthOf(new Date());
  const mes = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes ?? '')
    ? (sp.mes as string)
    : current;
  const [start, end] = monthBoundsUtc(mes);
  const [y, m] = mes.split('-').map(Number);
  const mesLabel = `${MONTH_NAMES[m - 1]} de ${y}`;
  const doctorFilter = mongoose.isValidObjectId(sp.medico ?? '')
    ? (sp.medico as string)
    : '';
  const clinicFilter = mongoose.isValidObjectId(sp.clinica ?? '')
    ? (sp.clinica as string)
    : '';

  await dbConnect();

  const extra: Record<string, unknown> = {};
  if (doctorFilter) extra.doctorId = new mongoose.Types.ObjectId(doctorFilter);
  if (clinicFilter) extra.clinicId = new mongoose.Types.ObjectId(clinicFilter);

  // 8.ª ronda/14: ajustes manuais ao pagamento. Valem para o médico e o mês,
  // sem clínica: só entram com o filtro em "Ambas". Nunca derrubam a página.
  const manualDocs = clinicFilter
    ? []
    : await DoctorPayAdjustment.find({
        month: mes,
        removedAt: null,
        ...(doctorFilter ? { doctorId: doctorFilter } : {}),
      })
        .sort({ createdAt: 1 })
        .lean()
        .catch(() => []);
  const manualByDoctor = new Map<
    string,
    { id: string; description: string; amountCents: number }[]
  >();
  for (const a of manualDocs) {
    const k = String(a.doctorId);
    const arr = manualByDoctor.get(k) ?? [];
    arr.push({
      id: String(a._id),
      description: a.description,
      amountCents: a.amountCents,
    });
    manualByDoctor.set(k, arr);
  }

  const [clinics, doctors, procedures, adjustments, movements, pending] = await Promise.all([
    getActiveClinics(),
    Doctor.find({}).select('name color excludeFromReports').sort({ name: 1 }).lean(),
    // Só os atos da regra antiga (até 02/12/2026); os novos entram ao receber
    Procedure.find(oldRuleCommissionMatch(start, end, extra))
      .sort({ doctorId: 1, executedAt: 1 })
      .lean(),
    CommissionAdjustment.find(adjustmentsMatch(start, end, extra))
      .sort({ doctorId: 1, effectiveAt: 1 })
      .lean(),
    loadPaidCommissionMovements({
      from: start,
      to: end,
      doctorId: doctorFilter || null,
      clinicId: clinicFilter || null,
    }),
    loadPendingCommission({
      doctorId: doctorFilter || null,
      clinicId: clinicFilter || null,
    }),
  ]);
  const movementRows = movements.map(movementRow);
  const pendingByDoctor = new Map<string, typeof pending>();
  for (const p of pending) {
    const k = String(p.proc.doctorId);
    const arr = pendingByDoctor.get(k) ?? [];
    arr.push(p);
    pendingByDoctor.set(k, arr);
  }

  const patientIds = Array.from(
    new Set([
      ...procedures.map(p => String(p.patientId)),
      ...adjustments.map(a => String(a.patientId)),
      ...movementRows.map(r => r.patientId),
      ...pending.map(p => String(p.proc.patientId)),
    ]),
  );
  const patients = await Patient.find({ _id: { $in: patientIds } })
    .select('name processNumber')
    .lean();
  const patientById = new Map(patients.map(p => [String(p._id), p]));
  const doctorById = new Map(doctors.map(d => [String(d._id), d]));

  // Linhas por médico
  const byDoctor = new Map<string, Row[]>();
  const push = (doctorId: string, row: Row) => {
    const arr = byDoctor.get(doctorId) ?? [];
    arr.push(row);
    byDoctor.set(doctorId, arr);
  };
  for (const p of procedures) {
    const pat = patientById.get(String(p.patientId));
    const listPrice = p.listPriceCents ?? p.priceCents;
    const rule =
      p.commissionMode === 'fixed'
        ? `Fixo ${formatCents(p.commissionFixedCents ?? 0)}`
        : `${Math.round(p.commissionRate * 10000) / 100}%${p.commissionSource ? ` · ${SOURCE_LABEL[p.commissionSource] ?? p.commissionSource}` : ''}`;
    push(String(p.doctorId), {
      key: `p-${String(p._id)}`,
      date: (p.executedAt ?? p.createdAt) as Date,
      processNumber: pat ? processLabel(pat.processNumber) : '—',
      patientName: pat?.name ?? '(paciente removido)',
      category: p.categorySnapshot ?? '—',
      description:
        p.nameSnapshot +
        (p.toothNumbers?.length
          ? ` (dentes ${p.toothNumbers.join(', ')})`
          : ''),
      listPriceCents: listPrice,
      discountCents: p.discountCents ?? 0,
      priceCents: p.priceCents,
      costCents: p.costCents ?? 0,
      baseCents: p.commissionBaseCents ?? p.priceCents,
      rule,
      commissionCents: p.commissionCents,
      isAdjustment: false,
      note:
        p.status === 'void'
          ? `Anulado após fecho (${p.voidedAt ? lisbonDate(p.voidedAt as Date) : ''})`
          : null,
    });
  }
  for (const a of adjustments) {
    const pat = patientById.get(String(a.patientId));
    push(String(a.doctorId), {
      key: `a-${String(a._id)}`,
      date: a.effectiveAt as Date,
      processNumber: pat ? processLabel(pat.processNumber) : '—',
      patientName: pat?.name ?? '(paciente removido)',
      category: a.categorySnapshot ?? '—',
      description: `ESTORNO — ${a.descriptionSnapshot}`,
      listPriceCents: a.priceCents,
      discountCents: 0,
      priceCents: a.priceCents,
      costCents: a.costCents,
      baseCents: a.commissionBaseCents,
      rule: a.reason === 'invoice-void' ? 'Nota de crédito' : 'Anulação',
      commissionCents: a.commissionCents,
      isAdjustment: true,
      note: a.originalExecutedAt
        ? `Ato de ${lisbonDate(a.originalExecutedAt as Date)}${a.note ? ` — ${a.note}` : ''}`
        : (a.note ?? null),
    });
  }

  for (const r of movementRows) {
    const pat = patientById.get(r.patientId);
    push(r.doctorId, {
      key: r.key,
      date: r.date,
      processNumber: pat ? processLabel(pat.processNumber) : '—',
      patientName: pat?.name ?? '(paciente removido)',
      category: r.category,
      description: r.description,
      listPriceCents: r.listPriceCents,
      discountCents: r.discountCents,
      priceCents: r.priceCents,
      costCents: r.costCents,
      baseCents: r.baseCents,
      rule: r.rule,
      commissionCents: r.commissionCents,
      isAdjustment: r.isAdjustment,
      note: r.note,
    });
  }
  for (const rows of byDoctor.values()) {
    rows.sort((a, b) => a.date.getTime() - b.date.getTime());
  }

  // Quem só tem ajustes manuais ou comissão por receber também aparece
  for (const k of [...manualByDoctor.keys(), ...pendingByDoctor.keys()]) {
    if (!byDoctor.has(k)) byDoctor.set(k, []);
  }
  // Contas de teste (Doctor.excludeFromReports) ficam fora desta listagem
  const testDoctorIds = new Set(
    doctors.filter(d => d.excludeFromReports).map(d => String(d._id)),
  );
  const doctorIds = Array.from(byDoctor.keys())
    .filter(id => !testDoctorIds.has(id))
    .sort((a, b) =>
    (doctorById.get(a)?.name ?? '').localeCompare(
      doctorById.get(b)?.name ?? '',
    ),
  );

  const eur = (c: number) => (c / 100).toFixed(2).replace('.', ',');
  const csvHeaders = [
    'Data',
    'Nº paciente',
    'Nome',
    'Categoria',
    'Descrição',
    'PVP (€)',
    'Desconto (€)',
    'Valor cobrado (€)',
    'Custo (€)',
    'Valor real (€)',
    'Regra',
    'Remuneração (€)',
    'Nota',
  ];
  const csvRow = (r: Row) => [
    lisbonDate(r.date),
    r.processNumber,
    r.patientName,
    r.category,
    r.description,
    eur(r.listPriceCents),
    eur(r.discountCents),
    eur(r.priceCents),
    eur(r.costCents),
    eur(r.baseCents),
    r.rule,
    eur(r.commissionCents),
    r.note ?? '',
  ];

  // --- estilos ---
  const card: React.CSSProperties = {
    backgroundColor: '#FFFFFF',
    border: '1px solid #EEF1F8',
    borderRadius: '14px',
    overflow: 'hidden',
  };
  const th: React.CSSProperties = {
    textAlign: 'left',
    padding: '8px 12px',
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
    color: '#6A7186',
    borderBottom: '1px solid #EEF1F8',
    whiteSpace: 'nowrap',
  };
  const thNum: React.CSSProperties = { ...th, textAlign: 'right' };
  const td: React.CSSProperties = {
    padding: '8px 12px',
    fontSize: '13px',
    color: '#1B2A6B',
    borderBottom: '1px solid #F4F6FB',
    verticalAlign: 'top',
  };
  const tdNum: React.CSSProperties = {
    ...td,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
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
  const qs = (over: Record<string, string>) => {
    const p = new URLSearchParams();
    const merged = {
      mes,
      medico: doctorFilter,
      clinica: clinicFilter,
      ...over,
    };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    return `/admin/relatorios/comissoes?${p.toString()}`;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div>
        <Link
          href={`/admin/relatorios?mes=${mes}`}
          style={{ fontSize: '13px', color: '#6A7186', textDecoration: 'none' }}
        >
          ← Relatórios
        </Link>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            marginTop: 6,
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
              Remuneração detalhada
            </h1>
            <p
              style={{ margin: '4px 0 0', fontSize: '14px', color: '#6A7186' }}
            >
              {mesLabel.charAt(0).toUpperCase() + mesLabel.slice(1)}
            </p>
          </div>
          <div
            style={{
              display: 'flex',
              gap: '6px',
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            {/* Filtros (links — sem JS) */}
            <Link
              href={qs({ clinica: '' })}
              style={{
                ...navBtn,
                ...(clinicFilter
                  ? {}
                  : { backgroundColor: '#2743A6', color: '#FFFFFF' }),
              }}
            >
              Ambas
            </Link>
            {clinics.map(c => (
              <Link
                key={String(c._id)}
                href={qs({ clinica: String(c._id) })}
                style={{
                  ...navBtn,
                  ...(clinicFilter === String(c._id)
                    ? { backgroundColor: '#2743A6', color: '#FFFFFF' }
                    : {}),
                }}
              >
                {c.name}
              </Link>
            ))}
            <span style={{ width: 8 }} />
            <Link
              href={qs({ mes: shiftMonth(mes, -1) })}
              style={navBtn}
              aria-label='Mês anterior'
            >
              <ChevronLeft size={16} />
            </Link>
            <Link
              href={qs({ mes: current })}
              style={{
                ...navBtn,
                backgroundColor: mes === current ? '#2743A6' : '#FFFFFF',
                color: mes === current ? '#FFFFFF' : '#1B2A6B',
              }}
            >
              Mês atual
            </Link>
            <Link
              href={qs({ mes: shiftMonth(mes, 1) })}
              style={navBtn}
              aria-label='Mês seguinte'
            >
              <ChevronRight size={16} />
            </Link>
          </div>
        </div>
      </div>

      {/* Filtro por médico */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        <Link
          href={qs({ medico: '' })}
          style={{
            ...navBtn,
            fontSize: '12px',
            padding: '6px 10px',
            ...(doctorFilter ? {} : { backgroundColor: '#EEF2FF' }),
          }}
        >
          Todos os profissionais
        </Link>
        {doctors.filter(d => !d.excludeFromReports).map(d => (
          <Link
            key={String(d._id)}
            href={qs({ medico: String(d._id) })}
            style={{
              ...navBtn,
              fontSize: '12px',
              padding: '6px 10px',
              ...(doctorFilter === String(d._id)
                ? { backgroundColor: '#EEF2FF' }
                : {}),
            }}
          >
            <span
              style={{
                display: 'inline-block',
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor: (d.color as string) ?? '#C7CEE0',
                marginRight: 6,
              }}
            />
            {d.name}
          </Link>
        ))}
      </div>

      {clinicFilter ? (
        <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
          Os ajustes manuais e o total a pagar só aparecem com o filtro em
          &quot;Ambas&quot;: o ajuste é do profissional, não de uma clínica.
        </p>
      ) : (
        <PayAdjustmentForm
          month={mes}
          monthLabel={mesLabel}
          doctors={doctors.filter(d => !d.excludeFromReports).map(d => ({ id: String(d._id), name: d.name }))}
          defaultDoctorId={doctorFilter}
        />
      )}

      {doctorIds.length === 0 && (
        <div
          style={{
            ...card,
            padding: '20px',
            fontSize: '14px',
            color: '#6A7186',
          }}
        >
          Sem atos nem estornos neste mês para os filtros escolhidos.
        </div>
      )}

      {doctorIds.map(docId => {
        const rows = byDoctor.get(docId) ?? [];
        const d = doctorById.get(docId);
        const sum = (f: (r: Row) => number) =>
          rows.reduce((s, r) => s + f(r), 0);
        const totalCommission = sum(r => r.commissionCents);
        const manual = manualByDoctor.get(docId) ?? [];
        const totals = payTotals(
          rows.map(r => r.commissionCents),
          manual.map(a => a.amountCents),
        );
        const pdfParams = new URLSearchParams({ mes, medico: docId });
        if (clinicFilter) pdfParams.set('clinica', clinicFilter);
        return (
          <div key={docId} style={card}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '12px 16px',
                borderBottom: '1px solid #EEF1F8',
              }}
            >
              <span
                style={{ fontSize: '14px', fontWeight: 700, color: '#1B2A6B' }}
              >
                <span
                  style={{
                    display: 'inline-block',
                    width: 9,
                    height: 9,
                    borderRadius: '50%',
                    backgroundColor: (d?.color as string) ?? '#C7CEE0',
                    marginRight: 8,
                  }}
                />
                {d?.name ?? '(profissional removido)'}
                <span
                  style={{
                    marginLeft: 10,
                    fontSize: '12px',
                    fontWeight: 500,
                    color: '#6A7186',
                  }}
                >
                  {rows.filter(r => !r.isAdjustment).length} linha(s)
                  {rows.some(r => r.isAdjustment)
                    ? ` · ${rows.filter(r => r.isAdjustment).length} estorno(s)`
                    : ''}
                </span>
              </span>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '12px' }}
              >
                <span
                  style={{
                    fontSize: '14px',
                    fontWeight: 700,
                    color: '#1B2A6B',
                  }}
                >
                  A pagar: {formatCents(totals.payableCents)}
                </span>
                <a
                  href={`/admin/relatorios/comissoes/pdf?${pdfParams.toString()}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    border: '1px solid #D8DEEF',
                    borderRadius: '8px',
                    padding: '6px 12px',
                    fontSize: '13px',
                    fontWeight: 600,
                    color: '#1B2A6B',
                    backgroundColor: '#FFFFFF',
                    textDecoration: 'none',
                  }}
                >
                  <FileDown size={14} /> Extrato PDF
                </a>
                <ExportCsvButton
                  filename={`remuneracao-${(d?.name ?? 'profissional').replace(/\s+/g, '-').toLowerCase()}-${mes}.csv`}
                  headers={csvHeaders}
                  rows={[
                    ...rows.map(csvRow),
                    ...manual.map(a => [
                      '', '', '', 'Ajuste manual', a.description,
                      '', '', '', '', '', 'Ajuste manual',
                      eur(a.amountCents), '',
                    ]),
                  ]}
                />
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  minWidth: 1100,
                }}
              >
                <thead>
                  <tr>
                    <th style={th}>Data</th>
                    <th style={th}>Nº</th>
                    <th style={th}>Paciente</th>
                    <th style={th}>Categoria</th>
                    <th style={th}>Descrição</th>
                    <th style={thNum}>PVP</th>
                    <th style={thNum}>Desc.</th>
                    <th style={thNum}>Cobrado</th>
                    <th style={thNum}>Custo</th>
                    <th style={thNum}>Valor real</th>
                    <th style={th}>Regra</th>
                    <th style={thNum}>Remuneração</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr
                      key={r.key}
                      style={{
                        backgroundColor: r.isAdjustment
                          ? '#FDF3F2'
                          : 'transparent',
                      }}
                    >
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>
                        {lisbonDate(r.date)}
                      </td>
                      <td style={td}>{r.processNumber}</td>
                      <td style={td}>{r.patientName}</td>
                      <td style={{ ...td, fontSize: '12px', color: '#6A7186' }}>
                        {r.category}
                      </td>
                      <td style={td}>
                        {r.description}
                        {r.note && (
                          <span
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              color: r.isAdjustment ? '#B3261E' : '#9AA1B4',
                            }}
                          >
                            {r.note}
                          </span>
                        )}
                      </td>
                      <td style={tdNum}>{formatCents(r.listPriceCents)}</td>
                      <td
                        style={{
                          ...tdNum,
                          color: r.discountCents > 0 ? '#0F7B4D' : '#9AA1B4',
                        }}
                      >
                        {r.discountCents > 0
                          ? `−${formatCents(r.discountCents)}`
                          : '—'}
                      </td>
                      <td style={tdNum}>{formatCents(r.priceCents)}</td>
                      <td style={tdNum}>{formatCents(r.costCents)}</td>
                      <td style={{ ...tdNum, fontWeight: 600 }}>
                        {formatCents(r.baseCents)}
                      </td>
                      <td
                        style={{
                          ...td,
                          fontSize: '12px',
                          color: '#6A7186',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {r.rule}
                      </td>
                      <td
                        style={{
                          ...tdNum,
                          fontWeight: 700,
                          color: r.commissionCents < 0 ? '#B3261E' : '#1B2A6B',
                        }}
                      >
                        {formatCents(r.commissionCents)}
                      </td>
                    </tr>
                  ))}
                  <tr style={{ backgroundColor: '#F8F9FD' }}>
                    <td style={{ ...td, fontWeight: 700 }} colSpan={5}>
                      Total
                    </td>
                    <td style={{ ...tdNum, fontWeight: 700 }}>
                      {formatCents(sum(r => r.listPriceCents))}
                    </td>
                    <td style={{ ...tdNum, fontWeight: 700 }}>
                      {formatCents(-sum(r => r.discountCents))}
                    </td>
                    <td style={{ ...tdNum, fontWeight: 700 }}>
                      {formatCents(sum(r => r.priceCents))}
                    </td>
                    <td style={{ ...tdNum, fontWeight: 700 }}>
                      {formatCents(sum(r => r.costCents))}
                    </td>
                    <td style={{ ...tdNum, fontWeight: 700 }}>
                      {formatCents(sum(r => r.baseCents))}
                    </td>
                    <td style={td} />
                    <td style={{ ...tdNum, fontWeight: 700 }}>
                      {formatCents(totalCommission)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            {manual.length > 0 && (
              <div
                style={{
                  padding: '12px 16px',
                  borderTop: '1px solid #EEF1F8',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.5px',
                    color: '#6A7186',
                  }}
                >
                  Ajustes manuais
                </span>
                {manual.map(a => (
                  <div
                    key={a.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      fontSize: '13px',
                      color: '#1B2A6B',
                    }}
                  >
                    <span style={{ flex: 1 }}>{a.description}</span>
                    <span
                      style={{
                        fontWeight: 700,
                        fontVariantNumeric: 'tabular-nums',
                        color: a.amountCents < 0 ? '#B3261E' : '#0F7B4D',
                      }}
                    >
                      {signedEuros(a.amountCents)}
                    </span>
                    <RemovePayAdjustmentButton id={a.id} />
                  </div>
                ))}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: 18,
                    marginTop: 4,
                    fontSize: '13px',
                    color: '#4A5169',
                  }}
                >
                  <span>Remuneração dos atos: {formatCents(totals.commissionCents)}</span>
                  <span>Ajustes: {signedEuros(totals.adjustmentsCents)}</span>
                  <strong style={{ color: '#1B2A6B' }}>
                    A pagar: {formatCents(totals.payableCents)}
                  </strong>
                </div>
              </div>
            )}
            {(pendingByDoctor.get(docId) ?? []).length > 0 && (
              <PendingList
                rows={(pendingByDoctor.get(docId) ?? []).map(p => {
                  const pat = patientById.get(String(p.proc.patientId));
                  return {
                    key: String(p.proc._id),
                    date: (p.proc.executedAt ?? p.proc.createdAt ?? start) as Date,
                    processNumber: pat ? processLabel(pat.processNumber) : '—',
                    patientName: pat?.name ?? '(paciente removido)',
                    description: p.proc.nameSnapshot,
                    priceCents: p.proc.priceCents,
                    receivedCents: p.receivedCents,
                    dueCents: p.dueCents,
                    invoiced: p.invoiced,
                    commissionCents: p.commissionCents,
                    pendingCents: p.pendingCents,
                  };
                })}
              />
            )}
          </div>
        );
      })}

      <p style={{ margin: 0, fontSize: '12px', color: '#9AA1B4' }}>
        Valor real = valor cobrado − custo direto (base da percentagem). Regras
        fixas pagam o valor acordado independentemente da base. Atos até
        02/12/2026: comissão no mês da execução; estornos são anulações, feitas
        neste mês, de atos de meses já fechados. Atos a partir de 03/12/2026
        (&quot;ao receber&quot;): cada pagamento recebido no mês dá a parte
        correspondente da comissão; nas linhas de pagamento, &quot;Cobrado&quot;
        é o valor recebido nesse dia. &quot;Comissão por receber&quot; mostra,
        hoje, os atos feitos que ainda falta pagar. Os ajustes manuais somam ou
        descontam ao total a pagar e não alteram a remuneração dos atos; não
        aparecem no painel do médico.
      </p>
    </div>
  );
}

// --- Comissão por receber (03/12/2026) ---------------------------------------

function PendingList({
  rows,
}: {
  rows: {
    key: string;
    date: Date;
    processNumber: string;
    patientName: string;
    description: string;
    priceCents: number;
    receivedCents: number;
    dueCents: number;
    invoiced: boolean;
    commissionCents: number;
    pendingCents: number;
  }[];
}) {
  const total = rows.reduce((s, r) => s + r.pendingCents, 0);
  const th: React.CSSProperties = {
    textAlign: 'left',
    padding: '6px 12px',
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
    color: '#8A5A00',
    whiteSpace: 'nowrap',
  };
  const thNum: React.CSSProperties = { ...th, textAlign: 'right' };
  const td: React.CSSProperties = {
    padding: '6px 12px',
    fontSize: '13px',
    color: '#1B2A6B',
    borderTop: '1px solid #F6E7C8',
  };
  const tdNum: React.CSSProperties = {
    ...td,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  };
  return (
    <div style={{ borderTop: '1px solid #EEF1F8', backgroundColor: '#FFFBF2' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 12,
          padding: '10px 16px 4px',
          fontSize: '13px',
          color: '#8A5A00',
        }}
      >
        <strong>Comissão por receber (hoje)</strong>
        <strong>{formatCents(total)}</strong>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 900 }}>
          <thead>
            <tr>
              <th style={th}>Data do ato</th>
              <th style={th}>Nº</th>
              <th style={th}>Paciente</th>
              <th style={th}>Ato</th>
              <th style={thNum}>Valor</th>
              <th style={thNum}>Recebido</th>
              <th style={thNum}>Falta pagar</th>
              <th style={thNum}>Comissão</th>
              <th style={thNum}>Por receber</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key}>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{lisbonDate(r.date)}</td>
                <td style={td}>{r.processNumber}</td>
                <td style={td}>{r.patientName}</td>
                <td style={td}>
                  {r.description}
                  {!r.invoiced && (
                    <span style={{ display: 'block', fontSize: '11px', color: '#B26A00' }}>
                      Ainda não cobrado no balcão
                    </span>
                  )}
                </td>
                <td style={tdNum}>{formatCents(r.priceCents)}</td>
                <td style={tdNum}>{formatCents(r.receivedCents)}</td>
                <td style={{ ...tdNum, fontWeight: 600, color: '#B3261E' }}>
                  {formatCents(r.dueCents)}
                </td>
                <td style={tdNum}>{formatCents(r.commissionCents)}</td>
                <td style={{ ...tdNum, fontWeight: 700, color: '#8A5A00' }}>
                  {formatCents(r.pendingCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
