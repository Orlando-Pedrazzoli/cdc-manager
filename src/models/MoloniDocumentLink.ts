// 📄 src/models/MoloniDocumentLink.ts
// =============================================================================
// CDC Clínicas — Model: MoloniDocumentLink (10/12/2026, correções adicionais)
// -----------------------------------------------------------------------------
// Registo ÚNICO de cada documento Moloni associado pela RECONCILIAÇÃO a um
// registo interno (recibo → pagamento; nota de crédito → NC interna).
//
// A unicidade vem do próprio `_id` (`<empresa>:<tipo>:<documentId>`), que o
// MongoDB garante sempre — não é preciso criar índice nenhum (regra de
// _sem-indices-automaticos: índices só por script).
//
// O registo e a associação na fatura gravam-se na MESMA transação: ou ficam
// os dois, ou nenhum. Não há reservas temporárias (nem reservas abandonadas).
//
// Associações anteriores a este modelo (e as feitas pela própria emissão,
// com o id devolvido pelo Moloni) vivem só na fatura; a reconciliação
// continua a verificá-las lá. Nada é migrado nem alterado.
// Append-only: a aplicação nunca atualiza nem apaga estes registos.
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

export const MOLONI_LINK_KINDS = ['receipt', 'creditNote'] as const;
export type MoloniLinkKind = (typeof MOLONI_LINK_KINDS)[number];

/** Chave única: empresa Moloni + tipo de documento + id do documento */
export function moloniLinkKey(companyId: number, kind: MoloniLinkKind, documentId: number): string {
  if (!Number.isInteger(companyId) || companyId <= 0) throw new Error('Empresa Moloni inválida.');
  if (!Number.isInteger(documentId) || documentId <= 0) throw new Error('Documento Moloni inválido.');
  return `${companyId}:${kind}:${documentId}`;
}

const MoloniDocumentLinkSchema = new Schema(
  {
    _id: { type: String, required: true },
    companyId: { type: Number, required: true },
    kind: { type: String, enum: MOLONI_LINK_KINDS, required: true },
    documentId: { type: Number, required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
    /** pagamento (recibo) ou entrada de creditNotes (NC) */
    targetId: { type: Schema.Types.ObjectId, required: true },
    linkedAt: { type: Date, required: true },
    linkedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    how: { type: String, trim: true, maxlength: 300, default: null },
  },
  { versionKey: false, collection: 'molonidocumentlinks' },
);

export type MoloniDocumentLinkDoc = InferSchemaType<typeof MoloniDocumentLinkSchema>;

export const MoloniDocumentLink: Model<MoloniDocumentLinkDoc> =
  (mongoose.models.MoloniDocumentLink as Model<MoloniDocumentLinkDoc>) ||
  mongoose.model<MoloniDocumentLinkDoc>('MoloniDocumentLink', MoloniDocumentLinkSchema);
