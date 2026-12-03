// 📄 src/app/doutor/dashboard/page.tsx
// =============================================================================
// CDC Clínicas — Médico: O meu dia (dashboard)
// -----------------------------------------------------------------------------
// Server Component. TUDO aqui é filtrado pelo doctorId da SESSÃO — o médico
// vê apenas os seus próprios dados (RBAC de dados, além do RBAC de rota do
// proxy). Como os médicos trabalham NAS DUAS clínicas, a query cobre ambas
// e cada marcação indica onde é (badge Colombo/Buraca).
//
// Três blocos:
//   1. Destaque — consulta EM CURSO (in-progress) ou PRÓXIMO paciente
//      (checked-in primeiro: já está na sala de espera; senão o próximo
//      por hora)
//   2. KPIs do dia — total, concluídas, por atender, faltas/canceladas
//   3. Lista cronológica completa do dia
//
// Os cartões (destaque e lista) linkam para /doutor/consulta/[id] — o
// fluxo da consulta (iniciar → registar → concluir).
//
// Acrescentos desta iteração:
//   4. "O meu mês" — produção própria (sparkline 30 dias + comparação
//      honesta dia 1–N vs mês anterior) e comissão materializada dos
//      snapshots. APENAS do próprio médico — comissões de colegas nunca
//      saem daqui. Self-service que o Dentoral nunca deu.
//   5. "Consultas por fechar" — in-progress/checked-in de dias ANTERIORES
//      esquecidas abertas. Importante: a baixa de stock por BOM e a fila
//      de cobrança disparam no CONCLUIR — consulta esquecida = stock e
//      cobrança errados. Alerta âmbar acionável.
//   6. <AutoRefresh/> — a página vive aberta entre consultas.
//   7. Mobile (set. 2026): destaque em primeiro, KPIs na faixa HojeStrip,
//      linhas .cdc-line (pastilhas descem para 2.ª linha no telemóvel) —
//      o médico consulta isto no telemóvel entre consultas.
// =============================================================================

import { MarkNoShowButton } from '@/components/clinico/CloseConsultationModal';
import { getDoctorDocumentAlerts } from '@/lib/management-alerts-data';
import { ManagementAlertsBox } from '@/components/prazos/ManagementAlertsBox';
import Link from 'next/link';
import mongoose from 'mongoose';
import AutoRefresh from '@/components/ui/AutoRefresh';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Appointment, { type AppointmentStatus } from '@/models/Appointment';
import Patient from '@/models/Patient';
import Procedure from '@/models/Procedure';
import Invoice from '@/models/Invoice';
import CommissionAdjustment from '@/models/CommissionAdjustment';
import ClinicalRecord from '@/models/ClinicalRecord';
import Doctor from '@/models/Doctor';
import { anamnesisStatus } from '@/lib/anamnesis';
import {
  adjustmentsMatch,
  producedProceduresMatch,
  OLD_RULE_COMMISSION_SUM,
} from '@/lib/commission-accounting';
import {
  loadPaidCommissionMovements,
  loadPendingCommission,
} from '@/lib/commission-on-payment-data';
import TreatmentType from '@/models/TreatmentType';
import { getActiveClinics } from '@/models/Clinic';
import { clinicBadgeMap } from '@/lib/branding';
import {
  lisbonToUtc,
  todayLisbon,
  minToHhmm,
  dateRange,
} from '@/lib/availability';
import { formatCents } from '@/lib/commissions';
import { buildGreeting } from '@/lib/greeting';

import { HojeStrip } from '@/components/dashboard/HojeStrip';
import { PrivateValues } from '@/components/dashboard/PrivateValues';

export const dynamic = 'force-dynamic';

// --- Labels e cores por estado (inline SEMPRE — convenção do projeto) --------
const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente',
  confirmed: 'Confirmada',
  'checked-in': 'Em espera',
  'in-progress': 'Em curso',
  completed: 'Concluída',
  cancelled: 'Cancelada',
  'no-show': 'Falta',
};

const STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  pending: { bg: '#FFF4DE', fg: '#8A5A00' },
  confirmed: { bg: '#E4EBFF', fg: '#2743A6' },
  'checked-in': { bg: '#E0F5EA', fg: '#0F7B4D' },
  'in-progress': { bg: '#1B2A6B', fg: '#FFFFFF' },
  completed: { bg: '#EAECF3', fg: '#3D4257' },
  cancelled: { bg: '#F6E4E3', fg: '#B3261E' },
  'no-show': { bg: '#F6E4E3', fg: '#B3261E' },
};

/** Instante UTC → minutos do dia na parede de Lisboa (mesmo helper da agenda) */
function utcToLisbonMin(d: Date): number {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(d)) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return (Number(p.hour) % 24) * 60 + Number(p.minute);
}

type DayAppointment = {
  id: string;
  startMin: number;
  endMin: number;
  status: AppointmentStatus;
  patientLabel: string;
  processNumber: string;
  treatmentName: string;
  clinicSlug: string;
  isUrgent: boolean;
  /** E19: 'missing' | 'expired' | 'unreviewed' | 'ok' */
  anamnesis: string;
  clinicName: string;
  notes: string | null;
  /** 6.ª ronda/06: hora a que a receção "lançou" o paciente (ms) */
  checkedInAtMs: number | null;
};

