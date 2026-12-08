// 📄 src/components/proteses/EditLabCaseButton.tsx
// =============================================================================
// Próteses — "Editar" um pedido já enviado (pedidos de 04/12, ponto 14;
// Victor C9: a receção edita). Laboratório, médico, trabalho, dentes, cor,
// notas, custo e datas. Paciente e clínica não mudam aqui.
// =============================================================================

'use client';

import { startTransition, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { updateLabCaseAction } from '@/actions/lab-cases';
import { LAB_WORK_TYPES, LAB_WORK_TYPE_LABEL } from '@/lib/domain';

export interface EditableLabCase {
  id: string;
  doctorId: string;
  supplierId: string;
  workType: string;
  workDescription: string;
  toothNotes: string;
  shade: string;
  notes: string;
  costEuros: string;
  sentDate: string;
  dueDate: string;
}

const field: React.CSSProperties = { border: '1px solid #D8DEEF', borderRadius: 8, padding: '6px 8px', fontSize: 13, color: '#1B2A6B', backgroundColor: '#fff', width: '100%' };
const lbl: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#6A7186' };

export function EditLabCaseButton({
  lab,
  labs,
  doctors,
}: {
  lab: EditableLabCase;
  labs: { id: string; name: string }[];
  doctors: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [workType, setWorkType] = useState(lab.workType);

  const submit = (fd: FormData) => {
    if (pending) return;
    setPending(true);
    startTransition(async () => {
      const res = await updateLabCaseAction(fd);
      setPending(false);
      if (res && 'error' in res) {
        toast.error(res.error);
        return;
      }
      toast.success('Pedido atualizado.');
      setOpen(false);
      router.refresh();
    });
  };

  if (!open) {
    return (
      <button
        type='button'
        onClick={() => setOpen(true)}
        style={{ padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1px solid #D8DEEF', backgroundColor: '#fff', color: '#1B2A6B' }}
      >
        Editar
      </button>
    );
  }

  // laboratório atual mesmo que entretanto tenha ficado inativo
  const labOptions = labs.some(l => l.id === lab.supplierId) ? labs : [{ id: lab.supplierId, name: '(laboratório atual)' }, ...labs];

  return (
    <form
      action={submit}
      style={{ flexBasis: '100%', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, padding: 12, border: '1px solid #D8DEEF', borderRadius: 10, backgroundColor: '#F7F9FD' }}
    >
      <input type='hidden' name='id' value={lab.id} />
      <label style={lbl}>
        Laboratório
        <select name='supplierId' defaultValue={lab.supplierId} style={field} required>
          {labOptions.map(l => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <label style={lbl}>
        Médico
        <select name='doctorId' defaultValue={lab.doctorId} style={field}>
          <option value=''>—</option>
          {doctors.map(d => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <label style={lbl}>
        Trabalho
        <select name='workType' value={workType} onChange={e => setWorkType(e.target.value)} style={field} required>
          {LAB_WORK_TYPES.map(w => (
            <option key={w} value={w}>
              {LAB_WORK_TYPE_LABEL[w]}
            </option>
          ))}
        </select>
      </label>
      {workType === 'outro' && (
        <label style={lbl}>
          Qual trabalho
          <input name='workDescription' defaultValue={lab.workDescription} maxLength={120} style={field} />
        </label>
      )}
      <label style={lbl}>
        Dentes / zona
        <input name='toothNotes' defaultValue={lab.toothNotes} maxLength={60} style={field} />
      </label>
      <label style={lbl}>
        Cor
        <input name='shade' defaultValue={lab.shade} maxLength={20} style={field} />
      </label>
      <label style={lbl}>
        Custo (€)
        <input name='costEuros' defaultValue={lab.costEuros} inputMode='decimal' style={field} />
      </label>
      <label style={lbl}>
        Enviada
        <input type='date' name='sentDate' defaultValue={lab.sentDate} style={field} required />
      </label>
      <label style={lbl}>
        Prevista
        <input type='date' name='dueDate' defaultValue={lab.dueDate} style={field} required />
      </label>
      <label style={{ ...lbl, gridColumn: '1 / -1' }}>
        Notas
        <input name='notes' defaultValue={lab.notes} maxLength={300} style={field} />
      </label>
      <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type='button' onClick={() => setOpen(false)} style={{ padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1px solid #D8DEEF', backgroundColor: '#fff', color: '#1B2A6B' }}>
          Cancelar
        </button>
        <button type='submit' disabled={pending} style={{ padding: '6px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1px solid #2743A6', backgroundColor: '#2743A6', color: '#fff' }}>
          {pending ? 'A gravar…' : 'Gravar'}
        </button>
      </div>
    </form>
  );
}
