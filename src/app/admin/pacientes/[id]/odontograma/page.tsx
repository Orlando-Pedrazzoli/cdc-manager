// 📄 src/app/admin/pacientes/[id]/odontograma/page.tsx
// =============================================================================
// CDC Clínicas — Admin: Odontograma do paciente (SÓ LEITURA)
// -----------------------------------------------------------------------------
// Redesenho pós-demo 09/09/2026: o odontograma só existia na área do médico
// (com RBAC de relação médico↔paciente) — para o admin/direção era
// invisível. Esta página dá VISIBILIDADE total à gestão sem tocar na regra
// clínica: readOnly SEMPRE — o registo clínico é do corpo clínico, o admin
// consulta mas nunca edita (mesma filosofia never-delete do resto do
// sistema). Histórico de versões navegável (?v=N), como na área do médico.
// 5.ª ronda/02 (nov. 2026): o mapa aparece SEMPRE, mesmo sem registo manual.
// RBAC de rota: /admin → admin + receptionist (middleware).
// =============================================================================

import Link from 'next/link';
import { ArrowLeft, History, Eye } from 'lucide-react';
import { dbConnect } from '@/lib/mongodb';
import Patient from '@/models/Patient';
import Doctor from '@/models/Doctor';
import Odontogram from '@/models/Odontogram';
import Procedure from '@/models/Procedure';
import { auth } from '@/lib/auth';
import { VoidEntryButton } from '@/components/clinico/VoidEntryButton';
import { Odontograma } from '@/components/clinico/Odontograma';
import { loadChartEvents } from '@/lib/odontogram-events';
import { loadOdontogramHistory } from '@/lib/odontogram-history';
import type {
  ToothEntry,
} from '@/components/clinico/ToothDetail';
import type { ToothStatus, FaceCondition, ToothFace } from '@/lib/domain';
import { PatientAlertsPopup } from '@/components/pacientes/PatientAlertsPopup';
import { TreatmentNotes } from '@/components/odontograma-notas/TreatmentNotes';
import { PendingBudgetNote } from '@/components/orcamentos/PendingBudgetNote';
import { ageInYears } from '@/lib/age';
import { defaultDentition, isChildAge } from '@/lib/domain';

export const dynamic = 'force-dynamic';

function lisbonDateTime(d: Date): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Lisbon',
  }).format(d);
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
      Paciente não encontrado.{' '}
      <Link
        href='/admin/pacientes'
        style={{ color: '#2743A6', fontWeight: 600 }}
      >
        Voltar aos pacientes
      </Link>
    </div>
  );
}

