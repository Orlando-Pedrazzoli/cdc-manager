// 📄 src/models/Appointment.ts
// =============================================================================
// CDC Clínicas — Model: Appointment
// -----------------------------------------------------------------------------
// A marcação. Cada documento representa um bloco reservado na agenda de UMA
// clínica (Colombo ou Buraca), com o ciclo de vida completo do fluxo.
//
// MULTI-CLÍNICA:
//   - clinicId obrigatório: toda a marcação pertence a uma clínica.
//   - Capacidade (gabinetes) verifica-se POR CLÍNICA: Colombo 5, Buraca 1.
//   - O conflito de MÉDICO verifica-se SEM filtro de clínica: o mesmo médico
//     não pode ter marcações sobrepostas em clínicas diferentes (não está
//     em dois sítios ao mesmo tempo). Por isso o índice do médico não inclui
//     clinicId — de propósito.
//
// MÁQUINA DE ESTADOS (transições válidas impostas em actions/appointments.ts):
//
//   pending ──────► confirmed ──► checked-in ──► in-progress ──► completed
//      │                │              │
//      │                │              └──(paciente não aparece)─► no-show
//      ├─► cancelled ◄──┘
//      └─► (sem médico: doctorId null → fila de atribuição do admin)
//
//   pending     criada (qualquer canal), aguarda confirmação
//   confirmed   confirmada (botão WhatsApp, email, ou pela receção)
//   checked-in  paciente chegou ao balcão
//   in-progress médico iniciou a consulta
//   completed   consulta fechada pelo médico → fila de cobrança
//   cancelled   cancelada (por quem + quando + motivo ficam registados)
//   no-show     falta sem aviso (alimenta métricas e histórico do paciente)
//
// TEMPO — decisão estrutural:
//   startAt/endAt são Date (instantes UTC reais). A conversão da "hora de
//   parede de Lisboa" (regras dos horários dos médicos, em HH:mm) para
//   instantes acontece SÓ em lib/availability.ts — um único sítio para a
//   lógica de timezone/DST. endAt JÁ INCLUI o buffer do ato: a sobreposição
//   de marcações resolve-se com uma única comparação de intervalos, e o
//   buffer nunca é esquecido em nenhuma query.
//
// CONCORRÊNCIA (dupla marcação) — defesa em duas camadas:
//   1. Verificação de disponibilidade antes de criar (lib/availability.ts)
//   2. Re-verificação ATÓMICA no momento da escrita, dentro de uma transação
//      (actions/appointments.ts) — dois cliques simultâneos no mesmo slot:
//      um ganha, o outro recebe "horário já não disponível"
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';
import { FOLLOW_UP_REASONS } from '@/lib/follow-up';

export const APPOINTMENT_STATUS = [
  'pending',
  'confirmed',
  'checked-in',
  'in-progress',
  'completed',
  'cancelled',
  'no-show',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUS)[number];

/** Estados que OCUPAM agenda — a query de disponibilidade filtra por estes */
export const BLOCKING_STATUS: AppointmentStatus[] = [
  'pending',
  'confirmed',
  'checked-in',
  'in-progress',
];

export const APPOINTMENT_CHANNELS = [
  'website',
  'whatsapp',
  'phone', // pedido chegou por telefone (registado pela receção)
  'front-desk',
  'doctor',
  'system', // recalls automáticos, lista de espera
] as const;
export type AppointmentChannel = (typeof APPOINTMENT_CHANNELS)[number];

/**
 * Canais que a RECEÇÃO pode escolher no modal de nova marcação — a origem
 * do PEDIDO (balcão, telefone, WhatsApp). 'website'/'doctor'/'system' são
 * reservados aos fluxos automáticos/próprios. É deste subset que o Zod da
 * action valida o form do balcão.
 */
export const STAFF_BOOKING_CHANNELS = [
  'front-desk',
  'phone',
  'whatsapp',
] as const;
export type StaffBookingChannel = (typeof STAFF_BOOKING_CHANNELS)[number];

