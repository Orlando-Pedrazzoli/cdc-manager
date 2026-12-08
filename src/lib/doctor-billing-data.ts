// 📄 src/lib/doctor-billing-data.ts
// =============================================================================
// CDC Clínicas — Faturação do médico: tratamentos e documentos (pedidos de
// 04/12: 01, 19b, 19d)
// -----------------------------------------------------------------------------
// Para um médico (e, opcionalmente, uma clínica) num período:
//   · Tratamentos = atos produzidos no período (mesma regra dos Relatórios:
//     lib/commission-accounting.producedProceduresMatch), com a origem
//     ("Dentoral 01/12" para o último dia no Dentoral, "CDC" no resto) e o
//     documento onde foram cobrados.
//   · Documentos = faturas do CDC com linhas desses atos + documentos do
//     Dentoral de 01/12 com linhas do médico (quando o período inclui 01/12).
//     A parte do médico é a soma das SUAS linhas (lib/invoice-doctor).
// Só leitura. Os totais (faturado, recebido, comissão…) vêm de
// lib/doctor-month-totals — o mesmo cálculo dos Relatórios.
// =============================================================================

import mongoose from 'mongoose';
import Procedure from '@/models/Procedure';
import Invoice from '@/models/Invoice';
import Patient from '@/models/Patient';
import LegacyInvoice from '@/models/LegacyInvoice';
import { producedProceduresMatch } from '@/lib/commission-accounting';
import { invoiceDoctorCents, legacyDoctorCents } from '@/lib/invoice-doctor';
import { lisbonToUtc } from '@/lib/availability';
import { LAST_DENTORAL_DAY } from '@/lib/transition-day';

export type BillingOrigin = 'Dentoral 01/12' | 'CDC';

export interface BillingAct {
  id: string;
  executedAt: Date | null;
  clinicId: string;
  patientId: string;
  processNumber: number | null;
  patientName: string;
  name: string;
  teeth: string;
  priceCents: number;
  /** comissão congelada no ato (regra antiga) ou a comissão do ato ao receber */
  commissionCents: number;
  origin: BillingOrigin;
  document: string;
  status: 'cobrado' | 'por cobrar' | 'anulado depois do período';
}

export interface BillingDocument {
  key: string;
  date: Date;
  clinicId: string;
  number: string;
  processNumber: number | null;
  patientName: string;
  origin: BillingOrigin;
  totalCents: number;
  doctorCents: number;
  dueCents: number;
  state: string;
}

export function invoiceNumberLabel(inv: { _id: unknown; moloniDocumentNumber?: string | null }): string {
  return inv.moloniDocumentNumber || `Interno #${String(inv._id).slice(-6).toUpperCase()}`;
}

/** O ato é do último dia no Dentoral (01/12/2026, Lisboa)? */
export function isDentoralDay(d: Date | null | undefined): boolean {
  if (!d) return false;
  return d >= lisbonToUtc(LAST_DENTORAL_DAY, 0) && d < lisbonToUtc(LAST_DENTORAL_DAY, 24 * 60);
}

/** Soma por origem (linhas "01/12 Dentoral" e "CDC" do 19d) */
export function totalsByOrigin(acts: Pick<BillingAct, 'origin' | 'priceCents'>[]): Record<BillingOrigin, { n: number; cents: number }> {
  const out: Record<BillingOrigin, { n: number; cents: number }> = {
    'Dentoral 01/12': { n: 0, cents: 0 },
    CDC: { n: 0, cents: 0 },
  };
  for (const a of acts) {
    out[a.origin].n += 1;
    out[a.origin].cents += a.priceCents;
  }
  return out;
}

