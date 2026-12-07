// 📄 src/app/admin/sala-espera/page.tsx
// =============================================================================
// CDC Clínicas — Admin/Receção: Gestão de sala de espera (Fase 2, P6)
// -----------------------------------------------------------------------------
// Paridade com o ecrã "Sala de Espera e Atendimentos" do Dentoral:
//   Ordem · Agenda · Deu entrada · Início consulta · Esperou · Fim · Tempo ·
//   Urgência · Médico · Paciente — e no rodapé "Tempo médio de espera" e
//   "Tempo médio das consultas".
// Fonte: timestamps que a máquina de estados já grava (checkedInAt,
// startedAt, completedAt). Por clínica e dia (?clinic=&date=); refresh
// automático a cada 30 s no dia de hoje.
// =============================================================================

import { defaultClinicForPost } from '@/lib/post-clinic';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Siren } from 'lucide-react';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import { getActiveClinics } from '@/models/Clinic';
import Appointment from '@/models/Appointment';
import Patient from '@/models/Patient';
import Doctor from '@/models/Doctor';
import TreatmentType from '@/models/TreatmentType';
import {
  lisbonToUtc,
  todayLisbon,
  workingRangesForDate,
} from '@/lib/availability';
import { followUpLabel } from '@/lib/follow-up';
import {
  arrivalNumber,
  sortWaitingRoomNewestFirst,
} from '@/lib/waiting-room-order';
import { Badge } from '@/components/ui/Badge';
import AutoRefresh from '@/components/ui/AutoRefresh';
import { UndoCheckInButton } from '@/components/sala-espera/UndoCheckInButton';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sala de espera' };

function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
const hm = (d: Date | null | undefined) =>
  d
    ? new Intl.DateTimeFormat('pt-PT', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Lisbon',
      }).format(d)
    : '—';
