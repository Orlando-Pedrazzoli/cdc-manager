// 📄 src/models/Recall.ts
// =============================================================================
// CDC Clínicas — Model: Recall
// -----------------------------------------------------------------------------
// Ciclo de reativação: criado automaticamente quando um Procedure de um ato
// com recallIntervalMonths é executado (ex.: destartarização → recall a
// +6 meses). O cron semanal convida os 'due' por WhatsApp com link de
// marcação; conversão medida por recall (a métrica de ouro do módulo).
//
// MULTI-CLÍNICA: clinicId obrigatório = a clínica do ato ORIGINAL (herdado
// da Appointment do Procedure de origem). O convite sugere o mesmo médico
// na mesma clínica — a experiência de continuidade que o paciente espera.
// Nada impede a receção de o marcar na outra clínica ao converter.
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';
import { RECALL_OUTCOMES, type RecallOutcome } from '@/lib/domain';

export const RECALL_STATUS = [
  'scheduled', // aguarda a data
  'due', // data chegou; na fila de contacto
  'contacted', // convite enviado
  'booked', // converteu: marcação criada
  'dismissed', // paciente recusou / receção descartou
  'unreachable', // tentativas esgotadas sem resposta
] as const;
export type RecallStatus = (typeof RECALL_STATUS)[number];

// 6.ª ronda/09 (Victor, nov. 2026): resultado de CADA contacto. Cada clique
// num destes botões fica registado com o colaborador, o dia e a hora — é o
// que alimenta o registo de produtividade do recall.
// (a lista vive em lib/domain — os botões da fila são componentes de
// cliente e não podem importar este ficheiro, que traz o mongoose)
export { RECALL_OUTCOMES, type RecallOutcome };

const RecallSchema = new Schema(
  {
    // Clínica do ato que originou o ciclo
    clinicId: {
      type: Schema.Types.ObjectId,
      ref: 'Clinic',
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: true,
      index: true,
    },
    treatmentTypeId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentType',
      required: true,
    },
    // Procedure que originou o ciclo
    sourceProcedureId: {
      type: Schema.Types.ObjectId,
      ref: 'Procedure',
      required: true,
    },
    // Médico do ato original (o convite sugere o mesmo médico)
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      default: null,
    },
    dueAt: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: RECALL_STATUS,
      default: 'scheduled',
      index: true,
    },
    contactAttempts: { type: Number, min: 0, default: 0 },
    lastContactedAt: { type: Date, default: null },
    // 6.ª ronda/09: registo de contactos (quem, quando, com que resultado)
    lastOutcome: { type: String, enum: [...RECALL_OUTCOMES, null], default: null },
    contacts: {
      type: [
        new Schema(
          {
            at: { type: Date, required: true },
            userId: {
              type: Schema.Types.ObjectId,
              ref: 'User',
              required: true,
            },
            outcome: { type: String, enum: RECALL_OUTCOMES, required: true },
            note: { type: String, trim: true, maxlength: 200, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    bookedAppointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
    },
  },
  { timestamps: true },
);

// Cron semanal: scheduled cuja data chegou → due; due por contactar.
// O painel /admin/recalls filtra por clínica → índice próprio
RecallSchema.index({ status: 1, dueAt: 1 });
RecallSchema.index({ clinicId: 1, status: 1, dueAt: 1 });
// Registo de produtividade: contactos por período e por colaborador
RecallSchema.index({ clinicId: 1, 'contacts.at': -1 });

export type RecallDoc = InferSchemaType<typeof RecallSchema> & {
  _id: mongoose.Types.ObjectId;
};

const Recall: Model<RecallDoc> =
  (mongoose.models.Recall as Model<RecallDoc>) ??
  mongoose.model<RecallDoc>('Recall', RecallSchema);

export default Recall;
