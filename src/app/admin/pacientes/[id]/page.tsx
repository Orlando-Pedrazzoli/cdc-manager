// 📄 src/app/admin/pacientes/[id]/page.tsx
// =============================================================================
// CDC Clínicas — Admin: Ficha do Paciente
// -----------------------------------------------------------------------------
// Server Component. Estrutura da ficha:
//   PatientHeader (identidade + ações) → separadores → conteúdo do separador.
//
// Separadores por URL (?tab=) em vez de estado de cliente: partilháveis,
// back/forward funciona, e cada separador futuro carrega só os SEUS dados.
//   dados      → formulário de edição (Sprint 1 — este)
//   consultas  → próximas + histórico de marcações (PatientAppointments)
//   anamnese   → ficha de anamnese completa (Fase 3B) — receção/admin preenche
//   documentos → placeholder (Sprint 3/5: RX, consentimentos, faturas)
// =============================================================================

import { birthDateInput } from '@/lib/birth-date';
import { ensureKodakFolder } from '@/lib/rx-folder';
import { rxBuracaIds } from '@/lib/rx-buraca';
import { PatientBudgets } from '@/components/orcamentos/PatientBudgets';
import { getOrganization } from '@/models/Organization';
import { gdprConsentText } from '@/lib/domain';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import mongoose from 'mongoose';
import { ArrowLeft } from 'lucide-react';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Patient from '@/models/Patient';
import Doctor from '@/models/Doctor';
import User from '@/models/User';
import Appointment from '@/models/Appointment';
import {
  PatientHeader,
  type PatientHeaderData,
} from '@/components/pacientes/PatientHeader';
import {
  PatientForm,
  type PatientFormInitial,
} from '@/components/pacientes/PatientForm';
import {
  DocumentsTab,
  type DocumentItem,
} from '@/components/pacientes/DocumentsTab';
import ClinicalDocument from '@/models/Document';
import { documentUrls, previewUrl } from '@/lib/storage';
import { PatientLabCases } from '@/components/proteses/PatientLabCases';
import { PatientAppointments } from '@/components/pacientes/PatientAppointments';
import {
  BookingBlockPanel,
  type BookingBlockInfo,
} from '@/components/pacientes/BookingBlockPanel';
import { IssueDocumentToolbar } from '@/components/documentos/IssueDocumentToolbar';
import { PatientAccount } from '@/components/faturacao/PatientAccount';
import ClinicalRecord from '@/models/ClinicalRecord';
import { currentRevisionOf } from '@/lib/anamnesis-alerts';
import { AnamnesisQuestionnaire } from '@/components/clinico/AnamnesisQuestionnaire';
import { AnamnesisStatusBanner } from '@/components/clinico/AnamnesisStatusBanner';
import type { QuestionnaireData } from '@/lib/anamnesis';
import { processLabel } from '@/lib/domain';

export const dynamic = 'force-dynamic';