const dur = (ms: number | null) => {
  if (ms == null || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`;
};
const STATUS_LABEL: Record<string, string> = {
  'checked-in': 'A aguardar',
  'in-progress': 'Em consulta',
  completed: 'Concluída',
  'no-show': 'Falta',
};
const STATUS_VARIANT: Record<
  string,
  'success' | 'warning' | 'danger' | 'info' | 'neutral'
> = {
  'checked-in': 'warning',
  'in-progress': 'success',
  completed: 'neutral',
  'no-show': 'danger',
};

export default async function SalaEsperaPage({
  searchParams,
}: {
  searchParams: Promise<{ clinic?: string; date?: string; medico?: string }>;
}) {
  const sp = await searchParams;
  const session = await auth();
  if (!session?.user) return null;

  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? '')
    ? (sp.date as string)
    : todayLisbon();
  const isToday = date === todayLisbon();

  await dbConnect();
  const clinics = await getActiveClinics();
  const clinic =
    clinics.find(c => c.slug === sp.clinic) ?? (await defaultClinicForPost(clinics));
  if (!clinic) return null;

  const allAppts = await Appointment.find({
    clinicId: clinic._id,
    startAt: { $gte: lisbonToUtc(date, 0), $lt: lisbonToUtc(date, 24 * 60) },
    status: { $in: ['checked-in', 'in-progress', 'completed', 'no-show'] },
  })
    .select(
      'patientId doctorId treatmentTypeId startAt status isUrgent checkedInAt startedAt completedAt followUp',
    )
    .lean();
  // Primeiro dia (Victor, 02/12/2026, ponto 04): filtro por médico — com
  // vários médicos ao mesmo tempo, a sala de espera misturava todos.
  // Auditoria 2: também os médicos escalados neste dia que ainda não têm
  // ninguém na sala (não só os que já têm marcações)
  const scheduledDoctors = (
    await Doctor.find({ active: true, 'clinicSchedules.clinicId': clinic._id })
  ).filter(d => workingRangesForDate(d, clinic, date).length > 0);
  const dayDoctorIds = [
    ...new Set([
      ...scheduledDoctors.map(d => String(d._id)),
      ...allAppts.map(a => (a.doctorId ? String(a.doctorId) : '')).filter(Boolean),
    ]),
  ];
  const medico =
    sp.medico && dayDoctorIds.includes(sp.medico) ? sp.medico : null;
  const appts = medico
    ? allAppts.filter(a => String(a.doctorId) === medico)
    : allAppts;

  const [patients, doctors, treatments] = await Promise.all([
    Patient.find({ _id: { $in: appts.map(a => a.patientId) } })
      .select('name processNumber')
      .lean(),
    Doctor.find({}).select('name color').lean(),
    TreatmentType.find({ _id: { $in: appts.map(a => a.treatmentTypeId) } })
      .select('name')
      .lean(),
  ]);
  const pById = new Map(patients.map(p => [String(p._id), p]));
  const dById = new Map(doctors.map(d => [String(d._id), d]));
  const tById = new Map(treatments.map(t => [String(t._id), t.name]));

  const now = new Date().getTime();
  const unsortedRows = appts
    .map(a => {
      const checkedIn = a.checkedInAt
        ? new Date(a.checkedInAt).getTime()
        : null;
      const started = a.startedAt ? new Date(a.startedAt).getTime() : null;
      const completed = a.completedAt
        ? new Date(a.completedAt).getTime()
        : null;
      // Esperou: entrada → início (ou → agora, se ainda a aguardar)
      const waitMs =
        checkedIn != null
          ? started != null
            ? started - checkedIn
            : a.status === 'checked-in'
              ? now - checkedIn
              : null
          : null;
      const consultMs =
        started != null
          ? completed != null
            ? completed - started
            : a.status === 'in-progress'
              ? now - started
              : null
          : null;
      return {
        id: String(a._id),
        orderKey: checkedIn ?? new Date(a.startAt).getTime(),
        agenda: hm(a.startAt as Date),
        checkedIn: hm(a.checkedInAt as Date | null),
        started: hm(a.startedAt as Date | null),
        completed: hm(a.completedAt as Date | null),
        waitMs,
        consultMs,
        waitLive: a.status === 'checked-in',
        consultLive: a.status === 'in-progress',
        status: a.status,
        isUrgent: !!a.isUrgent,
        patient: pById.get(String(a.patientId)),
        doctor: a.doctorId ? dById.get(String(a.doctorId)) : null,
        treatment: tById.get(String(a.treatmentTypeId)) ?? '—',
        // Ponto 35 (27/11): resposta do médico a "Há próxima consulta?"
        followUp: followUpLabel(a.followUp),
        followUpNeeded: a.followUp?.needed === true,
      };
    });
  // Pedidos de 04/12 (08): os últimos a chegar em cima
  const rows = sortWaitingRoomNewestFirst(unsortedRows);

  const waits = rows
    .filter(r => r.waitMs != null && !r.waitLive)
    .map(r => r.waitMs as number);
  const consults = rows
    .filter(r => r.consultMs != null && !r.consultLive)
    .map(r => r.consultMs as number);
  const avg = (arr: number[]) =>
    arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const waitingNow = rows.filter(r => r.status === 'checked-in').length;
  const inConsult = rows.filter(r => r.status === 'in-progress').length;

  const dateLabel = (() => {
    const raw = new Intl.DateTimeFormat('pt-PT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'Europe/Lisbon',
    }).format(lisbonToUtc(date, 12 * 60));
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  })();

  const href = (over: { clinic?: string; date?: string; medico?: string | null }) => {
    const m = over.medico === undefined ? medico : over.medico;
    // ao mudar de clínica o filtro de médico cai
    const keepM = over.clinic && over.clinic !== clinic.slug ? null : m;
    return `/admin/sala-espera?clinic=${over.clinic ?? clinic.slug}&date=${over.date ?? date}${keepM ? `&medico=${keepM}` : ''}`;
  };
  const dayDoctors = dayDoctorIds
    .map(id => ({ id, name: dById.get(id)?.name ?? 'Médico' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt'));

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
  const td: React.CSSProperties = {
    padding: '10px 12px',
    fontSize: '13px',
    color: '#1B2A6B',
    borderBottom: '1px solid #F4F6FB',
    verticalAlign: 'middle',
    whiteSpace: 'nowrap',
  };
  const tdNum: React.CSSProperties = {
    ...td,
    fontVariantNumeric: 'tabular-nums',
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
  const kpi = (label: string, value: string, color = '#1B2A6B') => (
    <div
      style={{
        ...card,
        padding: '12px 16px',
        minWidth: 150,
        flex: '1 1 150px',
      }}
    >
      <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>{label}</p>
      <p
        style={{ margin: '4px 0 0', fontSize: '20px', fontWeight: 700, color }}
      >
        {value}
      </p>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {isToday && <AutoRefresh intervalMs={30_000} />}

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
            Sala de espera
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '14px', color: '#6A7186' }}>
            {clinic.name} · {dateLabel}
            {isToday ? ' · atualiza a cada 30 s' : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          {clinics.map(c => (
            <Link
              key={String(c._id)}
              href={href({ clinic: c.slug })}
              style={{
                ...navBtn,
                ...(c.slug === clinic.slug
                  ? { backgroundColor: '#2743A6', color: '#FFFFFF' }
                  : {}),
              }}
              aria-current={c.slug === clinic.slug ? 'page' : undefined}
            >
              {c.name}
            </Link>
          ))}
          <span style={{ width: 8 }} />
          <Link
            href={href({ date: shiftDate(date, -1) })}
            style={navBtn}
            aria-label='Dia anterior'
          >
            <ChevronLeft size={16} />
          </Link>
          <Link
            href={href({ date: todayLisbon() })}
            aria-current={isToday ? 'date' : undefined}
            style={{
              ...navBtn,
              backgroundColor: isToday ? '#2743A6' : '#FFFFFF',
              color: isToday ? '#FFFFFF' : '#1B2A6B',
            }}
          >
            Hoje
          </Link>
          <Link
            href={href({ date: shiftDate(date, 1) })}
            style={navBtn}
            aria-label='Dia seguinte'
          >
            <ChevronRight size={16} />
          </Link>
        </div>
      </div>

      {dayDoctors.length > 1 && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: '13px', fontWeight: 600, color: '#6A7186', marginRight: 4 }}>
            Médico:
          </span>
          {[{ id: null as string | null, name: 'Todos' }, ...dayDoctors].map(d => {
            const active = medico === d.id;
            return (
              <Link
                key={d.id ?? 'todos'}
                href={href({ medico: d.id })}
                style={{
                  ...navBtn,
                  padding: '6px 10px',
                  ...(active ? { backgroundColor: '#2743A6', color: '#FFFFFF' } : {}),
                }}
                aria-current={active ? 'page' : undefined}
              >
                {d.name}
              </Link>
            );
          })}
        </div>
      )}

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
        {kpi(
          'A aguardar agora',
          String(waitingNow),
          waitingNow > 0 ? '#B26A00' : '#1B2A6B',
        )}
        {kpi(
          'Em consulta',
          String(inConsult),
          inConsult > 0 ? '#0F7B4D' : '#1B2A6B',
        )}
        {kpi('Atendimentos do dia', String(rows.length))}
        {kpi('Tempo médio de espera', dur(avg(waits)))}
        {kpi('Tempo médio das consultas', dur(avg(consults)))}
      </div>

      <div style={card}>
        <div style={{ overflowX: 'auto' }}>
          <table
            aria-label={`Atendimentos de ${clinic.name} em ${dateLabel}`}
            style={{ width: '100%', borderCollapse: 'collapse', minWidth: 980 }}
          >
            <caption
              style={{
                position: 'absolute',
                width: 1,
                height: 1,
                padding: 0,
                margin: -1,
                overflow: 'hidden',
                clip: 'rect(0, 0, 0, 0)',
                whiteSpace: 'nowrap',
                border: 0,
              }}
            >
              Atendimentos da sala de espera
            </caption>
            <thead>
              <tr>
                <th scope="col" style={th}>#</th>
                <th scope="col" style={th}>Agenda</th>
                <th scope="col" style={th}>Deu entrada</th>
                <th scope="col" style={th}>Início</th>
                <th scope="col" style={th}>Esperou</th>
                <th scope="col" style={th}>Fim</th>
                <th scope="col" style={th}>Tempo</th>
                <th scope="col" style={th}>Paciente</th>
                <th scope="col" style={th}>Ato</th>
                <th scope="col" style={th}>Médico</th>
                <th scope="col" style={th}>Estado</th>
                <th scope="col" style={th}>Próxima consulta</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td style={{ ...td, color: '#6A7186' }} colSpan={12}>
                    Sem atendimentos neste dia.
                  </td>
                </tr>
              )}
              {rows.map((r, i) => (
                <tr
                  key={r.id}
                  style={{
                    backgroundColor:
                      r.status === 'checked-in'
                        ? '#FFF9EC'
                        : r.status === 'in-progress'
                          ? '#EDF9F2'
                          : 'transparent',
                  }}
                >
                  <td style={tdNum}>{arrivalNumber(i, rows.length)}</td>
                  <td style={tdNum}>{r.agenda}</td>
                  <td style={tdNum}>{r.checkedIn}</td>
                  <td style={tdNum}>{r.started}</td>
                  <td
                    style={{
                      ...tdNum,
                      fontWeight: r.waitLive ? 700 : 400,
                      color:
                        r.waitMs != null && r.waitMs > 20 * 60_000
                          ? '#B3261E'
                          : '#1B2A6B',
                    }}
                  >
                    {dur(r.waitMs)}
                    {r.waitLive ? ' …' : ''}
                    {r.waitMs != null && r.waitMs > 20 * 60_000 && (
                      <span style={{ marginLeft: 6 }}>
                        <Badge variant="danger">Atraso</Badge>
                      </span>
                    )}
                  </td>
                  <td style={tdNum}>{r.completed}</td>
                  <td
                    style={{ ...tdNum, fontWeight: r.consultLive ? 700 : 400 }}
                  >
                    {dur(r.consultMs)}
                    {r.consultLive ? ' …' : ''}
                  </td>
                  <td style={td}>
                    {r.isUrgent && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          marginRight: 6,
                          color: '#B3261E',
                          fontSize: 11,
                          fontWeight: 700,
                        }}
                      >
                        <Siren size={13} aria-hidden="true" />
                        Urgente
                      </span>
                    )}
                    {r.patient ? (
                      <Link
                        href={`/admin/pacientes/${String(r.patient._id)}`}
                        style={{
                          color: '#1B2A6B',
                          textDecoration: 'none',
                          fontWeight: 600,
                        }}
                      >
                        {r.patient.name}
                      </Link>
                    ) : (
                      <span style={{ color: '#6A7186' }}>
                        Paciente não disponível
                      </span>
                    )}
                    {r.patient && (
                      <span style={{ color: '#9AA1B4', fontSize: '11px' }}>
                        {' '}
                        · {r.patient.processNumber}
                      </span>
                    )}
                  </td>
                  <td style={{ ...td, whiteSpace: 'normal', maxWidth: 220 }}>
                    {r.treatment}
                  </td>
                  <td style={td}>
                    {r.doctor ? (
                      <>
                        <span
                          aria-hidden="true"
                          style={{
                            display: 'inline-block',
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            backgroundColor:
                              (r.doctor.color as string) ?? '#C7CEE0',
                            marginRight: 6,
                          }}
                        />
                        {r.doctor.name}
                      </>
                    ) : (
                      <span style={{ color: '#9AA1B4' }}>Sem médico</span>
                    )}
                  </td>
                  <td style={td}>
                    <Badge variant={STATUS_VARIANT[r.status] ?? 'neutral'}>
                      {STATUS_LABEL[r.status] ?? r.status}
                    </Badge>
                    {/* 7.ª ronda/A5: tirar o paciente da sala de espera */}
                    {r.status === 'checked-in' && (
                      <UndoCheckInButton appointmentId={r.id} />
                    )}
                  </td>
                  {/* Ponto 35 (27/11): o médico disse se há próxima consulta */}
                  <td
                    style={{
                      ...td,
                      fontSize: '12.5px',
                      fontWeight: r.followUpNeeded ? 700 : 400,
                      color: r.followUpNeeded ? '#8A5A00' : '#6A7186',
                      maxWidth: 260,
                    }}
                  >
                    {r.followUp ?? (r.status === 'completed' ? '—' : '')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <p style={{ margin: 0, fontSize: '12px', color: '#9AA1B4' }}>
        Esperou = da entrada (check-in) ao início da consulta; a vermelho acima
        de 20 min. As médias só contam atendimentos já iniciados/concluídos.
      </p>
    </div>
  );
}
