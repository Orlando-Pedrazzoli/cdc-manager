// 📄 src/lib/procedure-note.ts
// =============================================================================
// CDC Clínicas — Observações de um ato: quem as pode corrigir e como
// -----------------------------------------------------------------------------
// Pedido de 02/12/2026 (dia do arranque): "Poder de editar notas do
// odontograma." No histórico de tratamentos do odontograma, as observações de
// um ato deixam de ficar presas ao que foi escrito ao registar.
//
// Quem pode — a mesma regra de corrigir lançamentos (6.ª ronda/03): o médico
// só nos SEUS atos; a gestão em todos; a receção não corrige lançamentos
// clínicos. Ficam de fora os atos anulados e os que vieram do Dentoral (o
// texto importado guarda as faces — "Faces: O, M" — que pintam o odontograma).
//
// Nada se perde: o texto anterior fica guardado no próprio ato
// (Procedure.notesHistory) e a alteração vai para o registo de auditoria.
// As notas clínicas da ficha continuam permanentes (não se editam).
// Regras puras, testadas em scripts/tests/odontograma-editar-nota.test.ts.
// =============================================================================

export const PROCEDURE_NOTE_MAX = 1000;

/** Quem está a ver o odontograma */
export interface NoteViewer {
  /** Doctor._id de quem está a ver (área do médico) */
  doctorId?: string | null;
  /** Gestão (role admin) — a receção não conta */
  isAdmin?: boolean;
}

/** Texto limpo (ou null = sem observações), ou o erro a mostrar */
export function cleanProcedureNote(
  raw: unknown,
): { text: string | null } | { error: string } {
  if (raw == null) return { text: null };
  if (typeof raw !== 'string') return { error: 'Texto inválido.' };
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > PROCEDURE_NOTE_MAX) {
    return {
      error: `As observações têm ${text.length} caracteres; o máximo é ${PROCEDURE_NOTE_MAX}.`,
    };
  }
  return { text: text === '' ? null : text };
}

/** null = pode corrigir; caso contrário, o motivo por que não pode */
export function procedureNoteEditBlock(
  act: {
    status: string;
    doctorId: string | null;
    legacyId?: string | null;
  },
  viewer: NoteViewer | null | undefined,
): string | null {
  if (!viewer || (!viewer.isAdmin && !viewer.doctorId)) return 'Sem permissões.';
  if (act.status === 'void') return 'O ato está anulado.';
  if (act.legacyId) {
    return 'Este ato veio do Dentoral — as observações importadas não se alteram.';
  }
  if (!viewer.isAdmin && act.doctorId !== viewer.doctorId) {
    return 'Este ato não lhe pertence.';
  }
  return null;
}

const short = (s: string | null, max: number) => {
  if (!s) return '(vazio)';
  const one = s.replace(/\s+/g, ' ');
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** Resumo para o registo de auditoria (o AuditLog guarda até 500 caracteres) */
export function procedureNoteAuditSummary(params: {
  actName: string;
  before: string | null;
  after: string | null;
  byAdmin: boolean;
}): string {
  const head = `Observações do ato alteradas${params.byAdmin ? ' pela gestão' : ''}: ${short(params.actName, 80)}`;
  const room = Math.max(40, Math.floor((480 - head.length) / 2));
  return `${head} — antes: "${short(params.before, room)}" → depois: "${short(params.after, room)}"`.slice(0, 500);
}
