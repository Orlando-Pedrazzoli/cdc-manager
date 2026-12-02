// 📄 src/lib/legacy-debt-data.ts
// =============================================================================
// CDC Clínicas — Leitura do histórico de dívida do Dentoral de um paciente.
// Regras em `src/lib/legacy-debt.ts`. Só leitura: não grava nada.
// =============================================================================

import { dbConnect } from '@/lib/mongodb';
import Procedure from '@/models/Procedure';
import LegacyInvoice from '@/models/LegacyInvoice';
import Doctor from '@/models/Doctor';
import {
  isLegacyDebtAct,
  legacyActDebtCents,
  legacyDebtActsQuery,
  legacyInvoiceDueCents,
  legacyOrigin,
} from '@/lib/legacy-debt';

export type LegacyDebtAct = {
  id: string;
  date: Date;
  name: string;
  teeth: string[];
  doctorName: string;
  origin: 'Colombo' | 'Buraca';
  partial: boolean;
  cents: number;
};

export type LegacyDebtInvoice = {
  id: string;
  date: Date;
  number: string;
  origin: 'Colombo' | 'Buraca';
  totalCents: number;
  paidCents: number;
  dueCents: number;
};

export type LegacyDebt = {
  acts: LegacyDebtAct[];
  invoices: LegacyDebtInvoice[];
  actsCents: number;
  invoicesCents: number;
  totalCents: number;
};

/** Só o total (ficha rápida, avisos) */
export async function loadLegacyDebtTotal(patientId: string): Promise<number> {
  const d = await loadLegacyDebt(patientId, { withNames: false });
  return d.totalCents;
}

export async function loadLegacyDebt(
  patientId: string,
  opts: { withNames?: boolean } = {},
): Promise<LegacyDebt> {
  await dbConnect();
  const [rawActs, docs] = await Promise.all([
    Procedure.find(legacyDebtActsQuery(patientId))
      .select('status invoiceId legacyId executedAt priceCents legacyData.sitFac legacyData.valuePac nameSnapshot toothNumbers doctorId')
      .sort({ executedAt: -1 })
      .lean(),
    LegacyInvoice.find({ patientId, kind: { $in: ['FT', 'NC'] } })
      .select('legacyId kind docTypeName voided totalCents paidCents relatedLegacyIds issuedAt displayNumber')
      .sort({ issuedAt: -1 })
      .lean(),
  ]);

  const acts = rawActs.filter(p => isLegacyDebtAct(p as Parameters<typeof isLegacyDebtAct>[0]));
  let doctorName = new Map<string, string>();
  if (opts.withNames !== false && acts.length > 0) {
    const ids = [...new Set(acts.map(a => String(a.doctorId)).filter(Boolean))];
    const doctors = await Doctor.find({ _id: { $in: ids } }).select('name').lean();
    doctorName = new Map(doctors.map(d => [String(d._id), d.name]));
  }

  const creditNotes = docs.filter(d => d.kind === 'NC');
  const invoices: LegacyDebtInvoice[] = docs
    .filter(d => d.kind === 'FT')
    .map(d => ({
      id: String(d._id),
      date: d.issuedAt as Date,
      number: d.displayNumber,
      origin: legacyOrigin(d.legacyId),
      totalCents: d.totalCents,
      paidCents: d.paidCents ?? 0,
      dueCents: legacyInvoiceDueCents(d, creditNotes),
    }))
    .filter(i => i.dueCents > 0);

  const debtActs: LegacyDebtAct[] = acts.map(p => {
    const lp = p as Parameters<typeof legacyActDebtCents>[0];
    return {
      id: String(p._id),
      date: p.executedAt as Date,
      name: p.nameSnapshot,
      teeth: ((p.toothNumbers as string[] | undefined) ?? []).filter(Boolean),
      doctorName: doctorName.get(String(p.doctorId)) ?? '—',
      origin: legacyOrigin(p.legacyId as string),
      partial: Number((p.legacyData as { sitFac?: unknown } | null)?.sitFac) === 2,
      cents: legacyActDebtCents(lp),
    };
  });

  const actsCents = debtActs.reduce((a, x) => a + x.cents, 0);
  const invoicesCents = invoices.reduce((a, x) => a + x.dueCents, 0);
  return { acts: debtActs, invoices, actsCents, invoicesCents, totalCents: actsCents + invoicesCents };
}
