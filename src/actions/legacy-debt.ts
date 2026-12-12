'use server';
// 📄 src/actions/legacy-debt.ts
// =============================================================================
// CDC Clínicas — Cobrar a dívida do Dentoral (02/12/2026)
// -----------------------------------------------------------------------------
// Orlando: "Como eu cobro esse valor em dívida? Preciso emitir um recibo para o
// paciente e sumir do sistema a dívida."
//
// · Registar pagamento (receção / gestão): valor até ao que falta, meio, n.º do
//   recibo emitido. Entra no diário de caixa; NÃO entra nas comissões (o médico
//   já recebeu no Dentoral). Pago tudo → a fatura sai do quadro.
// · Dar como resolvida (só gestão): com motivo — ex.: já foi paga e o Dentoral
//   não tinha o recibo, entidade (ARS), dívida perdoada.
// O documento do Dentoral não muda; tudo fica na auditoria.
// =============================================================================

import { revalidatePath } from 'next/cache';
import { expireAllDoctorsMonthFinance } from '@/lib/doctor-month-finance';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import LegacyInvoice from '@/models/LegacyInvoice';
import User, { canOperateClinic } from '@/models/User';
import { logAudit } from '@/lib/audit';
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL, type PaymentMethod } from '@/lib/domain';
import { legacyInvoiceDueCents, legacyPaymentError } from '@/lib/legacy-debt';

const OID = /^[0-9a-fA-F]{24}$/;

type Result = { error: string } | { success: true; dueCents: number; paymentId?: string };

function eurosToCents(v: string): number {
  const n = Number(String(v ?? '').trim().replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

async function loadForStaff(legacyInvoiceId: string, roles: string[]) {
  const session = await auth();
  if (!session?.user?.id || !roles.includes(session.user.role ?? '')) return { error: 'Sem permissões.' } as const;
  if (!OID.test(legacyInvoiceId)) return { error: 'Documento inválido.' } as const;
  await dbConnect();
  const [user, doc] = await Promise.all([
    User.findById(session.user.id).select('role status clinicIds').lean(),
    LegacyInvoice.findById(legacyInvoiceId),
  ]);
  if (!user || user.status !== 'active' || user.role !== session.user.role) return { error: 'Conta inativa ou permissões alteradas.' } as const;
  if (!doc || doc.kind !== 'FT' || !canOperateClinic(user, String(doc.clinicId))) return { error: 'Documento não encontrado.' } as const;
  const creditNotes = await LegacyInvoice.find({ patientId: doc.patientId, kind: 'NC' })
    .select('legacyId kind docTypeName voided totalCents relatedLegacyIds')
    .lean();
  return { userId: session.user.id, doc, creditNotes } as const;
}

export async function registerLegacyDebtPaymentAction(
  legacyInvoiceId: string,
  input: { amountEuros: string; method: string; receiptRef?: string; note?: string },
): Promise<Result> {
  try {
    const ctx = await loadForStaff(legacyInvoiceId, ['admin', 'receptionist']);
    if ('error' in ctx) return { error: ctx.error ?? 'Erro.' };
    const { doc, creditNotes, userId } = ctx;
    if (!(PAYMENT_METHODS as readonly string[]).includes(input.method)) return { error: 'Escolha o meio de pagamento.' };
    const amountCents = eurosToCents(input.amountEuros);
    const due = legacyInvoiceDueCents(doc.toObject(), creditNotes);
    const err = legacyPaymentError(amountCents, due);
    if (err) return { error: err };
    const receiptRef = input.receiptRef?.trim().slice(0, 60) || null;
    const note = input.note?.trim().slice(0, 300) || null;

    doc.cdcPayments.push({
      amountCents,
      method: input.method,
      paidAt: new Date(),
      userId,
      receiptRef,
      note,
    });
    await doc.save();
    const paymentId = String(doc.cdcPayments[doc.cdcPayments.length - 1]._id);
    const newDue = legacyInvoiceDueCents(doc.toObject(), creditNotes);

    await logAudit({
      userId,
      action: 'update',
      entityType: 'LegacyInvoice',
      entityId: String(doc._id),
      patientId: String(doc.patientId),
      clinicId: String(doc.clinicId),
      summary: `Dívida do Dentoral: pagamento de ${(amountCents / 100).toFixed(2)} € (${PAYMENT_METHOD_LABEL[input.method as PaymentMethod]}) da fatura ${doc.displayNumber}${receiptRef ? ` · recibo ${receiptRef}` : ''}${note ? ` · ${note}` : ''} — sem comissão · falta ${(newDue / 100).toFixed(2)} €`,
    });
    // Auditoria 12/12/2026: "O meu mês" dos médicos recalcula já
    expireAllDoctorsMonthFinance();
    revalidatePath(`/admin/pacientes/${String(doc.patientId)}`);
    return { success: true, dueCents: newDue, paymentId };
  } catch (e) {
    console.error('[dívida Dentoral] pagamento', e);
    return { error: 'Não foi possível registar o pagamento.' };
  }
}

export async function resolveLegacyDebtAction(legacyInvoiceId: string, reason: string): Promise<Result> {
  try {
    const ctx = await loadForStaff(legacyInvoiceId, ['admin']);
    if ('error' in ctx) return { error: ctx.error ?? 'Erro.' };
    const { doc, creditNotes, userId } = ctx;
    const why = (reason ?? '').trim().slice(0, 300);
    if (why.length < 3) return { error: 'Escreva o motivo.' };
    const due = legacyInvoiceDueCents(doc.toObject(), creditNotes);
    if (due <= 0) return { error: 'Esta fatura já não tem valor em dívida.' };

    doc.set('cdcResolved', { at: new Date(), userId, reason: why });
    await doc.save();
    await logAudit({
      userId,
      action: 'update',
      entityType: 'LegacyInvoice',
      entityId: String(doc._id),
      patientId: String(doc.patientId),
      clinicId: String(doc.clinicId),
      summary: `Dívida do Dentoral dada como resolvida: fatura ${doc.displayNumber}, ${(due / 100).toFixed(2)} € — ${why}`,
    });
    // Auditoria 12/12/2026: "O meu mês" dos médicos recalcula já
    expireAllDoctorsMonthFinance();
    revalidatePath(`/admin/pacientes/${String(doc.patientId)}`);
    return { success: true, dueCents: 0 };
  } catch (e) {
    console.error('[dívida Dentoral] resolver', e);
    return { error: 'Não foi possível dar a dívida como resolvida.' };
  }
}
