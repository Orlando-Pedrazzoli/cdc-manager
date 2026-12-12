// 📄 src/actions/anamnesis.ts
// =============================================================================
// CDC Clínicas — Server Actions: Ficha de anamnese completa (Fase 3B, E19)
// -----------------------------------------------------------------------------
// · saveQuestionnaireAction — staff (admin/receção) ou médico preenche/atualiza
//   na ficha; médico → fica logo validada (reviewedAt)
// · savePortalQuestionnaireAction — o PACIENTE preenche no portal (P10:
//   "anamnese na área dele para que ele preencha e o médico tenha acesso");
//   fica "por validar" até o médico rever
// · reviewQuestionnaireAction — médico marca como revista
// · saveDoctorPrivateNotesAction — observações só para médicos (P12)
// Cada gravação: snapshot completo (a anamnese é o retrato atual), data,
// quem, versão; alertas de segurança (alergias/condições/medicação) fazem
// UNIÃO com os ativos — nunca removem (lib/anamnesis-alerts).
// Auditoria 12/12/2026: revisão obrigatória (concorrência otimista), alertas
// fundidos dentro da transação e histórico de versões (lib/anamnesis-write).
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { auth } from '@/lib/auth';
import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import ClinicalRecord from '@/models/ClinicalRecord';
import AnamnesisDraft from '@/models/AnamnesisDraft';
import {
  DRAFT_TTL_MS,
  sanitizeDraftPayload,
  type DraftPayload,
} from '@/lib/anamnesis-draft';
import Patient from '@/models/Patient';
import Appointment from '@/models/Appointment';
import {
  activeAlertsOf,
  alertsDiff,
  describeAlertSet,
  mergeDeclaredIntoActive,
  parseBaseRevision,
  revisionFilter,
  staleActiveAlerts,
  ANAMNESIS_STALE_PAGE_MESSAGE,
  type AlertSet,
} from '@/lib/anamnesis-alerts';
import {
  writeAnamnesisRevision,
  AnamnesisConflictError,
} from '@/lib/anamnesis-write';
import {
  parseQuestionnaireForm,
  deriveSafetyAlerts,
  QUESTIONNAIRE_VERSION,
  missingRequired,
} from '@/lib/anamnesis';

export type AnamnesisActionState =
  | { success: true; revision?: number }
  | { error: string; conflict?: boolean }
  | undefined;

const OID = /^[0-9a-fA-F]{24}$/;

// A página do médico limita a ficha aos pacientes com uma consulta associada.
// Repetir a mesma regra nas Server Actions impede acesso direto por patientId.
async function doctorCanAccessPatient(
  doctorId: string | null | undefined,
  patientId: string,
): Promise<boolean> {
  if (!doctorId || !OID.test(doctorId)) return false;
  const session = await getVerifiedSession(['doctor']);
  if (!session?.user?.doctorId || session.user.doctorId !== doctorId) {
    return false;
  }
  return Boolean(
    await Appointment.exists({
      doctorId,
      patientId,
    }),
  );
}

function revalidate(patientId: string) {
  revalidatePath(`/admin/pacientes/${patientId}`);
  revalidatePath(`/doutor/pacientes/${patientId}`);
  revalidatePath('/doutor/dashboard');
  revalidatePath('/admin/dashboard');
  revalidatePath('/conta/anamnese');
}

