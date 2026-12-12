// 📄 src/actions/agenda.ts
// =============================================================================
// CDC Clínicas — Server Actions: apoio à agenda (leitura)
// -----------------------------------------------------------------------------
// getFreeSlotsAction: slots livres de um médico para o modal de nova
// marcação (chamado quando médico+ato+data estão escolhidos). Balcão →
// onlineRules: false (a receção não está sujeita à antecedência mínima).
// =============================================================================

'use server';

import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import mongoose from 'mongoose';
import {
  validBookingDuration,
  rescheduleDurationMin,
} from '@/lib/booking-duration';
import {
  clinicOpenRangesForDate,
  computeFreeSlots,
  lisbonToUtc,
  mergeRanges,
  minToHhmm,
  STAFF_SLOT_GRID_MIN,
  doctorDayLabel,
  utcToLisbonParts,
  workingRangesForDate,
} from '@/lib/availability';
import Appointment, { BLOCKING_STATUS } from '@/models/Appointment';
import TreatmentType from '@/models/TreatmentType';
import Clinic from '@/models/Clinic';
import Doctor from '@/models/Doctor';
import User, { canOperateClinic } from '@/models/User';

/**
 * Victor, 02/12/2026 (primeiro dia, pontos 01 e 05): "não deixar sobrepor —
 * mostrar só os horários realmente livres do médico". A receção continua a
 * escrever a hora (de 5 em 5, pedido das 15:56); o ecrã recebe os inícios
 * livres e os períodos em que o médico já está ocupado (em qualquer
 * clínica), para dizer logo "Livre" ou "Ocupado: 10:00–10:30 · paciente".
 * O servidor recusa na mesma a sobreposição ao gravar (isSlotAvailable).
 * A urgência é a única exceção e não passa por aqui.
 */
export interface DoctorDaySlots {
  /** Inícios livres 'HH:mm' (grelha de 5 min) */
  free: string[];
  /** Marcações do médico nesse dia (todas as clínicas), em minutos */
  busy: { startMin: number; endMin: number; label: string }[];
  /** Duração (min) usada no cálculo — ato + buffer, ou a da marcação */
  durationMin: number;
  /**
   * 11/12/2026: inícios em que o médico está livre mas a clínica já tem
   * todas as consultas em simultâneo ocupadas (capacidade cheia)
   */
  full?: string[];
  /** Horário do médico nesse dia, ex. "09:00–23:00" (para explicar recusas) */
  hours?: string;
}

const EMPTY_DAY: DoctorDaySlots = { free: [], busy: [], durationMin: 0 };

async function staffCanOperate(clinicIds: string[]): Promise<boolean> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.id || (role !== 'admin' && role !== 'receptionist')) {
    return false;
  }
  await dbConnect();
  const user = await User.findById(session.user.id)
    .select('role status clinicIds')
    .lean();
  return (
    !!user &&
    user.status === 'active' &&
    user.role === role &&
    clinicIds.every(id => canOperateClinic(user, id))
  );
}

/** Horário do médico nesse dia nesta clínica ("09:00–23:00"), para as mensagens */
async function doctorHoursLabel(
  clinicId: string,
  doctorId: string,
  date: string,
): Promise<string> {
  const [clinic, doctor] = await Promise.all([
    Clinic.findById(clinicId),
    Doctor.findById(doctorId),
  ]);
  if (!clinic || !doctor) return '';
  return mergeRanges(workingRangesForDate(doctor, clinic, date))
    .map(r => `${minToHhmm(r.start)}–${minToHhmm(r.end)}`)
    .join(' · ');
}

/** Marcações bloqueantes do médico nesse dia de Lisboa, em minutos do dia */
async function doctorBusyForDay(
  doctorId: string,
  date: string,
  excludeAppointmentId?: string,
): Promise<DoctorDaySlots['busy']> {
  const dayStart = lisbonToUtc(date, 0);
  const dayEnd = lisbonToUtc(date, 24 * 60);
  const appts = await Appointment.find({
    doctorId: new mongoose.Types.ObjectId(doctorId),
    status: { $in: BLOCKING_STATUS },
    startAt: { $lt: dayEnd },
    endAt: { $gt: dayStart },
    ...(excludeAppointmentId
      ? { _id: { $ne: new mongoose.Types.ObjectId(excludeAppointmentId) } }
      : {}),
  })
    .select('startAt endAt patientId clinicId')
    .populate<{ patientId: { name?: string } | null }>('patientId', 'name')
    .lean();
  const toMin = (d: Date) => {
    const p = utcToLisbonParts(d);
    if (p.dateStr < date) return 0;
    if (p.dateStr > date) return 24 * 60;
    return p.min;
  };
  return appts
    .map(a => ({
      startMin: toMin(a.startAt),
      endMin: toMin(a.endAt),
      label: a.patientId?.name ?? 'Marcação',
    }))
    .sort((x, y) => x.startMin - y.startMin);
}

