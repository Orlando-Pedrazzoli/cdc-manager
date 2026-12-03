// 📄 src/app/admin/cobranca/page.tsx
// =============================================================================
// CDC Clínicas — Receção: Cobrança
// -----------------------------------------------------------------------------
// A fila de cobrança POR CLÍNICA (?clinic=, padrão da agenda): atos
// executados (completed) ainda sem fatura, agrupados por paciente, com
// checkout no modal. Em baixo, as cobranças de hoje da clínica.
// Servida pelo índice {clinicId, status, invoiceId, executedAt} criado
// no arranque do Sprint 3 — a fila nasceu antes do ecrã.
//
// 6.ª ronda/10 (Victor, nov. 2026): FILTROS na fila — ano, mês, dia (data em
// que o ato foi feito), paciente, tratamento, médico e laboratório (pacientes
// com trabalho pedido a esse laboratório nesta clínica). Tudo em GET, para o
// endereço se poder guardar/partilhar. Sem filtros, a fila mostra só os
// primeiros MAX_CARDS pacientes (eram ~950 cartões de uma vez).
// =============================================================================

import { defaultClinicForPost } from '@/lib/post-clinic';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Link from 'next/link';
import Procedure from '@/models/Procedure';
import User from '@/models/User';
import Patient from '@/models/Patient';
import Doctor from '@/models/Doctor';
import Invoice from '@/models/Invoice';
import Appointment from '@/models/Appointment';
import { followUpLabel } from '@/lib/follow-up';
import LabCase from '@/models/LabCase';
import Supplier from '@/models/Supplier';
import { patientSearchOr } from '@/lib/patient-search';
import { getActiveClinics } from '@/models/Clinic';
import { clinicBadge, clinicLabel } from '@/lib/branding';
import TreatmentType from '@/models/TreatmentType';
import Warehouse from '@/models/Warehouse';
import { getOrganizationSettings } from '@/lib/org-settings';
import { lisbonToUtc, todayLisbon } from '@/lib/availability';
import { cobrancaOpensToday } from '@/lib/cobranca-filters';
import { formatCents } from '@/lib/commissions';
import { paymentMethodsLabel } from '@/lib/checkout-payments';
import {
  CheckoutModal,
  type BillableAct,
} from '@/components/cobranca/CheckoutModal';
import { patientNameWithProcess, processLabel } from '@/lib/domain';
import { VoidEntryButton } from '@/components/clinico/VoidEntryButton';
import { splitTodayCharges } from '@/lib/cobranca-filters';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Cobranças' };

function lisbonDateTime(d: Date): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Lisbon',
  }).format(d);
}

const MAX_CARDS = 100;
const MONTHS = [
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
const OID_RE = /^[0-9a-fA-F]{24}$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pad2 = (n: number) => String(n).padStart(2, '0');

/** Ano / mês / dia → intervalo [início, fim[ em UTC (hora de Lisboa).
 *  Mês sem ano = ano corrente; dia só conta com mês. */
function executedRange(
  ano: number | null,
  mes: number | null,
  dia: number | null,
  currentYear: number,
): { start: Date; end: Date } | null {
  if (!ano && !mes) return null;
  const y = ano ?? currentYear;
  if (!mes) {
    return {
      start: lisbonToUtc(`${y}-01-01`, 0),
      end: lisbonToUtc(`${y + 1}-01-01`, 0),
    };
  }
  const daysInMonth = new Date(Date.UTC(y, mes, 0)).getUTCDate();
  if (dia && dia <= daysInMonth) {
    const d = `${y}-${pad2(mes)}-${pad2(dia)}`;
    return { start: lisbonToUtc(d, 0), end: lisbonToUtc(d, 24 * 60) };
  }
  const nextY = mes === 12 ? y + 1 : y;
  const nextM = mes === 12 ? 1 : mes + 1;
  return {
    start: lisbonToUtc(`${y}-${pad2(mes)}-01`, 0),
    end: lisbonToUtc(`${nextY}-${pad2(nextM)}-01`, 0),
  };
}

const filterField: React.CSSProperties = {
  borderRadius: '8px',
  border: '1px solid #D8DEEF',
  padding: '7px 10px',
  fontSize: '13px',
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
  maxWidth: '100%',
};
const filterLabel: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  fontSize: '12px',
  fontWeight: 600,
  color: '#6A7186',
};

