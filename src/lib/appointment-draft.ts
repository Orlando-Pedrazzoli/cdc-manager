// 📄 src/lib/appointment-draft.ts
// =============================================================================
// CDC Clínicas — Rascunho da nova marcação (neste browser/posto)
// -----------------------------------------------------------------------------
// Primeiro dia (Victor, 02/12/2026, ponto 22): "estou no meio de uma
// marcação, saio para o e-mail ou o WhatsApp e ao voltar perdi tudo". O que
// está escrito na Nova marcação (paciente, médico, dia, hora, ato,
// observações) fica guardado no browser deste posto até a marcação ser
// gravada ou cancelada. Vale 4 horas. Só para o cliente; nada vai ao servidor.
// Se o browser não deixar guardar (modo privado), simplesmente não há
// rascunho — nunca dá erro.
// =============================================================================

export interface AppointmentDraft {
  savedAt: number;
  patient: { id: string; label: string } | null;
  newMode: boolean;
  newFirst: string;
  newLast: string;
  newPhone: string;
  newNoPhone: boolean;
  treatmentId: string;
  doctorId: string;
  date: string;
  start: string;
  note: string;
  channel: 'front-desk' | 'phone' | 'whatsapp';
}

const TTL_MS = 4 * 60 * 60 * 1000;
const key = (clinicId: string) => `cdc-rascunho-marcacao:${clinicId}`;
export const DRAFT_EVENT = 'cdc-rascunho-marcacao';

/** Há alguma coisa que valha a pena guardar? */
export function draftHasContent(d: Omit<AppointmentDraft, 'savedAt'>): boolean {
  return !!(
    d.patient ||
    d.newFirst.trim() ||
    d.newLast.trim() ||
    d.newPhone.trim() ||
    d.treatmentId ||
    d.note.trim()
  );
}

export function readDraft(clinicId: string): AppointmentDraft | null {
  try {
    const raw = window.localStorage.getItem(key(clinicId));
    if (!raw) return null;
    const d = JSON.parse(raw) as AppointmentDraft;
    if (!d || typeof d.savedAt !== 'number' || Date.now() - d.savedAt > TTL_MS) {
      window.localStorage.removeItem(key(clinicId));
      return null;
    }
    return d;
  } catch {
    return null;
  }
}

export function writeDraft(
  clinicId: string,
  d: Omit<AppointmentDraft, 'savedAt'>,
): void {
  try {
    if (!draftHasContent(d)) {
      window.localStorage.removeItem(key(clinicId));
    } else {
      window.localStorage.setItem(
        key(clinicId),
        JSON.stringify({ ...d, savedAt: Date.now() }),
      );
    }
    window.dispatchEvent(new Event(DRAFT_EVENT));
  } catch {
    // sem armazenamento: sem rascunho
  }
}

export function clearDraft(clinicId: string): void {
  try {
    window.localStorage.removeItem(key(clinicId));
    window.dispatchEvent(new Event(DRAFT_EVENT));
  } catch {
    // ignorar
  }
}

/** "Maria Silva · 10:30" — para o botão "Continuar marcação" */
export function draftLabel(d: AppointmentDraft): string {
  const who =
    d.patient?.label ??
    (`${d.newFirst} ${d.newLast}`.trim() || 'paciente por escolher');
  return d.start ? `${who} · ${d.start}` : who;
}
