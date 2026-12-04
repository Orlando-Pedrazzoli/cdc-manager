// 📄 src/models/Waitlist.ts
// =============================================================================
// CDC Clínicas — Model: Waitlist
// -----------------------------------------------------------------------------
// Lista de espera: pacientes que querem consulta mais cedo. Quando uma
// marcação é cancelada, o sistema procura entradas compatíveis (ato,
// médico opcional, janela de datas/períodos) e oferece o slot por WhatsApp —
// primeiro a confirmar fica com ele.
//
// MULTI-CLÍNICA: clinicId OPCIONAL — null = o paciente aceita vaga em
// QUALQUER das clínicas (caso comum nos referenciados Buraca↔Colombo);
// preenchido = só naquela. O matching de um cancelamento na clínica X
// procura entradas com clinicId ∈ {X, null}.
//
// OFERTA COM RESERVA TEMPORÁRIA: ao oferecer, o slot fica "held" por 30 min
// para o paciente contactado (evita oferecer o mesmo slot a 3 pessoas e
// ter 2 desiludidas). Expirado o hold, passa ao seguinte da fila.
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

export const WAITLIST_STATUS = [
  'active', // à espera
  'offered', // slot oferecido, aguarda resposta (hold ativo)
  'fulfilled', // aceitou; marcação criada
  'expired', // deixou de fazer sentido (data limite passou)
  'cancelled', // paciente/receção removeu
] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUS)[number];

// 8.ª ronda/10 (Victor, 17/11/2026): "Paciente quer outro horário" — o
// pedido nasce numa marcação que já existe: o paciente quer uma vaga mais
// cedo ou mais tarde com aquele médico.
export const WAITLIST_PREFERENCES = ['earlier', 'later', 'any'] as const;
export type WaitlistPreference = (typeof WAITLIST_PREFERENCES)[number];

export const DAY_PERIODS = ['morning', 'afternoon', 'any'] as const;
export type DayPeriod = (typeof DAY_PERIODS)[number];

const WaitlistSchema = new Schema(
  {
    // null = qualquer clínica serve; preenchido = só esta
    clinicId: {
      type: Schema.Types.ObjectId,
      ref: 'Clinic',
      default: null,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: true,
      index: true,
    },
    // 9.ª ronda/17: num pedido "médico X no dia X" ainda não há ato
    treatmentTypeId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentType',
      default: null,
    },
    // null = qualquer médico da especialidade
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      default: null,
    },
    // Janela de interesse
    // 8.ª ronda/10: marcação de origem e o que o paciente quer
    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
      index: true,
    },
    preference: {
      type: String,
      enum: WAITLIST_PREFERENCES,
      default: 'any',
    },
    closedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    closedAt: { type: Date, default: null },
    fromDate: { type: Date, required: true },
    untilDate: { type: Date, required: true },
    period: { type: String, enum: DAY_PERIODS, default: 'any' },
    status: {
      type: String,
      enum: WAITLIST_STATUS,
      default: 'active',
      index: true,
    },
    // Oferta em curso (inclui a clínica do slot oferecido — pode ser
    // diferente da preferida se clinicId era null)
    offeredAppointmentSlot: {
      startAt: { type: Date, default: null },
      doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
      clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', default: null },
    },
    offeredAt: { type: Date, default: null },
    holdExpiresAt: { type: Date, default: null }, // fim da reserva de 30 min
    fulfilledAppointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
    },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null, // null = pedido do próprio paciente (portal/WhatsApp)
    },
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true },
);

// Matching de cancelamentos: ativos compatíveis por ato/janela.
// A query filtra clinicId: { $in: [clinicX, null] } — o índice serve as duas
WaitlistSchema.index({
  status: 1,
  treatmentTypeId: 1,
  clinicId: 1,
  fromDate: 1,
});

export type WaitlistDoc = InferSchemaType<typeof WaitlistSchema> & {
  _id: mongoose.Types.ObjectId;
};

const Waitlist: Model<WaitlistDoc> =
  (mongoose.models.Waitlist as Model<WaitlistDoc>) ??
  mongoose.model<WaitlistDoc>('Waitlist', WaitlistSchema);

export default Waitlist;
