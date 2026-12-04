// 📄 src/models/Procedure.ts
// =============================================================================
// CDC Clínicas — Model: Procedure
// -----------------------------------------------------------------------------
// Um ato clínico EXECUTADO num paciente. É a unidade que liga os quatro
// circuitos do sistema:
//
//   CONSULTA  → o médico regista os atos durante/ao fechar a consulta
//   COBRANÇA  → atos 'completed' não faturados = fila de cobrança da receção
//   COMISSÕES → cada ato guarda o snapshot da comissão do médico
//   STOCK     → ao fechar, a BOM do ato gera os StockMovement de saída
//
// PRINCÍPIO CENTRAL — SNAPSHOT, NÃO REFERÊNCIA VIVA:
//   Preço e comissão são COPIADOS para o documento no momento da execução.
//   Se a clínica aumentar a tabela de preços amanhã, os atos de ontem não
//   mudam; o relatório de comissões de março é idêntico em março e em julho.
//   Sistemas que calculam retroativamente a partir da tabela atual produzem
//   relatórios que "mudam sozinhos" — erro clássico e inaceitável em billing.
//
// DENTES — notação FDI (a usada em Portugal e no odontograma):
//   Definitivos: 11-18, 21-28, 31-38, 41-48
//   Decíduos:    51-55, 61-65, 71-75, 81-85
//   toothNumbers vazio = ato não associado a dentes (ex.: destartarização)
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

export const PROCEDURE_STATUS = [
  'planned', // faz parte de um plano de tratamento, ainda não executado
  'completed', // executado; entra na fila de cobrança
  'invoiced', // faturado (Invoice emitida via Moloni)
  'void', // anulado (registado por engano; nunca apagamos, anulamos)
] as const;
export type ProcedureStatus = (typeof PROCEDURE_STATUS)[number];

// Validação FDI: quadrantes 1-8, posições 1-8 (definitivos) / 1-5 (decíduos)
const FDI_REGEX = /^(1[1-8]|2[1-8]|3[1-8]|4[1-8]|5[1-5]|6[1-5]|7[1-5]|8[1-5])$/;

