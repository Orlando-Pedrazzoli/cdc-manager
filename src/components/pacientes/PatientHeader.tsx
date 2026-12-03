// 📄 src/components/pacientes/PatientHeader.tsx
// =============================================================================
// CDC Clínicas — Pacientes: cabeçalho da ficha
// -----------------------------------------------------------------------------
// Identidade do paciente (nome, nº processo, idade, contactos, estado) +
// as duas ações administrativas da ficha:
//   - Desativar / Reativar (com modal de confirmação — never delete)
//   - Convite do portal (modal com email; trata sucesso, conta já ativa,
//     e o caso manualCode quando o email falha)
// =============================================================================

'use client';

import { useActionState, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { WebcamCapture } from '@/components/pacientes/WebcamCapture';
import { fileInfo, putFile } from '@/lib/upload-client';
import {
  Camera,
  Copy,
  KeyRound,
  MessageCircle,
  Phone,
  Mail,
  Trash2,
  Upload,
  UserX,
  UserCheck,
} from 'lucide-react';
import {
  sendPatientInviteAction,
  setPatientStatusAction,
  createPatientPhotoTicketAction,
  setPatientPhotoAction,
  removePatientPhotoAction,
  type InviteFormState,
} from '@/actions/patients';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { PatientStatusBadge } from '@/components/ui/Badge';
import { GdprConsentButton } from '@/components/pacientes/GdprConsentButton';
import { RxLaunchButtons } from '@/components/rx/RxLaunchButton';
import type { RxBuracaIds } from '@/lib/rx-launch';

export interface PatientHeaderData {
  id: string;
  processNumber: number | null;
  /** Pasta do paciente no Kodak / CS Imaging (null = sem pasta) */
  kodakFolder: string | null;
  /** Códigos de Raio-X da Buraca (legacyData.buraca) — lib/rx-buraca */
  rxBuraca?: RxBuracaIds | null;
  name: string;
  status: string;
  birthDate: string | null; // ISO
  phone: string | null;
  email: string | null;
  portalStatus: 'none' | 'invited' | 'active';
  /** thumbnail assinada da foto (null = sem foto) */
  photoThumbUrl: string | null;
  deceased: boolean;
  firstConsultLabel: string | null;
  lastConsultLabel: string | null;
  /** P10: data da assinatura RGPD ("14/09/2026") ou null */
  gdprSignedLabel: string | null;
  /** Texto RGPD (Organização) para o botão de consentimento */
  gdprConsentText: string;
}

function ageFrom(iso: string | null): number | null {
  if (!iso) return null;
  const b = new Date(iso);
  if (Number.isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
  return age;
}

// -----------------------------------------------------------------------------
// Avatar com foto (paridade Dentoral). Câmara: tira a fotografia com a
// câmara do posto (28/11); seta: carrega um ficheiro; lixo: remove.
// Fluxo em 3 passos dos documentos (upload direto).
// -----------------------------------------------------------------------------
function PatientPhoto({
  patientId,
  name,
  photoThumbUrl,
}: {
  patientId: string;
  name: string;
  photoThumbUrl: string | null;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);

  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const upload = async (file: File | null) => {
    if (!file || busy) return;
    if (file.size > 15 * 1024 * 1024) {
      toast.error('Foto com mais de 15 MB — reduza a resolução.');
      return;
    }
    setBusy(true);
    try {
      const t = await createPatientPhotoTicketAction({
        patientId,
        file: fileInfo(file),
      });
      if (!t.ok) {
        toast.error(t.error);
        return;
      }
      if (!(await putFile(t.ticket, file))) {
        toast.error('O upload falhou — tente novamente.');
        return;
      }
      const set = await setPatientPhotoAction({ patientId });
      if (!set.ok) {
        toast.error(set.error);
        return;
      }
      toast.success('Foto atualizada');
      router.refresh();
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await removePatientPhotoAction({ patientId });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success('Foto removida');
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '4px',
        flexShrink: 0,
      }}
    >
      <div
        style={{
          width: 64,
          height: 64,
          borderRadius: '50%',
          border: '2px solid #E4EBFF',
          backgroundColor: '#F4F6FB',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        {photoThumbUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- URL assinada dinâmica
          <img
            src={photoThumbUrl}
            alt={name}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <span style={{ fontSize: '20px', fontWeight: 700, color: '#8A93B0' }}>
            {initials || '?'}
          </span>
        )}
      </div>
      <input
        ref={fileRef}
        type='file'
        accept='image/*'
        style={{ display: 'none' }}
        onChange={e => upload(e.target.files?.[0] ?? null)}
      />
      <span style={{ display: 'flex', gap: '8px' }}>
        <button
          type='button'
          title={
            photoThumbUrl
              ? 'Tirar nova fotografia com a câmara'
              : 'Tirar fotografia com a câmara'
          }
          onClick={() => setCameraOpen(true)}
          disabled={busy}
          style={{
            border: 'none',
            background: 'none',
            padding: 0,
            cursor: busy ? 'default' : 'pointer',
            color: '#2743A6',
            opacity: busy ? 0.5 : 1,
          }}
        >
          <Camera size={15} />
        </button>
        <button
          type='button'
          title='Carregar uma fotografia guardada no computador'
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          style={{
            border: 'none',
            background: 'none',
            padding: 0,
            cursor: busy ? 'default' : 'pointer',
            color: '#2743A6',
            opacity: busy ? 0.5 : 1,
          }}
        >
          <Upload size={15} />
        </button>
        {photoThumbUrl && (
          <button
            type='button'
            title='Remover foto'
            onClick={remove}
            disabled={busy}
            style={{
              border: 'none',
              background: 'none',
              padding: 0,
              cursor: busy ? 'default' : 'pointer',
              color: '#B3261E',
              opacity: busy ? 0.5 : 1,
            }}
          >
            <Trash2 size={15} />
          </button>
        )}
      </span>
      {cameraOpen && (
        <WebcamCapture
          patientName={name}
          onClose={() => setCameraOpen(false)}
          onCapture={file => {
            setCameraOpen(false);
            void upload(file);
          }}
        />
      )}
    </div>
  );
}

export function PatientHeader({ patient }: { patient: PatientHeaderData }) {
  const router = useRouter();
  const age = ageFrom(patient.birthDate);

  // --- Desativar / Reativar --------------------------------------------------
  const [statusModal, setStatusModal] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const isActive = patient.status === 'active';

  const toggleStatus = async () => {
    setStatusBusy(true);
    const res = await setPatientStatusAction(
      patient.id,
      isActive ? 'inactive' : 'active',
    );
    setStatusBusy(false);
    setStatusModal(false);
    if (res.error) {
      toast.error(res.error);
    } else {
      toast.success(isActive ? 'Paciente desativado.' : 'Paciente reativado.');
      router.refresh();
    }
  };

  // --- Convite do portal -----------------------------------------------------
  const [inviteModal, setInviteModal] = useState(false);
  const [manualCode, setManualCode] = useState<string | null>(null);
  // Primeiro dia/16: motivo da falha e email, para a mensagem do WhatsApp
  const [manualInfo, setManualInfo] = useState<{
    reason: string | null;
    email: string | null;
  }>({ reason: null, email: null });
  const inviteAction = sendPatientInviteAction.bind(null, patient.id);
  // Efeitos do resultado no próprio callback da action (sem useEffect)
  const [inviteState, inviteFormAction, invitePending] = useActionState<
    InviteFormState,
    FormData
  >(async (prev, formData) => {
    const result = await inviteAction(prev, formData);
    if (!result || 'error' in result) return result; // mostrado inline no modal
    if (result.manualCode) {
      setManualCode(result.manualCode);
      setManualInfo({
        reason: result.warning ?? null,
        email: result.inviteEmail ?? null,
      });
    } else {
      toast.success('Convite enviado por email.');
      setInviteModal(false);
      router.refresh();
    }
    return result;
  }, undefined);

  const closeManualCode = () => {
    setManualCode(null);
    setInviteModal(false);
    router.refresh();
  };

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '16px',
        backgroundColor: '#FFFFFF',
        border: '1px solid #EEF1F8',
        borderRadius: '12px',
        padding: '20px 24px',
      }}
    >
      {/* Identidade */}
      <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start' }}>
        <PatientPhoto
          patientId={patient.id}
          name={patient.name}
          photoThumbUrl={patient.photoThumbUrl}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            <h1
              style={{
                margin: 0,
                fontSize: '22px',
                fontWeight: 700,
                color: '#1B2A6B',
              }}
            >
              {patient.name}
            </h1>
            <PatientStatusBadge status={patient.status} />
            {patient.deceased && (
              <span
                style={{
                  borderRadius: '999px',
                  padding: '2px 10px',
                  fontSize: '11px',
                  fontWeight: 700,
                  backgroundColor: '#3D4257',
                  color: '#FFFFFF',
                }}
              >
                Falecido
              </span>
            )}
          </div>
          <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
            {patient.processNumber != null ? (
              <>
                Paciente n.º <strong>{patient.processNumber}</strong>
              </>
            ) : (
              <strong>Sem n.º do paciente (pré-marcação)</strong>
            )}
            {age !== null ? ` · ${age} anos` : ''}
            {patient.portalStatus === 'active'
              ? ' · Portal ativo'
              : patient.portalStatus === 'invited'
                ? ' · Convite do portal pendente'
                : ''}
          </p>
          {(patient.firstConsultLabel || patient.lastConsultLabel) && (
            <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
              {patient.firstConsultLabel &&
                `1.ª consulta: ${patient.firstConsultLabel}`}
              {patient.firstConsultLabel && patient.lastConsultLabel && ' · '}
              {patient.lastConsultLabel &&
                `Última: ${patient.lastConsultLabel}`}
            </p>
          )}
          <div
            style={{
              display: 'flex',
              gap: '16px',
              flexWrap: 'wrap',
              fontSize: '13px',
              color: '#3A3F4A',
              marginTop: '2px',
            }}
          >
            {patient.phone && (
              <span
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Phone size={14} style={{ color: '#9AA1B4' }} />
                <a
                  href={`tel:${patient.phone}`}
                  style={{ color: '#3A3F4A', textDecoration: 'none' }}
                >
                  {patient.phone}
                </a>
                {/* WhatsApp direto — convite/contacto v1 é manual (padrão Recalls) */}
                <a
                  href={`https://wa.me/${patient.phone.replace(/\D/g, '')}`}
                  target='_blank'
                  rel='noopener noreferrer'
                  title='Abrir conversa no WhatsApp'
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    color: '#0F7B4D',
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  <MessageCircle size={14} />
                  WhatsApp
                </a>
              </span>
            )}
            {patient.email && (
              <span
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Mail size={14} style={{ color: '#9AA1B4' }} />
                {patient.email}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Ações — no telemóvel em grelha de 2 colunas (.cdc-actions) */}
      <div className='cdc-actions' style={{ gap: '10px' }}>
        {/* Raio-X: abre o paciente no Kodak e no iRYS do posto (paridade Dentoral) */}
        {patient.status === 'active' && (
          <RxLaunchButtons
            processNumber={patient.processNumber}
            kodakFolder={patient.kodakFolder}
            name={patient.name}
            buraca={patient.rxBuraca}
          />
        )}
        {patient.status === 'active' && (
          <GdprConsentButton
            patientId={patient.id}
            signedAtLabel={patient.gdprSignedLabel}
            consentText={patient.gdprConsentText}
          />
        )}
        {patient.portalStatus !== 'active' && patient.status === 'active' && (
          <Button variant='secondary' onClick={() => setInviteModal(true)}>
            <KeyRound size={15} style={{ marginRight: 6 }} />
            {patient.portalStatus === 'invited'
              ? 'Reenviar convite'
              : 'Convidar para o portal'}
          </Button>
        )}
        {patient.status !== 'anonymized' && (
          <Button
            variant={isActive ? 'outline' : 'primary'}
            onClick={() => setStatusModal(true)}
          >
            {isActive ? (
              <>
                <UserX size={15} style={{ marginRight: 6 }} />
                Desativar
              </>
            ) : (
              <>
                <UserCheck size={15} style={{ marginRight: 6 }} />
                Reativar
              </>
            )}
          </Button>
        )}
      </div>

      {/* Modal: confirmação de estado */}
      <Modal
        open={statusModal}
        onClose={() => setStatusModal(false)}
        title={isActive ? 'Desativar paciente' : 'Reativar paciente'}
        footer={
          <>
            <Button variant='outline' onClick={() => setStatusModal(false)}>
              Cancelar
            </Button>
            <Button
              variant={isActive ? 'danger' : 'primary'}
              loading={statusBusy}
              onClick={toggleStatus}
            >
              {isActive ? 'Desativar' : 'Reativar'}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: '14px', color: '#3A3F4A' }}>
          {isActive
            ? 'O paciente deixa de aparecer nas listagens ativas e não pode receber novas marcações. Todo o histórico é preservado e a operação é reversível.'
            : 'O paciente volta às listagens ativas e pode receber marcações.'}
        </p>
      </Modal>

      {/* Modal: convite do portal */}
      <Modal
        open={inviteModal && manualCode === null}
        onClose={() => setInviteModal(false)}
        title='Convite do portal do paciente'
      >
        <form
          action={inviteFormAction}
          style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
        >
          <p style={{ margin: 0, fontSize: '14px', color: '#3A3F4A' }}>
            O paciente recebe por email um código de uso único (válido 7 dias)
            para definir a password e aceder ao portal.
          </p>
          <Input
            id='invite-email'
            name='email'
            type='email'
            label='Email do paciente'
            defaultValue={patient.email ?? ''}
            placeholder='paciente@exemplo.pt'
            required
            help={
              patient.email
                ? 'Alterar aqui atualiza também o email da ficha.'
                : 'A ficha não tem email — será gravado ao enviar.'
            }
          />
          {inviteState && 'error' in inviteState && (
            <p
              style={{
                margin: 0,
                borderRadius: '8px',
                padding: '10px 14px',
                fontSize: '14px',
                backgroundColor: '#FDEDED',
                color: '#B3261E',
              }}
            >
              {inviteState.error}
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <Button
              type='button'
              variant='outline'
              onClick={() => setInviteModal(false)}
              disabled={invitePending}
            >
              Cancelar
            </Button>
            <Button type='submit' loading={invitePending}>
              Enviar convite
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal: código para envio manual (email falhou) */}
      <Modal
        open={manualCode !== null}
        onClose={closeManualCode}
        title='Enviar código manualmente'
        footer={<Button onClick={closeManualCode}>Continuar</Button>}
      >
        {manualInfo.reason && (
          <p
            style={{
              margin: '0 0 10px',
              padding: '8px 10px',
              borderRadius: 8,
              backgroundColor: '#FFF8E6',
              border: '1px solid #F2D48A',
              fontSize: '13px',
              color: '#7A5A00',
            }}
          >
            {manualInfo.reason} Não é um erro do convite: a conta do paciente
            já está criada e o código abaixo funciona.
          </p>
        )}
        <p style={{ margin: '0 0 14px', fontSize: '14px', color: '#3A3F4A' }}>
          Envie este código ao paciente (WhatsApp, por exemplo) — uso único,
          válido 7 dias. Não volte a carregar em &quot;Convidar&quot;: um
          convite novo anula este código.
        </p>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            backgroundColor: '#F4F6FB',
            border: '1px solid #D8DEEF',
            borderRadius: '10px',
            padding: '14px 16px',
          }}
        >
          <code
            style={{
              fontSize: '20px',
              fontWeight: 700,
              letterSpacing: '2px',
              color: '#1B2A6B',
            }}
          >
            {manualCode}
          </code>
          <Button
            variant='secondary'
            size='sm'
            onClick={() => {
              if (manualCode) {
                navigator.clipboard.writeText(manualCode);
                toast.success('Código copiado.');
              }
            }}
          >
            <Copy size={14} style={{ marginRight: 4 }} />
            Copiar
          </Button>
        </div>
        <p style={{ margin: '14px 0 8px', fontSize: '13px', color: '#3A3F4A' }}>
          <strong>Onde o paciente usa o código:</strong> abre{' '}
          <strong>{portalActivateUrl()}</strong>, escreve o email
          {manualInfo.email ? (
            <>
              {' '}
              <strong>{manualInfo.email}</strong>
            </>
          ) : (
            ' da ficha'
          )}
          , este código e escolhe uma senha.
        </p>
        <Button
          variant='secondary'
          size='sm'
          onClick={() => {
            if (!manualCode) return;
            const msg = `Olá ${patient.name.split(' ')[0]}! Para ativar o seu acesso ao portal do paciente, abra ${portalActivateUrl()} e indique o email ${manualInfo.email ?? 'que nos deu'}, o código ${manualCode} e uma senha à sua escolha. O código é válido durante 7 dias.`;
            navigator.clipboard.writeText(msg);
            toast.success('Mensagem copiada — cole no WhatsApp.');
          }}
        >
          <Copy size={14} style={{ marginRight: 4 }} />
          Copiar mensagem para o WhatsApp
        </Button>
      </Modal>
    </div>
  );
}

/** Endereço da página de ativação (o mesmo domínio onde a receção está) */
function portalActivateUrl(): string {
  if (typeof window === 'undefined') return '/ativar';
  return `${window.location.origin.replace(/^https?:\/\//, '')}/ativar`;
}
