// 📄 src/models/TreatmentPlan.ts
// =============================================================================
// CDC Clínicas — Model: TreatmentPlan
// -----------------------------------------------------------------------------
// Plano de tratamento / orçamento. O médico compõe os atos propostos,
// gera-se o orçamento (PDF), o paciente aprova (presencial ou no portal),
// e a execução vai sendo registada: cada item aprovado gera um Procedure
// 'planned' que transita para 'completed' quando executado.
//
// CICLO: draft → proposed → approved → in-progress → completed
//                    │
//                    └──► declined / expired
//
// Os itens guardam snapshot de preço (o orçamento entregue ao paciente é um
// compromisso — não muda se a tabela mudar). Validade típica: 60 dias.
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

export const PLAN_STATUS = [
  'draft',
  'proposed',
  'approved',
  'in-progress',
  'completed',
  'declined',
  'expired',
] as const;
export type PlanStatus = (typeof PLAN_STATUS)[number];

const FDI_REGEX = /^(1[1-8]|2[1-8]|3[1-8]|4[1-8]|5[1-5]|6[1-5]|7[1-5]|8[1-5])$/;

const PlanItemSchema = new Schema(
  {
    _id: { type: Schema.Types.ObjectId, auto: true },
    treatmentTypeId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentType',
      required: true,
    },
    nameSnapshot: { type: String, required: true, trim: true },
    // Fase 4C (P13 — "orçamento com opção de edição de preço mediante a
    // avaliação do médico"): PVP de tabela no momento, PVP que o médico
    // aplicou (editável), desconto por item (% ou €). `priceCents` continua
    // a ser o VALOR ao paciente (PVP aplicado − desconto), como no Procedure.
    catalogPriceCents: { type: Number, min: 0, default: null }, // tabela
    listPriceCents: { type: Number, min: 0, default: null }, // PVP aplicado
    priceEdited: { type: Boolean, default: false }, // PVP ≠ tabela
    discountMode: {
      type: String,
      enum: ['percent', 'amount', null],
      default: null,
    },
    discountPct: { type: Number, min: 0, max: 100, default: null },
    discountCents: { type: Number, min: 0, default: 0 },
    priceCents: { type: Number, required: true, min: 0 },
    note: { type: String, trim: true, maxlength: 300, default: null },
    toothNumbers: {
      type: [{ type: String, match: [FDI_REGEX, 'Dente inválido (FDI)'] }],
      default: [],
    },
    // Ordem clínica de execução (fase 1, fase 2...)
    phase: { type: Number, min: 1, default: 1 },
    // Auditoria 3 (03/12/2026, primeiro dia/07): "tempo em cada linha do
    // orçamento". Minutos de cadeira desta linha (de 5 em 5); nasce com a
    // duração do catálogo e o médico acerta-a. A nova marcação usa-a no
    // "Marcar este". null = linhas antigas (vale o catálogo).
    durationMin: { type: Number, min: 5, max: 480, default: null },
    // Procedure gerado quando o plano é aprovado (null até lá)
    procedureId: {
      type: Schema.Types.ObjectId,
      ref: 'Procedure',
      default: null,
    },
  },
  { _id: true },
);

const TreatmentPlanSchema = new Schema(
  {
    // MULTI-CLÍNICA (Sprint 3): clínica onde o plano foi criado/proposto —
    // dá contexto aos relatórios ("orçamentos propostos na Buraca") e é a
    // clínica default herdada pelos Procedures 'planned' na aprovação.
    // Na execução de cada item prevalece a clínica da consulta real.
    clinicId: {
      type: Schema.Types.ObjectId,
      ref: 'Clinic',
      required: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: true,
      index: true,
    },
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    // 9.ª ronda/22 (Victor, 17 e 18/11): "os orçamentos devem ser
    // numerados". Sequencial, atribuído quando o plano é apresentado ao
    // paciente (rascunhos não gastam números). null = rascunho, ou plano
    // anterior à numeração (ex.: importado do Dentoral).
    number: { type: Number, min: 1, default: null },
    status: {
      type: String,
      enum: PLAN_STATUS,
      default: 'draft',
      index: true,
    },
    items: {
      type: [PlanItemSchema],
      default: [],
    },
    // Total em cêntimos (soma dos itens; materializado no proposed)
    totalCents: { type: Number, min: 0, default: 0 },
    // Desconto global do plano, se negociado (valor, não percentagem)
    discountCents: { type: Number, min: 0, default: 0 },
    validUntil: { type: Date, default: null },
    proposedAt: { type: Date, default: null },
    // Aprovação: presencial (receção regista) ou portal (paciente clica)
    approvedAt: { type: Date, default: null },
    approvedVia: {
      type: String,
      enum: ['in-person', 'portal', null],
      default: null,
    },
    declinedAt: { type: Date, default: null },
    // Pedido do Victor (30/11/2026): a gestão deixa um orçamento INATIVO
    // ("o paciente optou por outra opção, ou não quer realmente"). O plano
    // passa a 'declined' e estes campos dizem que foi a gestão, quando e
    // porquê — é o que distingue "Inativo" de "Recusado" e permite reativar.
    inactivatedAt: { type: Date, default: null },
    inactivatedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    inactiveReason: { type: String, trim: true, maxlength: 300, default: null },
    completedAt: { type: Date, default: null },
    notes: {
      type: String,
      trim: true,
      maxlength: 2000,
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

// Número do orçamento: único entre os que o têm
TreatmentPlanSchema.index(
  { number: 1 },
  { unique: true, partialFilterExpression: { number: { $type: 'number' } } },
);

TreatmentPlanSchema.index({ patientId: 1, createdAt: -1 });

export type TreatmentPlanDoc = InferSchemaType<typeof TreatmentPlanSchema> & {
  _id: mongoose.Types.ObjectId;
};

const TreatmentPlan: Model<TreatmentPlanDoc> =
  (mongoose.models.TreatmentPlan as Model<TreatmentPlanDoc>) ??
  mongoose.model<TreatmentPlanDoc>('TreatmentPlan', TreatmentPlanSchema);

export default TreatmentPlan;