export const CANCELLED_BY = ['patient', 'clinic', 'system'] as const;
export type CancelledBy = (typeof CANCELLED_BY)[number];

const AppointmentSchema = new Schema(
  {
    // Clínica onde a consulta acontece — Colombo ou Buraca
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
    // null = paciente não escolheu médico → fila de atribuição do admin
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      default: null,
    },
    treatmentTypeId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentType',
      required: true,
    },
    // Gabinete onde a consulta acontece (Warehouse com kind 'operatory').
    // null = não atribuído (Buraca tem 1, atribui-se automaticamente; no
    // Colombo os 5 são rotativos e a receção atribui na marcação ou no
    // check-in). Alimenta "quem trabalhou em cada gabinete" entre contagens
    // de stock e a variância consumo teórico vs real por gabinete.
    roomId: {
      type: Schema.Types.ObjectId,
      ref: 'Warehouse',
      default: null,
      index: true,
    },
    // Instantes UTC. endAt = startAt + durationMin + bufferMin (ver cabeçalho)
    startAt: {
      type: Date,
      required: true,
    },
    endAt: {
      type: Date,
      required: true,
      validate: {
        validator: function (this: { startAt: Date }, v: Date) {
          return v > this.startAt;
        },
        message: 'endAt deve ser posterior a startAt',
      },
    },
    status: {
      type: String,
      enum: APPOINTMENT_STATUS,
      default: 'pending',
      index: true,
    },
    channel: {
      type: String,
      enum: APPOINTMENT_CHANNELS,
      required: true,
    },
    // Quem criou (User da receção/admin/médico; null em marcações do
    // site/WhatsApp feitas pelo próprio paciente sem sessão)
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Nota operacional visível na agenda (ex.: "paciente pede RX recente")
    note: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    // 5.ª ronda/09: como o paciente conheceu a clínica, registado NESTA
    // marcação (estatística por mês/promoção) — ver Patient.referralSource
    referralSource: { type: String, trim: true, maxlength: 30, default: null },
    referralDetail: { type: String, trim: true, maxlength: 120, default: null },
    // --- Confirmação --------------------------------------------------------
    // Token opaco (base64url) do link "Confirmar presença" enviado por email.
    // Gerado na criação; a página pública /confirmar/[token] resolve-o.
    // Não expira por si (a página valida estado + data da marcação).
    confirmToken: { type: String, default: null },
    confirmedAt: { type: Date, default: null },
    confirmedVia: {
      type: String,
      enum: ['whatsapp', 'sms', 'email', 'front-desk', 'portal', null],
      default: null,
    },
    // Lembretes enviados (idempotência dos crons: nunca enviar duas vezes)
    reminder72hSentAt: { type: Date, default: null },
    reminder24hSentAt: { type: Date, default: null },
    // --- Cancelamento / remarcação ------------------------------------------
    // Fase 2 (P5): urgência — paciente que chegou sem marcação (walk-in).
    // Criada já em 'checked-in' à hora atual, sem validação de slot.
    isUrgent: { type: Boolean, default: false, index: true },
    cancelledAt: { type: Date, default: null },
    cancelledBy: {
      type: String,
      enum: [...CANCELLED_BY, null],
      default: null,
    },
    // Fase 2 (P7): QUEM (utilizador) cancelou/remarcou — o Dentoral mostra
    // "Apagada por (132) CARLA GABRIELA"; cancelledBy só diz clínica/paciente
    cancelledByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    cancelReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    // Cancelamentos na grelha (Victor, áudio de 12/11/2026): a cancelada
    // fica à vista no seu horário, a cor, com o motivo, "e só sai dali
    // quando se vai marcar outra pessoa". Estes campos registam QUEM a
    // retirou e quando — a marcação nunca é apagada, passa para a caixa
    // "Canceladas" por baixo do calendário. Ver lib/attendance.ts.
    removedFromGridAt: { type: Date, default: null },
    removedFromGridByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // 7.ª ronda/A3: "Tudo OK" — a receção fecha o atendimento depois de
    // cobrar e tratar do que ficou pendente. A marcação fica azul na agenda
    // (lib/agenda-colors) e regista quem fechou e quando.
    closedAt: { type: Date, default: null },
    closedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Remarcação = cancelar + criar nova; os elos preservam o rasto completo.
    // A nova marcação pode ser NOUTRA clínica (remarcar do Colombo para a
    // Buraca é um caso real de referência entre médicos)
    rescheduledToId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
    },
    rescheduledFromId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
    },
    // --- Fecho / transição de estados (auditoria operacional) ---------------
    checkedInAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    // Ponto 35 (Giulia, 27/11/2026): "Há próxima consulta?" — resposta do
    // médico ao concluir. null = não respondido (consultas anteriores).
    // Regras e textos em lib/follow-up.ts.
    followUp: {
      type: new Schema(
        {
          needed: { type: Boolean, required: true },
          reason: { type: String, enum: [...FOLLOW_UP_REASONS, null], default: null },
          minutes: { type: Number, min: 5, max: 480, default: null },
          note: { type: String, trim: true, maxlength: 300, default: null },
          answeredAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    // --- Migração Dentoral ---------------------------------------------------
    // legacyId: chave idempotente do import (scripts/migracao). legacyData:
    // campos originais sem lugar no modelo, guardados para consulta/auditoria.
    legacyId: {
      type: String,
      default: null,
      index: true,
    },
    legacyData: {
      type: Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// -----------------------------------------------------------------------------
// ÍNDICES — desenhados para as queries quentes do sistema:
// -----------------------------------------------------------------------------
// 1. Conflito de MÉDICO — SEM clinicId de propósito: o mesmo médico não pode
//    estar sobreposto em clínica nenhuma (uma pessoa, uma agenda corporal)
AppointmentSchema.index({ doctorId: 1, startAt: 1, status: 1 });
// 2. Capacidade POR CLÍNICA (Colombo 5 / Buraca 1) + vista da agenda diária
AppointmentSchema.index({ clinicId: 1, startAt: 1, endAt: 1, status: 1 });
// 3. Histórico e próximas consultas do paciente (portal + ficha — global,
//    o paciente vê as consultas das duas clínicas juntas)
AppointmentSchema.index({ patientId: 1, startAt: -1 });
// Histórico de canceladas/remarcadas por clínica e data (P7)
AppointmentSchema.index({ clinicId: 1, status: 1, cancelledAt: -1 });
// 4. Crons de lembretes: intervalo temporal + estado + flag de envio
AppointmentSchema.index({ status: 1, startAt: 1, reminder24hSentAt: 1 });
// 5. Lookup do link público de confirmação — índice PARCIAL: só documentos
//    cujo confirmToken é string. Um índice `sparse` NÃO chega: o schema grava
//    `confirmToken: null` explicitamente e o sparse inclui docs com null,
//    pelo que a 2.ª marcação sem token (urgência/walk-in, seed) rebentava com
//    E11000 dup key { confirmToken: null }. Mesmo padrão do Invoice
//    (moloniDocumentId). Migração da base: scripts/fix-confirm-token-index.ts
AppointmentSchema.index(
  { confirmToken: 1 },
  {
    unique: true,
    partialFilterExpression: { confirmToken: { $type: 'string' } },
  },
);

export type AppointmentDoc = InferSchemaType<typeof AppointmentSchema> & {
  _id: mongoose.Types.ObjectId;
};

const Appointment: Model<AppointmentDoc> =
  (mongoose.models.Appointment as Model<AppointmentDoc>) ??
  mongoose.model<AppointmentDoc>('Appointment', AppointmentSchema);

export default Appointment;
