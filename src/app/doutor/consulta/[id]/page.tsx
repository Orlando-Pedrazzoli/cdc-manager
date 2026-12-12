// 📄 src/app/doutor/consulta/[id]/page.tsx
// =============================================================================
// CDC Clínicas — Médico: Fluxo da consulta
// -----------------------------------------------------------------------------
// Server Component. O ecrã onde o médico VIVE durante o atendimento:
//
//   pending/confirmed/checked-in → cabeçalho do paciente + "Iniciar consulta"
//   in-progress                  → registar atos + notas + "Concluir"
//   completed                    → resumo read-only
//   cancelled/no-show            → aviso
//
// RBAC de DADOS: a marcação TEM de pertencer ao doctorId da sessão — caso
// contrário devolve "não encontrada" (sem revelar que existe; não vazamos
// agenda de colegas). Alergias e medicação do ClinicalRecord em BANNER
// vermelho permanente — o requisito de segurança clínica nº 1.
// =============================================================================

import { actsEditable } from '@/lib/acts-until-billing';
import { ensureKodakFolder } from '@/lib/rx-folder';
import { RX_BURACA_SELECT, rxBuracaIds } from '@/lib/rx-buraca';
import { logDoctorPatientView } from '@/lib/patient-access-data';
import Link from 'next/link';
import { ArrowLeft, TriangleAlert } from 'lucide-react';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Appointment, { type AppointmentStatus } from '@/models/Appointment';
import Patient from '@/models/Patient';
import TreatmentType from '@/models/TreatmentType';
import Procedure from '@/models/Procedure';
import ClinicalRecord from '@/models/ClinicalRecord';
import {
  activeAlertsOf,
  currentRevisionOf,
  declaredAlertsOf,
  staleActiveAlerts,
} from '@/lib/anamnesis-alerts';
import RxRequest from '@/models/RxRequest';
import ClinicalDocument from '@/models/Document';
import { getClinicById } from '@/models/Clinic';
import { documentUrls, previewUrl } from '@/lib/storage';
import { shortDatePt } from '@/lib/document-merge';
import { AnamnesisStatusBanner } from '@/components/clinico/AnamnesisStatusBanner';
import { MandatoryAnamnesisGate } from '@/components/clinico/MandatoryAnamnesisGate';
import { ConsultProgress } from '@/components/agenda/ConsultProgress';
import { consultWindow, lateStartMinutes } from '@/lib/consult-window';
import {
  anamnesisGateReason,
  anesthesiaReactionAlert,
  type QuestionnaireData,
} from '@/lib/anamnesis';
import { minToHhmm } from '@/lib/availability';
import type { RxModality, RxStatus } from '@/lib/domain';
import {
  RxRequestPanel,
  type RxItem,
} from '@/components/clinico/RxRequestPanel';
import {
  ProcedureList,
  ClinicalNotes,
  type ProcedureItem,
  type TreatmentOption,
  type NoteItem,
} from '@/components/clinico/ProcedureList';
import {
  StartConsultationButton,
  CloseConsultationModal,
  MarkNoShowButton,
} from '@/components/clinico/CloseConsultationModal';

export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente',
  confirmed: 'Confirmada',
  'checked-in': 'Paciente em espera',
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

/** Instante UTC → "HH:mm" na parede de Lisboa */
function lisbonHhmm(d: Date): string {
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
  return minToHhmm((Number(p.hour) % 24) * 60 + Number(p.minute));
}

function ageFromBirthDate(birthDate: Date | null | undefined): number | null {
  if (!birthDate) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - birthDate.getUTCFullYear();
  const m = now.getUTCMonth() - birthDate.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birthDate.getUTCDate())) age--;
  return age;
}

function NotFound() {
  return (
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
      Consulta não encontrada.{' '}
      <Link
        href='/doutor/dashboard'
        style={{ color: '#2743A6', fontWeight: 600 }}
      >
        Voltar ao dashboard
      </Link>
    </div>
  );
}