async function persist(params: {
  patientId: string;
  formData: FormData;
  role: 'patient' | 'doctor' | 'receptionist' | 'admin';
  userId: string;
  doctorId: string | null;
}) {
  // Auditoria 12/12/2026 (P0 · A): a revisão que a pessoa abriu é obrigatória
  const baseRevision = parseBaseRevision(params.formData.get('anamnesisRevision'));
  if (baseRevision == null) throw new Error(ANAMNESIS_STALE_PAGE_MESSAGE);

  const data = parseQuestionnaireForm(params.formData);
  // 5.ª ronda/04: campos obrigatórios — o formulário já não deixa guardar
  // sem eles; o servidor confirma (pedidos diretos, portal antigo em cache)
  const missing = missingRequired(data.general);
  if (missing.length > 0) {
    throw new Error(
      `Faltam campos obrigatórios da anamnese: ${missing.join('; ')}.`,
    );
  }
  const derived = deriveSafetyAlerts(data);
  const declared: AlertSet = {
    allergies: derived.allergies,
    medications: derived.medications,
    conditions: derived.conditions,
  };
  const now = new Date();
  const isDoctor = params.role === 'doctor';

  // P0 · B: os alertas ATIVOS recebem o que foi declarado de novo, a partir
  // do que está na base DENTRO da transação (nada se perde entre duas
  // gravações) — e a ficha nunca remove um alerta ativo sozinha. O que a
  // nova declaração deixou de referir fica sinalizado ao médico.
  const result = await writeAnamnesisRevision({
    patientId: params.patientId,
    baseRevision,
    kind: 'questionnaire',
    author: { userId: params.userId, role: params.role, doctorId: params.doctorId },
    build: current => {
      const active = activeAlertsOf(current as Parameters<typeof activeAlertsOf>[0]);
      const merged = mergeDeclaredIntoActive(active, declared);
      return {
        set: {
          'questionnaire.data': data,
          'questionnaire.version': QUESTIONNAIRE_VERSION,
          'questionnaire.completedAt': now,
          'questionnaire.completedByRole': params.role,
          'questionnaire.completedByUserId': params.userId,
          'questionnaire.reviewedAt': isDoctor ? now : null,
          'questionnaire.reviewedByDoctorId': isDoctor ? params.doctorId : null,
          allergies: merged.allergies,
          currentMedications: merged.medications,
          systemicConditions: merged.conditions,
          declaredAlerts: {
            allergies: declared.allergies,
            medications: declared.medications,
            conditions: declared.conditions,
            declaredAt: now,
            declaredByRole: params.role,
          },
        },
        extra: {
          added: alertsDiff(active, merged).added,
          stale: staleActiveAlerts(merged, declared),
        },
      };
    },
  });
  return { data, alerts: derived, ...result };
}

function auditSuffix(extra: { added: AlertSet; stale: AlertSet }, revision: number) {
  const added = describeAlertSet(extra.added);
  const stale = describeAlertSet(extra.stale);
  return ` · revisão ${revision}${added ? ` · alertas acrescentados (${added})` : ''}${stale ? ` · alertas ativos que a ficha já não refere, a rever pelo médico (${stale})` : ''}`;
}

function persistError(e: unknown): { error: string; conflict?: boolean } {
  if (e instanceof AnamnesisConflictError) return { error: e.message, conflict: true };
  if (e instanceof Error && e.message) return { error: e.message };
  return { error: 'Não foi possível gravar a anamnese. Tente novamente.' };
}

// --- Staff / médico -----------------------------------------------------------
export async function saveQuestionnaireAction(
  _prev: AnamnesisActionState,
  formData: FormData,
): Promise<AnamnesisActionState> {
  try {
    const patientId = String(formData.get('patientId') ?? '');
    if (!OID.test(patientId)) return { error: 'Paciente inválido.' };
    const session = await auth();
    const role = session?.user?.role;
    if (
      !session?.user?.id ||
      (role !== 'admin' && role !== 'receptionist' && role !== 'doctor')
    ) {
      return { error: 'Sem permissões.' };
    }
    await dbConnect();
    const patient = await Patient.findById(patientId).select('status name');
    if (!patient || patient.status === 'anonymized') {
      return { error: 'Paciente não encontrado.' };
    }
    if (
      role === 'doctor' &&
      !(await doctorCanAccessPatient(session.user.doctorId, patientId))
    ) {
      return { error: 'Paciente não encontrado.' };
    }
    const { alerts, revision, extra } = await persist({
      patientId,
      formData,
      role,
      userId: session.user.id,
      doctorId: role === 'doctor' ? (session.user.doctorId ?? null) : null,
    });
    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'ClinicalRecord',
      patientId,
      summary: `Ficha de anamnese preenchida (${role}) — ${alerts.allergies.length} alergia(s), ${alerts.conditions.length} condição(ões)${auditSuffix(extra, revision)}`,
    });
    await dropDraftAfterSave(session.user.id, patientId);
    revalidate(patientId);
    return { success: true, revision };
  } catch (e) {
    return persistError(e);
  }
}

