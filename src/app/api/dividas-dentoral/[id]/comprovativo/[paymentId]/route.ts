// 📄 src/app/api/dividas-dentoral/[id]/comprovativo/[paymentId]/route.ts
// =============================================================================
// CDC Clínicas — Comprovativo (A5) de um pagamento de dívida do Dentoral
// GET → PDF. Receção / gestão das clínicas em que operam. Ver
// src/lib/legacy-debt-receipt.ts (documento interno, não é recibo).
// =============================================================================

import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import LegacyInvoice from '@/models/LegacyInvoice';
import Patient from '@/models/Patient';
import User, { canOperateClinic } from '@/models/User';
import { getClinicById } from '@/models/Clinic';
import { PAYMENT_METHOD_LABEL, processLabel, type PaymentMethod } from '@/lib/domain';
import { legacyInvoiceDueCents } from '@/lib/legacy-debt';
import { legacyDebtReceiptPdf } from '@/lib/legacy-debt-receipt';

export const dynamic = 'force-dynamic';

const OID = /^[0-9a-fA-F]{24}$/;
const text = (msg: string, status: number) =>
  new NextResponse(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
const lisbon = (d: Date, withTime: boolean) =>
  new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
    timeZone: 'Europe/Lisbon',
  }).format(d);

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; paymentId: string }> }) {
  const session = await auth();
  const role = session?.user?.role ?? '';
  if (!session?.user?.id || !['admin', 'receptionist'].includes(role)) return text('Não autorizado', 403);
  const { id, paymentId } = await params;
  if (!OID.test(id) || !OID.test(paymentId)) return text('Não encontrado', 404);

  await dbConnect();
  const [user, doc] = await Promise.all([
    User.findById(session.user.id).select('role status clinicIds').lean(),
    LegacyInvoice.findById(id).lean(),
  ]);
  if (!user || user.status !== 'active' || user.role !== role) return text('Não autorizado', 403);
  if (!doc || !canOperateClinic(user, String(doc.clinicId))) return text('Não encontrado', 404);
  const pay = (doc.cdcPayments ?? []).find(p => String(p._id) === paymentId);
  if (!pay) return text('Pagamento não encontrado', 404);

  const [patient, clinic, operator, creditNotes] = await Promise.all([
    Patient.findById(doc.patientId).select('name processNumber nif').lean(),
    getClinicById(String(doc.clinicId)),
    User.findById(pay.userId).select('name').lean(),
    LegacyInvoice.find({ patientId: doc.patientId, kind: 'NC' })
      .select('legacyId kind docTypeName voided totalCents relatedLegacyIds')
      .lean(),
  ]);

  // o que ficava em dívida logo a seguir a ESTE pagamento
  const upToThis = (doc.cdcPayments ?? []).filter(p => p.paidAt <= pay.paidAt);
  const remaining = legacyInvoiceDueCents({ ...doc, cdcPayments: upToThis, cdcResolved: null }, creditNotes);

  const c = clinic as unknown as { name?: string; legalName?: string | null; nipc?: string | null; address?: string | null; phone?: string | null } | null;
  const bytes = await legacyDebtReceiptPdf({
    clinicName: c?.name ?? 'Clínica',
    clinicLegalName: c?.legalName ?? null,
    clinicNif: c?.nipc ?? null,
    clinicAddress: c?.address ?? null,
    clinicPhone: c?.phone ?? null,
    patientName: patient?.name ?? '—',
    processNumber: processLabel((patient?.processNumber as number | null) ?? null),
    patientNif: (patient?.nif as string | null) ?? null,
    invoiceNumber: doc.displayNumber,
    invoiceDate: lisbon(doc.issuedAt as Date, false),
    invoiceTotalCents: doc.totalCents,
    paidAt: lisbon(pay.paidAt as Date, true),
    amountCents: pay.amountCents,
    methodLabel: PAYMENT_METHOD_LABEL[pay.method as PaymentMethod] ?? pay.method,
    receiptRef: pay.receiptRef ?? null,
    note: pay.note ?? null,
    remainingCents: remaining,
    operator: (operator?.name as string | undefined) ?? '—',
  });
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="comprovativo-${doc.displayNumber.replace(/[^\w.-]+/g, '_')}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
