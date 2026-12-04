// 📄 src/models/CashShiftClose.ts
// =============================================================================
// CDC Clínicas — Fecho do turno da manhã (caixa), por clínica e por dia
// -----------------------------------------------------------------------------
// Victor, 03/12/2026: "o fecho de caixa no Colombo não limita por horário,
// porque às vezes passa — pode deixar para ser feito livremente. Na Buraca é
// um fecho único no dia." No Colombo a receção carrega em "Fechar turno da
// manhã" quando o faz: a manhã vai até esse instante e a noite começa nele.
// Um registo por clínica e por dia (índice único). A gestão pode desfazer.
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

const CashShiftCloseSchema = new Schema(
  {
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true },
    /** Dia civil em Lisboa, 'YYYY-MM-DD' */
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    closedAt: { type: Date, required: true },
    closedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

CashShiftCloseSchema.index({ clinicId: 1, day: 1 }, { unique: true });

export type CashShiftCloseDoc = InferSchemaType<typeof CashShiftCloseSchema> & {
  _id: mongoose.Types.ObjectId;
};

const CashShiftClose: Model<CashShiftCloseDoc> =
  (mongoose.models.CashShiftClose as Model<CashShiftCloseDoc>) ??
  mongoose.model<CashShiftCloseDoc>('CashShiftClose', CashShiftCloseSchema);

export default CashShiftClose;