const TABS = [
  { key: 'dados', label: 'Dados' },
  { key: 'consultas', label: 'Consultas' },
  { key: 'anamnese', label: 'Anamnese' }, // Fase 3B (E19) — receção preenche/renova
  { key: 'documentos', label: 'Documentos' },
  { key: 'laboratorios', label: 'Laboratórios' }, // E3 (Fase 2)
  { key: 'conta', label: 'Conta-corrente' }, // P16 (Fase 5C)
  { key: 'orcamentos', label: 'Orçamentos' }, // pedidos de 30/11 (04)
  // Subrota própria (versões por URL), como na área do médico — leitura
  { key: 'odontograma', label: 'Odontograma' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

// Pedidos de 04/12 (09): o dia civil em Lisboa — toISOString dava um dia a
// menos nas fichas migradas do Dentoral (gravadas à meia-noite de Lisboa)
function toDateInput(d: Date | null | undefined): string {
  return birthDateInput(d);
}

export default async function PatientPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const session = await auth();
  const staffRole = session?.user?.role === 'admin' ? 'admin' : 'receptionist';
  const { tab: rawTab } = await searchParams;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) notFound();

  const tab: TabKey = (
    TABS.some(t => t.key === rawTab) ? rawTab : 'dados'
  ) as TabKey;

  await dbConnect();
  const org = await getOrganization();
  const [patient, portalUser, clinicalRecord] = await Promise.all([
    Patient.findById(id).lean(),
    User.findOne({ patientId: id, role: 'patient' }).select('status').lean(),
    ClinicalRecord.findOne({ patientId: id }).select('questionnaire anamnesisRevision').lean(),
  ]);
  if (!patient || patient.status === 'anonymized') notFound();

  // 1ª/última consulta derivadas das marcações concluídas (paridade Dentoral)
  const consultBounds = await Appointment.aggregate<{
    first: Date | null;
    last: Date | null;
  }>([
    {
      $match: {
        patientId: new mongoose.Types.ObjectId(id),
        status: { $in: ['completed'] },
      },
    },
    {
      $group: {
        _id: null,
        first: { $min: '$startAt' },
        last: { $max: '$startAt' },
      },
    },
  ]);
  const lisbonShort = new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  });
  const bounds = consultBounds[0] ?? null;

  // 7.ª ronda/B4: bloqueio de marcações (só a gestão bloqueia/desbloqueia)
  let bookingBlock: BookingBlockInfo | null = null;
  if (patient.bookingBlockedAt) {
    const by = patient.bookingBlockedByUserId
      ? await User.findById(patient.bookingBlockedByUserId)
          .select('name')
          .lean()
      : null;
    bookingBlock = {
      reason: patient.bookingBlockReason ?? '',
      atLabel: lisbonShort.format(patient.bookingBlockedAt),
      byName: by?.name ?? null,
    };
  }

  const header: PatientHeaderData = {
    id,
    processNumber: patient.processNumber ?? null,
    kodakFolder: await ensureKodakFolder(patient),
    rxBuraca: rxBuracaIds(patient),
    name: patient.name,
    status: patient.status,
    birthDate: patient.birthDate ? patient.birthDate.toISOString() : null,
    phone: patient.phone ?? null,
    email: patient.email ?? null,
    photoThumbUrl: patient.photoPublicId
      ? await previewUrl(patient.photoPublicId, { width: 192, fresh: true })
      : null,
    deceased: Boolean(patient.deceasedAt),
    firstConsultLabel: bounds?.first ? lisbonShort.format(bounds.first) : null,
    lastConsultLabel: bounds?.last ? lisbonShort.format(bounds.last) : null,
    gdprSignedLabel: patient.consents?.gdprSignedAt
      ? lisbonShort.format(patient.consents.gdprSignedAt)
      : null,
    gdprConsentText: gdprConsentText(org),
    portalStatus:
      portalUser?.status === 'active'
        ? 'active'
        : portalUser
          ? 'invited'
          : 'none',
  };

  // Médicos só são necessários no separador de dados (formulário)
  const doctors =
    tab === 'dados'
      ? (
          await Doctor.find({ active: true })
            .sort({ name: 1 })
            .select('name')
            .lean()
        ).map(d => ({ id: String(d._id), name: d.name }))
      : [];

  // Documentos só no separador de documentos (não anulados; URLs assinadas
  // geradas AQUI, server-side, já com a sessão validada pelo proxy)
  let documents: DocumentItem[] = [];
  if (tab === 'documentos') {
    const lisbonDateTime = new Intl.DateTimeFormat('pt-PT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Lisbon',
    });
    const docs = await ClinicalDocument.find({ patientId: id, voidedAt: null })
      .sort({ createdAt: -1 })
      .populate<{
        uploadedByUserId: { name?: string } | null;
      }>('uploadedByUserId', 'name')
      .lean();
    documents = await Promise.all(docs.map(async d => {
      const { thumbUrl, previewUrl: bigUrl } = await documentUrls({
        publicId: d.publicId,
        resourceType: d.resourceType,
        format: d.format,
      });
      return {
        id: String(d._id),
        category: d.category,
        title: d.title,
        thumbUrl,
        previewUrl: bigUrl,
        format: d.format ?? null,
        bytes: d.bytes ?? 0,
        visibleToPatient: Boolean(d.visibleToPatient),
        uploadedByName: d.uploadedByUserId?.name ?? '—',
        createdAtLabel: d.createdAt ? lisbonDateTime.format(d.createdAt) : '',
        note: d.note ?? null,
      };
    }));
  }

  const initial: PatientFormInitial = {
    name: patient.name,
    birthDate: toDateInput(patient.birthDate),
    nif: patient.nif ?? '',
    phone: patient.phone ?? '',
    email: patient.email ?? '',
    maritalStatus: patient.maritalStatus ?? '',
    nationality: patient.nationality ?? '',
    referredBy: patient.referredBy ?? '',
    sex: patient.sex ?? '',
    snsNumber: patient.snsNumber ?? '',
    homePhone: patient.homePhone ?? '',
    emergencyName: patient.emergencyContact?.name ?? '',
    emergencyPhone: patient.emergencyContact?.phone ?? '',
    insuranceCompany: patient.insurance?.company ?? '',
    insuranceCardNumber: patient.insurance?.cardNumber ?? '',
    relatives: (patient.relatives ?? []).map(r => ({
      patientId: r.patientId ? String(r.patientId) : null,
      name: r.name,
      phone: r.phone ?? '',
      relationship: r.relationship,
    })),
    deceased: Boolean(patient.deceasedAt),
    street: patient.address?.street ?? '',
    postalCode: patient.address?.postalCode ?? '',
    city: patient.address?.city ?? '',
    profession: patient.profession ?? '',
    preferredChannel: patient.preferredChannel ?? 'whatsapp',
    preferredDoctorId: patient.preferredDoctorId
      ? String(patient.preferredDoctorId)
      : '',
    notes: patient.notes ?? '',
    hasConsentData: Boolean(patient.consents?.dataProcessingAt),
    hasConsentReminders: Boolean(patient.consents?.remindersAt),
    hasConsentMarketing: Boolean(patient.consents?.marketingAt),
    noNif: Boolean(patient.declared?.noNif),
    noSnsNumber: Boolean(patient.declared?.noSnsNumber),
    noPhone: Boolean(patient.declared?.noPhone),
    noEmail: Boolean(patient.declared?.noEmail),
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <Link
        href='/admin/pacientes'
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
        <ArrowLeft size={15} />
        Pacientes
      </Link>

      <PatientHeader patient={header} />

      <BookingBlockPanel
        patientId={id}
        block={bookingBlock}
        canManage={staffRole === 'admin'}
      />

      {/* 5.ª ronda/13: ficha criada numa pré-marcação, só com nome e telemóvel */}
      {patient.provisional && (
        <div
          role='status'
          style={{
            padding: '10px 14px',
            borderRadius: '10px',
            backgroundColor: '#FFF7E6',
            border: '1px solid #F5C77A',
            color: '#7A4B00',
            fontSize: '13px',
            lineHeight: 1.45,
          }}
        >
          <strong>Ficha por completar.</strong> Foi criada na agenda só com o
          nome e o telemóvel (pré-marcação). Preencha os dados em falta e
          guarde — o aviso desaparece.
        </div>
      )}

      {/* E19: aviso anual da anamnese — visível a todos os utilizadores */}
      <AnamnesisStatusBanner
        questionnaire={clinicalRecord?.questionnaire ?? null}
        href={`/admin/pacientes/${id}?tab=anamnese`}
      />

      {/* Separadores — no telemóvel deslizam na horizontal (.cdc-tabs) */}
      <div
        className='cdc-tabs'
        style={{
          gap: '4px',
          borderBottom: '1px solid #EEF1F8',
        }}
      >
        {TABS.map(t => {
          const active = t.key === tab;
          return (
            <Link
              key={t.key}
              href={
                t.key === 'dados'
                  ? `/admin/pacientes/${id}`
                  : t.key === 'odontograma'
                    ? `/admin/pacientes/${id}/odontograma`
                    : `/admin/pacientes/${id}?tab=${t.key}`
              }
              style={{
                padding: '10px 16px',
                fontSize: '14px',
                fontWeight: 600,
                textDecoration: 'none',
                color: active ? '#2743A6' : '#6A7186',
                borderBottom: active
                  ? '2px solid #2743A6'
                  : '2px solid transparent',
                marginBottom: '-1px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {t.label}
            </Link>
          );
        })}
      </div>

      {/* Conteúdo do separador */}
      {tab === 'dados' ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '24px',
            maxWidth: 860,
          }}
        >
          <PatientForm
            mode='edit'
            patientId={id}
            initial={initial}
            doctors={doctors}
            completing={Boolean(patient.provisional)}
          />
        </div>
      ) : tab === 'documentos' ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '20px',
          }}
        >
          <DocumentsTab
            patientId={id}
            documents={documents}
            toolbar={
              <IssueDocumentToolbar patientId={id} role={staffRole} size='sm' />
            }
          />
        </div>
      ) : tab === 'laboratorios' ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '20px',
          }}
        >
          <PatientLabCases
            patientId={id}
            patientLabel={`${patient.name} · ${processLabel(patient.processNumber)}`}
            mode='staff'
          />
        </div>
      ) : tab === 'orcamentos' ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '20px',
          }}
        >
          <PatientBudgets patientId={id} />
        </div>
      ) : tab === 'conta' ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '12px',
            padding: '20px',
          }}
        >
          <PatientAccount patientId={id} />
        </div>
      ) : tab === 'consultas' ? (
        <PatientAppointments patientId={id} />
      ) : null}
      {tab === 'anamnese' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <AnamnesisStatusBanner
            questionnaire={clinicalRecord?.questionnaire ?? null}
            showOk
          />
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #EEF1F8',
              borderRadius: '12px',
              padding: '20px',
            }}
          >
            <p
              style={{ margin: '0 0 12px', fontSize: '13px', color: '#6A7186' }}
            >
              Ficha de anamnese de {org.name}. Pode ser preenchida aqui pela
              receção (com o paciente), pelo paciente no portal, ou pelo médico.
              Obrigatória e renovada anualmente.
            </p>
            <AnamnesisQuestionnaire
              mode='staff'
              patientId={id}
              revision={currentRevisionOf(clinicalRecord)}
              draftScope={session?.user?.id}
              initial={
                (clinicalRecord?.questionnaire
                  ?.data as QuestionnaireData | null) ?? null
              }
              isMinor={(() => {
                if (!patient.birthDate) return false;
                const b = new Date(patient.birthDate);
                const n = new Date();
                let age = n.getFullYear() - b.getFullYear();
                const m = n.getMonth() - b.getMonth();
                if (m < 0 || (m === 0 && n.getDate() < b.getDate())) age--;
                return age < 18;
              })()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
