// 📄 src/components/agenda/AssignDoctorBox.tsx
// =============================================================================
// CDC Clínicas — Agenda: atribuir médico a uma marcação "Sem médico"
// -----------------------------------------------------------------------------
// Primeiro dia (Victor, 02/12/2026, ponto 21): as urgências e marcações que
// ficaram sem médico passam para o médico certo, uma a uma. A marcação não
// muda de hora nem de estado; quando não houver nenhuma, a coluna
// "Sem médico" deixa de aparecer na grelha.
// =============================================================================

'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { assignDoctorAction } from '@/actions/appointments';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Input';

export function AssignDoctorBox({
  appointmentId,
  isUrgent,
  doctors,
  onDone,
}: {
  appointmentId: string;
  isUrgent: boolean;
  doctors: { id: string; name: string }[];
  onDone: () => void;
}) {
  const [doctorId, setDoctorId] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!doctorId) return;
    setBusy(true);
    const res = await assignDoctorAction(appointmentId, doctorId);
    setBusy(false);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Médico atribuído.');
    onDone();
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        borderRadius: 10,
        border: '1px solid #F4C7C3',
        backgroundColor: '#FEF3F2',
      }}
    >
      <strong style={{ fontSize: '13px', color: '#B42318' }}>
        Marcação sem médico
      </strong>
      <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
        Escolha o médico que {isUrgent ? 'atendeu a urgência' : 'tem esta marcação'}.
        A hora e o estado não mudam.
        {isUrgent ? ' A urgência pode ficar por cima de outra marcação.' : ''}
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <div style={{ flex: 1 }}>
          <Select
            label='Médico'
            value={doctorId}
            onChange={e => setDoctorId(e.target.value)}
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
        </div>
        <Button size='sm' loading={busy} disabled={!doctorId} onClick={save}>
          Atribuir médico
        </Button>
      </div>
    </div>
  );
}
