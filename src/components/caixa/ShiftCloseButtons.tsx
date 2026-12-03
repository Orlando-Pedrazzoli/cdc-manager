// 📄 src/components/caixa/ShiftCloseButtons.tsx
'use client';
// =============================================================================
// CDC Clínicas — Botões do fecho do turno da manhã (Colombo, 03/12/2026)
// =============================================================================

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  closeMorningShiftAction,
  reopenMorningShiftAction,
} from '@/actions/cash-close';

const btn: React.CSSProperties = {
  border: '1px solid #D8DEEF',
  borderRadius: 8,
  padding: '7px 12px',
  fontSize: '13px',
  fontWeight: 700,
  cursor: 'pointer',
  backgroundColor: '#FFFFFF',
  color: '#1B2A6B',
};

export function ShiftCloseButtons({
  clinicSlug,
  day,
  isToday,
  closedTime,
  canReopen,
}: {
  clinicSlug: string;
  day: string;
  isToday: boolean;
  closedTime: string | null;
  canReopen: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, msg: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) toast.error(r.error ?? 'Não foi possível.');
      else {
        toast.success(msg);
        router.refresh();
      }
    });
  return (
    <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
      {isToday && (
        <button
          type='button'
          disabled={pending}
          style={{ ...btn, backgroundColor: '#2743A6', color: '#FFFFFF', border: 'none' }}
          onClick={() => {
            if (
              closedTime &&
              !window.confirm(`O turno da manhã já foi fechado às ${closedTime}. Fechar de novo com a hora de agora?`)
            )
              return;
            run(() => closeMorningShiftAction(clinicSlug), 'Turno da manhã fechado');
          }}
        >
          {closedTime ? 'Fechar de novo (acertar a hora)' : 'Fechar turno da manhã agora'}
        </button>
      )}
      {closedTime && canReopen && (
        <button
          type='button'
          disabled={pending}
          style={btn}
          onClick={() => {
            if (!window.confirm('Reabrir o turno da manhã? A manhã volta a ir "até agora".')) return;
            run(() => reopenMorningShiftAction(clinicSlug, day), 'Turno da manhã reaberto');
          }}
        >
          Reabrir (gestão)
        </button>
      )}
    </span>
  );
}
