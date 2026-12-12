// 📄 src/models/AnamnesisRevision.ts
// =============================================================================
// CDC Clínicas — Histórico de versões da anamnese (auditoria 12/12/2026, P0 · C)
// -----------------------------------------------------------------------------
// Uma entrada por gravação da anamnese (ficha completa ou resumo clínico do
// médico), escrita NA MESMA TRANSAÇÃO que a própria gravação: ou ficam as
// duas, ou nenhuma.
//
// Cada entrada guarda a versão NOVA (snapshot). A versão anterior é a entrada
// de `previousRevision` — não se duplica. Exceção: a primeira entrada de uma
// ficha que já existia antes do histórico (fichas antigas / migração) leva
// também `previousSnapshot`, para o retrato anterior não se perder.
//
// Privacidade: dados clínicos. Não há nenhum ecrã nem action que leia esta
// coleção (escrita apenas); quem a vier a mostrar tem de aplicar as mesmas
// regras da ficha clínica (médico com consulta do paciente / gestão).
// Retenção (decisão de 12/12/2026): o histórico faz parte do processo
// clínico e segue o MESMO ciclo de vida do ClinicalRecord — conserva-se
// enquanto o processo existir (a Portaria 99/2024 exige às clínicas
// dentárias um mínimo de 5 anos para os registos clínicos; não há prazo
// máximo único na lei). Não há apagamento automático. Qualquer processo
// futuro que apague ou anonimize a ficha clínica de um paciente (RGPD) TEM
// de apagar também as entradas deste paciente aqui. Crescimento: uma
// entrada tem poucos KB e só nasce quando alguém grava a anamnese
// (renovação anual + correções) — sem crescimento descontrolado.
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

const AnamnesisRevisionSchema = new Schema(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    clinicalRecordId: { type: Schema.Types.ObjectId, ref: 'ClinicalRecord', default: null },
    revision: { type: Number, required: true },
    previousRevision: { type: Number, required: true },
    // O que foi gravado: a ficha completa ou o resumo clínico (alertas)
    kind: { type: String, enum: ['questionnaire', 'clinical-summary'], required: true },
    authorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorRole: {
      type: String,
      enum: ['patient', 'doctor', 'receptionist', 'admin'],
      required: true,
    },
    authorDoctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    origin: { type: String, enum: ['paciente', 'medico', 'rececao', 'gestao'], required: true },
    at: { type: Date, required: true },
    snapshot: { type: Schema.Types.Mixed, required: true },
    previousSnapshot: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: false, minimize: false },
);

// Sem índices automáticos (regra do projeto). Nenhuma leitura da aplicação
// depende desta coleção hoje; um índice { patientId: 1, revision: -1 } só
// faz falta quando houver um ecrã de histórico — cria-se então por script.

export type AnamnesisRevisionDoc = InferSchemaType<typeof AnamnesisRevisionSchema> & {
  _id: mongoose.Types.ObjectId;
};

const AnamnesisRevision: Model<AnamnesisRevisionDoc> =
  (mongoose.models.AnamnesisRevision as Model<AnamnesisRevisionDoc>) ??
  mongoose.model<AnamnesisRevisionDoc>('AnamnesisRevision', AnamnesisRevisionSchema);

export default AnamnesisRevision;