// --- Portal do paciente --------------------------------------------------------
export async function savePortalQuestionnaireAction(
  _prev: AnamnesisActionState,
  formData: FormData,
): Promise<AnamnesisActionState> {
  try {
    const session = await getVerifiedSession(['patient']);
    const patientId = session?.user?.patientId;
    if (!session?.user?.id || !patientId) {
      return { error: 'Sessão inválida.' };
    }
    await dbConnect();
    const { revision, extra } = await persist({
      patientId: String(patientId),
      formData,
      role: 'patient',
      userId: session.user.id,
      doctorId: null,
    });
    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'ClinicalRecord',
      patientId: String(patientId),
      summary: `Ficha de anamnese preenchida pelo paciente no portal${auditSuffix(extra, revision)}`,
    });
    await dropDraftAfterSave(session.user.id, String(patientId));
    revalidate(String(patientId));
    return { success: true, revision };
  } catch (e) {
    return persistError(e);
  }
}

// --- Médico valida a anamnese preenchida pelo paciente -------------------------
export async function reviewQuestionnaireAction(
  patientId: string,
  /** Revisão que o médico tem à frente (auditoria 12/12/2026) */
  revision?: number,
): Promise<{ error?: string }> {
  try {
    if (!OID.test(patientId)) return { error: 'Paciente inválido.' };
    const session = await auth();
    if (!session?.user?.id || session.user.role !== 'doctor') {
      return { error: 'Só o médico pode validar a anamnese.' };
    }
    await dbConnect();
    if (
      !(await doctorCanAccessPatient(session.user.doctorId, patientId))
    ) {
      return { error: 'Paciente não encontrado.' };
    }
    // Valida a versão que o médico LEU: se o paciente reenviou a ficha
    // entretanto, a validação é recusada (não se valida o que não se viu)
    const sameRevision =
      typeof revision === 'number' && Number.isInteger(revision) && revision >= 0
        ? revisionFilter(revision)
        : {};
    const res = await ClinicalRecord.updateOne(
      {
        patientId,
        'questionnaire.completedAt': { $ne: null },
        ...sameRevision,
      },
      {
        $set: {
          'questionnaire.reviewedAt': new Date(),
          'questionnaire.reviewedByDoctorId': session.user.doctorId ?? null,
        },
      },
    );
    if (res.matchedCount !== 1) {
      return {
        error:
          Object.keys(sameRevision).length > 0
            ? 'A ficha foi alterada depois de a abrir (ou ainda não foi preenchida). Recarregue a página e reveja antes de validar.'
            : 'Anamnese ainda não preenchida.',
      };
    }
    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'ClinicalRecord',
      patientId,
      summary: 'Anamnese validada pelo médico',
    });
    revalidate(patientId);
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

// --- Observações só para médicos (P12) ------------------------------------------
export async function saveDoctorPrivateNotesAction(
  _prev: AnamnesisActionState,
  formData: FormData,
): Promise<AnamnesisActionState> {
  try {
    const patientId = String(formData.get('patientId') ?? '');
    const text = String(formData.get('doctorPrivateNotes') ?? '')
      .trim()
      .slice(0, 3000);
    if (!OID.test(patientId)) return { error: 'Paciente inválido.' };
    const session = await auth();
    if (!session?.user?.id || session.user.role !== 'doctor') {
      return { error: 'Só médicos podem editar estas observações.' };
    }
    await dbConnect();
    if (
      !(await doctorCanAccessPatient(session.user.doctorId, patientId))
    ) {
      return { error: 'Paciente não encontrado.' };
    }
    await ClinicalRecord.updateOne(
      { patientId },
      {
        $setOnInsert: { patientId },
        $set: { doctorPrivateNotes: text || null },
      },
      { upsert: true },
    );
    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'ClinicalRecord',
      patientId,
      summary: 'Observações privadas do médico atualizadas',
    });
    revalidatePath(`/doutor/pacientes/${patientId}`);
    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}