export async function loadDoctorBillingDetail(params: {
  start: Date;
  end: Date;
  doctorId: string;
  clinicId?: string | null;
}): Promise<{ acts: BillingAct[]; documents: BillingDocument[] }> {
  const { start, end, doctorId } = params;
  const scope: Record<string, unknown> = { doctorId: new mongoose.Types.ObjectId(doctorId) };
  if (params.clinicId) scope.clinicId = new mongoose.Types.ObjectId(params.clinicId);

  const procs = await Procedure.find(producedProceduresMatch(start, end, scope))
    .select('clinicId patientId nameSnapshot toothNumbers priceCents commissionCents executedAt invoiceId status voidedAt')
    .sort({ executedAt: 1 })
    .lean();

  const invoiceIds = [...new Set(procs.map(p => String(p.invoiceId ?? '')).filter(Boolean))];
  const invoices = invoiceIds.length
    ? await Invoice.find({ _id: { $in: invoiceIds } })
        .select('clinicId patientId status totalCents paidCents payments lines moloniDocumentNumber createdAt')
        .lean()
    : [];
  const invById = new Map(invoices.map(i => [String(i._id), i]));

  // Documentos do Dentoral de 01/12 com linhas deste médico
  const dayStart = lisbonToUtc(LAST_DENTORAL_DAY, 0);
  const includesDay = start <= dayStart && dayStart < end;
  const legacy = includesDay
    ? await LegacyInvoice.find({
        issuedAt: { $gte: dayStart, $lt: lisbonToUtc(LAST_DENTORAL_DAY, 24 * 60) },
        voided: false,
        'lines.doctorId': new mongoose.Types.ObjectId(doctorId),
        kind: { $in: ['FR', 'FT', 'VD', 'TV'] },
        ...(params.clinicId ? { clinicId: new mongoose.Types.ObjectId(params.clinicId) } : {}),
      })
        .select('clinicId patientId displayNumber issuedAt totalCents paidCents cdcPayments cdcResolved lines')
        .sort({ issuedAt: 1 })
        .lean()
    : [];

  const patientIds = [
    ...new Set([
      ...procs.map(p => String(p.patientId)),
      ...invoices.map(i => String(i.patientId)),
      ...legacy.map(l => String(l.patientId ?? '')).filter(Boolean),
    ]),
  ];
  const patients = patientIds.length
    ? await Patient.find({ _id: { $in: patientIds } }).select('name processNumber').lean()
    : [];
  const patientById = new Map(patients.map(p => [String(p._id), p]));

  const acts: BillingAct[] = procs.map(p => {
    const pat = patientById.get(String(p.patientId));
    const inv = p.invoiceId ? invById.get(String(p.invoiceId)) : undefined;
    const origin: BillingOrigin = isDentoralDay(p.executedAt as Date | null) ? 'Dentoral 01/12' : 'CDC';
    return {
      id: String(p._id),
      executedAt: (p.executedAt as Date | null) ?? null,
      clinicId: String(p.clinicId),
      patientId: String(p.patientId),
      processNumber: (pat?.processNumber as number | null | undefined) ?? null,
      patientName: (pat?.name as string | undefined) ?? '',
      name: String(p.nameSnapshot ?? ''),
      teeth: ((p.toothNumbers as unknown as (string | number)[] | null | undefined) ?? []).join(', '),
      priceCents: Number(p.priceCents ?? 0),
      commissionCents: Number(p.commissionCents ?? 0),
      origin,
      document: inv ? invoiceNumberLabel(inv) : origin === 'Dentoral 01/12' ? 'Dentoral' : '—',
      status:
        p.status === 'void'
          ? 'anulado depois do período'
          : p.status === 'invoiced' || inv
            ? 'cobrado'
            : 'por cobrar',
    };
  });

  const doctorOfProc = new Map<string, string | null>();
  for (const inv of invoices) for (const l of inv.lines) doctorOfProc.set(String(l.procedureId), null);
  if (doctorOfProc.size) {
    const lineProcs = await Procedure.find({ _id: { $in: [...doctorOfProc.keys()] } }).select('doctorId').lean();
    for (const lp of lineProcs) doctorOfProc.set(String(lp._id), String(lp.doctorId));
  }

  const documents: BillingDocument[] = [];
  for (const inv of invoices) {
    const pat = patientById.get(String(inv.patientId));
    const paid = inv.paidCents == null ? inv.totalCents : Math.min(inv.totalCents, inv.paidCents);
    documents.push({
      key: `cdc:${String(inv._id)}`,
      date: inv.createdAt as Date,
      clinicId: String(inv.clinicId),
      number: invoiceNumberLabel(inv),
      processNumber: (pat?.processNumber as number | null | undefined) ?? null,
      patientName: (pat?.name as string | undefined) ?? '',
      origin: 'CDC',
      totalCents: inv.totalCents,
      doctorCents: invoiceDoctorCents(inv.lines, doctorOfProc).get(doctorId) ?? 0,
      dueCents: inv.status === 'voided' ? 0 : Math.max(0, inv.totalCents - paid),
      state:
        inv.status === 'voided'
          ? 'Anulada'
          : inv.status === 'pending'
            ? 'Pag. por regularizar'
            : inv.status === 'awaiting-emission'
              ? 'Aguarda emissão'
              : 'Emitida',
    });
  }
  for (const l of legacy) {
    const pat = patientById.get(String(l.patientId ?? ''));
    const cdcPaid = ((l.cdcPayments as { amountCents: number }[] | null | undefined) ?? []).reduce((s, x) => s + x.amountCents, 0);
    const paid = Math.min(l.totalCents, Math.max(0, Number(l.paidCents ?? 0)) + cdcPaid);
    const due = l.cdcResolved ? 0 : Math.max(0, l.totalCents - paid);
    documents.push({
      key: `dentoral:${String(l._id)}`,
      date: l.issuedAt as Date,
      clinicId: String(l.clinicId),
      number: String(l.displayNumber ?? ''),
      processNumber: (pat?.processNumber as number | null | undefined) ?? null,
      patientName: (pat?.name as string | undefined) ?? '',
      origin: 'Dentoral 01/12',
      totalCents: l.totalCents,
      doctorCents: legacyDoctorCents(l.lines ?? [], doctorId),
      dueCents: due,
      state: due > 0 ? 'Em dívida' : 'Paga',
    });
  }
  documents.sort((a, b) => a.date.getTime() - b.date.getTime());
  return { acts, documents };
}