export default async function AdminOdontogramPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ v?: string }>;
}) {
  const { id } = await params;
  const { v } = await searchParams;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) return <NotFound />;

  await dbConnect();
  const [patient, versions] = await Promise.all([
    Patient.findById(id).select('name processNumber birthDate').lean(),
    Odontogram.find({ patientId: id })
      .select('version createdAt updatedBy')
      .sort({ version: -1 })
      .lean(),
  ]);
  if (!patient) return <NotFound />;

  // 6.ª ronda/03: a GESTÃO (não a receção) pode anular lançamentos errados
  // ainda não faturados; os faturados corrigem-se pela fatura.
  const session = await auth();
  const canCorrect = session?.user?.role === 'admin';
  const correctable = canCorrect
    ? await Procedure.find({
        patientId: id,
        status: 'completed', // executados; os planeados gerem-se no plano
        invoiceId: null,
      })
        .sort({ executedAt: -1, createdAt: -1 })
        .limit(60)
        .select('nameSnapshot toothNumbers doctorId executedAt createdAt status')
        .lean()
    : [];
  const correctableDoctors = correctable.length
    ? await Doctor.find({
        _id: { $in: [...new Set(correctable.map(c => String(c.doctorId)))] },
      })
        .select('name')
        .lean()
    : [];
  const correctableDoctorName = new Map(
    correctableDoctors.map(d => [String(d._id), d.name]),
  );

  const latestVersion = versions[0]?.version ?? 0;
  const requested = Number(v);
  const showVersion =
    Number.isInteger(requested) && requested >= 1 && requested <= latestVersion
      ? requested
      : latestVersion;

  const doc =
    showVersion > 0
      ? await Odontogram.findOne({ patientId: id, version: showVersion }).lean()
      : null;

  const updaterIds = [...new Set(versions.map(x => String(x.updatedBy)))];
  const updaters = updaterIds.length
    ? await Doctor.find({ _id: { $in: updaterIds } })
        .select('name')
        .lean()
    : [];
  const updaterName = new Map(updaters.map(d => [String(d._id), d.name]));

  const [{ history, proceduresByTooth }, chartEvents] = await Promise.all([
    // 4.ª ronda/07: atos por dente + histórico por data (sem notas clínicas
    // na área administrativa — só as observações dos atos)
    // 02/12/2026: a gestão (não a receção) pode corrigir as observações
    // Pedidos de 04/12 (17): gestão e receção veem também as notas clínicas
    // (as "Observações" do Dentoral, migradas). Victor, 08/12: "a receção
    // também pode ter acesso, ajuda muito no dia-a-dia".
    loadOdontogramHistory(id, {
      includeClinicalNotes: true,
      viewer: canCorrect ? { isAdmin: true } : null,
    }),
    // executado/planeado derivados dos atos e planos (sem 'initial': vem de initialTeeth)
    loadChartEvents(id, { odontogramVersion: null }),
  ]);
  const initialTeeth: ToothEntry[] = (doc?.teeth ?? []).map(t => ({
    number: t.number,
    status: (t.status ?? 'present') as ToothStatus,
    faces: (t.faces ?? []).map(f => ({
      face: f.face as ToothFace,
      condition: f.condition as FaceCondition,
    })),
    note: (t.note as string | null) ?? null,
  }));

  const versionLabel = doc
    ? `Versão ${doc.version}${
        showVersion < latestVersion ? ' (antiga)' : ''
      } · ${doc.createdAt ? lisbonDateTime(doc.createdAt) : '—'} · ${
        updaterName.get(String(doc.updatedBy)) ?? 'Médico'
      }`
    : null;

  // 7.ª ronda/B6: a idade decide a dentição mostrada ao abrir
  const ageYears = ageInYears((patient as { birthDate?: Date | null }).birthDate ?? null);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* 7.ª ronda/B5: avisos do paciente ao abrir o odontograma */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <Link
          href={`/admin/pacientes/${id}`}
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
          Ficha de {patient.name}
        </Link>
        <PatientAlertsPopup patientId={id} showButton />
      </div>

      {/* 8.ª ronda/12: "Orçamento entregue no dia X, pendente" */}
      <PendingBudgetNote patientId={id} area='admin' />

      {/* Ponto 32 (Giulia, 27/11): notas do tratamento */}
      <TreatmentNotes patientId={id} />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <h1
          style={{
            margin: 0,
            fontSize: '20px',
            fontWeight: 700,
            color: '#1B2A6B',
          }}
        >
          Odontograma
          <span
            style={{
              marginLeft: 10,
              fontSize: '13px',
              fontWeight: 500,
              color: '#6A7186',
            }}
          >
            {patient.name} · Proc. {String(patient.processNumber ?? '—')}
          </span>
        </h1>

        {/* Histórico de versões */}
        {versions.length > 1 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              flexWrap: 'wrap',
            }}
          >
            <History size={14} style={{ color: '#6A7186' }} />
            {versions.map(x => {
              const active = x.version === showVersion;
              return (
                <Link
                  key={x.version}
                  href={`/admin/pacientes/${id}/odontograma?v=${x.version}`}
                  title={`${x.createdAt ? lisbonDateTime(x.createdAt) : ''} · ${updaterName.get(String(x.updatedBy)) ?? ''}`}
                  style={{
                    borderRadius: '999px',
                    padding: '3px 10px',
                    fontSize: '12px',
                    fontWeight: 700,
                    textDecoration: 'none',
                    backgroundColor: active ? '#2743A6' : '#E4EBFF',
                    color: active ? '#FFFFFF' : '#1B2A6B',
                  }}
                >
                  v{x.version}
                </Link>
              );
            })}
          </div>
        )}
      </div>

      {/* Aviso permanente: consulta sem edição */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          backgroundColor: '#E8EEFF',
          border: '1px solid #C9D6F5',
          borderRadius: '10px',
          padding: '10px 16px',
          fontSize: '13px',
          color: '#1B2A6B',
        }}
      >
        <Eye size={15} />
        Vista de consulta (só leitura). A edição do odontograma é exclusiva do
        corpo clínico, na área do médico.
        {canCorrect
          ? ' A gestão pode anular lançamentos errados, no fim desta página.'
          : ''}
      </div>

      {/* 5.ª ronda/02: sem registo manual do médico o mapa aparecia vazio
          ("ainda não tem odontograma registado") mesmo com tratamentos no
          histórico. O mapa mostra sempre o que resulta dos atos e planos. */}
      {latestVersion === 0 && (
        <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
          Ainda sem registo manual do médico — o mapa mostra o que resulta dos
          atos executados e planeados.
        </p>
      )}
      <Odontograma
        key={showVersion}
        patientId={id}
        initialDentition={defaultDentition(ageYears)}
        childAge={isChildAge(ageYears)}
        initialTeeth={initialTeeth}
        events={chartEvents}
        versionLabel={versionLabel ?? 'Sem registo manual do médico'}
        readOnly
        proceduresByTooth={proceduresByTooth}
        history={history}
        planBaseHref={null}
      />

      {/* 6.ª ronda/03: correção de lançamentos errados (só gestão) */}
      {canCorrect && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            overflow: 'hidden',
          }}
        >
          <div style={{ padding: '14px 16px', borderBottom: '1px solid #F4F6FB' }}>
            <h2
              style={{
                margin: 0,
                fontSize: '15px',
                fontWeight: 700,
                color: '#1C2233',
              }}
            >
              Corrigir lançamentos
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#6A7186' }}>
              Atos executados ainda não faturados. Um lançamento errado (tratamento
              ou dente) anula-se aqui, com motivo; o correto é lançado pelo
              médico. Depois de faturado, a correção faz-se pela fatura. A
              receção não tem esta opção.
            </p>
          </div>
          {correctable.length === 0 ? (
            <p
              style={{
                margin: 0,
                padding: '16px',
                fontSize: '13px',
                color: '#9AA1B4',
              }}
            >
              Sem lançamentos por faturar neste paciente.
            </p>
          ) : (
            correctable.map(c => {
              const teeth = c.toothNumbers?.length
                ? ` · dente${c.toothNumbers.length > 1 ? 's' : ''} ${c.toothNumbers.join(', ')}`
                : '';
              const when = (c.executedAt ?? c.createdAt) as Date | null;
              return (
                <div
                  key={String(c._id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    padding: '10px 16px',
                    borderBottom: '1px solid #F4F6FB',
                  }}
                >
                  <div>
                    <p
                      style={{
                        margin: 0,
                        fontSize: '13px',
                        fontWeight: 600,
                        color: '#1C2233',
                      }}
                    >
                      {c.nameSnapshot}
                      {teeth}
                    </p>
                    <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#6A7186' }}>
                      {when ? lisbonDateTime(when) : '—'} ·{' '}
                      {correctableDoctorName.get(String(c.doctorId)) ?? '—'}
                    </p>
                  </div>
                  <VoidEntryButton
                    procedureId={String(c._id)}
                    label={`${c.nameSnapshot}${teeth}`}
                  />
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
