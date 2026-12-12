// 📄 src/lib/assign-doctor.ts
// =============================================================================
// CDC Clínicas — Atribuir médico a uma marcação "Sem médico", numa transação
// (auditoria técnica 12/12/2026, P0 · Agendamentos)
// -----------------------------------------------------------------------------
// Antes: verificava a disponibilidade FORA de qualquer transação e só depois
// gravava o doctorId. Duas receções a atribuir o mesmo médico, à mesma hora,
// a duas marcações diferentes "Sem médico" passavam as duas na verificação
// (nenhuma via a da outra) e o médico ficava com duas consultas sobrepostas.
//
// Agora, tudo dentro de UMA transação MongoDB:
//   1. a marcação é relida (estado atual, não o que a receção viu);
//   2. o médico é relido (ativo e com a clínica na ficha);
//   3. o fecho por médico e por clínica já existente (lockBookingResources,
//      via isSlotAvailable) serializa esta atribuição com as marcações,
//      remarcações e outras atribuições do mesmo médico;
//   4. a disponibilidade é verificada (mesma função das outras escritas);
//   5. o doctorId é gravado com filtro "ainda sem médico e no mesmo estado".
// Qualquer recusa lança antes do passo 5 → a transação aborta e nada fica
// gravado. Não há um segundo mecanismo de concorrência: é o mesmo fecho.
//
// Regras que se mantêm (as de antes):
//   · urgência: pode ficar por cima de outras marcações do médico (02/12) —
//     não se verifica a disponibilidade, mas o fecho é tomado na mesma;
//   · marcação já passada, cancelada, falta, concluída: não ocupa horário
//     futuro → atribui-se sem verificar (é só arrumar a coluna "Sem médico");
//   · a capacidade da clínica não muda (a marcação já ocupava um lugar).
// Sem auth nem Next: usado pela action e pelo teste de integração.
// =============================================================================

import mongoose from 'mongoose';
import Appointment, { BLOCKING_STATUS } from '@/models/Appointment';
import Doctor from '@/models/Doctor';
import { isSlotAvailable, lockBookingResources } from '@/lib/availability';

export type AssignDoctorFailure =
  | 'not-found'
  | 'already-assigned'
  | 'doctor-invalid'
  | 'doctor-not-at-clinic'
  | 'doctor-busy'
  | 'changed';

export class AssignDoctorError extends Error {
  constructor(public readonly code: AssignDoctorFailure) {
    super(ASSIGN_DOCTOR_MESSAGES[code]);
    this.name = 'AssignDoctorError';
  }
}

export const ASSIGN_DOCTOR_MESSAGES: Record<AssignDoctorFailure, string> = {
  'not-found': 'Marcação não encontrada.',
  'already-assigned': 'Esta marcação já tem médico (pode ter sido atribuído agora noutro posto). Para mudar, use Remarcar.',
  'doctor-invalid': 'Médico inválido ou inativo.',
  'doctor-not-at-clinic': 'Este médico não trabalha nesta clínica.',
  'doctor-busy':
    'O médico já tem outra marcação a essa hora (pode ter sido marcada ou atribuída agora noutro posto). Use Remarcar para escolher outra hora.',
  changed: 'A marcação foi alterada entretanto — recarregue a agenda.',
};

/** Precisa de verificar a disponibilidade? (pura — testada) */
export function assignmentNeedsSlotCheck(
  appt: { status: string; endAt: Date; isUrgent?: boolean | null },
  nowMs: number,
): { lock: boolean; check: boolean } {
  const blocking = (BLOCKING_STATUS as readonly string[]).includes(appt.status);
  const future = appt.endAt.getTime() > nowMs;
  const lock = blocking && future;
  return { lock, check: lock && !appt.isUrgent };
}

export interface AssignDoctorResult {
  appointmentId: string;
  clinicId: string;
  patientId: string;
  doctorName: string;
  isUrgent: boolean;
  checked: boolean;
}

export async function assignDoctorInTransaction(params: {
  appointmentId: string;
  doctorId: string;
  /** Para testes; por omissão, agora */
  now?: () => number;
}): Promise<AssignDoctorResult> {
  const now = params.now ?? Date.now;
  const session = await mongoose.startSession();
  try {
    let result: AssignDoctorResult | null = null;
    await session.withTransaction(async () => {
      result = null;
      // 1. Estado ATUAL da marcação (dentro da transação)
      const appt = await Appointment.findById(params.appointmentId)
        .select('doctorId clinicId patientId status startAt endAt isUrgent')
        .session(session)
        .lean();
      if (!appt) throw new AssignDoctorError('not-found');
      if (appt.doctorId) throw new AssignDoctorError('already-assigned');

      // 2. Médico ativo e com esta clínica na ficha
      const doctor = await Doctor.findById(params.doctorId)
        .select('name active clinicSchedules')
        .session(session)
        .lean();
      if (!doctor || !doctor.active) throw new AssignDoctorError('doctor-invalid');
      const clinicId = String(appt.clinicId);
      if (!(doctor.clinicSchedules ?? []).some(cs => String(cs.clinicId) === clinicId)) {
        throw new AssignDoctorError('doctor-not-at-clinic');
      }

      // 3 + 4. Fecho existente + disponibilidade (mesma regra das marcações)
      const need = assignmentNeedsSlotCheck(
        { status: appt.status, endAt: appt.endAt as Date, isUrgent: appt.isUrgent },
        now(),
      );
      if (need.check) {
        const free = await isSlotAvailable({
          clinicId,
          doctorId: params.doctorId,
          startAt: appt.startAt as Date,
          endAt: appt.endAt as Date,
          session,
          excludeAppointmentId: params.appointmentId,
          allowDoctorOverlap: false,
        });
        // 'clinic-full' não se aplica: a marcação já ocupava o seu lugar
        if (!free.ok && free.reason === 'doctor-busy') {
          throw new AssignDoctorError('doctor-busy');
        }
      } else if (need.lock) {
        // Urgência: pode sobrepor, mas fica serializada com as outras escritas
        await lockBookingResources({ doctorId: params.doctorId, clinicId, session });
      }

      // 5. Gravar só se ainda estiver como foi lida
      const res = await Appointment.updateOne(
        {
          _id: appt._id,
          doctorId: null,
          status: appt.status,
          startAt: appt.startAt,
          endAt: appt.endAt,
        },
        { $set: { doctorId: new mongoose.Types.ObjectId(params.doctorId) } },
        { session },
      );
      if (res.modifiedCount !== 1) throw new AssignDoctorError('changed');

      result = {
        appointmentId: String(appt._id),
        clinicId,
        patientId: String(appt.patientId),
        doctorName: doctor.name,
        isUrgent: Boolean(appt.isUrgent),
        checked: need.check,
      };
    });
    if (!result) throw new Error('A atribuição não terminou.');
    return result;
  } finally {
    await session.endSession();
  }
}