function Badge({
  bg,
  fg,
  children,
}: {
  bg: string;
  fg: string;
  children: React.ReactNode;
}) {
  return (
    <span
      style={{
        display: 'inline-block',
        borderRadius: '999px',
        padding: '2px 10px',
        fontSize: '12px',
        fontWeight: 700,
        backgroundColor: bg,
        color: fg,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

export default async function DoctorDashboardPage() {
  const session = await auth();
  const doctorId = session?.user?.doctorId;

  // Conta doctor sem doctorId associado = configuração errada (o seed/admin
  // cria sempre a ligação User.doctorId). Falhar com mensagem clara.
  if (!doctorId) {
    return (
      <div
        style={{
          backgroundColor: '#F6E4E3',
          border: '1px solid #E5B9B5',
          borderRadius: '12px',
          padding: '20px 24px',
          color: '#B3261E',
          fontSize: '14px',
        }}
      >
        A sua conta não está associada a nenhuma ficha de médico. Contacte a
        administração da clínica.
      </div>
    );
  }

  await dbConnect();

  const today = todayLisbon();
  const dayStartUtc = lisbonToUtc(today, 0);
  const dayEndUtc = lisbonToUtc(today, 24 * 60);

  // --- Janelas do "O meu mês" (mesma comparação honesta 1–N da admin) -------
  const [y, m, d] = today.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  const monthStart = lisbonToUtc(`${y}-${pad(m)}-01`, 0);
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const prevMonthDays = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
  const prevD = Math.min(d, prevMonthDays); // clamp fim de mês (31→28/29/30)
  const prevStart = lisbonToUtc(`${prevY}-${pad(prevM)}-01`, 0);
  const prevEnd = lisbonToUtc(`${prevY}-${pad(prevM)}-${pad(prevD)}`, 24 * 60);
  const spark30StartStr = new Date(Date.UTC(y, m - 1, d - 29))
    .toISOString()
    .slice(0, 10);
  const spark30Start = lisbonToUtc(spark30StartStr, 0);

  // Marcações de HOJE do médico, nas duas clínicas, todos os estados —
  // canceladas/faltas aparecem esbatidas na lista (contexto do dia completo)
  const [
    appointments,
    clinics,
    monthAgg,
    prevAgg,
    sparkAgg,
    staleRaw,
    monthAdjAgg,
  ] = await Promise.all([
    Appointment.find({
      doctorId,
      startAt: { $gte: dayStartUtc, $lt: dayEndUtc },
    })
      .sort({ startAt: 1 })
      .lean(),
    getActiveClinics(),
    // Produção e comissão do PRÓPRIO médico: mês corrente até hoje.
    // Snapshots imutáveis (priceCents/commissionCents congelados na
    // execução) — somar sem recalcular, como nos relatórios.
    Procedure.aggregate<{
      _id: null;
      cents: number;
      comm: number;
      n: number;
    }>([
      {
        $match: {
          doctorId: new mongoose.Types.ObjectId(doctorId),
          status: { $in: ['completed', 'invoiced'] },
          executedAt: { $gte: monthStart, $lt: dayEndUtc },
        },
      },
      {
        $group: {
          _id: null,
          cents: { $sum: '$priceCents' },
          // 03/12/2026: só a regra antiga; os atos novos contam ao receber
          comm: OLD_RULE_COMMISSION_SUM,
          n: { $sum: 1 },
        },
      },
    ]),
    // Mesmo intervalo de dias (1–N) do mês anterior
    Procedure.aggregate<{ _id: null; cents: number }>([
      {
        $match: producedProceduresMatch(prevStart, prevEnd, {
          doctorId: new mongoose.Types.ObjectId(doctorId),
        }),
      },
      { $group: { _id: null, cents: { $sum: '$priceCents' } } },
    ]),
    // Produção diária (dia civil Lisboa): últimos 30 dias para o gráfico E
    // o mês inteiro para a lista "Produção por dia". Auditoria 3 (03/12): a
    // 31 de um mês, o dia 1 ficava fora dos 30 dias e desaparecia da lista,
    // embora continuasse no total do mês — começa no que vier primeiro.
    Procedure.aggregate<{ _id: string; cents: number; n: number }>([
      {
        $match: {
          doctorId: new mongoose.Types.ObjectId(doctorId),
          status: { $in: ['completed', 'invoiced'] },
          executedAt: {
            $gte: monthStart < spark30Start ? monthStart : spark30Start,
            $lt: dayEndUtc,
          },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$executedAt',
              timezone: 'Europe/Lisbon',
            },
          },
          cents: { $sum: '$priceCents' },
          n: { $sum: 1 },
        },
      },
    ]),
    // Consultas de dias ANTERIORES esquecidas abertas — stock e cobrança
    // só disparam no concluir; isto é dívida operacional a fechar
    Appointment.find({
      doctorId,
      startAt: { $lt: dayStartUtc },
      status: { $in: ['in-progress', 'checked-in'] },
    })
      .sort({ startAt: -1 })
      .limit(6)
      .lean(),
    // Fase 1: estornos de comissão com efeito este mês (anulações de atos
    // de meses já fechados) — o médico vê a comissão LÍQUIDA
    CommissionAdjustment.aggregate<{ _id: null; comm: number; n: number }>([
      {
        $match: adjustmentsMatch(monthStart, dayEndUtc, {
          doctorId: new mongoose.Types.ObjectId(doctorId),
        }),
      },
      {
        $group: {
          _id: null,
          comm: { $sum: '$commissionCents' },
          n: { $sum: 1 },
        },
      },
    ]),
  ]);

  // Comissão ao receber (Victor, 03/12/2026): pagamentos do mês e o que
  // falta receber de atos já feitos
  const [paidMovements, pendingRows] = await Promise.all([
    loadPaidCommissionMovements({ from: monthStart, to: dayEndUtc, doctorId }),
    loadPendingCommission({ doctorId }),
  ]);
  const monthPaidComm = paidMovements.reduce((s, m) => s + m.commissionCents, 0);
  const pendingTotal = pendingRows.reduce((s, r) => s + r.pendingCents, 0);
  const pendingPatients = pendingRows.length
    ? await Patient.find({
        _id: { $in: [...new Set(pendingRows.map(r => String(r.proc.patientId)))] },
      })
        .select('name')
        .lean()
    : [];
  const pendingPatientName = new Map(
    pendingPatients.map(p => [String(p._id), p.name as string]),
  );

  const clinicById = new Map(
    clinics.map(c => [String(c._id), { slug: c.slug, name: c.name }]),
  );
  const badgeBySlug = clinicBadgeMap(clinics);

  const patientIds = [
    ...new Set([...appointments, ...staleRaw].map(a => String(a.patientId))),
  ];
  const treatmentIds = [
    ...new Set(appointments.map(a => String(a.treatmentTypeId))),
  ];

  const [patients, treatments] = await Promise.all([
    Patient.find({ _id: { $in: patientIds } })
      .select('name processNumber')
      .lean(),
    TreatmentType.find({ _id: { $in: treatmentIds } })
      .select('name')
      .lean(),
  ]);

  const patientById = new Map(
    patients.map(p => [
      String(p._id),
      { name: p.name, processNumber: String(p.processNumber ?? '') },
    ]),
  );
  const treatmentById = new Map(treatments.map(t => [String(t._id), t.name]));

  // E19: estado da anamnese de cada paciente do dia
  const records = patientIds.length
    ? await ClinicalRecord.find({ patientId: { $in: patientIds } })
        .select('patientId questionnaire')
        .lean()
    : [];
  const anamnesisByPatient = new Map(
    records.map(r => [
      String(r.patientId),
      anamnesisStatus(r.questionnaire ?? null).state,
    ]),
  );

  const day: DayAppointment[] = appointments.map(a => {
    const p = patientById.get(String(a.patientId));
    const clinic = clinicById.get(String(a.clinicId));
    return {
      id: String(a._id),
      startMin: utcToLisbonMin(a.startAt),
      endMin: utcToLisbonMin(a.endAt),
      status: a.status as AppointmentStatus,
      patientLabel: p?.name ?? '(paciente removido)',
      processNumber: p?.processNumber ?? '',
      treatmentName: treatmentById.get(String(a.treatmentTypeId)) ?? '—',
      clinicSlug: clinic?.slug ?? '',
      isUrgent: !!a.isUrgent,
      anamnesis: anamnesisByPatient.get(String(a.patientId)) ?? 'missing',
      clinicName: clinic?.name ?? '—',
      notes: (a.note as string | null) ?? null,
      checkedInAtMs: a.checkedInAt ? new Date(a.checkedInAt).getTime() : null,
    };
  });

  // --- Derivados para o destaque e KPIs --------------------------------------
  const nowMin = utcToLisbonMin(new Date());

  const inProgress = day.find(a => a.status === 'in-progress') ?? null;
  // Próximo: quem JÁ FEZ check-in tem prioridade (está à espera na receção);
  // senão, a próxima marcação ativa por hora
  const nextUp =
    day.find(a => a.status === 'checked-in') ??
    day.find(
      a =>
        (a.status === 'pending' || a.status === 'confirmed') &&
        a.endMin > nowMin,
    ) ??
    null;

  // 6.ª ronda/06 (Victor, nov. 2026): pacientes que a receção já "lançou"
  // (Chegou — enviar ao médico), por ordem de chegada. O médico "puxa" o
  // paciente daqui: abre a consulta, que pede a anamnese se faltar.
  const waiting = day
    .filter(a => a.status === 'checked-in')
    .sort(
      (a, b) =>
        (a.checkedInAtMs ?? Number.MAX_SAFE_INTEGER) -
        (b.checkedInAtMs ?? Number.MAX_SAFE_INTEGER),
    );
  const nowMs = new Date().getTime();
  // 02/12/2026 (Victor): "Marcar falta" — consulta por iniciar, já depois
  // da hora marcada (a ação no servidor volta a verificar)
  const canMarkNoShow = (a: DayAppointment) =>
    (a.status === 'pending' ||
      a.status === 'confirmed' ||
      a.status === 'checked-in') &&
    a.startMin <= nowMin;

  const active = day.filter(a => !['cancelled', 'no-show'].includes(a.status));
  const completedCount = day.filter(a => a.status === 'completed').length;
  const missedCount = day.filter(a =>
    ['cancelled', 'no-show'].includes(a.status),
  ).length;
  const remainingCount = active.length - completedCount - (inProgress ? 1 : 0);

  const rawDate = new Intl.DateTimeFormat('pt-PT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  }).format(new Date());
  // Capitalizar SÓ a primeira letra — textTransform:'capitalize' capitalizava
  // palavra a palavra ("Segunda-Feira, 3 De Agosto"), errado em português
  const dateLabel = rawDate.charAt(0).toUpperCase() + rawDate.slice(1);

  const highlight = inProgress ?? nextUp;

  // --- O meu mês -------------------------------------------------------------
  const monthCents = monthAgg[0]?.cents ?? 0;
  // E18: objetivo mensal definido pela administração na ficha do médico
  const doctorDoc = await Doctor.findById(doctorId)
    .select('monthlyGoalCents name')
    .lean();
  // Saudação pela hora de Lisboa + nome da ficha do médico ("Dra. Marta");
  // o <AutoRefresh/> re-renderiza a página, por isso muda sozinha ao longo do dia
  const greeting = buildGreeting(doctorDoc?.name ?? session?.user?.name);
  const goalCents = doctorDoc?.monthlyGoalCents ?? null;
  const goalPct =
    goalCents && goalCents > 0
      ? Math.min(100, Math.round((monthCents / goalCents) * 100))
      : null;
  // Ritmo esperado: dia do mês / dias do mês
  const monthDays = new Date(
    Number(today.slice(0, 4)),
    Number(today.slice(5, 7)),
    0,
  ).getDate();
  const expectedPct = Math.round(
    (Number(today.slice(8, 10)) / monthDays) * 100,
  );
  const monthAdjComm = monthAdjAgg[0]?.comm ?? 0;
  const monthAdjN = monthAdjAgg[0]?.n ?? 0;
  const monthComm = (monthAgg[0]?.comm ?? 0) + monthPaidComm + monthAdjComm;
  const monthN = monthAgg[0]?.n ?? 0;
  const prevCents = prevAgg[0]?.cents ?? 0;
  const deltaUp = monthCents >= prevCents;
  const sparkByDay = new Map(sparkAgg.map(r => [r._id, r.cents] as const));
  const spark = dateRange(spark30StartStr, today).map(
    ds => sparkByDay.get(ds) ?? 0,
  );
  const sparkMax = Math.max(...spark);
  // Primeiro dia (Victor, 02/12/2026, ponto 03): "mostrar também a produção
  // individual de cada dia". Os valores já eram calculados (barras sem
  // número); agora há a lista: hoje e cada dia do mês com produção.
  const monthPrefix = today.slice(0, 7);
  const dayRows = sparkAgg
    .filter(r => r._id.startsWith(monthPrefix) && (r.cents > 0 || r._id === today))
    .sort((a, b) => b._id.localeCompare(a._id));
  const todayRow = sparkAgg.find(r => r._id === today);
  const dayLabelFmt = (ds: string) =>
    ds === today
      ? 'Hoje'
      : new Intl.DateTimeFormat('pt-PT', {
          weekday: 'short',
          day: '2-digit',
          month: '2-digit',
          timeZone: 'UTC',
        }).format(new Date(`${ds}T12:00:00Z`));

  // --- Consultas por fechar (dias anteriores) --------------------------------
  const staleDateFmt = new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Europe/Lisbon',
  });
  const stale = staleRaw.map(a => {
    const p = patientById.get(String(a.patientId));
    const clinic = clinicById.get(String(a.clinicId));
    return {
      id: String(a._id),
      dateLabel: staleDateFmt.format(a.startAt as Date),
      time: minToHhmm(utcToLisbonMin(a.startAt as Date)),
      patientLabel: p?.name ?? '(paciente removido)',
      clinicSlug: clinic?.slug ?? '',
      isUrgent: !!a.isUrgent,
      status: a.status as AppointmentStatus,
    };
  });

  // 8.ª ronda/16: "alerta 30 dias antes de expirar, visível para o médico e
  // para a gestão" — o médico não tem acesso à página de prazos, por isso
  // os avisos vão sem ligação
  const documentAlerts = (
    await getDoctorDocumentAlerts(doctorId).catch(err => {
      console.error('[doutor] avisos de documentos indisponíveis', err);
      return [];
    })
  ).map(a => ({
    ...a,
    href: null,
    text: `${a.text} Fale com a gestão para atualizar.`,
  }));

  // Pedido do Victor (30/11): a fatura anulada hoje aparece ao médico dos
  // atos, "para ele acompanhar". Só as linhas dos atos do próprio médico.
  const voidedInvoices = await Invoice.find({
    status: 'voided',
    voidedAt: { $gte: dayStartUtc, $lt: dayEndUtc },
  })
    .select('patientId lines voidedAt voidReason')
    .sort({ voidedAt: -1 })
    .lean();
  const voidedProcIds = voidedInvoices.flatMap(i =>
    i.lines.map(l => l.procedureId),
  );
  const ownVoidedProcs = voidedProcIds.length
    ? new Set(
        (
          await Procedure.find({ _id: { $in: voidedProcIds }, doctorId })
            .select('_id')
            .lean()
        ).map(p => String(p._id)),
      )
    : new Set<string>();
  const voidedForDoctor = voidedInvoices
    .map(i => ({
      id: String(i._id),
      patientId: String(i.patientId),
      voidedAt: i.voidedAt,
      reason: i.voidReason ?? null,
      lines: i.lines.filter(l => ownVoidedProcs.has(String(l.procedureId))),
    }))
    .filter(i => i.lines.length > 0);
  const voidedPatientName = new Map(
    voidedForDoctor.length
      ? (
          await Patient.find({
            _id: { $in: voidedForDoctor.map(i => i.patientId) },
          })
            .select('name')
            .lean()
        ).map(p => [String(p._id), p.name] as const)
      : [],
  );

  return (
    <div className='cdc-dash'>
      {/* A página vive aberta entre consultas — dados frescos sem F5 */}
      {/* 6.ª ronda/06: 20 s — o paciente lançado pela receção aparece logo */}
      <AutoRefresh intervalMs={20_000} />
      {/* 8.ª ronda/16: documentos do próprio médico a expirar ou vencidos */}
      <ManagementAlertsBox
        alerts={documentAlerts}
        title='Os seus documentos'
        emptyText={null}
        footerHref={null}
      />
      {voidedForDoctor.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #F1D5D2',
            borderRadius: '14px',
            overflow: 'hidden',
          }}
        >
          <p
            style={{
              margin: 0,
              padding: '12px 18px',
              borderBottom: '1px solid #F1D5D2',
              fontSize: '14px',
              fontWeight: 700,
              color: '#B3261E',
            }}
          >
            Faturas anuladas hoje ({voidedForDoctor.length})
          </p>
          {voidedForDoctor.map(inv => (
            <div
              key={inv.id}
              style={{
                padding: '10px 18px',
                borderBottom: '1px solid #F4F6FB',
                fontSize: '13px',
                color: '#1B2A6B',
              }}
            >
              <strong>{voidedPatientName.get(inv.patientId) ?? '—'}</strong>
              {' · '}
              {inv.lines.map(l => l.description).join(', ')}
              {inv.reason && (
                <span style={{ display: 'block', color: '#6A7186', fontSize: '12px' }}>
                  Motivo: {inv.reason}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {/* Cabeçalho */}
      <div>
        <h1
          style={{
            margin: 0,
            fontSize: '22px',
            fontWeight: 700,
            color: '#1B2A6B',
          }}
        >
          {greeting}
        </h1>
        <p
          style={{
            margin: '4px 0 0',
            fontSize: '14px',
            color: '#6A7186',
          }}
        >
          O meu dia · {dateLabel}
        </p>
      </div>

      {/* 6.ª ronda/06: sala de espera — quem a receção já enviou */}
      {waiting.length > 0 && (
        <div
          style={{
            backgroundColor: '#F1FBF5',
            border: '1.5px solid #8FD3AC',
            borderRadius: '14px',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '12px 20px',
              borderBottom: '1px solid #CDEBD9',
              fontSize: '14px',
              fontWeight: 700,
              color: '#0F7B4D',
            }}
          >
            Na sala de espera · {waiting.length}
          </div>
          {waiting.map(w => {
            const waitedMin =
              w.checkedInAtMs != null
                ? Math.max(0, Math.round((nowMs - w.checkedInAtMs) / 60000))
                : null;
            return (
              <div
                key={w.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  flexWrap: 'wrap',
                  padding: '12px 20px',
                  borderBottom: '1px solid #E2F3E9',
                }}
              >
                <div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: '16px',
                      fontWeight: 700,
                      color: '#1B2A6B',
                    }}
                  >
                    {w.patientLabel}
                    {w.isUrgent && (
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: '12px',
                          fontWeight: 700,
                          color: '#B3261E',
                        }}
                      >
                        URGÊNCIA
                      </span>
                    )}
                  </p>
                  <p style={{ margin: '2px 0 0', fontSize: '13px', color: '#3D4257' }}>
                    Marcado para as {minToHhmm(w.startMin)} · {w.treatmentName}{' '}
                    · {w.clinicName}
                    {waitedMin != null &&
                      ` · à espera há ${waitedMin} min`}
                    {(w.anamnesis === 'missing' || w.anamnesis === 'expired') &&
                      ' · anamnese por preencher'}
                  </p>
                </div>
                <Link
                  href={`/doutor/consulta/${w.id}`}
                  style={{
                    padding: '10px 18px',
                    borderRadius: '10px',
                    backgroundColor: '#0F7B4D',
                    color: '#FFFFFF',
                    fontSize: '14px',
                    fontWeight: 700,
                    textDecoration: 'none',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Chamar paciente
                </Link>
              </div>
            );
          })}
        </div>
      )}

      {/* Destaque: consulta em curso / próximo paciente */}
      {highlight && (
        <Link
          href={`/doutor/consulta/${highlight.id}`}
          style={{
            backgroundColor: inProgress ? '#1B2A6B' : '#FFFFFF',
            border: inProgress ? 'none' : '1px solid #D8DEEF',
            borderRadius: '14px',
            padding: '20px 24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            flexWrap: 'wrap',
            textDecoration: 'none',
            cursor: 'pointer',
          }}
        >
          <div>
            <p
              style={{
                margin: 0,
                fontSize: '12px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.8px',
                color: inProgress ? '#8FA0DC' : '#6A7186',
              }}
            >
              {inProgress
                ? 'Consulta em curso'
                : highlight.status === 'checked-in'
                  ? 'Paciente em espera'
                  : 'Próximo paciente'}
            </p>
            <p
              style={{
                margin: '6px 0 2px',
                fontSize: '19px',
                fontWeight: 700,
                color: inProgress ? '#FFFFFF' : '#1B2A6B',
              }}
            >
              {highlight.patientLabel}
              {highlight.processNumber && (
                <span
                  style={{
                    marginLeft: '8px',
                    fontSize: '13px',
                    fontWeight: 500,
                    color: inProgress ? '#8FA0DC' : '#6A7186',
                  }}
                >
                  Proc. {highlight.processNumber}
                </span>
              )}
            </p>
            <p
              style={{
                margin: 0,
                fontSize: '14px',
                color: inProgress ? '#C9D4FF' : '#3D4257',
              }}
            >
              {minToHhmm(highlight.startMin)}–{minToHhmm(highlight.endMin)} ·{' '}
              {highlight.treatmentName} · {highlight.clinicName}
            </p>
          </div>
          <Badge
            bg={STATUS_STYLE[highlight.status]?.bg ?? '#EAECF3'}
            fg={STATUS_STYLE[highlight.status]?.fg ?? '#3D4257'}
          >
            {STATUS_LABEL[highlight.status] ?? highlight.status}
          </Badge>
        </Link>
      )}

      {/* Consultas de dias anteriores esquecidas abertas — fechar liberta a
          baixa de stock e a fila de cobrança. Só aparece quando existem. */}
      {stale.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFF9EC',
            border: '1px solid #F0DCB0',
            borderRadius: '14px',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '12px 20px',
              borderBottom: '1px solid #F0DCB0',
              fontSize: '14px',
              fontWeight: 700,
              color: '#8A5A00',
            }}
          >
            Consultas por fechar
            <span
              style={{
                marginLeft: '8px',
                fontSize: '12px',
                fontWeight: 500,
                color: '#8A5A00',
              }}
            >
              — de dias anteriores; concluir regulariza o registo clínico, o
              stock e a cobrança
            </span>
          </div>
          {stale.map((s, i) => {
            const cl = badgeBySlug[s.clinicSlug] ?? {
              bg: '#EAECF3',
              fg: '#3D4257',
              label: '—',
            };
            return (
              <Link
                key={s.id}
                href={`/doutor/consulta/${s.id}`}
                className='cdc-line'
                style={{
                  padding: '10px 20px',
                  borderTop: i === 0 ? 'none' : '1px solid #F5EBD2',
                  textDecoration: 'none',
                }}
              >
                <span
                  style={{
                    fontVariantNumeric: 'tabular-nums',
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#8A5A00',
                    width: 92,
                    flexShrink: 0,
                  }}
                >
                  {s.dateLabel} · {s.time}
                </span>
                <span
                  className='cdc-line-main'
                  style={{
                    fontSize: '14px',
                    fontWeight: 600,
                    color: '#1B2A6B',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {s.patientLabel}
                </span>
                <span className='cdc-line-meta'>
                  <Badge bg={cl.bg} fg={cl.fg}>
                    {cl.label}
                  </Badge>
                  <span
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: '#8A5A00',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Retomar
                  </span>
                </span>
              </Link>
            );
          })}
        </div>
      )}

      {/* KPIs do dia — faixa única (6→3→2 colunas), sem caixa por número */}
      <HojeStrip
        items={[
          { label: 'Consultas hoje', value: String(active.length) },
          {
            label: 'Concluídas',
            value: String(completedCount),
            tone: completedCount > 0 ? 'good' : undefined,
          },
          {
            label: 'Por atender',
            value: String(Math.max(remainingCount, 0)),
            tone: remainingCount > 0 ? 'info' : undefined,
          },
          {
            label: 'Faltas / canceladas',
            value: String(missedCount),
            tone: missedCount > 0 ? 'bad' : undefined,
          },
        ]}
      />

      {/* O meu mês — produção e comissão do PRÓPRIO médico (snapshots) */}
      {/* 01/12: valores ocultos por omissão — o paciente não os vê no ecrã */}
      <PrivateValues label='Os meus valores do mês'>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '12px',
        }}
      >
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '14px 18px',
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: '26px',
              fontWeight: 700,
              color: '#1B2A6B',
              lineHeight: 1.1,
            }}
          >
            {formatCents(monthCents)}
          </p>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6A7186' }}>
            A minha produção este mês · {monthN} {monthN === 1 ? 'ato' : 'atos'}
          </p>
          <p
            style={{
              margin: '4px 0 0',
              fontSize: '12px',
              color: deltaUp ? '#0F7B4D' : '#B3261E',
              fontWeight: 600,
            }}
          >
            {deltaUp ? '▲' : '▼'} vs {formatCents(prevCents)} no mesmo período
            do mês passado
          </p>
          {goalCents != null && goalCents > 0 && goalPct != null && (
            <div style={{ marginTop: 10 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '12px',
                  color: '#6A7186',
                  marginBottom: 4,
                }}
              >
                <span>
                  Objetivo do mês: <strong>{formatCents(goalCents)}</strong>
                </span>
                <span
                  style={{
                    fontWeight: 700,
                    color:
                      goalPct >= 100
                        ? '#0F7B4D'
                        : goalPct >= expectedPct
                          ? '#2743A6'
                          : '#B26A00',
                  }}
                >
                  {goalPct}%
                </span>
              </div>
              <div
                style={{
                  position: 'relative',
                  height: 10,
                  borderRadius: 999,
                  backgroundColor: '#EEF1F8',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${goalPct}%`,
                    height: '100%',
                    borderRadius: 999,
                    backgroundColor:
                      goalPct >= 100
                        ? '#0F7B4D'
                        : goalPct >= expectedPct
                          ? '#2743A6'
                          : '#E0A100',
                  }}
                />
                {/* marca do ritmo esperado (dia do mês) */}
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: `${expectedPct}%`,
                    width: 2,
                    backgroundColor: '#1B2A6B',
                    opacity: 0.5,
                  }}
                  title={`Ritmo esperado hoje: ${expectedPct}%`}
                />
              </div>
              <p
                style={{
                  margin: '4px 0 0',
                  fontSize: '11px',
                  color: '#9AA1B4',
                }}
              >
                {goalPct >= 100
                  ? 'Objetivo atingido'
                  : `Faltam ${formatCents(goalCents - monthCents)} · ritmo esperado hoje ${expectedPct}%`}
              </p>
            </div>
          )}
          {sparkMax > 0 && (
            <svg
              viewBox={`0 0 ${spark.length * 5} 30`}
              preserveAspectRatio='none'
              style={{
                display: 'block',
                width: '100%',
                height: '30px',
                marginTop: '8px',
              }}
              aria-hidden='true'
            >
              {spark.map((v, i) => {
                const h =
                  v > 0 ? Math.max(2, Math.round((v / sparkMax) * 28)) : 1;
                const isToday = i === spark.length - 1;
                return (
                  <rect
                    key={i}
                    x={i * 5}
                    y={30 - h}
                    width={4}
                    height={h}
                    rx={1}
                    fill={v === 0 ? '#E8EBF4' : isToday ? '#0F7B4D' : '#2743A6'}
                  />
                );
              })}
            </svg>
          )}
          {/* Primeiro dia/03: produção de cada dia do mês */}
          <div style={{ marginTop: 10, borderTop: '1px solid #F4F6FB', paddingTop: 8, maxHeight: 190, overflowY: 'auto' }}>
            <p style={{ margin: '0 0 4px', fontSize: '12px', fontWeight: 700, color: '#3D4257' }}>
              Produção por dia
            </p>
            {!todayRow && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#6A7186' }}>
                <span>Hoje</span>
                <span>0,00 € · 0 atos</span>
              </div>
            )}
            {dayRows.map(r => (
              <div
                key={r._id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: '13px',
                  color: r._id === today ? '#0F7B4D' : '#1B2A6B',
                  fontWeight: r._id === today ? 700 : 500,
                  fontVariantNumeric: 'tabular-nums',
                  padding: '2px 0',
                }}
              >
                <span style={{ textTransform: 'capitalize' }}>{dayLabelFmt(r._id)}</span>
                <span>
                  {formatCents(r.cents)} · {r.n} {r.n === 1 ? 'ato' : 'atos'}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '14px 18px',
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: '26px',
              fontWeight: 700,
              color: '#0F7B4D',
              lineHeight: 1.1,
            }}
          >
            {formatCents(monthComm)}
          </p>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6A7186' }}>
            A minha comissão este mês
            {monthAdjN > 0 && (
              <span style={{ color: '#B3261E' }}>
                {' '}
                (inclui {formatCents(monthAdjComm)} de estorno
                {monthAdjN === 1 ? '' : 's'})
              </span>
            )}
          </p>
          <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#9AA1B4' }}>
            Calculada sobre o valor cobrado menos o custo direto de cada ato;
            valores congelados no registo — alterações de tabela não afetam o já
            executado. Desde 03/12/2026 conta no mês em que o paciente paga, na
            proporção do que pagou.
          </p>
          {pendingTotal > 0 && (
            <div
              style={{
                marginTop: 10,
                padding: '8px 10px',
                borderRadius: 8,
                backgroundColor: '#FFFBF2',
                border: '1px solid #F6E7C8',
              }}
            >
              <p style={{ margin: 0, fontSize: '13px', color: '#8A5A00' }}>
                <strong>{formatCents(pendingTotal)}</strong> por receber —{' '}
                {pendingRows.length} ato{pendingRows.length === 1 ? '' : 's'} feito
                {pendingRows.length === 1 ? '' : 's'} que o paciente ainda não
                pagou por inteiro
              </p>
              <ul style={{ margin: '6px 0 0', padding: 0, listStyle: 'none' }}>
                {pendingRows.slice(0, 8).map(r => (
                  <li
                    key={String(r.proc._id)}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: '12px',
                      color: '#4A5169',
                      padding: '2px 0',
                    }}
                  >
                    <span>
                      {pendingPatientName.get(String(r.proc.patientId)) ?? 'Paciente'} ·{' '}
                      {r.proc.nameSnapshot}
                      {!r.invoiced && ' (ainda não cobrado)'}
                    </span>
                    <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      falta pagar {formatCents(r.dueCents)} · comissão{' '}
                      {formatCents(r.pendingCents)}
                    </span>
                  </li>
                ))}
              </ul>
              {pendingRows.length > 8 && (
                <p style={{ margin: '4px 0 0', fontSize: '11px', color: '#9AA1B4' }}>
                  e mais {pendingRows.length - 8}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      </PrivateValues>

      {/* Lista cronológica do dia */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '14px 20px',
            borderBottom: '1px solid #EEF1F8',
            fontSize: '14px',
            fontWeight: 700,
            color: '#1B2A6B',
          }}
        >
          Agenda de hoje
        </div>

        {day.length === 0 ? (
          <p
            style={{
              margin: 0,
              padding: '28px 20px',
              fontSize: '14px',
              color: '#6A7186',
            }}
          >
            Sem consultas marcadas para hoje. Bom descanso! 🌿
          </p>
        ) : (
          <div>
            {day.map(a => {
              const muted = ['cancelled', 'no-show'].includes(a.status);
              const st = STATUS_STYLE[a.status] ?? {
                bg: '#EAECF3',
                fg: '#3D4257',
              };
              const cl = badgeBySlug[a.clinicSlug] ?? {
                bg: '#EAECF3',
                fg: '#3D4257',
                label: '—',
              };
              const rowStyle: React.CSSProperties = {
                padding: '12px 20px',
                borderBottom: '1px solid #F4F6FB',
                opacity: muted ? 0.55 : 1,
                textDecoration: 'none',
              };
              const rowContent = (
                <>
                  <span
                    style={{
                      fontVariantNumeric: 'tabular-nums',
                      fontSize: '14px',
                      fontWeight: 700,
                      color: '#1B2A6B',
                      width: 92,
                      flexShrink: 0,
                    }}
                  >
                    {minToHhmm(a.startMin)}–{minToHhmm(a.endMin)}
                  </span>
                  <div className='cdc-line-main'>
                    <p
                      style={{
                        margin: 0,
                        fontSize: '14px',
                        fontWeight: 600,
                        color: '#1B2A6B',
                        textDecoration: muted ? 'line-through' : 'none',
                      }}
                    >
                      {a.patientLabel}
                      {a.processNumber && (
                        <span
                          style={{
                            marginLeft: '8px',
                            fontSize: '12px',
                            fontWeight: 500,
                            color: '#6A7186',
                          }}
                        >
                          Proc. {a.processNumber}
                        </span>
                      )}
                    </p>
                    <p
                      style={{
                        margin: '2px 0 0',
                        fontSize: '13px',
                        color: '#6A7186',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {a.treatmentName}
                      {a.notes ? ` · ${a.notes}` : ''}
                    </p>
                  </div>
                  <div className='cdc-line-meta' style={{ flexWrap: 'wrap' }}>
                    <Badge bg={cl.bg} fg={cl.fg}>
                      {a.clinicSlug ? cl.label : a.clinicName}
                    </Badge>
                    <Badge bg={st.bg} fg={st.fg}>
                      {STATUS_LABEL[a.status] ?? a.status}
                    </Badge>
                    {a.isUrgent && (
                      <Badge bg='#FDEDED' fg='#B3261E'>
                        Urgência
                      </Badge>
                    )}
                    {a.anamnesis === 'missing' && (
                      <Badge bg='#FFF4E5' fg='#9A6700'>
                        Anamnese em falta
                      </Badge>
                    )}
                    {a.anamnesis === 'expired' && (
                      <Badge bg='#FFF4E5' fg='#9A6700'>
                        Anamnese &gt;1 ano
                      </Badge>
                    )}
                    {a.anamnesis === 'unreviewed' && (
                      <Badge bg='#EEF2FF' fg='#2743A6'>
                        Anamnese por validar
                      </Badge>
                    )}
                  </div>
                </>
              );
              return muted ? (
                <div key={a.id} className='cdc-line' style={rowStyle}>
                  {rowContent}
                </div>
              ) : canMarkNoShow(a) ? (
                // 02/12/2026 (Victor): o médico marca a falta aqui mesmo
                <div
                  key={a.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    borderBottom: '1px solid #F4F6FB',
                  }}
                >
                  <Link
                    href={`/doutor/consulta/${a.id}`}
                    className='cdc-line'
                    style={{ ...rowStyle, borderBottom: 'none', flex: '1 1 420px', minWidth: 0 }}
                  >
                    {rowContent}
                  </Link>
                  <div style={{ padding: '6px 20px 10px' }}>
                    <MarkNoShowButton appointmentId={a.id} size='sm' />
                  </div>
                </div>
              ) : (
                <Link
                  key={a.id}
                  href={`/doutor/consulta/${a.id}`}
                  className='cdc-line'
                  style={rowStyle}
                >
                  {rowContent}
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
