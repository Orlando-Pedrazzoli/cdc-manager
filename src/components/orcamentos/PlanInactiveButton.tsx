// 📄 src/components/orcamentos/PlanInactiveButton.tsx
// =============================================================================
// CDC Clínicas — Orçamentos (gestão): deixar um orçamento inativo / reativar
// -----------------------------------------------------------------------------
// Pedido do Victor (30/11/2026): "Ter como deixar um orçamento inativo (às
// vezes o paciente optou por outra opção, ou não quer realmente). Opção apenas
// para gestão." A action valida o perfil no servidor.
// =============================================================================

'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { setPlanInactiveAction } from '@/actions/plans';

const btn: React.CSSProperties = {
  border: '1px solid #D8DEEF',
  borderRadius: 8,
  padding: '5px 10px',
  fontSize: 12,
  fontWeight: 700,
  color: '#454C63',
  backgroundColor: '#FFFFFF',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

export function PlanInactiveButton({
  planId,
  mode,
}: {
  planId: string;
  mode: 'inactivate' | 'reactivate';
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async (reactivate: boolean) => {
    if (!reactivate && reason.trim().length < 3) {
      toast.error('Indique o motivo.');
      return;
    }
    setBusy(true);
    const fd = new FormData();
    fd.set('planId', planId);
    if (reactivate) fd.set('reactivate', '1');
    else fd.set('reason', reason.trim());
    const res = await setPlanInactiveAction(fd);
    setBusy(false);
    if (res && 'error' in res) {
      toast.error(res.error, { duration: 7000 });
      return;
    }
    toast.success(reactivate ? 'Orçamento reativado.' : 'Orçamento inativo.');
    setOpen(false);
    setReason('');
    router.refresh();
  };

  if (mode === 'reactivate') {
    return (
      <button type='button' disabled={busy} onClick={() => send(true)} style={btn}>
        {busy ? 'A reativar…' : 'Reativar'}
      </button>
    );
  }
  if (!open) {
    return (
      <button type='button' onClick={() => setOpen(true)} style={btn}>
        Inativar
      </button>
    );
  }
  return (
    <span
      style={{
        display: 'inline-flex',
        gap: 6,
        alignItems: 'center',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
      }}
    >
      <input
        type='text'
        autoFocus
        value={reason}
        onChange={e => setReason(e.target.value)}
        maxLength={300}
        placeholder='Motivo (ex.: optou por outra opção)'
        aria-label='Motivo para deixar o orçamento inativo'
        style={{
          borderRadius: 8,
          border: '1px solid #D8DEEF',
          padding: '6px 10px',
          fontSize: 12,
          color: '#1B2A6B',
          minWidth: 210,
        }}
      />
      <button
        type='button'
        disabled={busy}
        onClick={() => send(false)}
        style={{ ...btn, color: '#FFFFFF', backgroundColor: '#2743A6', border: 'none' }}
      >
        {busy ? 'A gravar…' : 'Confirmar'}
      </button>
      <button type='button' disabled={busy} onClick={() => setOpen(false)} style={btn}>
        Cancelar
      </button>
    </span>
  );
}
