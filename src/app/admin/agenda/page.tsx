// 📄 src/app/admin/agenda/page.tsx
// =============================================================================
// CDC Clínicas — Admin: Agenda (vista Dia + vista Lista + painel 24h)
// -----------------------------------------------------------------------------
// Server Component: /admin/agenda?clinic=...&date=...&view=dia|lista
//                                &medico=...&estado=...
//
// Redesenho pós-demo (09/09/2026), alinhado com as práticas dos sistemas de
// gestão de clínicas (Doctolib/Dentrix/CareStack):
//   · VISTA DIA    — grelha por médico (a original), para operar o dia
//   · VISTA LISTA  — 7 dias a partir da data escolhida, tabela cronológica
//                    com filtros de ESTADO e MÉDICO em pills de um clique:
//                    a "visão ampla" que a direção pediu
//   · SALTO DE DATA — input de calendário nativo (DateJump): qualquer dia
//                    num clique, em vez de navegar seta a seta
//   · POR CONFIRMAR (24h) — painel de escalonamento: marcações pendentes
//                    que começam nas próximas 24h, com o TELEFONE do
//                    paciente à vista para a receção ligar. Best practice
//                    anti-no-show: não-resposta ao email ≠ confirmação.
// =============================================================================

import { statusWithConfirmation } from '@/lib/confirmation-label';
import { previewUrl } from '@/lib/storage';
import { defaultClinicForPost } from '@/lib/post-clinic';
import { consultWindow, lateStartMinutes } from '@/lib/consult-window';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  CalendarPlus,
  PhoneCall,
  History,
} from 'lucide-react';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import { getActiveClinics } from '@/models/Clinic';
import { clinicBadge, clinicLabel } from '@/lib/branding';
import Doctor from '@/models/Doctor';
import Appointment, {
  BLOCKING_STATUS,
  type AppointmentStatus,
} from '@/models/Appointment';
import TreatmentType from '@/models/TreatmentType';
import Patient from '@/models/Patient';
import User from '@/models/User';
import LabCase from '@/models/LabCase';
import Supplier from '@/models/Supplier';
import Warehouse from '@/models/Warehouse';
import {
  labWorkLabel,
  LAB_CASE_STATUS_LABEL,
  type LabCaseStatus,
} from '@/lib/domain';
import {
  clinicOpenRangesForDate,
  isFullDay,
  workingRangesForDate,
  lisbonToUtc,
  todayLisbon,
  weekdayOf,
  hhmmToMin,
} from '@/lib/availability';
import {
  AgendaGrid,
  type AgendaAppointment,
  type AgendaDoctorColumn,
} from '@/components/agenda/AgendaGrid';
import { AgendaToolbar } from '@/components/agenda/AgendaToolbar';
import { WalkInButton } from '@/components/agenda/WalkInModal';
import { DoctorDaysButton } from '@/components/agenda/DoctorDaysModal';
import {
  OccupancyCalendar,
  type DayOccupancy,
} from '@/components/agenda/OccupancyCalendar';
import { CHANNEL_LABEL } from '@/components/agenda/AgendaGrid';
import { DateJump } from '@/components/agenda/DateJump';
import {
  CancelledBox,
  type CancelledEntry,
} from '@/components/agenda/CancelledBox';
import { cancelledVisibleIds } from '@/lib/attendance';
import { loadCounterNotices } from '@/lib/attendance-data';
import { WaitlistBox } from '@/components/agenda/WaitlistBox';
import { AgendaSideLayout } from '@/components/agenda/AgendaSideLayout';
import { CalendarDoctorSelect } from '@/components/agenda/CalendarDoctorSelect';
import {
  loadActiveWaitlist,
  loadDayRequests,
  waitlistForDay,
} from '@/lib/waitlist-data';
import { DayRequestsBox } from '@/components/agenda/DayRequestsBox';
import { doctorColor } from '@/lib/doctor-colors';
import { getOrganizationSettings } from '@/lib/org-settings';
import {
  REFERRAL_SOURCE_LABEL,
  patientNameWithProcess,
  type ReferralSource,
} from '@/lib/domain';

export const dynamic = 'force-dynamic';

// -----------------------------------------------------------------------------
// Estados: rótulos e cores dos badges (uma linguagem visual em todo o admin)
// -----------------------------------------------------------------------------
const STATUS_META: Record<
  AppointmentStatus,
  { label: string; bg: string; fg: string }
> = {
  pending: { label: 'Pendente', bg: '#FFF4E0', fg: '#9A6700' },
  confirmed: { label: 'Confirmada', bg: '#E7F6EC', fg: '#1B7A3D' },
  'checked-in': { label: 'Check-in', bg: '#E8EEFF', fg: '#2743A6' },
  'in-progress': { label: 'Em consulta', bg: '#E8EEFF', fg: '#1B2A6B' },
  completed: { label: 'Concluída', bg: '#EEF0F4', fg: '#3A3F4A' },
  cancelled: { label: 'Cancelada', bg: '#FDEDED', fg: '#B3261E' },
  'no-show': { label: 'Falta', bg: '#FDEDED', fg: '#8C1D18' },
};

// Filtros de estado da vista Lista (ordem operacional)
const LIST_STATUS_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'Todas' },
  { value: 'pending', label: 'Pendentes' },
  { value: 'confirmed', label: 'Confirmadas' },
  { value: 'checked-in', label: 'Check-in' },
  { value: 'in-progress', label: 'Em consulta' },
  { value: 'completed', label: 'Concluídas' },
  { value: 'cancelled', label: 'Canceladas' },
  { value: 'no-show', label: 'Faltas' },
];

/** Instante UTC → minutos do dia na parede de Lisboa */
function utcToLisbonMin(d: Date): { date: string; min: number } {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(d)) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    min: (Number(p.hour) % 24) * 60 + Number(p.minute),
  };
}

function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

const hhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function ptDateLabel(dateStr: string, withYear = false): string {
  const raw = new Intl.DateTimeFormat('pt-PT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(withYear ? { year: 'numeric' as const } : {}),
    timeZone: 'Europe/Lisbon',
  }).format(lisbonToUtc(dateStr, 12 * 60));
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export default async function AgendaPage({
  searchParams,
}: {
  searchParams: Promise<{
    clinic?: string;
    date?: string;
    medico?: string;
    view?: string;
    estado?: string;
    cal?: string; // YYYY-MM do calendário de ocupação (P4)
    calmed?: string; // médico do calendário: id ou 'todos' (25/11/2026)
    marcacao?: string; // 8.ª ronda/05: marcação a abrir logo na grelha
  }>;
}) {
  const sp = await searchParams;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? '')
    ? (sp.date as string)
    : todayLisbon();
  const view = sp.view === 'lista' ? 'lista' : 'dia';
  // 8.ª ronda/05: atalho das "próximas consultas" do paciente
  const openAppointmentId = /^[0-9a-fA-F]{24}$/.test(sp.marcacao ?? '')
    ? (sp.marcacao as string)
    : null;
  const estado =
    sp.estado && sp.estado in STATUS_META
      ? (sp.estado as AppointmentStatus)
      : null;

  await dbConnect();
  // 8.ª ronda/03: abrir e fechar a agenda é só da gestão e de quem a gestão
  // autorizar na receção (lido da BD: vale sem voltar a iniciar sessão)
  const sessionUser = (await auth())?.user;
  const isAdmin =
    sessionUser?.role === 'admin' ||
    (sessionUser?.role === 'receptionist' &&
      !!sessionUser.id &&
      (await User.exists({
        _id: sessionUser.id,
        status: 'active',
        canManageAgendaDays: true,
      })
        .then(Boolean)
        .catch(() => false)));
  const clinics = await getActiveClinics();
  const clinic =
    clinics.find(c => c.slug === sp.clinic) ?? (await defaultClinicForPost(clinics));
  if (!clinic) {
    return <p>Nenhuma clínica configurada — correr o seed.</p>;
  }
  const clinicId = String(clinic._id);
  // 3.ª reunião/04: a cor da clínica ativa marca o seletor, o botão e o
  // modal de nova marcação — "uma cor diferente por clínica"
  const clinicIndex = clinics.findIndex(c => String(c._id) === clinicId);
  const activeBadge = clinicBadge(clinic, Math.max(clinicIndex, 0));

  // Grelha: abertura ao fecho da clínica neste dia da semana
  const weekday = weekdayOf(date);
  const openRanges =
    clinic.openingHours.find(o => o.weekday === weekday)?.ranges ?? [];
  const gridStart = openRanges.length
    ? Math.min(...openRanges.map(r => hhmmToMin(r.start)))
    : 9 * 60;
  const gridEnd = openRanges.length
    ? Math.max(...openRanges.map(r => hhmmToMin(r.end)))
    : 20 * 60;

  // Médicos ativos NESTA clínica (colunas do dia + pills de filtro)
  const allDoctors = await Doctor.find({
    active: true,
    'clinicSchedules.clinicId': clinic._id,
  });
  // 02/12/2026 (Victor): quem faz os dois turnos fica com "Dia todo"
  const openMinRanges = clinicOpenRangesForDate(clinic, date);
  const allColumns: AgendaDoctorColumn[] = allDoctors.map(d => {
    const ranges = workingRangesForDate(d, clinic, date);
    return {
      id: String(d._id),
      name: d.name,
      color: doctorColor(String(d._id), d.color),
      ranges,
      fullDay: isFullDay(ranges, openMinRanges),
    };
  });
  // Escalados neste dia — são os que a receção pode marcar
  const doctorColumns: AgendaDoctorColumn[] = allColumns.filter(
    d => d.ranges.length > 0,
  );
  // 5.ª ronda/11: quem não está escalado neste dia (lista por baixo dos filtros)
  const offDoctors = allColumns.filter(d => d.ranges.length === 0);

  // Médicos ativos nesta clínica SEM semana-tipo (nenhum período em nenhum
  // dia): nunca aparecem como coluna, em dia nenhum — o admin precisa de saber
  // que é uma questão de configuração e não de "a agenda não abre". Folga
  // num dia concreto é normal e não entra aqui.
  const doctorsWithoutSchedule = allDoctors
    .filter(d => {
      const cs = d.clinicSchedules.find(s => String(s.clinicId) === clinicId);
      return !cs || !cs.weeklySchedule.some(w => w.ranges.length > 0);
    })
    .map(d => ({ id: String(d._id), name: d.name }));

  const medicoParam = /^[0-9a-fA-F]{24}$/.test(sp.medico ?? '')
    ? (sp.medico as string)
    : null;
  // Na vista DIA o filtro só faz sentido se o médico trabalhar nesse dia;
  // na LISTA aplica-se a qualquer médico ativo da clínica
  const medicoFilterDia =
    medicoParam && doctorColumns.some(d => d.id === medicoParam)
      ? medicoParam
      : null;
  const medicoFilterLista =
    medicoParam && allDoctors.some(d => String(d._id) === medicoParam)
      ? medicoParam
      : null;

  const doctorNameById = new Map(allDoctors.map(d => [String(d._id), d.name]));

  // 25/11/2026: o calendário da barra lateral tem o seu próprio seletor de
  // médico, independente das colunas da grelha — a receção procura um dia
  // livre com um médico sem tirar os outros da agenda.
  //   sem parâmetro  segue o filtro de médico da página (ou todos)
  //   'todos'        todos, mesmo com a página filtrada por um médico
  //   <id>           só esse médico
  const calMedParam: string | null =
    sp.calmed === 'todos'
      ? 'todos'
      : allDoctors.some(d => String(d._id) === sp.calmed)
        ? (sp.calmed as string)
        : null;
  const calMedico =
    calMedParam === 'todos' ? null : (calMedParam ?? medicoFilterLista);

  // ---------------------------------------------------------------------------
  // Builder de URLs: preserva clínica/data/vista/filtros; '__DATE__' é o
  // placeholder que o DateJump substitui no cliente
  // ---------------------------------------------------------------------------
  const buildHref = (over: {
    clinic?: string;
    date?: string;
    view?: string;
    medico?: string | null;
    estado?: string | null;
    calmed?: string | null;
  }) => {
    const c = over.clinic ?? clinic.slug;
    const d = over.date ?? date;
    const v = over.view ?? view;
    const m = over.medico === undefined ? medicoParam : over.medico;
    const e = over.estado === undefined ? estado : over.estado;
    let url = `/admin/agenda?clinic=${c}&date=${d}`;
    if (v !== 'dia') url += `&view=${v}`;
    // Mudar de clínica limpa o filtro de médico (médicos são por clínica)
    if (m && c === clinic.slug) url += `&medico=${m}`;
    if (e && v === 'lista') url += `&estado=${e}`;
    // O médico do calendário acompanha a navegação entre dias (é para isso
    // que serve); só existe na vista Dia e cai ao mudar de clínica —
    // e ao mudar o filtro de médico da página, para o calendário o seguir
    const cm =
      over.calmed !== undefined
        ? over.calmed
        : over.medico !== undefined
          ? null
          : calMedParam;
    if (cm && c === clinic.slug && v === 'dia') url += `&calmed=${cm}`;
    return url;
  };

  // ---------------------------------------------------------------------------
  // Auditoria 3 (03/12/2026, ponto 21): marcações a partir de hoje ainda sem
  // médico (vindas do Dentoral/antes de o médico ser obrigatório). A coluna
  // "Sem médico" só desaparece quando todas tiverem médico — este aviso diz
  // em que dias estão, para a receção as atribuir de uma vez.
  // ---------------------------------------------------------------------------
  const unassignedByDay = await Appointment.aggregate<{ _id: string; n: number }>([
    {
      $match: {
        clinicId: clinic._id,
        doctorId: null,
        status: { $in: BLOCKING_STATUS },
        startAt: { $gte: lisbonToUtc(todayLisbon(), 0) },
      },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$startAt',
            timezone: 'Europe/Lisbon',
          },
        },
        n: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    { $limit: 60 },
  ]).catch(() => [] as { _id: string; n: number }[]);
  const unassignedTotal = unassignedByDay.reduce((s, r) => s + r.n, 0);

  // 03/12/2026: marcações futuras de médicos INATIVOS nesta clínica — a
  // receção tem de as remarcar (lista com o dia, a hora e o paciente)
  const inactiveDoctorDocs = await Doctor.find({ active: false }).select('name').lean();
  const inactiveFuture = inactiveDoctorDocs.length
    ? await Appointment.find({
        clinicId: clinic._id,
        doctorId: { $in: inactiveDoctorDocs.map(d => d._id) },
        status: { $in: BLOCKING_STATUS },
        startAt: { $gte: lisbonToUtc(todayLisbon(), 0) },
      })
        .select('doctorId patientId startAt')
        .sort({ startAt: 1 })
        .limit(50)
        .lean()
    : [];
  const inactiveFuturePatients = inactiveFuture.length
    ? await Patient.find({ _id: { $in: inactiveFuture.map(a => a.patientId) } })
        .select('name processNumber phone')
        .lean()
    : [];
  const inactiveDoctorName = new Map(inactiveDoctorDocs.map(d => [String(d._id), d.name]));
  const inactivePatientById = new Map(inactiveFuturePatients.map(p => [String(p._id), p]));

  // ---------------------------------------------------------------------------
  // CALENDÁRIO DE OCUPAÇÃO (P4) — mês visível: minutos marcados / minutos de
  // horário (médicos da clínica, ou só o escolhido no seletor do calendário).
  // Marcações que bloqueiam slot (BLOCKING_STATUS) contam; canceladas/faltas
  // não.
  // ---------------------------------------------------------------------------
  const calMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.cal ?? '')
    ? (sp.cal as string)
    : date.slice(0, 7);
  const [cy, cm] = calMonth.split('-').map(Number);
  const calDays = new Date(Date.UTC(cy, cm, 0)).getUTCDate();
  const calStart = lisbonToUtc(`${calMonth}-01`, 0);
  const calEndStr = `${cm === 12 ? cy + 1 : cy}-${String(cm === 12 ? 1 : cm + 1).padStart(2, '0')}-01`;
  const calEnd = lisbonToUtc(calEndStr, 0);
  const calDoctors = calMedico
    ? allDoctors.filter(d => String(d._id) === calMedico)
    : allDoctors;
  const calAppts = await Appointment.find({
    clinicId: clinic._id,
    status: { $in: BLOCKING_STATUS },
    startAt: { $gte: calStart, $lt: calEnd },
    ...(calMedico ? { doctorId: calMedico } : {}),
  })
    .select('startAt endAt')
    .lean();
  const bookedByDay = new Map<string, { min: number; n: number }>();
  for (const a of calAppts) {
    const k = utcToLisbonMin(a.startAt).date;
    const cur = bookedByDay.get(k) ?? { min: 0, n: 0 };
    cur.min += Math.max(0, (a.endAt.getTime() - a.startAt.getTime()) / 60_000);
    cur.n += 1;
    bookedByDay.set(k, cur);
  }
  const occupancy: DayOccupancy[] = [];
  for (let i = 1; i <= calDays; i++) {
    const d = `${calMonth}-${String(i).padStart(2, '0')}`;
    const available = calDoctors.reduce(
      (sum, doc) =>
        sum +
        workingRangesForDate(doc, clinic, d).reduce(
          (s2, r) => s2 + (r.end - r.start),
          0,
        ),
      0,
    );
    const b = bookedByDay.get(d) ?? { min: 0, n: 0 };
    occupancy.push({
      date: d,
      ratio: available > 0 ? Math.min(1, b.min / available) : null,
      booked: b.n,
      // 02/12/2026 (Victor): com um médico escolhido, os dias em que ele
      // faz os dois turnos ficam assinalados ("dia todo")
      fullDay:
        calMedico && calDoctors.length === 1
          ? isFullDay(
              workingRangesForDate(calDoctors[0], clinic, d),
              clinicOpenRangesForDate(clinic, d),
            )
          : false,
    });
  }

  // ---------------------------------------------------------------------------
  // PAINEL "POR CONFIRMAR (24h)" — pendentes que começam nas próximas 24h
  // ---------------------------------------------------------------------------
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  // Primeiro dia (Victor, 02/12/2026, ponto 15): "as consultas de primeira
  // vez não aparecem na lista de pendentes". Entravam só as das próximas 24 h
  // e a lista cortava às 30. Agora: todas as pendentes das próximas 24 h
  // (até 300) e, além disso, as de 1.ª vez (ficha provisória) dos próximos 7
  // dias — é a quem mais convém ligar antes.
  const in7d = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const [pending24h, pendingLater] = await Promise.all([
    Appointment.find({
      clinicId: clinic._id,
      status: 'pending',
      startAt: { $gt: now, $lte: in24h },
    })
      .select('patientId doctorId treatmentTypeId startAt reminder24hSentAt')
      .sort({ startAt: 1 })
      .limit(300)
      .lean(),
    Appointment.find({
      clinicId: clinic._id,
      status: 'pending',
      startAt: { $gt: in24h, $lte: in7d },
    })
      .select('patientId doctorId treatmentTypeId startAt reminder24hSentAt')
      .sort({ startAt: 1 })
      .limit(300)
      .lean(),
  ]);
  const laterFirstTime = pendingLater.length
    ? new Set(
        (
          await Patient.find({
            _id: { $in: pendingLater.map(a => a.patientId) },
            provisional: true,
          })
            .select('_id')
            .lean()
        ).map(p => String(p._id)),
      )
    : new Set<string>();
  const unconfirmed = [
    ...pending24h,
    ...pendingLater.filter(a => laterFirstTime.has(String(a.patientId))),
  ];

  // ---------------------------------------------------------------------------
  // Dados da vista ativa
  // ---------------------------------------------------------------------------
  const listDays = 7;
  const listFrom = lisbonToUtc(date, 0);
  const listTo = lisbonToUtc(shiftDate(date, listDays - 1), 24 * 60);

  const apptQuery =
    view === 'lista'
      ? {
          clinicId: clinic._id,
          startAt: { $lt: listTo },
          endAt: { $gt: listFrom },
          ...(medicoFilterLista ? { doctorId: medicoFilterLista } : {}),
          ...(estado ? { status: estado } : {}),
        }
      : {
          clinicId: clinic._id,
          startAt: { $lt: lisbonToUtc(date, 24 * 60) },
          endAt: { $gt: lisbonToUtc(date, 0) },
        };

  // Validação 12/12/2026: clinicId faltava na lista de campos — a grelha
  // usa-o (remarcar abria na clínica errada; "Atribuir médico" e o
  // laboratório ficavam sem médicos)
  const appts = await Appointment.find(apptQuery)
    .select(
      'clinicId doctorId patientId treatmentTypeId startAt endAt startedAt status channel confirmedVia isUrgent createdByUserId createdAt note cancelledByUserId cancelledAt cancelledBy cancelReason rescheduledToId removedFromGridAt removedFromGridByUserId referralSource referralDetail closedAt closedByUserId',
    )
    .sort({ startAt: 1 })
    .lean();

  // Fase 2 (P1/P7): nomes de quem marcou / cancelou
  const userIds = Array.from(
    new Set(
      appts
        .flatMap(a => [
          a.createdByUserId,
          a.cancelledByUserId,
          a.removedFromGridByUserId,
          a.closedByUserId,
        ])
        .filter(Boolean)
        .map(String),
    ),
  );
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } })
        .select('name')
        .lean()
    : [];
  const userNameById = new Map(users.map(u => [String(u._id), u.name]));
  const rescheduledIds = appts
    .map(a => a.rescheduledToId)
    .filter((id): id is NonNullable<typeof id> => !!id)
    .map(String);
  const rescheduledTargets = rescheduledIds.length
    ? await Appointment.find({ _id: { $in: rescheduledIds } })
        .select('startAt')
        .lean()
    : [];
  const rescheduledById = new Map(
    rescheduledTargets.map(r => [String(r._id), r.startAt]),
  );
  // P2 (Victor): "sinalizar se naquele dia determinado paciente tem trabalho
  // de laboratório para ser confirmada a entrega" — pedidos com retorno
  // previsto no dia da marcação, ainda não colocados
  // Apontamento 05 (2.ª reunião): trabalhos LIGADOS explicitamente à
  // marcação (LabCase.appointmentId) aparecem sempre nessa marcação, seja
  // qual for a data prevista; a heurística por data mantém-se para os
  // pedidos antigos sem ligação.
  type LabDue = { work: string; lab: string; status: string };
  const labDueByPatientDay = new Map<string, LabDue[]>();
  const labDueByAppointment = new Map<string, LabDue[]>();
  if (appts.length > 0) {
    const days = Array.from(
      new Set(appts.map(a => utcToLisbonMin(a.startAt).date)),
    ).sort();
    const labCases = await LabCase.find({
      status: { $in: ['sent', 'received'] },
      $or: [
        { appointmentId: { $in: appts.map(a => a._id) } },
        {
          appointmentId: null,
          patientId: { $in: appts.map(a => a.patientId) },
          dueDate: {
            $gte: lisbonToUtc(days[0], 0),
            $lt: lisbonToUtc(days[days.length - 1], 24 * 60),
          },
        },
      ],
    })
      .select('patientId appointmentId labName workType workDescription status dueDate')
      .lean();
    for (const c of labCases) {
      const item: LabDue = {
        work: labWorkLabel(c.workType, c.workDescription),
        lab: c.labName,
        status: LAB_CASE_STATUS_LABEL[c.status as LabCaseStatus],
      };
      if (c.appointmentId) {
        const key = String(c.appointmentId);
        labDueByAppointment.set(key, [
          ...(labDueByAppointment.get(key) ?? []),
          item,
        ]);
      } else {
        const key = `${String(c.patientId)}|${utcToLisbonMin(c.dueDate as Date).date}`;
        labDueByPatientDay.set(key, [
          ...(labDueByPatientDay.get(key) ?? []),
          item,
        ]);
      }
    }
  }
  const lisbonStamp = (d: Date) =>
    new Intl.DateTimeFormat('pt-PT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Lisbon',
    })
      .format(d)
      .replace(',', '');

  const patientIds = [
    ...appts.map(a => a.patientId),
    ...unconfirmed.map(a => a.patientId),
  ];
  // 8.ª ronda/11: faltas de cada paciente do dia, para o aviso no balcão
  const counterNotices = await loadCounterNotices(appts.map(a => a.patientId));
  const [patients, treatments, rooms] = await Promise.all([
    Patient.find({ _id: { $in: patientIds } })
      .select('name processNumber phone provisional photoPublicId')
      .lean(),
    TreatmentType.find().select('name category').sort({ name: 1 }).lean(),
    // Gabinetes da clínica (stock por local, set/2026): a receção atribui
    // na marcação; com um só gabinete (Buraca) a action atribui sozinha
    Warehouse.find({ clinicId, kind: 'operatory', active: true })
      .select('name')
      .sort({ sortOrder: 1, name: 1 })
      .lean(),
  ]);
  const patientById = new Map(patients.map(p => [String(p._id), p]));
  // 02/12/2026 (Victor): "incluir foto do paciente" no painel da marcação.
  // Miniatura assinada só para quem tem fotografia; uma falha não deita a
  // agenda abaixo (fica sem foto).
  const photoById = new Map<string, string>();
  await Promise.all(
    patients
      .filter(p => p.photoPublicId)
      .map(async p => {
        const url = await previewUrl(p.photoPublicId as string, {
          width: 192,
        }).catch(() => null);
        if (url) photoById.set(String(p._id), url);
      }),
  );
  const treatmentById = new Map(treatments.map(t => [String(t._id), t.name]));

  // 8.ª ronda/10: pedidos ativos de outro horário nesta clínica
  // (leitura protegida: um erro aqui nunca pode deitar abaixo a agenda)
  const waitlistAll = await loadActiveWaitlist(clinicId).catch(err => {
    console.error('[agenda] lista de espera indisponível', err);
    return [];
  });
  // 9.ª ronda/17: pedidos para "médico X no dia X", com o estado desse dia
  const dayRequests = await loadDayRequests(
    clinic,
    todayLisbon(),
    utcToLisbonMin(new Date()).min,
  ).catch(err => {
    console.error('[agenda] pedidos para um dia indisponíveis', err);
    return [];
  });
  const waitlistByAppointment = new Map(
    waitlistAll.map(w => [
      w.appointmentId,
      { id: w.id, preference: w.preference, note: w.note },
    ]),
  );

  // Canceladas que ainda ocupam o lugar na grelha (Victor, 12/11/2026) —
  // regra em lib/attendance.ts
  const cancelledOnGrid = cancelledVisibleIds(
    appts.map(a => ({
      id: String(a._id),
      doctorId: a.doctorId ? String(a.doctorId) : null,
      startMs: a.startAt.getTime(),
      endMs: a.endAt.getTime(),
      status: a.status,
      removedFromGrid: !!a.removedFromGridAt,
      rescheduled: !!a.rescheduledToId,
      cancelledAtMs: a.cancelledAt ? (a.cancelledAt as Date).getTime() : null,
    })),
  );

  const gridAppointments: AgendaAppointment[] = appts.map(a => {
    const s = utcToLisbonMin(a.startAt);
    const e = utcToLisbonMin(a.endAt);
    const p = patientById.get(String(a.patientId));
    return {
      id: String(a._id),
      doctorId: a.doctorId ? String(a.doctorId) : null,
      startMin: s.min,
      endMin: e.date === s.date ? e.min : 24 * 60,
      start: hhmm(s.min),
      end: hhmm(e.date === s.date ? e.min : 24 * 60),
      patientLabel: p ? `${p.name}` : '(paciente removido)',
      // 8.ª ronda/04: n.º do paciente no cartão e no painel
      processNumber: p?.processNumber ?? null,
      photoUrl: photoById.get(String(a.patientId)) ?? null,
      // 8.ª ronda/11: faltas e cancelamentos em cima da hora (aviso no balcão)
      counterNotice: counterNotices.get(String(a.patientId)) ?? null,
      // 8.ª ronda/10: já está na lista de espera?
      waitlist: waitlistByAppointment.get(String(a._id)) ?? null,
      treatmentName: treatmentById.get(String(a.treatmentTypeId)) ?? '—',
      status: a.status,
      confirmedVia: (a.confirmedVia as string | null | undefined) ?? null,
      isUrgent: !!a.isUrgent,
      createdByName: a.createdByUserId
        ? (userNameById.get(String(a.createdByUserId)) ?? null)
        : null,
      createdAtLabel: lisbonStamp(a.createdAt as Date),
      channelLabel: CHANNEL_LABEL[a.channel] ?? a.channel,
      note: (a.note as string | null) ?? null,
      cancelledByName: a.cancelledByUserId
        ? (userNameById.get(String(a.cancelledByUserId)) ?? null)
        : null,
      // 7.ª ronda/A3: "Tudo OK"
      closedAtLabel: a.closedAt ? lisbonStamp(a.closedAt as Date) : null,
      closedByName: a.closedByUserId
        ? (userNameById.get(String(a.closedByUserId)) ?? null)
        : null,
      cancelledAtLabel: a.cancelledAt
        ? lisbonStamp(a.cancelledAt as Date)
        : null,
      cancelReason: (a.cancelReason as string | null) ?? null,
      rescheduledToLabel: (() => {
        const t = a.rescheduledToId
          ? rescheduledById.get(String(a.rescheduledToId))
          : null;
        return t ? lisbonStamp(t) : null;
      })(),
      labDue: [
        ...(labDueByAppointment.get(String(a._id)) ?? []),
        ...(labDueByPatientDay.get(`${String(a.patientId)}|${s.date}`) ?? []),
      ],
      patientId: String(a.patientId),
      clinicId: String(a.clinicId),
      date: s.date,
      provisional: !!p?.provisional,
      cancelledOnGrid: cancelledOnGrid.has(String(a._id)),
      cancelledBy: (a.cancelledBy as string | null) ?? null,
      // Barra de tempo: conta do início real quando a consulta começa fora
      // do horário marcado (9.ª ronda, ponto 15)
      ...consultWindow(
        a.startAt.getTime(),
        a.endAt.getTime(),
        a.status === 'in-progress' && a.startedAt
          ? new Date(a.startedAt).getTime()
          : null,
      ),
      // Victor, 27/11 (A3): atraso para começar, à parte do tempo excedido
      lateStartMin:
        a.status === 'in-progress' && a.startedAt
          ? lateStartMinutes(
              a.startAt.getTime(),
              new Date(a.startedAt).getTime(),
            )
          : 0,
      referralLabel: a.referralSource
        ? [
            REFERRAL_SOURCE_LABEL[a.referralSource as ReferralSource] ??
              a.referralSource,
            a.referralDetail,
          ]
            .filter(Boolean)
            .join(' — ')
        : null,
    };
  });
  const { monthlyPromo } = await getOrganizationSettings();

  // Caixa "Canceladas" por baixo do calendário: todas as do dia, na grelha
  // ou já retiradas, por médico
  const cancelledEntries: CancelledEntry[] = appts
    .filter(a => a.status === 'cancelled')
    .map(a => {
      const s = utcToLisbonMin(a.startAt);
      const e = utcToLisbonMin(a.endAt);
      const p = patientById.get(String(a.patientId));
      const noticeMs = a.cancelledAt
        ? a.startAt.getTime() - (a.cancelledAt as Date).getTime()
        : null;
      const noticeH = noticeMs != null ? noticeMs / 3_600_000 : null;
      const byPatient = a.cancelledBy === 'patient';
      return {
        id: String(a._id),
        doctorName: a.doctorId
          ? (doctorNameById.get(String(a.doctorId)) ?? 'Médico')
          : 'Sem médico',
        time: `${hhmm(s.min)}–${hhmm(e.date === s.date ? e.min : 24 * 60)}`,
        patientName: p
          ? patientNameWithProcess(p.name, p.processNumber)
          : '(paciente removido)',
        treatmentName: treatmentById.get(String(a.treatmentTypeId)) ?? '—',
        kind: a.rescheduledToId
          ? 'Remarcada'
          : byPatient
            ? 'Paciente cancelou'
            : 'Cancelada pela clínica',
        reason: (a.cancelReason as string | null) ?? null,
        cancelledByName: a.cancelledByUserId
          ? (userNameById.get(String(a.cancelledByUserId)) ?? null)
          : null,
        cancelledAtLabel: a.cancelledAt ? lisbonStamp(a.cancelledAt as Date) : null,
        noticeLabel:
          noticeH == null
            ? null
            : noticeH < 0
              ? 'depois da hora marcada'
              : noticeH < 48
                ? `${Math.floor(noticeH)} h antes`
                : `${Math.floor(noticeH / 24)} dias antes`,
        late: byPatient && !a.rescheduledToId && noticeH != null && noticeH < 24,
        onGrid: cancelledOnGrid.has(String(a._id)),
        removedByName: a.removedFromGridByUserId
          ? (userNameById.get(String(a.removedFromGridByUserId)) ?? null)
          : null,
        removedAtLabel: a.removedFromGridAt
          ? lisbonStamp(a.removedFromGridAt as Date)
          : null,
      };
    });

  // 5.ª ronda/07+11: a grelha mostra quem está escalado. Um médico FORA da
  // escala só ganha coluna se tiver marcações ativas nesse dia (ex.: vindas
  // do Dentoral, de antes da escala nova) — coluna fechada, para a receção
  // as ver e remarcar em vez de ficarem escondidas.
  const offWithAppts = new Set(
    appts
      .filter(
        a =>
          a.doctorId &&
          (a.status !== 'cancelled' || cancelledOnGrid.has(String(a._id))),
      )
      .map(a => String(a.doctorId)),
  );
  // 03/12/2026: o mesmo para médicos INATIVOS (Dra. Jerusa, Dra. Sandra) —
  // as marcações deles não tinham coluna e ficavam invisíveis na grelha.
  // Ganham uma coluna fechada "(inativo — remarcar)".
  const knownColumnIds = new Set(allColumns.map(d => d.id));
  const inactiveWithAppts = [...offWithAppts].filter(id => !knownColumnIds.has(id));
  const inactiveColumns: AgendaDoctorColumn[] = inactiveWithAppts.length
    ? (await Doctor.find({ _id: { $in: inactiveWithAppts } }).select('name color'))
        .map(d => ({
          id: String(d._id),
          name: `${d.name} (inativo — remarcar)`,
          color: doctorColor(String(d._id), d.color),
          ranges: [],
          fullDay: false,
          offSchedule: true,
        }))
    : [];
  const gridColumns: AgendaDoctorColumn[] = [
    ...doctorColumns,
    ...offDoctors
      .filter(d => offWithAppts.has(d.id))
      .map(d => ({ ...d, offSchedule: true })),
    ...inactiveColumns,
  ];
  const visibleColumns = medicoFilterDia
    ? gridColumns.filter(d => d.id === medicoFilterDia)
    : gridColumns;

  // 8.ª ronda/10: lista de espera — pedidos que encaixam no dia aberto, para
  // os médicos visíveis, e as vagas que se abriram neste dia (canceladas e
  // faltas) por médico
  const waitlistDay = waitlistForDay(waitlistAll, {
    dayIso: date,
    todayIso: todayLisbon(),
    doctorIds: new Set(visibleColumns.map(d => d.id)),
  }).filter(w => !(w.appointmentDay === date && w.preference === 'any'));
  const freedByDoctor: Record<string, string[]> = {};
  for (const a of appts) {
    if (a.status !== 'cancelled' && a.status !== 'no-show') continue;
    if (a.status === 'cancelled' && a.rescheduledToId) continue;
    const name = a.doctorId
      ? (doctorNameById.get(String(a.doctorId)) ?? 'Médico')
      : 'Sem médico';
    (freedByDoctor[name] ??= []).push(
      `${hhmm(utcToLisbonMin(a.startAt).min)} (${a.status === 'no-show' ? 'falta' : 'cancelada'})`,
    );
  }

  // P3: clínicas + médicos ativos de cada uma, para remarcar (outro médico,
  // mesmo dia ou outro; outra clínica)
  const allActiveDoctors = await Doctor.find({ active: true })
    .select('name clinicSchedules')
    .sort({ name: 1 })
    .lean();
  const rescheduleClinics = clinics.map(c => ({
    id: String(c._id),
    name: c.name,
    doctors: allActiveDoctors
      .filter(d =>
        (d.clinicSchedules ?? []).some(
          cs => String(cs.clinicId) === String(c._id),
        ),
      )
      .map(d => ({ id: String(d._id), name: d.name })),
  }));

  // Apontamento 05: laboratórios ativos para "Trabalho de laboratório" a
  // partir da marcação (mesma lista da página Próteses)
  const labOptions = (
    await Supplier.find({ isLab: true, active: true })
      .sort({ name: 1 })
      .select('name defaultLeadDays')
      .lean()
  ).map(l => ({
    id: String(l._id),
    name: l.name,
    defaultLeadDays: (l.defaultLeadDays as number | null | undefined) ?? null,
  }));

  // Lista: agrupar por dia de Lisboa
  const listByDay = new Map<string, typeof appts>();
  if (view === 'lista') {
    for (const a of appts) {
      const day = utcToLisbonMin(a.startAt).date;
      const arr = listByDay.get(day) ?? [];
      arr.push(a);
      listByDay.set(day, arr);
    }
  }

  const dateLabel = ptDateLabel(date);
  const todayStr = todayLisbon();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {unassignedTotal > 0 && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 10,
            backgroundColor: '#FFF8E6',
            border: '1px solid #F2D48A',
            fontSize: '13px',
            color: '#7A5A00',
            lineHeight: 1.6,
          }}
        >
          <strong>
            {unassignedTotal}{' '}
            {unassignedTotal === 1 ? 'marcação' : 'marcações'} sem médico
          </strong>{' '}
          a partir de hoje nesta clínica. Abra o dia, carregue na marcação e use
          «Atribuir médico»; a coluna «Sem médico» desaparece quando não houver
          nenhuma:{' '}
          {unassignedByDay.map((r, i) => (
            <span key={r._id}>
              {i > 0 ? ' · ' : ''}
              <Link
                href={buildHref({ date: r._id, view: 'dia', medico: null })}
                style={{ color: '#2743A6', fontWeight: 700 }}
              >
                {r._id.split('-').reverse().slice(0, 2).join('/')} ({r.n})
              </Link>
            </span>
          ))}
        </div>
      )}
      {inactiveFuture.length > 0 && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 10,
            backgroundColor: '#FDECEA',
            border: '1px solid #F3B8B2',
            fontSize: '13px',
            color: '#8A1C13',
            lineHeight: 1.6,
          }}
        >
          <strong>
            {inactiveFuture.length}{' '}
            {inactiveFuture.length === 1 ? 'marcação' : 'marcações'} de médicos
            inativos
          </strong>{' '}
          nesta clínica, para remarcar com o paciente. No dia, aparecem numa
          coluna «(inativo — remarcar)»:
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {inactiveFuture.map(a => {
              const ap = inactivePatientById.get(String(a.patientId));
              const d = utcToLisbonMin(a.startAt).date;
              const hm = utcToLisbonMin(a.startAt).min;
              return (
                <li key={String(a._id)}>
                  <Link
                    href={buildHref({ date: d, view: 'dia', medico: null })}
                    style={{ color: '#8A1C13', fontWeight: 700 }}
                  >
                    {d.split('-').reverse().slice(0, 2).join('/')}{' '}
                    {`${String(Math.floor(hm / 60)).padStart(2, '0')}:${String(hm % 60).padStart(2, '0')}`}
                  </Link>{' '}
                  · {ap?.name ?? '—'}
                  {ap?.processNumber != null ? ` (n.º ${ap.processNumber})` : ''}
                  {ap?.phone ? ` · ${ap.phone}` : ''} ·{' '}
                  {inactiveDoctorName.get(String(a.doctorId)) ?? '—'}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {/* Cabeçalho + navegação — 2 linhas:
          1) título · clínica · vista        2) data · histórico · ações
          Cada grupo faz wrap sozinho (mobile) sem cortar botões. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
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
              Agenda
            </h1>
            <p
              style={{ margin: '2px 0 0', fontSize: '13px', color: '#6A7186' }}
            >
              {view === 'lista'
                ? `${dateLabel} → ${ptDateLabel(shiftDate(date, listDays - 1))} (7 dias)`
                : dateLabel}
            </p>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            {/* Seletor de clínica */}
            <div
              style={{
                display: 'inline-flex',
                border: '1px solid #D8DEEF',
                borderRadius: '10px',
                overflow: 'hidden',
              }}
            >
              {clinics.map((c, i) => {
                const active = String(c._id) === clinicId;
                const badge = clinicBadge(c, i);
                return (
                  <Link
                    key={c.slug}
                    href={buildHref({ clinic: c.slug, medico: null })}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '8px 14px',
                      fontSize: '13px',
                      fontWeight: 700,
                      textDecoration: 'none',
                      color: active ? '#FFFFFF' : badge.fg,
                      backgroundColor: active ? badge.fg : '#FFFFFF',
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '999px',
                        backgroundColor: active ? '#FFFFFF' : badge.fg,
                        flexShrink: 0,
                      }}
                    />
                    {clinicLabel(c)}
                  </Link>
                );
              })}
            </div>

            {/* Vista Dia | Lista */}
            <div
              style={{
                display: 'inline-flex',
                border: '1px solid #D8DEEF',
                borderRadius: '10px',
                overflow: 'hidden',
              }}
            >
              {(
                [
                  ['dia', 'Dia'],
                  ['lista', 'Lista (7 dias)'],
                ] as const
              ).map(([value, label]) => {
                const active = view === value;
                return (
                  <Link
                    key={value}
                    href={buildHref({ view: value, estado: null })}
                    style={{
                      padding: '8px 14px',
                      fontSize: '13px',
                      fontWeight: 700,
                      textDecoration: 'none',
                      color: active ? '#FFFFFF' : '#1B2A6B',
                      backgroundColor: active ? '#1B2A6B' : '#FFFFFF',
                    }}
                  >
                    {label}
                  </Link>
                );
              })}
            </div>
          </div>
        </div>

        {/* Linha 2: datas à esquerda, ações à direita */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          {/* Navegação de datas: setas + Hoje + salto direto de calendário */}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Link
              href={buildHref({
                date: shiftDate(date, view === 'lista' ? -7 : -1),
              })}
              aria-label={view === 'lista' ? 'Semana anterior' : 'Dia anterior'}
              style={navBtnStyle}
            >
              <ChevronLeft size={16} />
            </Link>
            <Link href={buildHref({ date: todayStr })} style={todayBtnStyle}>
              Hoje
            </Link>
            <Link
              href={buildHref({
                date: shiftDate(date, view === 'lista' ? 7 : 1),
              })}
              aria-label={view === 'lista' ? 'Semana seguinte' : 'Dia seguinte'}
              style={navBtnStyle}
            >
              <ChevronRight size={16} />
            </Link>
            <DateJump date={date} makeHref={buildHref({ date: '__DATE__' })} />
          </div>

          <div className='cdc-agenda-actions'>
            {/* Histórico de apagadas/remarcadas (P7) */}
            <Link
              href={`/admin/agenda/historico?clinic=${clinic.slug}`}
              style={{ ...todayBtnStyle, whiteSpace: 'nowrap' }}
              title='Marcações apagadas e remarcadas'
            >
              <History size={16} style={{ marginRight: 6 }} />
              Histórico
            </Link>

            {/* Abrir, fechar ou repor dias da agenda de um médico — um ou
                vários de uma vez (pedidos do Victor de 11/11/2026; substitui
                o "Estender horário" do P3) */}
            {isAdmin && view === 'dia' && allDoctors.length > 0 && (
              <DoctorDaysButton
                clinicId={clinicId}
                date={date}
                today={todayLisbon()}
                doctors={allDoctors.map(d => {
                  const r = workingRangesForDate(d, clinic, date);
                  return {
                    id: String(d._id),
                    name: d.name,
                    hours: r.length
                      ? r.map(x => `${hhmm(x.start)}–${hhmm(x.end)}`).join(' · ')
                      : null,
                    manual: d.exceptions.some(
                      e =>
                        e.date === date &&
                        (!e.clinicId || String(e.clinicId) === clinicId),
                    ),
                  };
                })}
              />
            )}

            {/* Urgência sem marcação (P5) — só faz sentido no dia de hoje */}
            {date === todayLisbon() && (
              <WalkInButton
                clinicId={clinicId}
                doctors={doctorColumns.map(d => ({ id: d.id, name: d.name }))}
                defaultDoctorId={medicoFilterDia ?? medicoFilterLista ?? null}
                treatments={treatments.map(t => ({
                  id: String(t._id),
                  name: t.name,
                  category: (t.category as string | null) ?? null,
                }))}
              />
            )}

            {/* Nova marcação (o modal tem seletor de data próprio) */}
            <AgendaToolbar
              clinicId={clinicId}
              clinic={{ label: activeBadge.label, color: activeBadge.fg }}
              date={date}
              promo={monthlyPromo}
              rooms={rooms.map(r => ({ id: String(r._id), name: r.name }))}
              doctors={doctorColumns.map(d => ({ id: d.id, name: d.name }))}
              treatments={treatments.map(t => ({
                id: String(t._id),
                name: t.name,
                category: (t.category as string | null) ?? null,
              }))}
              buttonLabel={
                <>
                  <CalendarPlus size={16} style={{ marginRight: 6 }} />
                  Nova marcação
                </>
              }
            />
          </div>
        </div>
      </div>

      {/* PAINEL POR CONFIRMAR (24h) — escalonamento para chamada telefónica */}
      {/* 25/11/2026: uma linha só, com o número; a lista abre ao clicar — com
          dezenas de marcações por confirmar empurrava a grelha para fora do
          ecrã */}
      {unconfirmed.length > 0 && (
        <details
          className='cdc-fold'
          style={{
            border: '1px solid #F0C36D',
            backgroundColor: '#FFF9EC',
            borderRadius: '12px',
            padding: '10px 16px',
          }}
        >
          <summary
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <PhoneCall size={16} color='#9A6700' style={{ flexShrink: 0 }} />
            <strong style={{ fontSize: '14px', color: '#9A6700' }}>
              Por confirmar — próximas 24h e 1.ª vez até 7 dias — ligar ao
              paciente ({unconfirmed.length})
            </strong>
            <span
              style={{
                marginLeft: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
                fontSize: '13px',
                fontWeight: 700,
                color: '#9A6700',
              }}
            >
              <span className='cdc-fold-when-closed'>Ver lista</span>
              <span className='cdc-fold-when-open'>Esconder</span>
              <ChevronRight size={15} className='cdc-fold-chevron' />
            </span>
          </summary>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              marginTop: 10,
            }}
          >
            {unconfirmed.map(a => {
              const p = patientById.get(String(a.patientId));
              const s = utcToLisbonMin(a.startAt);
              const isToday = s.date === todayStr;
              const isTomorrow = s.date === shiftDate(todayStr, 1);
              const dayLabel = isToday
                ? 'Hoje'
                : isTomorrow
                  ? 'Amanhã'
                  : `${s.date.slice(8, 10)}/${s.date.slice(5, 7)}`;
              return (
                <div
                  key={String(a._id)}
                  className='cdc-line'
                  style={{ fontSize: '13px', color: '#3A3F4A' }}
                >
                  <span
                    style={{
                      fontWeight: 700,
                      color: '#1B2A6B',
                      width: 96,
                      flexShrink: 0,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {dayLabel} {hhmm(s.min)}
                  </span>
                  <div className='cdc-line-main'>
                    <span style={{ fontWeight: 600, display: 'block' }}>
                      {p?.provisional && (
                        <span
                          style={{
                            marginRight: 6,
                            padding: '1px 6px',
                            borderRadius: 999,
                            backgroundColor: '#2743A6',
                            color: '#FFFFFF',
                            fontSize: '10px',
                            fontWeight: 800,
                          }}
                        >
                          1.ª VEZ
                        </span>
                      )}
                      {p?.name ?? '(paciente removido)'}
                    </span>
                    <span
                      style={{
                        display: 'block',
                        color: '#6A7186',
                        fontSize: '12px',
                      }}
                    >
                      {treatmentById.get(String(a.treatmentTypeId)) ?? '—'}
                      {a.doctorId
                        ? ` · ${doctorNameById.get(String(a.doctorId)) ?? ''}`
                        : ''}
                      {!a.reminder24hSentAt && (
                        <span style={{ color: '#9A6700' }}>
                          {' '}
                          · lembrete ainda não enviado
                        </span>
                      )}
                    </span>
                  </div>
                  {/* O telefone é a ação: botão tocável no mobile */}
                  <div className='cdc-line-meta'>
                    {p?.phone ? (
                      <a
                        href={`tel:${p.phone}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 10px',
                          borderRadius: '8px',
                          border: '1px solid #F0C36D',
                          backgroundColor: '#FFFFFF',
                          color: '#2743A6',
                          fontWeight: 700,
                          textDecoration: 'none',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        <PhoneCall size={13} />
                        {p.phone}
                      </a>
                    ) : (
                      <span style={{ color: '#B3261E', flexShrink: 0 }}>
                        sem telefone
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </details>
      )}

      {/* Médicos desta clínica sem horário definido — aviso de configuração */}
      {doctorsWithoutSchedule.length > 0 && (
        <div
          role='status'
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '6px 10px',
            padding: '10px 14px',
            borderRadius: '10px',
            backgroundColor: '#FFF7E6',
            border: '1px solid #F5C77A',
            color: '#7A4B00',
            fontSize: '13px',
            lineHeight: 1.4,
          }}
        >
          <span style={{ fontWeight: 700 }}>Sem horário nesta clínica:</span>
          {doctorsWithoutSchedule.map(d => (
            <Link
              key={d.id}
              href={`/admin/medicos/${d.id}?tab=dados`}
              style={{
                color: '#7A4B00',
                fontWeight: 600,
                textDecoration: 'underline',
                textUnderlineOffset: '2px',
              }}
            >
              {d.name}
            </Link>
          ))}
          <span style={{ color: '#9A6A1F' }}>
            — sem semana-tipo o médico não aparece na agenda. Defina os períodos
            em Corpo Clínico → Horários por clínica.
          </span>
        </div>
      )}

      {/* Filtro por médico */}
      {(view === 'lista'
        ? allDoctors.length > 1
        : doctorColumns.length > 1) && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <Link
            href={buildHref({ medico: null })}
            aria-current={!medicoParam ? 'true' : undefined}
            style={doctorPillStyle(!medicoParam, '#2743A6')}
          >
            Todos
          </Link>
          {(view === 'lista'
            ? allDoctors.map(d => ({
                id: String(d._id),
                name: d.name,
                color: doctorColor(String(d._id), d.color),
                fullDay:
                  allColumns.find(c => c.id === String(d._id))?.fullDay ??
                  false,
              }))
            : doctorColumns
          ).map(d => (
            <Link
              key={d.id}
              href={buildHref({ medico: d.id })}
              aria-current={medicoParam === d.id ? 'true' : undefined}
              style={doctorPillStyle(medicoParam === d.id, d.color)}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '999px',
                  display: 'inline-block',
                  backgroundColor: medicoParam === d.id ? '#FFFFFF' : d.color,
                }}
              />
              {d.name}
              {d.fullDay && (
                <span
                  title='Faz os dois turnos neste dia'
                  style={{
                    marginLeft: 2,
                    padding: '0 6px',
                    borderRadius: '999px',
                    backgroundColor: '#1F7A4C',
                    color: '#FFFFFF',
                    fontSize: '10px',
                    fontWeight: 800,
                    lineHeight: '16px',
                  }}
                >
                  Dia todo
                </span>
              )}
            </Link>
          ))}
        </div>
      )}

      {/* 5.ª ronda/11: quem NÃO trabalha neste dia — a cinzento, sem agenda */}
      {view === 'dia' && offDoctors.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            color: '#6A7186',
          }}
        >
          <span style={{ fontWeight: 700 }}>
            Não trabalham neste dia ({offDoctors.length}):
          </span>
          {offDoctors.map(d => (
            <span
              key={d.id}
              style={{
                padding: '3px 9px',
                borderRadius: '999px',
                backgroundColor: '#E6E9F1',
                color: '#6A7186',
                fontWeight: 600,
                textDecoration: offWithAppts.has(d.id) ? 'none' : undefined,
                border: offWithAppts.has(d.id)
                  ? '1px solid #B3261E'
                  : '1px solid transparent',
              }}
              title={
                offWithAppts.has(d.id)
                  ? 'Fora da escala mas com marcações neste dia — ver a coluna fechada na grelha'
                  : 'Agenda fechada neste dia'
              }
            >
              {d.name}
            </span>
          ))}
          <span>
            — para abrir a agenda de um deles só neste dia use{' '}
            <strong>Abrir / fechar dias</strong>.
          </span>
        </div>
      )}

      {/* Filtro de estado — só na vista Lista */}
      {view === 'lista' && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {LIST_STATUS_FILTERS.map(f => {
            const active = (estado ?? '') === f.value;
            return (
              <Link
                key={f.value || 'todas'}
                href={buildHref({ estado: f.value || null })}
                aria-current={active ? 'page' : undefined}
                style={{
                  padding: '6px 12px',
                  borderRadius: '999px',
                  fontSize: '13px',
                  fontWeight: 600,
                  textDecoration: 'none',
                  color: active ? '#FFFFFF' : '#1B2A6B',
                  backgroundColor: active ? '#1B2A6B' : '#FFFFFF',
                  border: `1px solid ${active ? '#1B2A6B' : '#D8DEEF'}`,
                }}
              >
                {f.label}
              </Link>
            );
          })}
        </div>
      )}

      {/* Corpo da vista */}
      {view === 'dia' ? (
        // 25/11/2026 (Victor: "o calendário foi lá para baixo"): grelha à
        // esquerda e barra lateral de largura fixa à direita, presa ao topo
        <AgendaSideLayout
          date={date}
          main={
            <AgendaGrid
              key={openAppointmentId ?? 'grelha'}
              openAppointmentId={openAppointmentId}
              gridStart={gridStart}
              gridEnd={gridEnd}
              doctors={visibleColumns}
              appointments={gridAppointments}
              rescheduleClinics={rescheduleClinics}
              labOptions={labOptions}
              historyHref={`/admin/agenda/historico?clinic=${clinic.slug}`}
              newAppointment={{
                clinicId,
                clinic: { label: activeBadge.label, color: activeBadge.fg },
                date,
                canCreate: date >= todayStr,
                doctors: doctorColumns.map(d => ({ id: d.id, name: d.name })),
                treatments: treatments.map(t => ({
                  id: String(t._id),
                  name: t.name,
                  category: (t.category as string | null) ?? null,
                })),
                rooms: rooms.map(r => ({ id: String(r._id), name: r.name })),
                promo: monthlyPromo,
              }}
            />
          }
        >
          {/* P4: calendário com cores de ocupação, da clínica ou de um médico */}
          <OccupancyCalendar
            month={calMonth}
            days={occupancy}
            selectedDate={date}
            todayStr={todayStr}
            makeDayHref={d => buildHref({ date: d })}
            makeMonthHref={m => `${buildHref({})}&cal=${m}`}
            header={
              <CalendarDoctorSelect
                value={calMedico ?? ''}
                options={[
                  {
                    value: '',
                    label: 'Todos os médicos',
                    // com a página filtrada por um médico, "todos" tem de
                    // ficar escrito no endereço para valer
                    href: `${buildHref({ calmed: medicoFilterLista ? 'todos' : null })}&cal=${calMonth}`,
                  },
                  ...allColumns.map(d => ({
                    value: d.id,
                    label: d.name,
                    href: `${buildHref({ calmed: d.id })}&cal=${calMonth}`,
                  })),
                ]}
              />
            }
          />
          {/* Registo de cancelamentos do dia (Victor, 11–12/11/2026) */}
          <CancelledBox
            entries={
              medicoFilterDia
                ? cancelledEntries.filter(
                    e => e.doctorName === doctorNameById.get(medicoFilterDia),
                  )
                : cancelledEntries
            }
            dateLabel={dateLabel}
            historyHref={`/admin/agenda/historico?clinic=${clinic.slug}`}
          />
          {/* 8.ª ronda/10: quem pediu outro horário e encaixa neste dia */}
          <WaitlistBox
            dateLabel={dateLabel}
            totalActive={waitlistAll.length}
            freedByDoctor={freedByDoctor}
            entries={waitlistDay.map(w => ({
              id: w.id,
              doctorName: w.doctorName,
              preference: w.preference,
              note: w.note,
              patientName: w.patientName,
              phone: w.phone,
              appointmentLabel: w.appointmentLabel,
              appointmentHref: `/admin/agenda?clinic=${clinic.slug}&date=${w.appointmentDay}&marcacao=${w.appointmentId}`,
            }))}
          />
          {/* 9.ª ronda/17: pedidos para um médico num dia sem horário ou cheio */}
          <DayRequestsBox
            clinicId={clinicId}
            date={date}
            minDate={todayLisbon()}
            doctors={allDoctors.map(d => ({ id: String(d._id), name: d.name }))}
            entries={dayRequests.map(r => ({
              id: r.id,
              patientName: r.patientName,
              phone: r.phone,
              doctorName: r.doctorName,
              dayLabel: r.dayLabel,
              note: r.note,
              state: r.state,
              freeFrom: r.freeFrom,
              dayHref: `/admin/agenda?clinic=${clinic.slug}&date=${r.dayIso}&medico=${r.doctorId}`,
            }))}
          />
        </AgendaSideLayout>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {appts.length === 0 && (
            <p
              style={{
                margin: 0,
                padding: '24px',
                textAlign: 'center',
                fontSize: '14px',
                color: '#6A7186',
                border: '1px dashed #D8DEEF',
                borderRadius: '12px',
              }}
            >
              Sem marcações neste período com os filtros ativos.
            </p>
          )}
          {[...listByDay.entries()].map(([day, dayAppts]) => (
            <div key={day}>
              <h2
                style={{
                  margin: '0 0 8px',
                  fontSize: '14px',
                  fontWeight: 700,
                  color: day === todayStr ? '#2743A6' : '#1B2A6B',
                }}
              >
                {ptDateLabel(day)}
                {day === todayStr ? ' · Hoje' : ''}
                <span
                  style={{
                    marginLeft: 8,
                    fontWeight: 600,
                    color: '#6A7186',
                  }}
                >
                  {dayAppts.length}{' '}
                  {dayAppts.length === 1 ? 'marcação' : 'marcações'}
                </span>
              </h2>
              <div
                style={{
                  border: '1px solid #D8DEEF',
                  borderRadius: '12px',
                  overflow: 'hidden',
                  backgroundColor: '#FFFFFF',
                }}
              >
                {dayAppts.map((a, i) => {
                  const p = patientById.get(String(a.patientId));
                  const s = utcToLisbonMin(a.startAt);
                  const e = utcToLisbonMin(a.endAt);
                  const meta = STATUS_META[a.status as AppointmentStatus];
                  return (
                    <div
                      key={String(a._id)}
                      className='cdc-line'
                      style={{
                        padding: '10px 14px',
                        borderTop: i === 0 ? 'none' : '1px solid #EEF0F4',
                        fontSize: '13px',
                      }}
                    >
                      <span
                        style={{
                          fontWeight: 700,
                          color: '#1B2A6B',
                          width: 92,
                          flexShrink: 0,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {hhmm(s.min)}–
                        {hhmm(e.date === s.date ? e.min : 24 * 60)}
                      </span>
                      <div className='cdc-line-main'>
                        <span
                          style={{
                            display: 'block',
                            fontWeight: 600,
                            color: '#1B2A6B',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {p ? (
                            <Link
                              href={`/admin/pacientes/${String(p._id)}?tab=consultas`}
                              style={{
                                color: 'inherit',
                                textDecoration: 'underline',
                                textDecorationColor: '#C9D2EE',
                                textUnderlineOffset: '3px',
                              }}
                              aria-label={`Abrir consultas de ${p.name}`}
                            >
                              {p.name}
                            </Link>
                          ) : (
                            '(paciente removido)'
                          )}
                          {a.isUrgent && (
                            <span
                              style={{
                                marginLeft: 7,
                                color: '#B3261E',
                                fontSize: 11,
                                fontWeight: 700,
                              }}
                            >
                              Urgente
                            </span>
                          )}
                          {p?.processNumber ? (
                            <span style={{ color: '#6A7186', fontWeight: 500 }}>
                              {' '}
                              · {p.processNumber}
                            </span>
                          ) : null}
                        </span>
                        <span
                          style={{
                            display: 'block',
                            color: '#6A7186',
                            fontSize: '12px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {treatmentById.get(String(a.treatmentTypeId)) ?? '—'}
                          {' · '}
                          {a.doctorId
                            ? (doctorNameById.get(String(a.doctorId)) ?? '—')
                            : 'Sem médico'}
                        </span>
                      </div>
                      <div className='cdc-line-meta'>
                        {p?.phone && (
                          <a
                            href={`tel:${p.phone}`}
                            style={{
                              color: '#2743A6',
                              fontWeight: 600,
                              fontSize: '12px',
                              textDecoration: 'none',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {p.phone}
                          </a>
                        )}
                        <span
                          style={{
                            padding: '3px 10px',
                            borderRadius: '999px',
                            fontSize: '12px',
                            fontWeight: 700,
                            backgroundColor: meta.bg,
                            color: meta.fg,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {statusWithConfirmation(meta.label, a.status, a.confirmedVia as string | null)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function doctorPillStyle(active: boolean, color: string): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 12px',
    borderRadius: '999px',
    fontSize: '13px',
    fontWeight: 600,
    textDecoration: 'none',
    color: active ? '#FFFFFF' : '#1B2A6B',
    backgroundColor: active ? color : '#FFFFFF',
    border: `1px solid ${active ? color : '#D8DEEF'}`,
  };
}

const navBtnStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 34,
  height: 34,
  border: '1px solid #D8DEEF',
  borderRadius: '8px',
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
  textDecoration: 'none',
} as const;

const todayBtnStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '8px 12px',
  border: '1px solid #D8DEEF',
  borderRadius: '8px',
  fontSize: '13px',
  fontWeight: 600,
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
  textDecoration: 'none',
} as const;
