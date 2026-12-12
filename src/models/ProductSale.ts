// 📄 src/models/ProductSale.ts
// =============================================================================
// CDC Clínicas — Model: ProductSale (venda de produtos ao balcão)
// -----------------------------------------------------------------------------
// 7.ª ronda/B2b. Uma venda feita pela receção, SEM médico e FORA das
// comissões e da produção clínica (não é um Procedure). Guarda o que foi
// vendido com nome, preço e IVA congelados no momento, o meio de pagamento,
// quem vendeu e, se for o caso, quem anulou e porquê — nunca se apaga.
//
// `fiscalDocument` regista o n.º da fatura: emitida pelo CDC no Moloni
// (12/12/2026, botão "Emitir fatura" — lib/moloni-product-sale) ou anotado à
// mão quando passada fora do CDC. Até lá a venda aparece como "por faturar".
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';
import { PAYMENT_METHODS } from '@/lib/domain';
import { VAT_RATES } from '@/lib/product-sales';

const ProductSaleLineSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'SaleProduct', required: true },
    name: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1, max: 99 },
    unitPriceCents: { type: Number, required: true, min: 0 }, // com IVA
    vatRate: { type: Number, enum: VAT_RATES, required: true },
    totalCents: { type: Number, required: true, min: 0 },
    vatCents: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

// Um documento Moloni da venda (fatura ou recibo) e o estado da sua emissão
const MoloniSlotSchema = new Schema(
  {
    documentId: { type: Number, default: null },
    number: { type: String, trim: true, default: null },
    atcud: { type: String, trim: true, default: null },
    customerId: { type: Number, default: null },
    state: {
      type: String,
      enum: ['processing', 'failed', 'reconciliation_required', null],
      default: null,
    },
    opId: { type: String, default: null },
    startedAt: { type: Date, default: null },
    // null explícito = o pedido de criação não saiu; data = saiu
    sentAt: { type: Date, default: null },
    // id devolvido pelo Moloni que não ficou gravado (o documento EXISTE)
    createdDocumentId: { type: Number, default: null },
    lastError: { type: String, trim: true, maxlength: 300, default: null },
    byUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    attempts: { type: Number, default: 0 },
  },
  { _id: false },
);

const ProductSaleSchema = new Schema(
  {
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true, index: true },
    // Opcional: pode vender-se a quem não é paciente da clínica
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', default: null, index: true },
    lines: {
      type: [ProductSaleLineSchema],
      required: true,
      validate: {
        validator: (v: unknown[]) => v.length > 0,
        message: 'Venda sem produtos',
      },
    },
    totalCents: { type: Number, required: true, min: 0 },
    vatCents: { type: Number, required: true, min: 0 },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    note: { type: String, trim: true, maxlength: 300, default: null },
    soldAt: { type: Date, required: true, index: true },
    soldByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // N.º do documento fiscal, quando emitido (null = por faturar)
    fiscalDocument: { type: String, trim: true, maxlength: 60, default: null },
    // 12/12/2026: fatura e recibo emitidos no Moloni a partir da venda
    // (lib/moloni-product-sale). `fiscalDocument` fica com o n.º da fatura.
    // Estados como nas faturas dos atos (auditoria de 10/12/2026): direito
    // de emitir por atualização condicional (opId), fencing (sentAt) e
    // 'reconciliation_required' quando o resultado é incerto — nunca se
    // reemite sozinho.
    nifSnapshot: { type: String, match: [/^\d{9}$/, 'NIF inválido'], default: null },
    moloniInvoice: { type: MoloniSlotSchema, default: null },
    moloniReceipt: { type: MoloniSlotSchema, default: null },
    // Anulação (só a gestão) — a venda fica no histórico
    voidedAt: { type: Date, default: null },
    voidedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    voidReason: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true },
);

ProductSaleSchema.index({ clinicId: 1, soldAt: -1 });

export type ProductSaleDoc = InferSchemaType<typeof ProductSaleSchema> & {
  _id: mongoose.Types.ObjectId;
};

const ProductSale: Model<ProductSaleDoc> =
  (mongoose.models.ProductSale as Model<ProductSaleDoc>) ??
  mongoose.model<ProductSaleDoc>('ProductSale', ProductSaleSchema);

export default ProductSale;
