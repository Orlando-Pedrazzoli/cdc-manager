// 📄 src/lib/legacy-debt-data.ts
// =============================================================================
// CDC Clínicas — Leitura da dívida do Dentoral de um paciente (faturas FT por
// pagar). Regras em `src/lib/legacy-debt.ts`. Só leitura: não grava nada.
// =============================================================================

import { dbConnect } from '@/lib/mongodb';
import LegacyInvoice from '@/models/LegacyInvoice';
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from '@/lib/domain';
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

/** 02/12/2026: o que foi recebido / resolvido no CDC (fica na conta-corrente) */
export type LegacyDebtMovement = {
  invoiceId: string;
  paymentId: string | null; // null = dada como resolvida
  date: Date;
  number: string;
  amountCents: number;
  methodLabel: string | null;
  receiptRef: string | null;
  note: string | null;
};

export type LegacyDebt = {
  invoices: LegacyDebtInvoice[];
  totalCents: number;
  movements: LegacyDebtMovement[];
};

/** Só o total (ficha rápida) */
export async function loadLegacyDebtTotal(patientId: string): Promise<number> {
  return (await loadLegacyDebt(patientId)).totalCents;
}

export async function loadLegacyDebt(patientId: string): Promise<LegacyDebt> {
  await dbConnect();
  const docs = await LegacyInvoice.find({ patientId, kind: { $in: ['FT', 'NC'] } })
    .select('legacyId kind docTypeName voided totalCents paidCents relatedLegacyIds issuedAt displayNumber lines.description lines.tooth lines.voided cdcPayments cdcResolved')
    .sort({ issuedAt: -1 })
    .lean();

  const creditNotes = docs.filter(d => d.kind === 'NC');
  const invoices: LegacyDebtInvoice[] = [];
  const movements: LegacyDebtMovement[] = [];
  for (const d of docs) {
    if (d.kind !== 'FT') continue;
    for (const p of d.cdcPayments ?? []) {
      movements.push({
        invoiceId: String(d._id),
        paymentId: String(p._id),
        date: p.paidAt as Date,
        number: d.displayNumber,
        amountCents: p.amountCents,
        methodLabel: PAYMENT_METHOD_LABEL[p.method as PaymentMethod] ?? p.method,
        receiptRef: p.receiptRef ?? null,
        note: p.note ?? null,
      });
    }
    if (d.cdcResolved) {
      const before = legacyDentoralDueCents(d, creditNotes) - legacyCdcPaidCents(d);
      movements.push({
        invoiceId: String(d._id),
        paymentId: null,
        date: d.cdcResolved.at as Date,
        number: d.displayNumber,
        amountCents: Math.max(0, before),
        methodLabel: null,
        receiptRef: null,
        note: d.cdcResolved.reason ?? null,
      });
    }
  }
  movements.sort((a, b) => b.date.getTime() - a.date.getTime());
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
  return { invoices, totalCents: invoices.reduce((a, x) => a + x.dueCents, 0), movements };
}
