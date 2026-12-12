// 📄 src/lib/anamnesis-write.ts
// =============================================================================
// CDC Clínicas — Gravação da anamnese com revisão + histórico, numa transação
// (auditoria técnica 12/12/2026, P0 · Problemas A, B e C)
// -----------------------------------------------------------------------------
// Usado pelas duas superfícies que alteram a anamnese:
//   · ficha completa (actions/anamnesis.ts — médico, receção/gestão, portal)
//   · resumo clínico do médico (actions/procedures.ts updateAnamnesisAction)
//
// Numa só transação MongoDB:
//   1. lê a ficha e confirma que a revisão é a que a pessoa abriu;
//   2. calcula a alteração A PARTIR DO QUE ESTÁ NA BASE nesse momento (os
//      alertas fundem-se com os atuais lidos dentro da transação — duas
//      gravações seguidas nunca perdem alertas uma da outra);
//   3. grava com filtro "revisão ainda = X" e sobe a revisão (+1);
//   4. escreve a entrada do histórico (AnamnesisRevision).
// Duas gravações em simultâneo sobre a mesma revisão: o MongoDB deteta o
// conflito de escrita, o withTransaction repete a segunda, que já lê a
// revisão nova e é RECUSADA com AnamnesisConflictError — nunca sobrescreve.
// Se o histórico falhar, nada fica gravado (a transação aborta).
// =============================================================================

import mongoose from 'mongoose';
import ClinicalRecord from '@/models/ClinicalRecord';
import AnamnesisRevision from '@/models/AnamnesisRevision';
import {
  activeAlertsOf,
  anamnesisOrigin,
  currentRevisionOf,
  declaredAlertsOf,
  revisionFilter,
  ANAMNESIS_CONFLICT_MESSAGE,
} from '@/lib/anamnesis-alerts';

export class AnamnesisConflictError extends Error {
  constructor() {
    super(ANAMNESIS_CONFLICT_MESSAGE);
    this.name = 'AnamnesisConflictError';
  }
}

export type AnamnesisRole = 'patient' | 'doctor' | 'receptionist' | 'admin';

type RecordLean = Record<string, unknown> & {
  _id: mongoose.Types.ObjectId;
  anamnesisRevision?: number | null;
};

/** Retrato clínico da anamnese guardado no histórico (sem notas privadas). */
export function anamnesisSnapshot(r: RecordLean | null): Record<string, unknown> {
  if (!r) return {};
  const q = (r.questionnaire ?? null) as Record<string, unknown> | null;
  const declared = declaredAlertsOf(r as Parameters<typeof declaredAlertsOf>[0]);
  const confirmed = (r.confirmedAlerts ?? null) as Record<string, unknown> | null;
  return {
    revision: currentRevisionOf(r),
    questionnaire: q
      ? {
          data: q.data ?? null,
          version: q.version ?? null,
          completedAt: q.completedAt ?? null,
          completedByRole: q.completedByRole ?? null,
          completedByUserId: q.completedByUserId ?? null,
          reviewedAt: q.reviewedAt ?? null,
          reviewedByDoctorId: q.reviewedByDoctorId ?? null,
        }
      : null,
    activeAlerts: activeAlertsOf(r as Parameters<typeof activeAlertsOf>[0]),
    declaredAlerts: declared
      ? {
          ...declared,
          declaredAt: (r.declaredAlerts as { declaredAt?: unknown } | undefined)?.declaredAt ?? null,
          declaredByRole:
            (r.declaredAlerts as { declaredByRole?: unknown } | undefined)?.declaredByRole ?? null,
        }
      : null,
    confirmedAlerts: confirmed?.confirmedAt ? confirmed : null,
    smoker: r.smoker ?? null,
    anamnesisNotes: r.anamnesisNotes ?? null,
    anamnesisUpdatedAt: r.anamnesisUpdatedAt ?? null,
    anamnesisUpdatedBy: r.anamnesisUpdatedBy ?? null,
  };
}

