// 📄 src/components/agenda/WalkInModal.tsx
// =============================================================================
// CDC Clínicas — Agenda: urgência / paciente sem marcação (Fase 2, P5)
// -----------------------------------------------------------------------------
// "Opção para atendimentos de urgência (pacientes que chegam na clínica sem
// marcação)". A receção pesquisa o paciente, escolhe o ato (picker com lupa)
// e, opcionalmente, o médico; a marcação nasce AGORA, já em 'checked-in',
// com badge URG na agenda e na sala de espera.
// Sem validação de slot — o encaixe é decisão da receção: a urgência
// regista-se a qualquer hora, mesmo por cima de outras marcações do médico.
//
// 02/12/2026 — o envio é feito no onSubmit, com os valores do estado, e NÃO
// por <form action>. Com <form action>, o React repõe o formulário depois de
// cada resposta do servidor, mesmo quando é um erro: o <select> do médico
// voltava a "Sem médico atribuído" e a queixa apagava-se, com o estado ainda
// a dizer o contrário. Era assim que a urgência de um médico ocupado acabava
// registada sem médico (ou não saía do aviso).
// =============================================================================

'use client';

import { startTransition, useActionState, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { Siren } from 'lucide-react';
import {
  createWalkInAction,
  type AppointmentFormState,
} from '@/actions/appointments';
import { usePatientSearch } from '@/components/agenda/usePatientSearch';
import { PatientSearchResult } from '@/components/pacientes/PatientSearchResult';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { TreatmentPicker } from '@/components/clinico/TreatmentPicker';

interface Props {
  clinicId: string;
  doctors: { id: string; name: string }[];
  /** Primeiro dia/21: médico aberto na agenda (filtro) — vem já escolhido */
  defaultDoctorId?: string | null;
  treatments: { id: string; name: string; category: string | null }[];
}

export function WalkInButton(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant='danger' onClick={() => setOpen(true)}>
        <Siren size={16} style={{ marginRight: 6 }} />
        Urgência
      </Button>
      <WalkInModal {...props} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function WalkInModal({
  open,
  onClose,
  clinicId,
  doctors,
  treatments,
  defaultDoctorId,
}: Props & { open: boolean; onClose: () => void }) {
  const router = useRouter();

  // --- pesquisa de paciente (hook partilhado com NewAppointmentModal) ---
  const {
    patientQuery,
    setPatientQuery,
    patient,
    setPatient,
    patientResults,
    reset: resetPatient,
  } = usePatientSearch();

  const [treatmentId, setTreatmentId] = useState('');
  // Primeiro dia (Victor, 02/12/2026, ponto 21): a urgência fica sempre
  // num médico. Com a agenda filtrada por um médico (ou com um só médico
  // no dia), vem já escolhido.
  const initialDoctor =
    defaultDoctorId && doctors.some(d => d.id === defaultDoctorId)
      ? defaultDoctorId
      : doctors.length === 1
        ? doctors[0].id
        : '';
  const [doctorId, setDoctorId] = useState(initialDoctor);
  const [prevInitial, setPrevInitial] = useState(initialDoctor);
  if (prevInitial !== initialDoctor) {
    setPrevInitial(initialDoctor);
    setDoctorId(initialDoctor);
  }
  const [note, setNote] = useState('');

  // Efeitos do resultado (toast, fechar, refresh, reset) corridos no
  // próprio callback da action — sem useEffect a observar `state`
  const [, formAction, pending] = useActionState<
    AppointmentFormState,
    FormData
  >(async (prev, formData) => {
    const result = await createWalkInAction(prev, formData);
    if (result && 'error' in result) {
      // o que a receção preencheu fica como está, para corrigir e reenviar
      toast.error(result.error);
      return result;
    }
    toast.success('Urgência registada — paciente em sala de espera.');
    router.refresh();
    onClose();
    resetPatient();
    setTreatmentId('');
    setDoctorId(initialDoctor);
    setNote('');
    return result;
  }, undefined);

  const canSubmit = Boolean(patient && treatmentId && doctorId);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title='Urgência — paciente sem marcação'
      maxWidth={560}
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          if (!patient || !treatmentId || !doctorId || pending) return;
          // Os valores saem do estado (o que está no ecrã), não do DOM
          const fd = new FormData();
          fd.set('clinicId', clinicId);
          fd.set('patientId', patient.id);
          fd.set('treatmentTypeId', treatmentId);
          fd.set('doctorId', doctorId);
          fd.set('note', note);
          startTransition(() => formAction(fd));
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
      >
        <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
          A marcação é criada <strong>agora</strong>, já com o paciente na sala
          de espera. A urgência pode ser registada a qualquer hora, mesmo que
          o médico já tenha marcações nesse horário — o encaixe é decisão da
          receção.
        </p>

        {/* Paciente */}
        <div style={{ position: 'relative' }}>
          <Input
            label='Paciente *'
            value={patient ? patient.label : patientQuery}
            onChange={e => {
              setPatient(null);
              setPatientQuery(e.target.value);
            }}
            placeholder='Nome, telemóvel, NIF, utente, nascimento ou n.º do paciente…'
            autoComplete='off'
          />
          {!patient && patientResults.length > 0 && (
            <ul
              style={{
                position: 'absolute',
                zIndex: 20,
                left: 0,
                right: 0,
                margin: '4px 0 0',
                padding: 0,
                listStyle: 'none',
                backgroundColor: '#FFFFFF',
                border: '1px solid #D8DEEF',
                borderRadius: '10px',
                boxShadow: '0 10px 30px rgba(27,42,107,0.12)',
                maxHeight: 220,
                overflowY: 'auto',
              }}
            >
              {patientResults.map((r, i) => (
                <li key={r.id}>
                  <PatientSearchResult
                    hit={r}
                    first={i === 0}
                    onSelect={() => setPatient(r)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Ato (picker com lupa) */}
        <TreatmentPicker
          name='treatmentTypeId'
          label='Motivo / ato *'
          options={treatments}
          value={treatmentId}
          onChange={setTreatmentId}
          placeholder='Pesquisar ato… (ex.: consulta de urgência)'
        />

        {/* Médico (obrigatório desde 02/12/2026 — ponto 21) */}
        <Select
          name='doctorId'
          label='Médico *'
          value={doctorId}
          onChange={e => setDoctorId(e.target.value)}
          required
          help='A urgência fica na agenda deste médico, mesmo por cima de outra marcação'
        >
          <option value='' disabled>
            — Escolha o médico —
          </option>
          {doctors.map(d => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </Select>

        <Textarea
          name='note'
          label='Queixa / observações'
          value={note}
          onChange={e => setNote(e.target.value)}
          rows={2}
          maxLength={500}
          placeholder='ex.: dor aguda no 36 desde ontem'
        />

        <div
          style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}
        >
          <Button type='button' variant='secondary' onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type='submit'
            variant='danger'
            loading={pending}
            disabled={!canSubmit}
          >
            <Siren size={15} style={{ marginRight: 6 }} />
            Registar urgência
          </Button>
        </div>
      </form>
    </Modal>
  );
}
