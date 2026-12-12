// 📄 src/models/ClinicalRecord.ts
// =============================================================================
// CDC Clínicas — Model: ClinicalRecord
// -----------------------------------------------------------------------------
// Ficha CLÍNICA do paciente (1:1 com Patient, criada lazy no primeiro acesso
// clínico). Separada do Patient administrativo por RGPD/minimização: a
// receção vê o Patient; só médicos (e admin) veem o ClinicalRecord.
//
// Duas partes:
//   1. ANAMNESE estruturada — questionário de saúde com alergias e medicação
//      em campos próprios (destaque permanente no topo da ficha do médico)
//   2. NOTAS CLÍNICAS — entradas cronológicas imutáveis (append-only).
//      Nota escrita não se edita nem apaga: emenda-se com nova entrada.
//      É o padrão médico-legal de registos clínicos (e o que protege o
//      médico e a clínica em qualquer disputa).
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

// Entrada de nota clínica (append-only)
const ClinicalNoteSchema = new Schema(
  {
    _id: { type: Schema.Types.ObjectId, auto: true },
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    // Emenda a uma nota anterior (referência à nota corrigida)
    amendsNoteId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    createdAt: { type: Date, default: Date.now },
    // Migração Dentoral (obsger.Aux) — idempotência do import de notas
    legacyId: { type: String, default: null },
  },
  { _id: true },
);

const ClinicalRecordSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: true,
      unique: true, // 1:1 com Patient
    },
    // --- Anamnese ------------------------------------------------------------
    // Alergias e medicação em arrays próprios — SEMPRE visíveis no topo
    allergies: {
      type: [{ type: String, trim: true, maxlength: 120 }],
      default: [],
    },
    currentMedications: {
      type: [{ type: String, trim: true, maxlength: 160 }],
      default: [],
    },
    // Condições sistémicas relevantes (diabetes, hipertensão, coagulação,
    // gravidez, próteses cardíacas...) — checklist + detalhe livre
    systemicConditions: {
      type: [
        new Schema(
          {
            condition: { type: String, required: true, trim: true },
            detail: { type: String, trim: true, maxlength: 300, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    smoker: { type: Boolean, default: null }, // null = não perguntado
    anamnesisNotes: {
      type: String,
      trim: true,
      maxlength: 3000,
      default: null,
    },
    anamnesisUpdatedAt: { type: Date, default: null },
    anamnesisUpdatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      default: null,
    },
    // --- Auditoria técnica 12/12/2026 (P0 · Problemas A e B) ---------------
    // Revisão da anamnese (ficha + alertas): sobe 1 em CADA gravação da ficha
    // ou do resumo clínico. Quem grava envia a revisão que abriu; se outra
    // pessoa gravou entretanto, a gravação é recusada (nunca se sobrescreve
    // em silêncio). Fichas antigas não têm o campo → contam como 0.
    anamnesisRevision: { type: Number, default: 0 },
    // Última DECLARAÇÃO (o que a ficha de anamnese diz) — substituída a cada
    // gravação da ficha. Os alertas ATIVOS são os arrays de cima.
    declaredAlerts: {
      allergies: { type: [String], default: undefined },
      medications: { type: [String], default: undefined },
      conditions: {
        type: [
          new Schema(
            { condition: { type: String }, detail: { type: String, default: null } },
            { _id: false },
          ),
        ],
        default: undefined,
      },
      declaredAt: { type: Date, default: null },
      declaredByRole: { type: String, default: null },
    },
    // Lista que o MÉDICO gravou de forma explícita no resumo clínico
    confirmedAlerts: {
      allergies: { type: [String], default: undefined },
      medications: { type: [String], default: undefined },
      conditions: {
        type: [
          new Schema(
            { condition: { type: String }, detail: { type: String, default: null } },
            { _id: false },
          ),
        ],
        default: undefined,
      },
      confirmedAt: { type: Date, default: null },
      confirmedByDoctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    },
    // --- Notas clínicas (append-only) ---------------------------------------
    notes: {
      type: [ClinicalNoteSchema],
      default: [],
    },
    // -------------------------------------------------------------------------
    // Fase 3B (E19): FICHA DE ANAMNESE COMPLETA da clínica (3 blocos).
    // `data` valida-se pelo schema Zod em lib/anamnesis.ts (fonte única de
    // campos/labels) — Mixed aqui evita duplicar ~80 campos em dois sítios.
    // Obrigatória e com validade de 1 ano (anamnesisStatus).
    // -------------------------------------------------------------------------
    questionnaire: {
      data: { type: Schema.Types.Mixed, default: null },
      version: { type: Number, default: null },
      completedAt: { type: Date, default: null },
      completedByRole: {
        type: String,
        enum: ['patient', 'doctor', 'receptionist', 'admin', null],
        default: null,
      },
      completedByUserId: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        default: null,
      },
      // Quando preenchida pelo paciente (portal), o médico valida
      reviewedAt: { type: Date, default: null },
      reviewedByDoctorId: {
        type: Schema.Types.ObjectId,
        ref: 'Doctor',
        default: null,
      },
      // Assinatura do paciente (Document 'consent') — opcional
      signatureDocumentId: {
        type: Schema.Types.ObjectId,
        ref: 'Document',
        default: null,
      },
    },
    // P12 (Victor): "observações gerais para que apenas os médicos tenham
    // acesso" — nunca sai para admin/receção/portal
    doctorPrivateNotes: {
      type: String,
      trim: true,
      maxlength: 3000,
      default: null,
    },
    // Migração Dentoral — respostas brutas da anamnese (anmtexto) e afins
    legacyData: {
      type: Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

ClinicalRecordSchema.index({ 'notes.legacyId': 1 });

export type ClinicalRecordDoc = InferSchemaType<typeof ClinicalRecordSchema> & {
  _id: mongoose.Types.ObjectId;
};

const ClinicalRecord: Model<ClinicalRecordDoc> =
  (mongoose.models.ClinicalRecord as Model<ClinicalRecordDoc>) ??
  mongoose.model<ClinicalRecordDoc>('ClinicalRecord', ClinicalRecordSchema);

export default ClinicalRecord;
