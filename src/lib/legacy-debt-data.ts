// 📄 src/lib/legacy-debt-data.ts
// =============================================================================
// CDC Clínicas — Leitura da dívida do Dentoral de um paciente (faturas FT por
// pagar). Regras em `src/lib/legacy-debt.ts`. Só leitura: não grava nada.
// =============================================================================

import { dbConnect } from '@/lib/mongodb';
import LegacyInvoice from '@/models/LegacyInvoice';
import { legacyCdcPaidCents, legacyDentoralDueCents, legacyInvoiceDueCents, legacyOrigin } from '@/lib/legacy-debt';

export type LegacyDebtInvoice = {
  id: string;
  date: Date;
  number: string;
  origin: 'Colombo' | 'Buraca';
  totalCents: number;
  paidCents: number;
  creditedCents: number;
  /** Recebido no CDC depois do arranque */
  cdcPaidCents: number;
  dueCents: number;
  /** Atos da fatura (descrição das linhas), para a receção saber o que foi */
  description: string;
};

export type LegacyDebt = {
  invoices: LegacyDebtInvoice[];
  totalCents: number;
};

/** Só o total (ficha rápida) */
export async function loadLegacyDebtTotal(patientId: string): Promise<number> {
  return (await loadLegacyDebt(patientId)).totalCents;
}

export async function loadLegacyDebt(patientId: string): Promise<LegacyDebt> {
  await dbConnect();
  const docs = await LegacyInvoice.find({ patientId, kind: { $in: ['FT', 'NC'] } })
    .select('legacyId kind docTypeName voided totalCents paidCents relatedLegacyIds issuedAt displayNumber lines.description lines.tooth lines.voided cdcPayments.amountCents cdcResolved')
    .sort({ issuedAt: -1 })
    .lean();

  const creditNotes = docs.filter(d => d.kind === 'NC');
  const invoices: LegacyDebtInvoice[] = [];
  for (const d of docs) {
    if (d.kind !== 'FT') continue;
    const due = legacyInvoiceDueCents(d, creditNotes);
    if (due <= 0) continue;
    const paid = d.paidCents ?? 0;
    const dentoralDue = legacyDentoralDueCents(d, creditNotes);
    const lines = ((d.lines ?? []) as { description: string; tooth?: string | null; voided?: boolean }[])
      .filter(l => !l.voided)
      .map(l => (l.tooth ? `${l.description} (${l.tooth})` : l.description));
    invoices.push({
      id: String(d._id),
      date: d.issuedAt as Date,
      number: d.displayNumber,
      origin: legacyOrigin(d.legacyId),
      totalCents: d.totalCents,
      paidCents: paid,
      creditedCents: Math.max(0, d.totalCents - paid - dentoralDue),
      cdcPaidCents: legacyCdcPaidCents(d),
      dueCents: due,
      description: lines.slice(0, 4).join(' · ') + (lines.length > 4 ? ` · +${lines.length - 4}` : ''),
    });
  }
  return { invoices, totalCents: invoices.reduce((a, x) => a + x.dueCents, 0) };
}
