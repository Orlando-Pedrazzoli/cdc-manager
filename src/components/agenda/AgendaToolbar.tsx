// 📄 src/components/agenda/AgendaToolbar.tsx
// =============================================================================
// CDC Clínicas — Agenda: botão "Nova marcação" + modal
// Client Component fino: o único trabalho é o estado open/close do
// NewAppointmentModal (a página é server e não pode ter handlers).
// 3.ª reunião/04: recebe nome curto + cor da clínica e passa-os ao modal.
// =============================================================================

'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { NewAppointmentModal } from '@/components/agenda/NewAppointmentModal';
import {
  DRAFT_EVENT,
  draftLabel,
  readDraft,
} from '@/lib/appointment-draft';

export function AgendaToolbar({
  clinicId,
  clinic,
  date,
  doctors,
  treatments,
  rooms = [],
  promo = null,
  buttonLabel,
}: {
  clinicId: string;
  /** Nome curto + cor da clínica ativa (destaque no modal) */
  clinic?: { label: string; color: string };
  date: string;
  rooms?: { id: string; name: string }[];
  doctors: { id: string; name: string }[];
  treatments: { id: string; name: string; category?: string | null }[];
  /** 5.ª ronda/09: promoção do mês em vigor */
  promo?: string | null;
  buttonLabel: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Primeiro dia (Victor, 02/12/2026, ponto 22): marcação que ficou a meio
  // neste posto (saiu para o email/WhatsApp, a página recarregou…)
  const [pendingDraft, setPendingDraft] = useState<string | null>(null);
  useEffect(() => {
    const sync = () => {
      const d = readDraft(clinicId);
      setPendingDraft(d ? draftLabel(d) : null);
    };
    sync();
    window.addEventListener(DRAFT_EVENT, sync);
    window.addEventListener('focus', sync);
    return () => {
      window.removeEventListener(DRAFT_EVENT, sync);
      window.removeEventListener('focus', sync);
    };
  }, [clinicId]);
  return (
    <>
      {pendingDraft && !open && (
        <Button variant='outline' onClick={() => setOpen(true)}>
          Continuar marcação: {pendingDraft}
        </Button>
      )}
      <Button
        onClick={() => setOpen(true)}
        style={
          clinic
            ? {
                backgroundColor: clinic.color,
                border: `1px solid ${clinic.color}`,
              }
            : undefined
        }
      >
        {buttonLabel}
      </Button>
      <NewAppointmentModal
        open={open}
        onClose={() => setOpen(false)}
        clinicId={clinicId}
        clinic={clinic}
        initialDate={date}
        restoreDraft
        doctors={doctors}
        treatments={treatments}
        rooms={rooms}
        promo={promo}
      />
    </>
  );
}