/** A ficha antiga tinha alguma coisa de anamnese antes do histórico existir? */
function hasAnamnesisContent(r: RecordLean | null): boolean {
  if (!r) return false;
  const a = activeAlertsOf(r as Parameters<typeof activeAlertsOf>[0]);
  const q = r.questionnaire as { data?: unknown } | null | undefined;
  return (
    a.allergies.length + a.medications.length + a.conditions.length > 0 ||
    q?.data != null ||
    r.smoker != null ||
    r.anamnesisNotes != null
  );
}

export async function writeAnamnesisRevision<T>(params: {
  patientId: string;
  baseRevision: number;
  kind: 'questionnaire' | 'clinical-summary';
  author: { userId: string; role: AnamnesisRole; doctorId: string | null };
  /** Recebe a ficha ATUAL (lida dentro da transação) e devolve o $set + extra */
  build: (current: RecordLean) => { set: Record<string, unknown>; extra: T };
}): Promise<{ revision: number; extra: T }> {
  const patientOid = new mongoose.Types.ObjectId(params.patientId);

  // A ficha clínica nasce "preguiçosamente" (1.ª gravação). Cria-se FORA da
  // transação, de forma idempotente, como nos outros pontos que a criam;
  // dentro da transação passa a ser sempre uma atualização condicional.
  // Só quando ainda não existe: um upsert sobre uma ficha existente mudava o
  // updatedAt (timestamps do Mongoose) mesmo numa gravação depois recusada.
  if (!(await ClinicalRecord.exists({ patientId: patientOid }))) {
    try {
      await ClinicalRecord.updateOne(
        { patientId: patientOid },
        { $setOnInsert: { patientId: patientOid } },
        { upsert: true },
      );
    } catch (err) {
      // outra gravação criou-a ao mesmo tempo (índice único em patientId)
      if ((err as { code?: number })?.code !== 11000) throw err;
    }
  }

  const session = await mongoose.startSession();
  try {
    let out: { revision: number; extra: T } | null = null;
    await session.withTransaction(async () => {
      out = null;
      const current = (await ClinicalRecord.findOne({ patientId: patientOid })
        .session(session)
        .lean()) as RecordLean | null;
      if (!current) throw new Error('Ficha clínica não encontrada.');
      const curRev = currentRevisionOf(current);
      if (curRev !== params.baseRevision) throw new AnamnesisConflictError();

      const { set, extra } = params.build(current);
      const next = params.baseRevision + 1;
      const res = await ClinicalRecord.updateOne(
        { _id: current._id, ...revisionFilter(params.baseRevision) },
        { $set: { ...set, anamnesisRevision: next } },
        { session },
      );
      if (res.matchedCount !== 1) throw new AnamnesisConflictError();

      const after = (await ClinicalRecord.findById(current._id)
        .session(session)
        .lean()) as RecordLean | null;
      const at = new Date();
      await AnamnesisRevision.create(
        [
          {
            patientId: patientOid,
            clinicalRecordId: current._id,
            revision: next,
            previousRevision: params.baseRevision,
            kind: params.kind,
            authorUserId: new mongoose.Types.ObjectId(params.author.userId),
            authorRole: params.author.role,
            authorDoctorId: params.author.doctorId
              ? new mongoose.Types.ObjectId(params.author.doctorId)
              : null,
            origin: anamnesisOrigin(params.author.role),
            at,
            snapshot: anamnesisSnapshot(after),
            // 1.ª entrada de uma ficha antiga: guardar também o retrato
            // anterior (as revisões > 0 já têm a sua própria entrada)
            previousSnapshot:
              params.baseRevision === 0 && hasAnamnesisContent(current)
                ? anamnesisSnapshot(current)
                : null,
          },
        ],
        { session },
      );
      out = { revision: next, extra };
    });
    if (!out) throw new Error('A gravação da anamnese não terminou.');
    return out;
  } finally {
    await session.endSession();
  }
}