export default async function ConsultationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** ?dente=36&faces=O,M — pré-preenchimento vindo do odontograma */
  searchParams?: Promise<{ dente?: string; faces?: string }>;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const prefill = sp.dente ? { toothNumbers: sp.dente, faces: sp.faces ?? '' } : null;
  const session = await auth();
  const doctorId = session?.user?.doctorId;
  if (!doctorId || !/^[0-9a-fA-F]{24}$/.test(id)) return <NotFound />;

  await dbConnect();

  const appt = await Appointment.findById(id).lean();
  // Não pertence ao médico → mesma resposta que inexistente (não vazar)
  if (!appt || String(appt.doctorId) !== doctorId) return <NotFound />;
  // 9.ª ronda/08: abrir a consulta é abrir a ficha do paciente
  await logDoctorPatientView({
    userId: session.user.id,
    patientId: String(appt.patientId),
    hasRelation: true,
    where: 'consulta',
  });

  const [
    patient,
    clinic,
    treatments,
    procedures,
    record,
    rxRequests,
    prevCompletedCount,
    lastCompleted,
  ] = await Promise.all([
    Patient.findById(appt.patientId)
      .select('name processNumber birthDate kodakFolder photoPublicId')
      // + códigos de Raio-X da Buraca (lib/rx-buraca); os .select() somam-se
      .select(RX_BURACA_SELECT)
      .lean(),
    getClinicById(String(appt.clinicId)),
    TreatmentType.find({ active: true })
      .select('name category dentoralCode priceCents costCents controlsTooth chartEffect')
      .sort({ category: 1, name: 1 })
      .lean(),
    Procedure.find({ appointmentId: appt._id }).sort({ createdAt: 1 }).lean(),
    ClinicalRecord.findOne({ patientId: appt.patientId })
      .select('allergies currentMedications systemicConditions declaredAlerts notes questionnaire anamnesisRevision')
      .lean(),
    RxRequest.find({ appointmentId: appt._id }).sort({ requestedAt: 1 }).lean(),
    // Percurso na clínica: consultas CONCLUÍDAS anteriores a esta
    // (qualquer médico — a triagem precisa do histórico completo)
    Appointment.countDocuments({
      patientId: appt.patientId,
      status: 'completed',
      startAt: { $lt: appt.startAt },
    }),
    Appointment.findOne({
      patientId: appt.patientId,
      status: 'completed',
      startAt: { $lt: appt.startAt },
    })
      .sort({ startAt: -1 })
      .select('startAt')
      .lean(),
  ]);  // Primeiro dia/19 (auditoria 3, 03/12/2026): foto do paciente também na
  // consulta do médico (já estava na ficha e no painel da marcação)
  const photoUrl = patient?.photoPublicId
    ? await previewUrl(patient.photoPublicId as string, { width: 192 }).catch(
        () => null,
      )
    : null;


  const nowMs = new Date().getTime();
  // Fichas de 1.ª vez: pasta Kodak nova (lib/rx-folder)
  const kodakFolder = patient ? await ensureKodakFolder(patient) : null;

  const status = appt.status as AppointmentStatus;
  const st = STATUS_STYLE[status] ?? { bg: '#EAECF3', fg: '#3D4257' };
  const treatmentName =
    treatments.find(t => String(t._id) === String(appt.treatmentTypeId))
      ?.name ?? '—';
  const age = ageFromBirthDate(patient?.birthDate ?? null);

  const procedureItems: ProcedureItem[] = procedures.map(p => ({
    id: String(p._id),
    name: p.nameSnapshot,
    category: (p.categorySnapshot as string | null) ?? null,
    listPriceCents: p.listPriceCents ?? p.priceCents,
    discountCents: p.discountCents ?? 0,
    discountPct: (p.discountPct as number | null) ?? null,
    priceCents: p.priceCents,
    costCents: p.costCents ?? 0,
    toothNumbers: (p.toothNumbers ?? []) as string[],
    notes: (p.notes as string | null) ?? null,
    status: p.status as ProcedureItem['status'],
    voidReason: (p.voidReason as string | null) ?? null,
  }));
  const activeProcedures = procedureItems.filter(p => p.status !== 'void');
  const totalCents = activeProcedures.reduce((s, p) => s + p.priceCents, 0);

  const treatmentOptions: TreatmentOption[] = treatments.map(t => ({
    id: String(t._id),
    name: t.name,
    category: t.category ?? null,
    code: (t.dentoralCode as string | null) ?? null,
    priceCents: t.priceCents,
    costCents: t.costCents ?? 0,
    controlsTooth: !!t.controlsTooth,
    chartEffect: ((t as { chartEffect?: string }).chartEffect ?? 'none') as TreatmentOption['chartEffect'],
  }));

  // Notas clínicas DESTA consulta (a ficha completa é o passo seguinte do sprint)
  const noteItems: NoteItem[] = (record?.notes ?? [])
    .filter(
      n => n.appointmentId && String(n.appointmentId) === String(appt._id),
    )
    .map(n => ({
      id: String(n._id),
      text: n.text,
      createdAt: n.createdAt ? lisbonHhmm(n.createdAt) : '—',
    }));

  const allergies = record?.allergies ?? [];
  const medications = record?.currentMedications ?? [];
  // Auditoria 12/12/2026: alertas ativos que a última ficha já não refere —
  // continuam ativos (só o médico os retira), mas o médico vê-os aqui, na
  // consulta, para confirmar com o paciente
  const staleAlertsList = (() => {
    const st = staleActiveAlerts(activeAlertsOf(record), declaredAlertsOf(record));
    return [...st.allergies, ...st.medications, ...st.conditions.map(c => c.condition)];
  })();
  const canEdit = status === 'in-progress';
  // Pedidos de 04/12 (11): atos acrescentam-se e corrigem-se até à cobrança
  const canEditActs = actsEditable({ status, closedAt: (appt.closedAt as Date | null) ?? null });

  // 5.ª ronda/04 (Victor, nov. 2026): anamnese obrigatória ao chamar o
  // paciente — com a consulta EM CURSO, sem anamnese (ou com mais de 12
  // meses, ou sem os campos obrigatórios) abre a janela que só fecha depois
  // de preenchida. Antes disto o aviso não bloqueava.
  const questionnaireData = (record?.questionnaire?.data ??
    null) as QuestionnaireData | null;
  const gateReason =
    status === 'in-progress'
      ? anamnesisGateReason(
          record?.questionnaire
            ? {
                completedAt: record.questionnaire.completedAt ?? null,
                data: questionnaireData,
              }
            : null,
        )
      : null;
  const anesthesiaAlert = anesthesiaReactionAlert(questionnaireData);
  const noKnownAllergies =
    allergies.length === 0 && !!questionnaireData?.general?.noKnownAllergies;

  // Imagens dos pedidos: imageRefs manuais guardam a chave do ficheiro
  // em externalRef → resolver formato via Document e assinar o preview
  // AQUI (server, com RBAC já verificado). Refs da futura ponte iRYS que
  // tragam url próprio passam direto.
  const rxPublicIds = rxRequests.flatMap(r =>
    ((r.imageRefs ?? []) as { source: string; externalRef: string }[])
      .filter(ref => ref.source === 'manual')
      .map(ref => ref.externalRef),
  );
  const rxDocs = rxPublicIds.length
    ? await ClinicalDocument.find({ publicId: { $in: rxPublicIds } })
        .select('publicId title format resourceType voidedAt')
        .lean()
    : [];
  const rxDocByPublicId = new Map(rxDocs.map(d => [d.publicId, d]));

  // Ponto 31: relatório da radiografia — texto + ligação ao PDF na ficha
  const rxReportDocIds = rxRequests
    .map(r => r.report?.documentId)
    .filter(id => id != null);
  const rxReportDocs = rxReportDocIds.length
    ? await ClinicalDocument.find({ _id: { $in: rxReportDocIds } })
        .select('publicId format resourceType voidedAt')
        .lean()
    : [];
  const rxReportUrl = new Map<string, string>();
  for (const d of rxReportDocs) {
    if (d.voidedAt) continue;
    const urls = await documentUrls({
      publicId: d.publicId,
      resourceType: d.resourceType ?? 'image',
      format: d.format,
    });
    if (urls.previewUrl) rxReportUrl.set(String(d._id), urls.previewUrl);
  }

  const rxItems: RxItem[] = await Promise.all(rxRequests.map(async r => ({
    report: r.report
      ? {
          text: r.report.text,
          writtenAtLabel: `${shortDatePt(r.report.writtenAt)} às ${lisbonHhmm(r.report.writtenAt)}`,
          pdfUrl: r.report.documentId
            ? (rxReportUrl.get(String(r.report.documentId)) ?? null)
            : null,
        }
      : null,
    id: String(r._id),
    modality: r.modality as RxModality,
    toothNumbers: (r.toothNumbers as string[]) ?? [],
    notes: (r.notes as string | null) ?? null,
    status: r.status as RxStatus,
    requestedAtLabel: r.requestedAt ? lisbonHhmm(r.requestedAt) : '—',
    images: (
      await Promise.all(
        (
          (r.imageRefs ?? []) as {
            source: string;
            externalRef: string;
            url: string | null;
          }[]
        ).map(async ref => {
          if (ref.source === 'manual') {
            const doc = rxDocByPublicId.get(ref.externalRef);
            if (!doc || doc.voidedAt) return null;
            const urls = await documentUrls({
              publicId: doc.publicId,
              resourceType: doc.resourceType ?? 'image',
              format: doc.format,
            });
            // "Ver" = imagem grande (ou o PDF); a miniatura fica no painel
            const url =
              urls.previewUrl ?? (await previewUrl(doc.publicId, { width: 1600 }));
            if (!url) return null;
            return { url, thumbUrl: urls.thumbUrl, label: doc.title ?? 'RX' };
          }
          return ref.url ? { url: ref.url, thumbUrl: ref.url, label: 'RX' } : null;
        }),
      )
    ).filter(
      (x): x is { url: string; thumbUrl: string | null; label: string } => x !== null,
    ),
  })));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Voltar */}
      <Link
        href='/doutor/dashboard'
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          fontSize: '13px',
          fontWeight: 600,
          color: '#6A7186',
          textDecoration: 'none',
        }}
      >
        <ArrowLeft size={15} />O meu dia
      </Link>

      {/* Cabeçalho do paciente + estado + ação principal */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          padding: '18px 24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        {photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={photoUrl}
            alt=''
            width={64}
            height={64}
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              objectFit: 'cover',
              border: '2px solid #EEF1F8',
              flexShrink: 0,
            }}
          />
        ) : (
          <div
            aria-hidden
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              backgroundColor: '#EEF1F8',
              color: '#6A7186',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '22px',
              fontWeight: 700,
              flexShrink: 0,
            }}
          >
            {(patient?.name ?? '?').trim().charAt(0).toUpperCase()}
          </div>
        )}
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: '20px',
              fontWeight: 700,
              color: '#1B2A6B',
            }}
          >
            <Link
              href={`/doutor/pacientes/${String(appt.patientId)}`}
              title='Abrir ficha clínica'
              style={{ color: '#1B2A6B', textDecoration: 'none' }}
            >
              {patient?.name ?? '(paciente removido)'}
            </Link>
            {patient?.processNumber != null && (
              <span
                style={{
                  marginLeft: 10,
                  fontSize: '13px',
                  fontWeight: 500,
                  color: '#6A7186',
                }}
              >
                Proc. {String(patient.processNumber)}
              </span>
            )}
            {age != null && (
              <span
                style={{
                  marginLeft: 8,
                  fontSize: '13px',
                  fontWeight: 500,
                  color: '#6A7186',
                }}
              >
                · {age} anos
              </span>
            )}
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '14px', color: '#3D4257' }}>
            {lisbonHhmm(appt.startAt)}–{lisbonHhmm(appt.endAt)} ·{' '}
            {treatmentName} · {clinic?.name ?? '—'}
            {appt.note ? ` · ${appt.note}` : ''}
          </p>
          {/* Barra de tempo da consulta (ideia do Victor, 11/11/2026) */}
          {status === 'in-progress' && (
            <ConsultProgress
              {...consultWindow(
                appt.startAt.getTime(),
                appt.endAt.getTime(),
                appt.startedAt ? new Date(appt.startedAt).getTime() : null,
              )}
              lateStartMin={lateStartMinutes(
                appt.startAt.getTime(),
                appt.startedAt ? new Date(appt.startedAt).getTime() : null,
              )}
              variant='header'
            />
          )}
          {/* Percurso na clínica: contexto imediato da triagem — primeira
              consulta (só o registo breve da receção) vs paciente com
              histórico (n consultas, última visita) */}
          {prevCompletedCount === 0 ? (
            <p
              style={{
                margin: '6px 0 0',
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: '999px',
                padding: '3px 12px',
                fontSize: '12px',
                fontWeight: 700,
                backgroundColor: '#FFF4DE',
                color: '#8A5A00',
              }}
            >
              Primeira consulta na clínica — apenas dados do registo da receção
            </p>
          ) : (
            <p
              style={{
                margin: '6px 0 0',
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: '999px',
                padding: '3px 12px',
                fontSize: '12px',
                fontWeight: 700,
                backgroundColor: '#E4EBFF',
                color: '#1B2A6B',
              }}
            >
              {prevCompletedCount} consulta
              {prevCompletedCount === 1 ? '' : 's'} anterior
              {prevCompletedCount === 1 ? '' : 'es'} na clínica
              {lastCompleted?.startAt
                ? ` · última em ${new Intl.DateTimeFormat('pt-PT', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    timeZone: 'Europe/Lisbon',
                  }).format(lastCompleted.startAt)}`
                : ''}
            </p>
          )}
          {/* Atalhos clínicos — o que o médico abre a meio do atendimento */}
          <p
            style={{
              margin: '6px 0 0',
              fontSize: '13px',
              fontWeight: 600,
              display: 'flex',
              gap: '14px',
              flexWrap: 'wrap',
            }}
          >
            {(
              [
                ['', 'Anamnese'],
                ['/odontograma', 'Odontograma'],
                ['/plano', 'Plano'],
                ['?tab=documentos', 'Documentos'],
              ] as const
            ).map(([suffix, label]) => (
              <Link
                key={label}
                href={`/doutor/pacientes/${String(appt.patientId)}${suffix}`}
                style={{ color: '#2743A6', textDecoration: 'none' }}
              >
                {label} →
              </Link>
            ))}
          </p>
        </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span
            style={{
              borderRadius: '999px',
              padding: '4px 12px',
              fontSize: '12px',
              fontWeight: 700,
              backgroundColor: st.bg,
              color: st.fg,
              whiteSpace: 'nowrap',
            }}
          >
            {STATUS_LABEL[status] ?? status}
          </span>
          {(status === 'pending' ||
            status === 'confirmed' ||
            status === 'checked-in') && (
            <StartConsultationButton appointmentId={id} />
          )}
          {/* 02/12/2026 (Victor): o médico marca a falta quando o paciente
              não vem — só depois da hora marcada */}
          {(status === 'pending' ||
            status === 'confirmed' ||
            status === 'checked-in') &&
            appt.startAt.getTime() <= nowMs && (
              <MarkNoShowButton appointmentId={id} />
            )}
          {status === 'in-progress' && (
            <CloseConsultationModal
              appointmentId={id}
              actsCount={activeProcedures.length}
              totalCents={totalCents}
            />
          )}
        </div>
      </div>

      {/* E19: anamnese em falta / desatualizada / por validar — aviso na
          consulta, com link direto para a ficha. Desde a 5.ª ronda/04, com a
          consulta em curso a anamnese em falta/expirada/incompleta abre a
          janela obrigatória (MandatoryAnamnesisGate, mais abaixo). */}
      <AnamnesisStatusBanner
        questionnaire={record?.questionnaire ?? null}
        href={`/doutor/pacientes/${String(appt.patientId)}?tab=anamnese`}
      />

      {/* BANNER de segurança clínica — alergias e medicação SEMPRE visíveis */}
      {gateReason && patient && (
        <MandatoryAnamnesisGate
          reason={gateReason}
          patientId={String(appt.patientId)}
          patientName={patient.name}
          initial={questionnaireData}
          revision={currentRevisionOf(record)}
          draftScope={session.user.id}
          isMinor={(() => {
            const age = ageFromBirthDate(patient.birthDate ?? null);
            return age != null && age < 18;
          })()}
        />
      )}

      {(allergies.length > 0 || medications.length > 0 || anesthesiaAlert || staleAlertsList.length > 0) && (
        <div
          style={{
            backgroundColor: '#F6E4E3',
            border: '1px solid #E5B9B5',
            borderRadius: '12px',
            padding: '12px 18px',
            display: 'flex',
            gap: '12px',
            alignItems: 'flex-start',
          }}
        >
          <TriangleAlert
            size={18}
            style={{ color: '#B3261E', flexShrink: 0, marginTop: 2 }}
          />
          <div style={{ fontSize: '13px', color: '#7A1A14' }}>
            {allergies.length > 0 && (
              <p style={{ margin: 0, fontWeight: 700 }}>
                ALERGIAS: {allergies.join(' · ')}
              </p>
            )}
            {anesthesiaAlert && (
              <p style={{ margin: allergies.length > 0 ? '4px 0 0' : 0, fontWeight: 700 }}>
                REAÇÃO ANESTÉSICA: {anesthesiaAlert}
              </p>
            )}
            {medications.length > 0 && (
              <p style={{ margin: allergies.length > 0 || anesthesiaAlert ? '4px 0 0' : 0 }}>
                Medicação atual: {medications.join(' · ')}
              </p>
            )}
            {staleAlertsList.length > 0 && (
              <p style={{ margin: '6px 0 0', fontSize: '12.5px' }}>
                <strong>A rever:</strong> a última ficha de anamnese já não
                refere {staleAlertsList.join(' · ')}. Confirme com o paciente
                e, se for o caso, retire no{' '}
                <Link
                  href={`/doutor/pacientes/${String(appt.patientId)}?tab=anamnese`}
                  style={{ color: '#7A1A14', fontWeight: 700 }}
                >
                  resumo clínico
                </Link>
                .
              </p>
            )}
          </div>
        </div>
      )}

      {noKnownAllergies && (
        <p style={{ margin: 0, fontSize: '12px', fontWeight: 600, color: '#1B7A3D' }}>
          Sem alergias conhecidas (anamnese).
        </p>
      )}

      {/* Corpo por estado */}
      {status === 'cancelled' || status === 'no-show' ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            padding: '24px',
            fontSize: '14px',
            color: '#6A7186',
          }}
        >
          Esta consulta foi{' '}
          {status === 'cancelled' ? 'cancelada' : 'marcada como falta'} — não há
          registo clínico a fazer.
        </div>
      ) : (
        <>
          {status === 'completed' && canEditActs && (
            <p style={{ margin: 0, padding: '10px 14px', borderRadius: 10, backgroundColor: '#FFF7E6', border: '1px solid #F5D9A8', fontSize: '13px', color: '#7A4B00' }}>
              Consulta concluída e ainda por cobrar: pode acrescentar ou corrigir atos até a receção cobrar.
            </p>
          )}
          {(canEditActs || procedureItems.length > 0) && (
            <ProcedureList
              appointmentId={id}
              procedures={procedureItems}
              treatments={treatmentOptions}
              canEdit={canEditActs}
              prefill={prefill}
            />
          )}
          {(canEdit || rxItems.length > 0) && (
            <RxRequestPanel
              appointmentId={id}
              items={rxItems}
              canEdit={canEdit}
              patient={
                patient
                  ? {
                      processNumber: patient.processNumber ?? null,
                      kodakFolder: kodakFolder,
                      name: patient.name,
                      buraca: rxBuracaIds(patient),
                    }
                  : undefined
              }
            />
          )}
          {(canEdit || noteItems.length > 0) && (
            <ClinicalNotes
              appointmentId={id}
              notes={noteItems}
              canEdit={canEdit}
            />
          )}
          {!canEdit && status !== 'completed' && (
            <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
              Inicie a consulta para registar atos e notas clínicas.
            </p>
          )}
        </>
      )}
    </div>
  );
}