const ProcedureSchema = new Schema(
  {
    // MULTI-CLÍNICA (Sprint 3): a faturação, o stock e a fila de cobrança são
    // POR CLÍNICA — todo o ato pertence a uma. Atos 'planned' herdam a clínica
    // do plano; na EXECUÇÃO prevalece a clínica da consulta (o médico pode
    // executar um item do plano em qualquer das duas)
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
      index: true,
    },
    treatmentTypeId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentType',
      required: true,
    },
    // Consulta em que foi executado (null para atos 'planned' de um plano)
    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null,
      index: true,
    },
    // Plano de tratamento a que pertence, se aplicável
    treatmentPlanId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentPlan',
      default: null,
    },
    status: {
      type: String,
      enum: PROCEDURE_STATUS,
      default: 'completed',
      index: true,
    },
    // --- SNAPSHOTS (imutáveis após execução) --------------------------------
    // Nome do ato no momento (a clínica pode renomear o catálogo depois)
    nameSnapshot: {
      type: String,
      required: true,
      trim: true,
    },
    // Categoria do ato congelada na execução (E4/E7 — listagens por
    // categoria imunes a reclassificações futuras do catálogo)
    categorySnapshot: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    // -------------------------------------------------------------------------
    // FINANCEIRO DA LINHA (Fase 1) — fórmula em lib/commissions.ts:
    //   listPriceCents       PVP antes do desconto (null em registos anteriores
    //                        à Fase 1 → ler como = priceCents)
    //   discount*            desconto dado pelo médico (% ou €) em cêntimos
    //   priceCents           VALOR COBRADO ao paciente (PVP − desconto).
    //                        Mantém o significado histórico: cobrança, faturas
    //                        e dashboards continuam a somar este campo.
    //   costCents            custo direto do ato (default do catálogo, editável)
    //   commissionBaseCents  max(0, price − cost): base da comissão percentual
    //   commission*          regra resolvida e congelada (modo, taxa/fixo,
    //                        origem na cadeia) + valor materializado
    // -------------------------------------------------------------------------
    listPriceCents: { type: Number, min: 0, default: null },
    discountMode: {
      type: String,
      enum: ['percent', 'amount', null],
      default: null,
    },
    discountPct: { type: Number, min: 0, max: 100, default: null },
    discountCents: { type: Number, min: 0, default: 0 },
    // Respostas de 25/11 (A1): quem deu desconto no momento da faturação
    // (gestão ou receção) e quando. null = sem desconto dado na faturação.
    discountByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    discountAt: { type: Date, default: null },
    priceCents: {
      type: Number,
      required: true,
      min: 0,
    },
    costCents: { type: Number, min: 0, default: 0 },
    commissionBaseCents: { type: Number, min: 0, default: null },
    commissionMode: {
      type: String,
      enum: ['percent', 'fixed'],
      default: 'percent',
    },
    commissionRate: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },
    commissionFixedCents: { type: Number, min: 0, default: null },
    commissionSource: {
      type: String,
      enum: [
        'treatment-override',
        'category-override',
        'doctor-rate',
        'treatment-rate',
        'clinic-default',
        null,
      ],
      default: null,
    },
    // Valor da comissão em cêntimos (banker's rounding), materializado para
    // os relatórios somarem sem recalcular
    commissionCents: {
      type: Number,
      required: true,
      min: 0,
    },
    // --- Detalhe clínico ----------------------------------------------------
    toothNumbers: {
      type: [
        {
          type: String,
          match: [FDI_REGEX, 'Dente inválido (notação FDI)'],
        },
      ],
      default: [],
    },
    // Faces tratadas (restaurações, selantes, facetas) — pintam o odontograma.
    // Vazio = ato sem faces (ou faces não registadas). Legacy Dentoral: as
    // faces vêm no texto das notas ("Faces: O, M") e são lidas daí.
    faces: {
      type: [{ type: String, enum: ['O', 'M', 'D', 'V', 'L'] }],
      default: [],
    },
    // Observações do médico sobre a execução (visíveis à receção na cobrança)
    notes: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },
    // 02/12/2026: as observações podem ser corrigidas no odontograma pelo
    // médico do ato (ou pela gestão) — lib/procedure-note.ts. Cada correção
    // guarda aqui o texto que lá estava; nada se apaga.
    notesHistory: {
      type: [
        {
          _id: false,
          text: { type: String, default: null },
          replacedAt: { type: Date, required: true },
          replacedByUserId: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
          },
        },
      ],
      default: [],
    },
    executedAt: {
      type: Date,
      default: null, // preenchido quando status passa a 'completed'
    },
    // Auditoria 4 (03/12/2026): QUEM registou o ato no sistema (utilizador),
    // separado de `doctorId` (o médico responsável pelo ato). Hoje só o
    // próprio médico lança atos (consulta e aprovação do plano), por isso
    // costuma ser a conta dele — mas são informações diferentes e não se
    // substituem. null nos atos antigos e nos migrados do Dentoral: não se
    // inventa quem os registou.
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // --- Cobrança / stock ---------------------------------------------------
    invoiceId: {
      type: Schema.Types.ObjectId,
      ref: 'Invoice',
      default: null,
    },
    // Baixa de stock já processada? (idempotência: fechar consulta duas
    // vezes por erro de rede nunca abate a BOM em duplicado)
    stockDeductedAt: {
      type: Date,
      default: null,
    },
    // --- Anulação -----------------------------------------------------------
    voidedAt: { type: Date, default: null },
    voidedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    voidReason: {
      type: String,
      trim: true,
      maxlength: 300,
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

// Fila de cobrança da receção: POR CLÍNICA, completed sem fatura, por execução
ProcedureSchema.index({ clinicId: 1, status: 1, invoiceId: 1, executedAt: -1 });
// Relatórios de produção/comissões: por médico e período
ProcedureSchema.index({ doctorId: 1, executedAt: -1 });

export type ProcedureDoc = InferSchemaType<typeof ProcedureSchema> & {
  _id: mongoose.Types.ObjectId;
};

const Procedure: Model<ProcedureDoc> =
  (mongoose.models.Procedure as Model<ProcedureDoc>) ??
  mongoose.model<ProcedureDoc>('Procedure', ProcedureSchema);

export default Procedure;