export default async function CobrancaPage({
  searchParams,
}: {
  searchParams: Promise<{
    clinic?: string;
    ano?: string;
    mes?: string;
    dia?: string;
    /** ponto 24: "1" = todos os dias (sem isto, e sem data, abre em hoje) */
    todos?: string;
    paciente?: string;
    tratamento?: string;
    medico?: string;
    lab?: string;
  }>;
}) {
  const sp = await searchParams;
  const clinicParam = sp.clinic;
  const session = await auth();
  if (!session?.user) return null;

  await dbConnect();
  const clinics = await getActiveClinics();
  const clinic =
    clinics.find(c => c.slug === clinicParam) ?? (await defaultClinicForPost(clinics));
  if (!clinic) return null;

  const today = todayLisbon();
  const currentYear = Number(today.slice(0, 4));

  // --- Filtros (6.ª ronda/10) -------------------------------------------------
  const int = (v: string | undefined, min: number, max: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
  };
  // Ponto 24 (Giulia, 27/11): "ao abrir a aba de cobranças, filtrar primeiro
  // pela data de hoje — evita erros de cobrança de outros dias e de outros
  // pacientes". Sem data no endereço a fila abre no dia de hoje; quem
  // escolhe "Todos" no filtro (ano= vazio no endereço) ou carrega em "Ver
  // todos os dias" (todos=1) vê a fila completa, como antes.
  const openToday = cobrancaOpensToday(sp);
  const [tYear, tMonth, tDay] = today.split('-').map(Number);
  const fAno = openToday ? tYear : int(sp.ano, 2000, currentYear + 1);
  const fMes = openToday ? tMonth : int(sp.mes, 1, 12);
  const fDia = openToday ? tDay : fMes ? int(sp.dia, 1, 31) : null;
  const fPaciente = (sp.paciente ?? '').trim().slice(0, 80);
  const fTratamento = (sp.tratamento ?? '').trim().slice(0, 80);
  const fMedico = sp.medico && OID_RE.test(sp.medico) ? sp.medico : '';
  const fLab = sp.lab && OID_RE.test(sp.lab) ? sp.lab : '';
  const hasFilters = Boolean(
    fAno || fMes || fPaciente || fTratamento || fMedico || fLab,
  );

  const procFilter: Record<string, unknown> = {
    clinicId: clinic._id,
    status: 'completed',
    invoiceId: null,
  };
  const range = executedRange(fAno, fMes, fDia, currentYear);
  if (range) procFilter.executedAt = { $gte: range.start, $lt: range.end };
  if (fTratamento) {
    procFilter.nameSnapshot = { $regex: escapeRe(fTratamento), $options: 'i' };
  }
  if (fMedico) procFilter.doctorId = fMedico;

  // Paciente (nome, n.º de processo, telemóvel, NIF…) e laboratório
  // resolvem-se para listas de pacientes; os dois juntos = interseção
  let patientIdFilter: string[] | null = null;
  if (fPaciente) {
    const or = patientSearchOr(fPaciente);
    const found = or.length
      ? await Patient.find({ $or: or }).select('_id').limit(2000).lean()
      : [];
    patientIdFilter = found.map(p => String(p._id));
  }
  if (fLab) {
    const withLab = (
      await LabCase.distinct('patientId', {
        clinicId: clinic._id,
        supplierId: fLab,
        status: { $ne: 'cancelled' },
      })
    ).map(String);
    patientIdFilter = patientIdFilter
      ? patientIdFilter.filter(id => withLab.includes(id))
      : withLab;
  }
  if (patientIdFilter) procFilter.patientId = { $in: patientIdFilter };

  const dayStart = lisbonToUtc(today, 0);
  const dayEnd = lisbonToUtc(today, 24 * 60);
  const [pendingProcs, paidTodayInvoices, voidedTodayInvoices, filterDoctors, filterLabs] =
    await Promise.all([
    Procedure.find(procFilter)
      .sort({ executedAt: 1 })
      .lean(),
    Invoice.find({
      clinicId: clinic._id,
      paidAt: { $gte: dayStart, $lt: dayEnd },
    })
      .sort({ paidAt: -1 })
      .lean(),
    // Pedido do Victor (30/11): a fatura anulada sai das cobranças do dia e
    // passa a aparecer à parte, como anulada hoje (seja de que dia for)
    Invoice.find({
      clinicId: clinic._id,
      status: 'voided',
      voidedAt: { $gte: dayStart, $lt: dayEnd },
    })
      .sort({ voidedAt: -1 })
      .lean(),
    Doctor.find({ active: true }).select('name').sort({ name: 1 }).lean(),
    Supplier.find({ isLab: true }).select('name').sort({ name: 1 }).lean(),
  ]);

  const { charged: todayInvoices, voided: voidedToday } = splitTodayCharges(
    paidTodayInvoices,
    voidedTodayInvoices,
  );
  // Só a gestão anula lançamentos (a receção não corrige lançamentos clínicos)
  const isAdmin = session.user.role === 'admin';
  const patientIds = [
    ...new Set([
      ...pendingProcs.map(p => String(p.patientId)),
      ...todayInvoices.map(i => String(i.patientId)),
      ...voidedToday.map(i => String(i.patientId)),
    ]),
  ];
  // Parte 2 do primeiro dia (Victor, 02/12, ponto 02): nas cobranças de hoje,
  // o médico que lançou os atos e quem faturou
  const todayProcIds = todayInvoices.flatMap(i => (i.lines ?? []).map(l => l.procedureId));
  const todayProcs = todayProcIds.length
    ? await Procedure.find({ _id: { $in: todayProcIds } }).select('doctorId').lean()
    : [];
  const todayProcDoctor = new Map(
    todayProcs.map(pr => [String(pr._id), pr.doctorId ? String(pr.doctorId) : '']),
  );
  const doctorIds = [
    ...new Set([
      ...pendingProcs.map(p => String(p.doctorId)),
      ...[...todayProcDoctor.values()].filter(Boolean),
    ]),
  ];
  const issuerIds = [...new Set(todayInvoices.map(i => String(i.issuedByUserId)))];
  const issuers = issuerIds.length
    ? await User.find({ _id: { $in: issuerIds } }).select('name').lean()
    : [];
  const issuerName = new Map(issuers.map(u => [String(u._id), u.name as string]));
  const [patients, doctors] = await Promise.all([
    patientIds.length
      ? Patient.find({ _id: { $in: patientIds } })
          .select('name processNumber nif')
          .lean()
      : [],
    doctorIds.length
      ? Doctor.find({ _id: { $in: doctorIds } })
          .select('name')
          .lean()
      : [],
  ]);
  const patientById = new Map(patients.map(p => [String(p._id), p]));
  const doctorName = new Map(doctors.map(d => [String(d._id), d.name]));

  // Agrupar a fila por paciente
  const queue = new Map<string, typeof pendingProcs>();
  for (const p of pendingProcs) {
    const key = String(p.patientId);
    if (!queue.has(key)) queue.set(key, []);
    queue.get(key)!.push(p);
  }
  const queueTotalCents = pendingProcs.reduce((s, p) => s + p.priceCents, 0);
  // Sem filtros a fila inteira não cabe no ecrã: mostram-se os primeiros
  // (os mais antigos por cobrar) e pede-se para filtrar
  const queueEntries = [...queue.entries()];
  const shownEntries = queueEntries.slice(0, MAX_CARDS);
  const hiddenCount = queueEntries.length - shownEntries.length;
  const todayTotalCents = todayInvoices.reduce((s, i) => s + i.totalCents, 0);

  // Ponto 35 (Giulia, 27/11): o que o médico respondeu a "Há próxima
  // consulta?" nas consultas dos atos em fila — para a receção marcar com o
  // paciente ainda no balcão. Só as respostas "sim".
  const queueAppointmentIds = [
    ...new Set(
      shownEntries.flatMap(([, procs]) =>
        procs.filter(p => p.appointmentId).map(p => String(p.appointmentId)),
      ),
    ),
  ];
  const followAppts = queueAppointmentIds.length
    ? await Appointment.find({
        _id: { $in: queueAppointmentIds },
        'followUp.needed': true,
      })
        .select('patientId followUp completedAt')
        .sort({ completedAt: -1 })
        .lean()
    : [];
  const followByPatient = new Map<string, string[]>();
  for (const a of followAppts) {
    const text = followUpLabel(a.followUp);
    if (!text) continue;
    const key = String(a.patientId);
    const when = a.completedAt
      ? ` (consulta de ${new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Lisbon' }).format(new Date(a.completedAt))})`
      : '';
    followByPatient.set(key, [...(followByPatient.get(key) ?? []), text + when]);
  }

  // Victor (02/12/2026): depois de cobrar, marcar já a próxima consulta na
  // mesma caixa — dados do modal de nova marcação (como na agenda)
  const [bookTreatments, bookRooms, orgSettings] = await Promise.all([
    TreatmentType.find({ active: true })
      .select('name category')
      .sort({ name: 1 })
      .lean(),
    Warehouse.find({ clinicId: clinic._id, kind: 'operatory', active: true })
      .select('name')
      .sort({ sortOrder: 1, name: 1 })
      .lean(),
    getOrganizationSettings(),
  ]);
  const clinicBadgeNow = clinicBadge(
    clinic,
    Math.max(
      clinics.findIndex(c => String(c._id) === String(clinic._id)),
      0,
    ),
  );
  const bookingBase = {
    clinic: { label: clinicBadgeNow.label, color: clinicBadgeNow.fg },
    today,
    doctors: filterDoctors.map(d => ({ id: String(d._id), name: d.name })),
    treatments: bookTreatments.map(t => ({
      id: String(t._id),
      name: t.name,
      category: (t.category as string | null) ?? null,
    })),
    rooms: bookRooms.map(r => ({ id: String(r._id), name: r.name })),
    promo: orgSettings.monthlyPromo ?? null,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Cabeçalho + seletor de clínica */}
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
            Cobranças
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6A7186' }}>
            {queue.size} paciente{queue.size === 1 ? '' : 's'} por cobrar ·{' '}
            {formatCents(queueTotalCents)}
            {hasFilters ? ' · com os filtros aplicados' : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '6px' }}>
          {clinics.map(c => {
            const active = c.slug === clinic.slug;
            return (
              <Link
                key={c.slug}
                href={`/admin/cobranca?clinic=${c.slug}`}
                style={{
                  borderRadius: '10px',
                  border: '1px solid #D8DEEF',
                  padding: '8px 16px',
                  fontSize: '13px',
                  fontWeight: 700,
                  textDecoration: 'none',
                  backgroundColor: active ? '#2743A6' : '#FFFFFF',
                  color: active ? '#FFFFFF' : '#1B2A6B',
                }}
              >
                {clinicLabel(c)}
              </Link>
            );
          })}
        </div>
      </div>

      {/* 6.ª ronda/10: filtros de pesquisa */}
      <form
        method='get'
        action='/admin/cobranca'
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          padding: '14px 16px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '10px',
          alignItems: 'end',
        }}
      >
        <input type='hidden' name='clinic' value={clinic.slug} />
        <label style={filterLabel}>
          Ano
          <select name='ano' defaultValue={fAno ?? ''} style={filterField}>
            <option value=''>Todos</option>
            {Array.from({ length: 8 }, (_, i) => currentYear - i).map(y => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <label style={filterLabel}>
          Mês
          <select name='mes' defaultValue={fMes ?? ''} style={filterField}>
            <option value=''>Todos</option>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label style={filterLabel}>
          Dia
          <select name='dia' defaultValue={fDia ?? ''} style={filterField}>
            <option value=''>Todos</option>
            {Array.from({ length: 31 }, (_, i) => i + 1).map(d => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label style={filterLabel}>
          Paciente
          <input
            type='search'
            name='paciente'
            defaultValue={fPaciente}
            placeholder='Nome, n.º do paciente, telemóvel, NIF'
            style={filterField}
          />
        </label>
        <label style={filterLabel}>
          Tratamento
          <input
            type='search'
            name='tratamento'
            defaultValue={fTratamento}
            placeholder='Ex.: destartarização'
            style={filterField}
          />
        </label>
        <label style={filterLabel}>
          Médico
          <select name='medico' defaultValue={fMedico} style={filterField}>
            <option value=''>Todos</option>
            {filterDoctors.map(d => (
              <option key={String(d._id)} value={String(d._id)}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label style={filterLabel}>
          Laboratório
          <select name='lab' defaultValue={fLab} style={filterField}>
            <option value=''>Todos</option>
            {filterLabs.map(l => (
              <option key={String(l._id)} value={String(l._id)}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type='submit'
            style={{
              ...filterField,
              backgroundColor: '#2743A6',
              borderColor: '#2743A6',
              color: '#FFFFFF',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Filtrar
          </button>
          {hasFilters && (
            <Link
              href={`/admin/cobranca?clinic=${clinic.slug}&todos=1`}
              style={{ fontSize: '13px', fontWeight: 600, color: '#2743A6' }}
            >
              {openToday ? 'Ver todos os dias' : 'Limpar'}
            </Link>
          )}
          {!openToday && (
            <Link
              href={`/admin/cobranca?clinic=${clinic.slug}`}
              style={{ fontSize: '13px', fontWeight: 600, color: '#2743A6' }}
            >
              Só hoje
            </Link>
          )}
        </div>
      </form>
      {openToday && (
        <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
          A mostrar só os atos feitos hoje ({pad2(tDay)}/{pad2(tMonth)}/{tYear}).
          Para cobrar atos de outros dias, escolha a data no filtro ou «Ver
          todos os dias».
        </p>
      )}
      {fMes && !fAno && (
        <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
          Mês sem ano escolhido: a mostrar {MONTHS[fMes - 1]} de {currentYear}.
        </p>
      )}

      {/* Fila de cobrança */}
      {queue.size === 0 ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            padding: '28px',
            fontSize: '14px',
            color: '#6A7186',
          }}
        >
          {openToday
            ? 'Nenhum ato de hoje por cobrar. Os de outros dias estão em «Ver todos os dias».'
            : hasFilters
            ? 'Nenhum valor por cobrar corresponde aos filtros.'
            : 'Sem valores por cobrar nesta clínica. 🎉'}
        </div>
      ) : (
        shownEntries.map(([patientId, procs]) => {
          const patient = patientById.get(patientId);
          const subtotal = procs.reduce((s, p) => s + p.priceCents, 0);
          const acts: BillableAct[] = procs.map(p => ({
            id: String(p._id),
            name:
              p.nameSnapshot +
              (p.toothNumbers?.length
                ? ` (dentes ${p.toothNumbers.join(', ')})`
                : ''),
            priceCents: p.priceCents,
            executedAtLabel: p.executedAt ? lisbonDateTime(p.executedAt) : '—',
            doctorName: doctorName.get(String(p.doctorId)) ?? '—',
          }));
          return (
            <div
              key={patientId}
              style={{
                backgroundColor: '#FFFFFF',
                border: '1px solid #EEF1F8',
                borderRadius: '14px',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  padding: '13px 20px',
                  borderBottom: '1px solid #EEF1F8',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: '15px',
                      fontWeight: 700,
                      color: '#1B2A6B',
                    }}
                  >
                    {patient ? (
                      <Link
                        href={`/admin/pacientes/${patientId}`}
                        style={{ color: '#1B2A6B', textDecoration: 'none' }}
                      >
                        {patient.name}
                      </Link>
                    ) : (
                      '(paciente removido)'
                    )}
                    <span
                      style={{
                        marginLeft: 8,
                        fontSize: '12px',
                        fontWeight: 500,
                        color: '#6A7186',
                      }}
                    >
                      Proc. {patient ? processLabel(patient.processNumber) : '—'}
                    </span>
                  </p>
                  <p
                    style={{
                      margin: '2px 0 0',
                      fontSize: '12px',
                      color: '#6A7186',
                    }}
                  >
                    {procs.length} ato{procs.length === 1 ? '' : 's'} ·{' '}
                    <strong style={{ color: '#1B2A6B' }}>
                      {formatCents(subtotal)}
                    </strong>
                  </p>
                  {/* Ponto 35 (27/11): o médico pediu próxima consulta */}
                  {(followByPatient.get(patientId) ?? []).map((text, i) => (
                    <p
                      key={i}
                      style={{
                        margin: '4px 0 0',
                        fontSize: '12.5px',
                        fontWeight: 700,
                        color: '#8A5A00',
                      }}
                    >
                      {text}
                    </p>
                  ))}
                </div>
                <CheckoutModal
                  clinicId={String(clinic._id)}
                  patientId={patientId}
                  patientName={
                    patient
                      ? patientNameWithProcess(patient.name, patient.processNumber)
                      : '—'
                  }
                  patientNif={(patient?.nif as string | null) ?? null}
                  acts={acts}
                  nextBooking={{
                    ...bookingBase,
                    // médico do ato mais recente por cobrar
                    suggestedDoctorId: procs.length
                      ? String(procs[procs.length - 1].doctorId)
                      : null,
                    followUp: followByPatient.get(patientId) ?? [],
                  }}
                />
              </div>
              <div>
                {acts.map(a => (
                  <div
                    key={a.id}
                    className='cdc-line'
                    style={{
                      padding: '8px 20px',
                      borderBottom: '1px solid #F4F6FB',
                      fontSize: '13px',
                    }}
                  >
                    <div className='cdc-line-main'>
                      <span
                        style={{
                          display: 'block',
                          color: '#1B2A6B',
                          fontWeight: 600,
                        }}
                      >
                        {a.name}
                      </span>
                      <span
                        style={{
                          display: 'block',
                          color: '#6A7186',
                          fontSize: '12px',
                        }}
                      >
                        {a.executedAtLabel} · {a.doctorName}
                      </span>
                    </div>
                    <div className='cdc-line-meta'>
                      <span
                        style={{
                          fontWeight: 700,
                          color: '#1B2A6B',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {formatCents(a.priceCents)}
                      </span>
                      {/* Pedido do Victor (30/11): tirar o que foi lançado por
                          engano e ainda não foi faturado — só a gestão */}
                      {isAdmin && (
                        <VoidEntryButton procedureId={a.id} label={a.name} />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })
      )}
      {hiddenCount > 0 && (
        <div
          style={{
            backgroundColor: '#FFF9EC',
            border: '1px solid #F0DCB0',
            borderRadius: '14px',
            padding: '14px 20px',
            fontSize: '13px',
            color: '#6B4E00',
          }}
        >
          A mostrar os {shownEntries.length} pacientes com atos mais antigos
          por cobrar. Há mais <strong>{hiddenCount}</strong> — use os filtros
          acima (paciente, médico, data…) para os encontrar.
        </div>
      )}

      {/* Cobranças de hoje */}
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
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 20px',
            borderBottom: '1px solid #EEF1F8',
          }}
        >
          <span style={{ fontSize: '14px', fontWeight: 700, color: '#1B2A6B' }}>
            Cobranças de hoje
          </span>
          <span style={{ fontSize: '14px', fontWeight: 700, color: '#1B2A6B' }}>
            {formatCents(todayTotalCents)}
          </span>
        </div>
        {todayInvoices.length === 0 ? (
          <p
            style={{
              margin: 0,
              padding: '18px 20px',
              fontSize: '13px',
              color: '#6A7186',
            }}
          >
            Ainda sem cobranças hoje.
          </p>
        ) : (
          todayInvoices.map(inv => {
            const p = patientById.get(String(inv.patientId));
            const invDoctors = [
              ...new Set(
                (inv.lines ?? []).map(l => todayProcDoctor.get(String(l.procedureId)) ?? ''),
              ),
            ]
              .map(id => (id ? (doctorName.get(id) ?? '—') : 'Sem médico'))
              .join(' + ');
            return (
              <div
                key={String(inv._id)}
                className='cdc-line'
                style={{
                  padding: '10px 20px',
                  borderBottom: '1px solid #F4F6FB',
                  fontSize: '13px',
                }}
              >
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
                    {p?.name ?? '—'}
                  </span>
                  <span
                    style={{
                      display: 'block',
                      color: '#6A7186',
                      fontSize: '12px',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {inv.paidAt ? lisbonDateTime(inv.paidAt) : '—'} ·{' '}
                    {paymentMethodsLabel(inv)}
                    {invDoctors ? ` · Médico: ${invDoctors}` : ''}
                    {` · Faturou: ${issuerName.get(String(inv.issuedByUserId)) ?? '—'}`}
                    {inv.status === 'awaiting-emission' && (
                      <span style={{ color: '#8A5A00', fontWeight: 600 }}>
                        {' '}
                        · aguarda emissão (Moloni)
                      </span>
                    )}
                  </span>
                </div>
                <div className='cdc-line-meta'>
                  <span
                    style={{
                      fontWeight: 700,
                      color: '#1B2A6B',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatCents(inv.totalCents)}
                  </span>
                  <Link
                    href={`/admin/faturacao/${String(inv._id)}`}
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: '#2743A6',
                      textDecoration: 'none',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Ver fatura
                  </Link>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Faturas anuladas hoje (pedido do Victor, 30/11) */}
      {voidedToday.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #F1D5D2',
            borderRadius: '14px',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '13px 20px',
              borderBottom: '1px solid #F1D5D2',
            }}
          >
            <span style={{ fontSize: '14px', fontWeight: 700, color: '#B3261E' }}>
              Cobranças anuladas hoje
            </span>
            <span style={{ fontSize: '14px', fontWeight: 700, color: '#B3261E' }}>
              {formatCents(voidedToday.reduce((s, i) => s + i.totalCents, 0))}
            </span>
          </div>
          {voidedToday.map(inv => {
            const p = patientById.get(String(inv.patientId));
            return (
              <div
                key={String(inv._id)}
                className='cdc-line'
                style={{
                  padding: '10px 20px',
                  borderBottom: '1px solid #F4F6FB',
                  fontSize: '13px',
                }}
              >
                <div className='cdc-line-main'>
                  <span
                    style={{ display: 'block', fontWeight: 600, color: '#1B2A6B' }}
                  >
                    {p?.name ?? '—'}
                  </span>
                  <span
                    style={{ display: 'block', color: '#6A7186', fontSize: '12px' }}
                  >
                    Anulada {inv.voidedAt ? lisbonDateTime(inv.voidedAt) : '—'}
                    {inv.paidAt ? ` · cobrada ${lisbonDateTime(inv.paidAt)}` : ''}
                    {inv.voidReason ? ` · ${inv.voidReason}` : ''}
                  </span>
                </div>
                <div className='cdc-line-meta'>
                  <span
                    style={{
                      fontWeight: 700,
                      color: '#B3261E',
                      textDecoration: 'line-through',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatCents(inv.totalCents)}
                  </span>
                  <Link
                    href={`/admin/faturacao/${String(inv._id)}`}
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: '#2743A6',
                      textDecoration: 'none',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Ver fatura
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
