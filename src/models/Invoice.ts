// 📄 src/models/Invoice.ts
// =============================================================================
// CDC Clínicas — Model: Invoice
// -----------------------------------------------------------------------------
// Espelho local do documento de faturação emitido via Moloni (software
// certificado AT). O CDC Clínicas NÃO é o emissor fiscal — o Moloni é.
// Este model guarda a referência ao documento certificado + o estado
// operacional do checkout no balcão.
//
// MULTI-CLÍNICA: as duas clínicas pertencem à MESMA sociedade
// (D. Amaral — Assistência Prev. Dentária, Lda) → UMA conta Moloni.
// clinicId obrigatório para relatórios de faturação por casa; no Sprint 4
// a integração usa (idealmente) uma série de documentos por clínica
// (ex. FR COL/…, FR BUR/…) — a confirmar com o contabilista. O campo
// moloniDocumentSetId guarda a série usada em cada emissão.
//
// FLUXO (Sprint 4):
//   1. Receção abre o checkout com os Procedures 'completed' do paciente
//   2. Confirma valores/meio de pagamento → action chama a API Moloni
//   3. Moloni emite a FATURA certificada (numeração DELE) e um RECIBO por
//      pagamento (25/11, Victor: nunca fatura-recibo)
//   4. Gravamos aqui o espelho: ids Moloni, totais, meio de pagamento
//   5. Procedures ligados passam a status 'invoiced'
//   6. PDF fica disponível no portal do paciente (via link/download Moloni)
//
// ANULAÇÃO: fatura certificada nunca se apaga — anula-se no Moloni (nota de
// crédito) e refletimos aqui com status 'voided' + referência à NC.
//
// Clínica 100% particular: sem split de entidades, um pagador (o paciente).
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

export const INVOICE_STATUS = [
  // Cobrança registada no balcão, documento fiscal POR EMITIR — o estado
  // de operação enquanto a conta Moloni não está ativa (pré-aprovação).
  // Quando o Moloni ligar (Sprint 4), a emissão preenche os campos moloni*
  // e transita para 'issued'.
  'awaiting-emission',
  'issued', // emitida no Moloni (fatura; os pagamentos têm recibo à parte)
  'pending', // pagamento por regularizar: parcial (Fase 5C) ou transferência a confirmar
  'voided', // anulada via nota de crédito no Moloni
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUS)[number];

/** Auditoria de 10/12/2026 (P0): estados da emissão de um documento Moloni.
 *  Sem estado (null/ausente) = por emitir ou já emitido (vê-se pelo id). */
export const MOLONI_EMISSION_STATES = ['processing', 'failed', 'reconciliation_required'] as const;
export type MoloniEmissionState = (typeof MOLONI_EMISSION_STATES)[number];

// Meios de pagamento canónicos em lib/domain.ts (o CheckoutModal é client);
// re-exportados aqui para o código server
import { PAYMENT_METHODS, type PaymentMethod } from '@/lib/domain';
export { PAYMENT_METHODS };
export type { PaymentMethod };

// Linha da fatura — snapshot no momento da emissão (imutável)
const InvoiceLineSchema = new Schema(
  {
    procedureId: {
      type: Schema.Types.ObjectId,
      ref: 'Procedure',
      required: true,
    },
    description: { type: String, required: true, trim: true },
    priceCents: { type: Number, required: true, min: 0 },
    // Respostas de 25/11 (A1): desconto dado a esta linha na faturação
    // (0 em documentos anteriores). priceCents já é o valor com desconto.
    discountCents: { type: Number, min: 0, default: 0 },
  },
  { _id: false },
);

