// 📄 src/actions/procedure-notes.ts
// =============================================================================
// CDC Clínicas — Server Action: corrigir as observações de um ato
// -----------------------------------------------------------------------------
// Pedido de 02/12/2026: "Poder de editar notas do odontograma." Regras em
// lib/procedure-note.ts — médico só nos seus atos, gestão em todos, receção
// não; atos anulados e importados do Dentoral ficam como estão.
// O texto anterior fica em Procedure.notesHistory e a alteração no registo de
// auditoria. Só mexe em `notes`: valores, comissão, estado e fatura do ato não
// são tocados.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import {
  cleanProcedureNote,
  legacyFacesFromNote,
  procedureNoteAuditSummary,
  procedureNoteEditBlock,
} from '@/lib/procedure-note';
import Procedure from '@/models/Procedure';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

export type ProcedureNoteState =
  | { success: true; notes: string | null }
  | { error: string };

export async function updateProcedureNoteAction(input: {
  procedureId: string;
  notes: string;
}): Promise<ProcedureNoteState> {
  try {
    if (!input || !OBJECT_ID.test(String(input.procedureId ?? ''))) {
      return { error: 'Ato inválido.' };
    }
    const clean = cleanProcedureNote(input.notes);
    if ('error' in clean) return { error: clean.error };

    const session = await getVerifiedSession(['doctor', 'admin']);
    const isAdmin = session?.user?.role === 'admin';
    if (!session?.user?.id || (!isAdmin && !session.user.doctorId)) {
      return { error: 'Sem permissões.' };
    }
    await dbConnect();

    const proc = await Procedure.findById(input.procedureId)
      .select(
        'status doctorId legacyId notes faces nameSnapshot patientId clinicId appointmentId',
      )
      .lean();
    if (!proc) return { error: 'Ato não encontrado.' };

    const blocked = procedureNoteEditBlock(
      {
        status: String(proc.status),
        doctorId: proc.doctorId ? String(proc.doctorId) : null,
        legacyId: (proc.legacyId as string | null) ?? null,
      },
      { isAdmin, doctorId: session.user.doctorId ?? null },
    );
    if (blocked) return { error: blocked };

    const before = ((proc.notes as string | null) ?? '').trim() || null;
    const after = clean.text;
    if (before === after) return { success: true, notes: after }; // nada a gravar

    // Primeiro dia/12: ato do Dentoral sem faces no campo próprio — as faces
    // escritas no texto passam para o ato antes de o texto mudar, para o
    // odontograma continuar pintado como estava
    const currentFaces = ((proc.faces as string[] | undefined) ?? []).filter(Boolean);
    const keepFaces =
      currentFaces.length === 0 ? legacyFacesFromNote(proc.notes as string | null) : [];

    // Só grava se as observações ainda forem as que este utilizador viu:
    // duas pessoas a corrigir ao mesmo tempo não se atropelam
    const res = await Procedure.updateOne(
      { _id: proc._id, notes: proc.notes ?? null, status: { $ne: 'void' } },
      {
        $set: {
          notes: after,
          ...(keepFaces.length ? { faces: keepFaces } : {}),
        },
        $push: {
          notesHistory: {
            text: before,
            replacedAt: new Date(),
            replacedByUserId: session.user.id,
          },
        },
      },
      { runValidators: true },
    );
    if (res.matchedCount === 0) {
      return {
        error:
          'As observações deste ato foram alteradas entretanto. Atualize a página e tente de novo.',
      };
    }

    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'Procedure',
      entityId: String(proc._id),
      patientId: String(proc.patientId),
      clinicId: proc.clinicId ? String(proc.clinicId) : null,
      summary: procedureNoteAuditSummary({
        actName: proc.nameSnapshot,
        before,
        after,
        byAdmin: isAdmin,
      }),
      changedFields: ['notes'],
    });

    const patientId = String(proc.patientId);
    revalidatePath(`/doutor/pacientes/${patientId}/odontograma`);
    revalidatePath(`/admin/pacientes/${patientId}/odontograma`);
    if (proc.appointmentId) {
      revalidatePath(`/doutor/consulta/${String(proc.appointmentId)}`);
    }
    return { success: true, notes: after };
  } catch (e) {
    console.error('[updateProcedureNoteAction]', e);
    return {
      error: 'Não foi possível guardar as observações. Tente novamente.',
    };
  }
}
