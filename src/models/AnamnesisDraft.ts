// 📄 src/models/AnamnesisDraft.ts
// =============================================================================
// CDC Clínicas — Rascunho da ficha de anamnese, NO SERVIDOR
// (auditoria de 12/12/2026: dados clínicos não ficam no browser)
// -----------------------------------------------------------------------------
// Um documento por (utilizador, paciente). Só o próprio autor o lê ou apaga,
// e só com o mesmo acesso que tem à ficha (actions/anamnesis.ts). Expira 8 h
// depois da última alteração; apaga-se quando a ficha é gravada com sucesso
// ou quando a pessoa o descarta; os expirados são removidos sempre que alguém
// grava um rascunho. Sem índices automáticos (regra do projeto): a coleção
// tem apenas os rascunhos em curso (poucos documentos).
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

const AnamnesisDraftSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    baseRevision: { type: Number, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    savedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false, minimize: false },
);

export type AnamnesisDraftDoc = InferSchemaType<typeof AnamnesisDraftSchema> & {
  _id: mongoose.Types.ObjectId;
};

const AnamnesisDraft: Model<AnamnesisDraftDoc> =
  (mongoose.models.AnamnesisDraft as Model<AnamnesisDraftDoc>) ??
  mongoose.model<AnamnesisDraftDoc>('AnamnesisDraft', AnamnesisDraftSchema);

export default AnamnesisDraft;