// =============================================================================
// RASCUNHO DA FICHA NO SERVIDOR (auditoria de 12/12/2026)
// -----------------------------------------------------------------------------
// Antes o rascunho ficava no sessionStorage do browser, em texto simples. Agora
// fica na base, ligado ao UTILIZADOR que o escreveu e ao paciente: só esse
// utilizador o lê ou apaga, e só se tiver acesso à ficha (as mesmas regras da
// gravação). Expira 8 h depois da última alteração.
// =============================================================================
async function draftOwner(
  patientIdInput: string | null | undefined,
): Promise<{ userId: string; patientId: string } | null> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.id) return null;
  await dbConnect();
  if (role === 'patient') {
    const verified = await getVerifiedSession(['patient']);
    const own = verified?.user?.patientId;
    return own ? { userId: session.user.id, patientId: String(own) } : null;
  }
  const patientId = String(patientIdInput ?? '');
  if (!OID.test(patientId)) return null;
  if (role !== 'admin' && role !== 'receptionist' && role !== 'doctor') return null;
  const patient = await Patient.findById(patientId).select('status');
  if (!patient || patient.status === 'anonymized') return null;
  if (role === 'doctor' && !(await doctorCanAccessPatient(session.user.doctorId, patientId))) {
    return null;
  }
  return { userId: session.user.id, patientId };
}

export async function saveAnamnesisDraftAction(
  patientId: string | null,
  baseRevision: number,
  payload: unknown,
): Promise<{ ok: true } | { error: string }> {
  try {
    const owner = await draftOwner(patientId);
    if (!owner) return { error: 'Sem acesso a esta ficha.' };
    if (!Number.isInteger(baseRevision) || baseRevision < 0) return { error: 'Rascunho inválido.' };
    const clean = sanitizeDraftPayload(payload);
    if (!clean) return { error: 'Rascunho inválido.' };
    const now = new Date();
    await AnamnesisDraft.updateOne(
      { userId: owner.userId, patientId: owner.patientId },
      {
        $set: {
          baseRevision,
          payload: clean,
          savedAt: now,
          expiresAt: new Date(now.getTime() + DRAFT_TTL_MS),
        },
      },
      { upsert: true },
    );
    // Limpeza dos expirados (coleção pequena: só rascunhos em curso)
    await AnamnesisDraft.deleteMany({ expiresAt: { $lt: now } });
    return { ok: true };
  } catch (e) {
    console.error('[saveAnamnesisDraftAction]', e);
    return { error: 'Não foi possível guardar o rascunho.' };
  }
}

export async function loadAnamnesisDraftAction(
  patientId: string | null,
): Promise<
  | { draft: { savedAt: number; baseRevision: number; payload: DraftPayload } | null }
  | { error: string }
> {
  try {
    const owner = await draftOwner(patientId);
    if (!owner) return { draft: null };
    const doc = await AnamnesisDraft.findOne({
      userId: owner.userId,
      patientId: owner.patientId,
    }).lean();
    if (!doc) return { draft: null };
    if ((doc.expiresAt as Date).getTime() <= Date.now()) {
      await AnamnesisDraft.deleteOne({ _id: doc._id });
      return { draft: null };
    }
    const payload = sanitizeDraftPayload(doc.payload);
    if (!payload) return { draft: null };
    return {
      draft: {
        savedAt: (doc.savedAt as Date).getTime(),
        baseRevision: doc.baseRevision as number,
        payload,
      },
    };
  } catch (e) {
    console.error('[loadAnamnesisDraftAction]', e);
    return { error: 'Não foi possível ler o rascunho.' };
  }
}

export async function deleteAnamnesisDraftAction(
  patientId: string | null,
): Promise<{ ok: true } | { error: string }> {
  try {
    const owner = await draftOwner(patientId);
    if (!owner) return { error: 'Sem acesso a esta ficha.' };
    await AnamnesisDraft.deleteOne({ userId: owner.userId, patientId: owner.patientId });
    return { ok: true };
  } catch (e) {
    console.error('[deleteAnamnesisDraftAction]', e);
    return { error: 'Não foi possível descartar o rascunho.' };
  }
}

/** Depois de a ficha ser gravada, o rascunho desse autor/paciente deixa de servir */
async function dropDraftAfterSave(userId: string, patientId: string) {
  try {
    await AnamnesisDraft.deleteOne({ userId, patientId });
  } catch (e) {
    // a ficha já está gravada; o rascunho expira sozinho em 8 h
    console.error('[anamnese] rascunho não apagado após gravar', e);
  }
}