export async function getFreeSlotsAction(params: {
  clinicId: string;
  doctorId: string;
  treatmentTypeId: string;
  date: string; // 'YYYY-MM-DD'
  /**
   * Auditoria 3 (03/12/2026, pontos 07 e 09): duração escolhida na própria
   * marcação (arrastada na grelha, vinda da linha do orçamento ou acertada
   * de 5 em 5). Sem ela vale a do catálogo do ato.
   */
  durationMin?: number | null;
}): Promise<DoctorDaySlots> {
  const override = validBookingDuration(params.durationMin);
  const ok =
    /^[0-9a-fA-F]{24}$/.test(params.clinicId) &&
    /^[0-9a-fA-F]{24}$/.test(params.doctorId) &&
    /^[0-9a-fA-F]{24}$/.test(params.treatmentTypeId) &&
    /^\d{4}-\d{2}-\d{2}$/.test(params.date);
  if (!ok) return EMPTY_DAY;
  if (!(await staffCanOperate([params.clinicId]))) return EMPTY_DAY;

  const treatment = await TreatmentType.findById(params.treatmentTypeId)
    .select('durationMin bufferMin')
    .lean();
  const [slots, busy] = await Promise.all([
    computeFreeSlots({
      clinicId: params.clinicId,
      doctorId: params.doctorId,
      treatmentTypeId: params.treatmentTypeId,
      dateFrom: params.date,
      dateTo: params.date,
      onlineRules: false, // balcão
      allowDoctorOverlap: false,
      gridMin: STAFF_SLOT_GRID_MIN,
      includeClinicFull: true,
      ...(override ? { durationMin: override } : {}),
    }),
    doctorBusyForDay(params.doctorId, params.date),
  ]);
  return {
    free: slots.filter(s => !s.clinicFull).map(s => s.start),
    full: slots.filter(s => s.clinicFull).map(s => s.start),
    hours: await doctorHoursLabel(params.clinicId, params.doctorId, params.date),
    busy,
    durationMin:
      override ??
      (treatment ? treatment.durationMin + (treatment.bufferMin ?? 0) : 0),
  };
}

/**
 * 7.ª ronda/A4 e primeiro dia/01 (Victor, 02/12/2026): na remarcação só
 * contam os horários realmente livres do médico, com a duração REAL da
 * marcação (pode ter sido estendida). O horário da própria marcação não
 * conta como ocupado.
 */
export async function getRescheduleSlotsAction(params: {
  appointmentId: string;
  clinicId: string;
  doctorId: string;
  date: string; // 'YYYY-MM-DD'
}): Promise<DoctorDaySlots> {
  const ok =
    /^[0-9a-fA-F]{24}$/.test(params.appointmentId) &&
    /^[0-9a-fA-F]{24}$/.test(params.clinicId) &&
    /^[0-9a-fA-F]{24}$/.test(params.doctorId) &&
    /^\d{4}-\d{2}-\d{2}$/.test(params.date);
  if (!ok) return EMPTY_DAY;
  await dbConnect();
  const appt = await Appointment.findById(params.appointmentId)
    .select('clinicId treatmentTypeId startAt endAt')
    .lean();
  if (!appt) return EMPTY_DAY;
  if (!(await staffCanOperate([params.clinicId, String(appt.clinicId)]))) {
    return EMPTY_DAY;
  }
  // Mesma regra da gravação (lib/booking-duration rescheduleDurationMin)
  const treatmentForDuration = await TreatmentType.findById(appt.treatmentTypeId)
    .select('durationMin bufferMin')
    .lean();
  const durationMin = rescheduleDurationMin(
    appt.startAt,
    appt.endAt,
    treatmentForDuration,
  );
  const [slots, busy] = await Promise.all([
    computeFreeSlots({
      clinicId: params.clinicId,
      doctorId: params.doctorId,
      treatmentTypeId: String(appt.treatmentTypeId),
      dateFrom: params.date,
      dateTo: params.date,
      onlineRules: false,
      excludeAppointmentId: params.appointmentId,
      allowDoctorOverlap: false,
      gridMin: STAFF_SLOT_GRID_MIN,
      includeClinicFull: true,
      durationMin,
    }),
    doctorBusyForDay(params.doctorId, params.date, params.appointmentId),
  ]);
  return {
    free: slots.filter(s => !s.clinicFull).map(s => s.start),
    full: slots.filter(s => s.clinicFull).map(s => s.start),
    hours: await doctorHoursLabel(params.clinicId, params.doctorId, params.date),
    busy,
    durationMin,
  };
}

/**
 * 5.ª ronda/10 (Victor, nov. 2026): "ao escolher 20/11/2026, em Médico
 * aparecem apenas os médicos desse dia com os respetivos horários". O modal
 * de nova marcação pede esta lista sempre que a DATA muda — antes mostrava
 * os médicos do dia que estava aberto na agenda, mesmo com outra data
 * escolhida no modal.
 */
export async function getWorkingDoctorsAction(params: {
  clinicId: string;
  date: string; // 'YYYY-MM-DD'
}): Promise<{ id: string; name: string; hours: string }[]> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.id || (role !== 'admin' && role !== 'receptionist')) {
    return [];
  }
  if (
    !/^[0-9a-fA-F]{24}$/.test(params.clinicId) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(params.date)
  ) {
    return [];
  }

  await dbConnect();
  const user = await User.findById(session.user.id)
    .select('role status clinicIds')
    .lean();
  if (
    !user ||
    user.status !== 'active' ||
    user.role !== role ||
    !canOperateClinic(user, params.clinicId)
  ) {
    return [];
  }

  const [clinic, doctors] = await Promise.all([
    Clinic.findById(params.clinicId),
    Doctor.find({ active: true, 'clinicSchedules.clinicId': params.clinicId }),
  ]);
  if (!clinic || !clinic.isActive) return [];

  // 02/12/2026 (Victor): quem faz os dois turnos aparece como "Dia todo"
  const open = clinicOpenRangesForDate(clinic, params.date);
  return doctors
    .map(d => {
      const ranges = workingRangesForDate(d, clinic, params.date);
      return {
        id: String(d._id),
        name: d.name,
        hours: doctorDayLabel(ranges, open),
      };
    })
    .filter(d => d.hours !== '')
    .sort((a, b) => a.name.localeCompare(b.name, 'pt'));
}
