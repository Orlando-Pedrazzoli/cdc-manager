// 📄 src/lib/odontogram-history.ts
// =============================================================================
// CDC Clínicas — Odontograma: histórico de tratamentos do paciente (server)
// -----------------------------------------------------------------------------
// 4.ª ronda (Victor, nov. 2026), ponto 07: "mostrar no odontograma o
// histórico do paciente: atos por dente e por data, com o médico responsável
// e as observações de cada ato" — o médico tem tudo no mesmo ecrã, sem mudar
// de separador.
//
// Um só carregamento serve as duas vistas do ecrã:
//   · `history`           — tudo por data (inclui atos sem dente, ex.:
//                           destartarização) para a tabela por baixo do mapa;
//   · `proceduresByTooth` — os mesmos atos indexados por dente, para o painel
//                           do dente (antes vivia duplicado nas duas páginas).
// As notas clínicas (ClinicalRecord.notes — as "Observações" do Dentoral) só
// entram quando `includeClinicalNotes` (área do médico); a área
// administrativa vê as observações dos atos, que já são visíveis à receção.
// =============================================================================

import Procedure from '@/models/Procedure';
import Doctor from '@/models/Doctor';
import ClinicalRecord from '@/models/ClinicalRecord';
import type { ToothProcedure } from '@/components/clinico/ToothDetail';
import { procedureNoteEditBlock, type NoteViewer } from '@/lib/procedure-note';
import { procedurePriceEditBlock } from '@/lib/procedure-price';

export type OdontogramHistoryEntry = {
  id: string;
  kind: 'act' | 'note';
  /** ISO — para ordenar; null = ato planeado ainda sem data */
  dateIso: string | null;
  dateLabel: string | null;
  teeth: string[];
  faces: string[];
  /** nome do ato, ou "Nota clínica" */
  name: string;
  status: ToothProcedure['status'] | null;
  doctorName: string | null;
  /** 02/12/2026: valor do ato (os médicos baseiam-se nele para continuar o
   *  tratamento); null nas notas clínicas */
  priceCents: number | null;
  /** observações do ato / texto da nota clínica */
  notes: string | null;
  /** 02/12/2026: quem está a ver pode corrigir as observações deste ato
   *  (lib/procedure-note.ts). As notas clínicas são permanentes: sempre false. */
  canEditNote: boolean;
  /** as observações já foram corrigidas depois de escritas */
  noteEdited: boolean;
  /** Primeiro dia/18: quem está a ver pode alterar o valor (lib/procedure-price) */
  canEditPrice?: boolean;
};

const dateFmt = new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Lisbon' });

export async function loadOdontogramHistory(
  patientId: string,
  opts: {
    includeClinicalNotes: boolean;
    /** quem está a ver — sem isto, nenhuma observação é editável */
    viewer?: NoteViewer | null;
  },
): Promise<{ history: OdontogramHistoryEntry[]; proceduresByTooth: Record<string, ToothProcedure[]> }> {
  const [procs, record] = await Promise.all([
    Procedure.find({ patientId, status: { $in: ['planned', 'completed', 'invoiced', 'void'] } })
      .select('nameSnapshot status toothNumbers faces executedAt createdAt priceCents doctorId notes legacyId notesHistory invoiceId')
      .sort({ executedAt: -1, createdAt: -1 })
      .lean(),
    opts.includeClinicalNotes ? ClinicalRecord.findOne({ patientId }).select('notes').lean() : null,
  ]);
  const notes = ((record as { notes?: { _id: unknown; doctorId: unknown; text: string; createdAt: Date }[] } | null)?.notes ?? []);

  const doctorIds = [...new Set([...procs.map(p => String(p.doctorId)), ...notes.map(n => String(n.doctorId))].filter(id => /^[0-9a-fA-F]{24}$/.test(id)))];
  const doctors = doctorIds.length ? await Doctor.find({ _id: { $in: doctorIds } }).select('name').lean() : [];
  const doctorName = new Map(doctors.map(d => [String(d._id), d.name]));

  const history: OdontogramHistoryEntry[] = [];
  const proceduresByTooth: Record<string, ToothProcedure[]> = {};
  for (const p of procs) {
    const status = p.status as ToothProcedure['status'];
    const teeth = (p.toothNumbers ?? []) as string[];
    const faces = ((p.faces ?? []) as string[]).filter(Boolean);
    const dateLabel = p.executedAt ? dateFmt.format(p.executedAt as Date) : null;
    const doctor = doctorName.get(String(p.doctorId)) ?? null;
    const note = (p.notes as string | null) ?? null;
    history.push({
      id: String(p._id),
      kind: 'act',
      dateIso: p.executedAt ? (p.executedAt as Date).toISOString() : null,
      dateLabel,
      teeth,
      faces,
      name: p.nameSnapshot,
      status,
      doctorName: doctor,
      priceCents: typeof p.priceCents === 'number' ? p.priceCents : null,
      notes: note,
      canEditNote:
        procedureNoteEditBlock(
          {
            status,
            doctorId: p.doctorId ? String(p.doctorId) : null,
            legacyId: (p.legacyId as string | null) ?? null,
          },
          opts.viewer,
        ) === null,
      noteEdited: ((p.notesHistory as unknown[] | undefined) ?? []).length > 0,
      canEditPrice:
        !!opts.viewer &&
        !p.legacyId &&
        procedurePriceEditBlock(
          {
            status,
            invoiceId: p.invoiceId ?? null,
            doctorId: p.doctorId ? String(p.doctorId) : null,
            executedAt: (p.executedAt as Date | null) ?? null,
          },
          opts.viewer,
        ) === null,
    });
    for (const tooth of teeth) {
      (proceduresByTooth[tooth] ??= []).push({
        id: String(p._id),
        name: p.nameSnapshot,
        status,
        dateLabel,
        priceCents: p.priceCents,
        doctorName: doctor,
        notes: note,
        faces,
      });
    }
  }
  for (const n of notes) {
    if (!n.text?.trim()) continue;
    history.push({
      id: `note-${String(n._id)}`,
      kind: 'note',
      dateIso: n.createdAt ? new Date(n.createdAt).toISOString() : null,
      dateLabel: n.createdAt ? dateFmt.format(new Date(n.createdAt)) : null,
      teeth: [],
      faces: [],
      name: 'Nota clínica',
      status: null,
      doctorName: doctorName.get(String(n.doctorId)) ?? null,
      priceCents: null,
      notes: n.text,
      canEditNote: false,
      noteEdited: false,
    });
  }
  // mais recente primeiro; planeados (sem data) no topo
  history.sort((a, b) => (a.dateIso === null ? 1 : 0) === (b.dateIso === null ? 1 : 0) ? (b.dateIso ?? '').localeCompare(a.dateIso ?? '') : a.dateIso === null ? -1 : 1);
  return { history, proceduresByTooth };
}
