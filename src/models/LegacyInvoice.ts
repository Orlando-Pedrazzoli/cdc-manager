// 📄 src/models/LegacyInvoice.ts
// =============================================================================
// CDC Clínicas — Model: LegacyInvoice (arquivo de faturação do Dentoral)
// -----------------------------------------------------------------------------
// Documentos de faturação emitidos pelo Dentoral (2010 → migração), guardados
// como ARQUIVO READ-ONLY: a clínica tem obrigação legal de os conservar (CIVA /
// CIRC, 10 anos) e de os poder consultar por paciente, mas nenhum destes
// documentos volta a ser emitido, alterado ou anulado aqui — qualquer
// documento novo é emitido pelo Moloni através do model Invoice.
//
// Porque não reutilizar Invoice: as linhas do Invoice exigem procedureId,
// issuedByUserId e o ciclo de vida Moloni (moloniDocumentId, atcud, nota de
// crédito). Forçar 329 k documentos antigos nesse modelo obrigaria a dados
// fictícios. Aqui o modelo é o espelho fiel das tabelas ccorrentes + doclin
// + ccconcilia, com os campos de integridade da AT (HashKey) preservados.
//
// Origem (drdata): ccorrentes (cabeçalho), doclin (linhas), ccconcilia
// (recibo ↔ fatura), defdocs (tipos de documento / séries).
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';
import { PAYMENT_METHODS } from '@/lib/domain';

/** Tipos SAF-T que o Dentoral usava (defdocs.TipoDocSAFT) */
export const LEGACY_DOC_KINDS = [
  'FR', // fatura-recibo
  'FT', // fatura
  'NC', // nota de crédito / recibo (o Dentoral marcava recibos como NC)
  'TV', // nota de liquidação (valor zero)
  'VD', // venda a dinheiro (séries antigas)
  'OTHER',
] as const;
export type LegacyDocKind = (typeof LEGACY_DOC_KINDS)[number];

/** Direção de caixa no Dentoral (ccorrentes.DCCaixa) */
export const LEGACY_CASH_DIRECTIONS = ['RecTrat', 'Debito', 'Credito'] as const;

/** Meios de pagamento do Dentoral (tabpag) */
export const LEGACY_PAYMENT_METHODS = [
  'cash', // 1 DINHEIRO
  'cheque', // 2 CHEQUE
  'card', // 3 MULTIBANCO
  'unknown', // 0 / não registado
] as const;

const LegacyInvoiceLineSchema = new Schema(
  {
    legacyLineId: { type: String, required: true }, // doclin.AuxAutoInc
    dentoralCode: { type: String, default: null }, // doclin.CodTT
    treatmentTypeId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentType',
      default: null, // resolvido por dentoralCode quando existe
    },
    description: { type: String, required: true, trim: true },
    tooth: { type: String, default: null }, // FDI ou null ('00' no Dentoral)
    faces: { type: String, default: null }, // ex.: 'O, M, D' (bitmask Dentoral)
    quantity: { type: Number, default: 1 },
    patientCents: { type: Number, required: true }, // ValPac
    entityCents: { type: Number, default: 0 }, // ValEnt
    discountCents: { type: Number, default: 0 },
    vatPct: { type: Number, default: 0 },
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      default: null,
    },
    treatmentDate: { type: Date, default: null }, // DiaTrt
    voided: { type: Boolean, default: false }, // Anul
  },
  { _id: false },
);