const InvoiceSchema = new Schema(
  {
    // Clínica onde o checkout aconteceu (relatórios por casa)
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
    status: {
      type: String,
      enum: INVOICE_STATUS,
      required: true,
      index: true,
    },
    lines: {
      type: [InvoiceLineSchema],
      required: true,
      validate: {
        validator: (v: unknown[]) => v.length > 0,
        message: 'Fatura sem linhas',
      },
    },
    // Total em cêntimos. Serviços de saúde: isentos de IVA (art. 9.º CIVA),
    // portanto total = soma das linhas; o motivo de isenção é tratado no
    // Moloni na configuração dos artigos
    totalCents: {
      type: Number,
      required: true,
      min: 0,
    },
    // Respostas de 25/11 (A1): desconto dado na faturação (soma das linhas);
    // totalCents já é o valor com desconto. `discountPct` só quando foi em %.
    discountCents: { type: Number, min: 0, default: 0 },
    discountPct: { type: Number, min: 0, max: 100, default: null },
    paymentMethod: {
      type: String,
      enum: PAYMENT_METHODS,
      required: true, // meio do 1.º pagamento (compatibilidade)
    },
    paidAt: {
      type: Date,
      default: null, // data do 1.º pagamento (null se ainda nada pago)
    },
    // -------------------------------------------------------------------------
    // Fase 5C (P16 — "pagamentos em 2x, o que não foi pago, recibos"):
    // cada pagamento é um RECIBO. `paidCents` materializado = soma.
    // Documentos anteriores à Fase 5C não têm `payments` → lêem-se como
    // totalmente pagos (paidCents null ⇒ = totalCents).
    // -------------------------------------------------------------------------
    payments: {
      type: [
        new Schema(
          {
            amountCents: { type: Number, required: true, min: 1 },
            method: { type: String, enum: PAYMENT_METHODS, required: true },
            paidAt: { type: Date, required: true },
            receivedByUserId: {
              type: Schema.Types.ObjectId,
              ref: 'User',
              required: true,
            },
            note: { type: String, trim: true, maxlength: 200, default: null },
            // Auditoria de 10/12/2026 (P0): estado do RECIBO Moloni deste
            // pagamento. Ausente/null = por emitir (ou já emitido, ver
            // moloniReceipts). 'processing' = um posto tem o direito de emitir
            // (opId); 'reconciliation_required' = resultado incerto — não se
            // repete sem a administração verificar no Moloni.
            moloniReceiptState: {
              type: String,
              enum: [...MOLONI_EMISSION_STATES, null],
              default: undefined,
            },
            moloniReceiptOpId: { type: String, default: undefined },
            moloniReceiptStartedAt: { type: Date, default: undefined },
            moloniReceiptError: { type: String, trim: true, maxlength: 300, default: undefined },
            // 10/12/2026 (riscos residuais): null explícito = o pedido de
            // criação ainda não saiu; data = saiu (fencing). Ausente = registo
            // anterior a esta versão (tratado como "pode ter saído").
            moloniReceiptSentAt: { type: Date, default: undefined },
            // id que o Moloni devolveu mas que não ficou gravado (o documento
            // EXISTE) — a reconciliação associa-o sem procurar
            moloniReceiptCreatedDocumentId: { type: Number, default: undefined },
          },
          { _id: true },
        ),
      ],
      default: undefined,
    },
    paidCents: { type: Number, min: 0, default: null },
    // NIF no documento (para dedução IRS; null = consumidor final)
    nifSnapshot: {
      type: String,
      match: [/^\d{9}$/, 'NIF inválido'],
      default: null,
    },
    // E12 (Isabel): seguradora + nº de cartão no CABEÇALHO da fatura — para
    // o paciente pedir reembolso. Snapshot da ficha no momento da cobrança.
    insuranceSnapshot: {
      company: { type: String, trim: true, default: null },
      cardNumber: { type: String, trim: true, default: null },
    },
    // --- Referências Moloni (o documento certificado real) ------------------
    // NULOS enquanto 'awaiting-emission' (pré-ativação Moloni); unique
    // Unicidade garantida por índice PARCIAL (ver abaixo): `sparse` NÃO
    // chega — só ignora documentos sem o campo, e com `default: null` o
    // campo existe, logo a 2.ª fatura sem Moloni dava E11000. (Bug apanhado
    // no teste da Fase 1; corrigido com scripts/fix-invoice-index.ts.)
    moloniDocumentId: {
      type: Number, // document_id devolvido pela API Moloni
      default: null,
    },
    // Identificação legível: "FR COL/123" (série + número da AT)
    moloniDocumentNumber: {
      type: String,
      trim: true,
      default: null,
    },
    // Série Moloni usada (document_set_id) — uma por clínica no plano atual
    moloniDocumentSetId: {
      type: Number,
      default: null,
    },
    // ATCUD do documento (obrigatório nos documentos desde 2023)
    atcud: {
      type: String,
      trim: true,
      default: null,
    },
    // --- Recibos Moloni (25/11, Victor: "sempre fatura, com recibo em
    // separado") — um recibo por pagamento registado (payments[]._id)
    moloniReceipts: {
      type: [
        new Schema(
          {
            paymentId: { type: Schema.Types.ObjectId, required: true },
            documentId: { type: Number, required: true },
            number: { type: String, trim: true, default: null },
            createdAt: { type: Date, required: true },
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    // --- Controlo da emissão da FATURA no Moloni (auditoria de 10/12/2026) --
    // O direito de emitir obtém-se por atualização condicional (um só posto
    // ou instância de cada vez); um resultado incerto (timeout, rede, 5xx)
    // fica 'reconciliation_required' e nunca se reemite às cegas.
    // Ausente = nunca tentado (faturas antigas). Regras em lib/moloni-emission.
    moloniEmission: {
      type: new Schema(
        {
          state: { type: String, enum: [...MOLONI_EMISSION_STATES, null], default: null },
          opId: { type: String, default: null },
          startedAt: { type: Date, default: null },
          byUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          attempts: { type: Number, default: 0 },
          lastError: { type: String, trim: true, maxlength: 300, default: null },
          resolvedAt: { type: Date, default: null },
          resolvedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          // 10/12/2026 (riscos residuais) — ver payments.moloniReceiptSentAt
          sentAt: { type: Date, default: undefined },
          createdDocumentId: { type: Number, default: undefined },
        },
        { _id: false },
      ),
      default: undefined,
    },
    // --- Notas de crédito (25/11, regras da Isabel) -------------------------
    // Totais ou parciais (linhas ou só um valor). Ficam aqui e aparecem na
    // ficha do paciente. Regras em lib/credit-notes.ts.
    creditNotes: {
      type: [
        new Schema(
          {
            kind: {
              type: String,
              enum: ['void', 'total', 'lines', 'value'],
              required: true,
            },
            totalCents: { type: Number, required: true, min: 1 },
            reason: { type: String, trim: true, maxlength: 300, required: true },
            // 'lines': índices das linhas da fatura creditadas
            lineIndexes: { type: [Number], default: undefined },
            // 'value': descrição da linha (ex.: "Desconto")
            description: { type: String, trim: true, maxlength: 120, default: null },
            moloniDocumentId: { type: Number, default: null },
            moloniDocumentNumber: { type: String, trim: true, default: null },
            // Erro do Moloni (a NC interna fica registada; emite-se depois)
            moloniError: { type: String, trim: true, maxlength: 300, default: null },
            // 10/12/2026 (P0): mesmo controlo de emissão que a fatura
            moloniState: {
              type: String,
              enum: [...MOLONI_EMISSION_STATES, null],
              default: undefined,
            },
            moloniOpId: { type: String, default: undefined },
            moloniStartedAt: { type: Date, default: undefined },
            // 10/12/2026 (riscos residuais) — ver payments.moloniReceiptSentAt
            moloniSentAt: { type: Date, default: undefined },
            moloniCreatedDocumentId: { type: Number, default: undefined },
            createdAt: { type: Date, required: true },
            createdByUserId: {
              type: Schema.Types.ObjectId,
              ref: 'User',
              required: true,
            },
          },
          { _id: true },
        ),
      ],
      default: undefined,
    },
    // --- Anulação -----------------------------------------------------------
    voidedAt: { type: Date, default: null },
    // 6.ª ronda/11 (Victor, nov. 2026): quem anulou — aparece no documento
    voidedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Nota de crédito Moloni que anulou este documento
    creditNoteMoloniId: { type: Number, default: null },
    voidReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    // Quem fez o checkout (receção/admin)
    issuedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

// Portal do paciente: as minhas faturas (das duas clínicas), recentes primeiro
// Único apenas quando há documento Moloni (número); nulls ficam de fora
InvoiceSchema.index(
  { moloniDocumentId: 1 },
  {
    unique: true,
    partialFilterExpression: { moloniDocumentId: { $type: 'number' } },
  },
);
InvoiceSchema.index({ patientId: 1, createdAt: -1 });
// Relatórios de faturação por período — globais e por clínica
InvoiceSchema.index({ status: 1, paidAt: -1 });
InvoiceSchema.index({ clinicId: 1, status: 1, paidAt: -1 });

// Desempenho 4 (04/12/2026) — preventivos, criados com a coleção ainda
// pequena (116 faturas) por scripts/criar-indices-faturas-cdc.ts (sem
// autoIndex). Explain de 04/12: o fecho de caixa lia todas as faturas da
// clínica para devolver as do dia; a comissão (faturas de um ato) e os
// movimentos de comissão faziam COLLSCAN; a faturação do mês filtrava a data
// depois do índice de clínica. Com ~100 faturas/dia, cada uma destas
// consultas leria dezenas de milhares de documentos ao fim de um ano.
// Pagamentos por dia (fecho/diário de caixa, relatórios, movimentos de comissão)
InvoiceSchema.index({ 'payments.paidAt': 1, clinicId: 1 });
// Faturação e documentos emitidos por clínica e período
InvoiceSchema.index({ clinicId: 1, createdAt: -1 });
// Faturas de um ato (comissão ao receber, conta-corrente)
InvoiceSchema.index({ 'lines.procedureId': 1 });
// Movimentos de comissão: notas de crédito e anulações do período
InvoiceSchema.index({ 'creditNotes.createdAt': 1 });
InvoiceSchema.index({ voidedAt: 1 });

export type InvoiceDoc = InferSchemaType<typeof InvoiceSchema> & {
  _id: mongoose.Types.ObjectId;
};

const Invoice: Model<InvoiceDoc> =
  (mongoose.models.Invoice as Model<InvoiceDoc>) ??
  mongoose.model<InvoiceDoc>('Invoice', InvoiceSchema);

export default Invoice;