const LegacyInvoiceSchema = new Schema(
  {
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
    // Chave idempotente: `${TipDoc}-${Terc}-${DocPri}`
    legacyId: {
      type: String,
      required: true,
      unique: true,
    },
    // Identificação do documento tal como o Dentoral o numerava
    docTypeCode: { type: Number, required: true }, // ccorrentes.TipDoc
    docTypeName: { type: String, required: true }, // defdocs.Nome
    series: { type: String, default: null }, // defdocs.Serie (ex.: 'CL')
    kind: { type: String, enum: LEGACY_DOC_KINDS, required: true },
    number: { type: Number, required: true }, // ccorrentes.DocPri
    /** Apresentação: "FR CL/120-45678" */
    displayNumber: { type: String, required: true },
    issuedAt: { type: Date, required: true, index: true },
    cashDirection: {
      type: String,
      enum: LEGACY_CASH_DIRECTIONS,
      required: true,
    },
    totalCents: { type: Number, required: true },
    paidCents: { type: Number, default: 0 },
    discountCents: { type: Number, default: 0 },
    paymentMethod: {
      type: String,
      enum: LEGACY_PAYMENT_METHODS,
      default: 'unknown',
    },
    vatExempt: { type: Boolean, default: true }, // séries 126–129 têm IVA 6 %
    // Snapshot do cliente tal como impresso no documento
    customerSnapshot: {
      name: { type: String, default: null },
      nif: { type: String, default: null },
      address: { type: String, default: null },
      postalCode: { type: String, default: null },
      city: { type: String, default: null },
    },
    lines: { type: [LegacyInvoiceLineSchema], default: [] },
    // Relações entre documentos (ccconcilia / RelacionaTipo+RelacionaDoc):
    // recibo → fatura(s) que liquida; nota de crédito → fatura anulada
    relatedLegacyIds: { type: [String], default: [] },
    voided: { type: Boolean, default: false, index: true },
    voidedAt: { type: Date, default: null },
    voidReason: { type: String, default: null },
    // Integridade AT (Dentoral): hash + ATCUD quando existia
    atHash: { type: String, default: null },
    atcud: { type: String, default: null },
    issuedByLegacyOperator: { type: String, default: null }, // medicos.Codigo
    notes: { type: String, default: null }, // ObsDoc
    legacyData: { type: Schema.Types.Mixed, default: null },
    // --- Lado do CDC (02/12/2026): cobrança da dívida do Dentoral ---------------
    // O documento do Dentoral não muda. Aqui fica o que a clínica recebeu
    // depois do arranque (sem comissão: o médico já recebeu na altura) ou a
    // decisão da gestão de dar a dívida como resolvida.
    cdcPayments: {
      type: [
        new Schema(
          {
            amountCents: { type: Number, required: true, min: 1 },
            method: { type: String, enum: PAYMENT_METHODS, required: true },
            paidAt: { type: Date, required: true },
            userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
            /** N.º do recibo emitido (Dentoral / Moloni), se houver */
            receiptRef: { type: String, default: null, trim: true, maxlength: 60 },
            note: { type: String, default: null, trim: true, maxlength: 300 },
          },
          { _id: true },
        ),
      ],
      default: [],
    },
    cdcResolved: {
      type: new Schema(
        {
          at: { type: Date, required: true },
          userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          reason: { type: String, required: true, trim: true, maxlength: 300 },
        },
        { _id: false },
      ),
      default: null,
    },
  },
  { timestamps: true },
);

LegacyInvoiceSchema.index({ patientId: 1, issuedAt: -1 });
LegacyInvoiceSchema.index({ clinicId: 1, issuedAt: -1 });
LegacyInvoiceSchema.index({ docTypeCode: 1, number: 1 });
// Auditoria 4 (03/12/2026): pesquisa por número na Faturação ("FT CL/156",
// "156"). A consulta é { clinicId, number } (+ série/tipo para afinar),
// ordenada por issuedAt desc — sem regex em displayNumber. O issuedAt no fim
// dá a ordem já no índice: sem ele, o explain de 03/12 mostrou o planeador a
// preferir { clinicId, issuedAt } e a ler 330 mil documentos para achar 18.
// Criado na base por scripts/criar-indices-03-12.ts (03/12/2026). Num índice
// desta dimensão, a criação automática do Mongoose na Vercel não é fiável.
LegacyInvoiceSchema.index({ clinicId: 1, number: 1, issuedAt: -1 });

// Desempenho 3 (04/12/2026): pagamentos de dívidas do Dentoral recebidos no
// CDC, por dia — fecho de caixa (lib/cash-close-data.ts) e diário de caixa
// (lib/listagens.ts). Sem este índice, cada fecho lia todos os documentos
// Dentoral da clínica para encontrar os poucos com pagamentos (explain de
// 04/12: Colombo 330 784 lidos, 2 s). PARCIAL: só documentos com pagamentos
// (2 em 359 967 a 04/12) — fica minúsculo. As consultas usam
// legacyPaidBetween(), que inclui o $exists que o índice parcial exige.
// Criado por scripts/criar-indices-dentoral-caixa.ts (sem autoIndex).
LegacyInvoiceSchema.index(
  { 'cdcPayments.paidAt': 1, clinicId: 1 },
  {
    name: 'cdcPayments.paidAt_1_clinicId_1_parcial',
    partialFilterExpression: { 'cdcPayments.paidAt': { $exists: true } },
  },
);

/** Documentos Dentoral com um pagamento no CDC no intervalo [from, to) */
export function legacyPaidBetween(from: Date, to: Date): Record<string, unknown> {
  return { 'cdcPayments.paidAt': { $exists: true, $gte: from, $lt: to } };
}

export type LegacyInvoiceDoc = InferSchemaType<typeof LegacyInvoiceSchema> & {
  _id: mongoose.Types.ObjectId;
};

const LegacyInvoice: Model<LegacyInvoiceDoc> =
  (mongoose.models.LegacyInvoice as Model<LegacyInvoiceDoc>) ??
  mongoose.model<LegacyInvoiceDoc>('LegacyInvoice', LegacyInvoiceSchema);

export default LegacyInvoice;
