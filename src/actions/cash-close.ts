// 📄 src/actions/cash-close.ts
'use server';
// =============================================================================
// CDC Clínicas — Fechar / reabrir o turno da manhã da caixa (Colombo)
// Victor, 03/12/2026: sem hora fixa — fecha-se quando a receção fecha.
// Fechar: gestão e receção da clínica, só no próprio dia (fica a hora de
// agora; voltar a carregar acerta a hora). Reabrir: só a gestão.
// =============================================================================

import { revalidatePath } from 'next/cache';
import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import { todayLisbon } from '@/lib/availability';
import { clinicHasTwoShifts } from '@/lib/cash-close';
import Clinic from '@/models/Clinic';
import CashShiftClose from '@/models/CashShiftClose';
import User, { canOperateClinic } from '@/models/User';

type Result = { ok: true } | { ok: false; error: string };

async function gate(clinicSlug: string) {
  const session = await getVerifiedSession(['admin', 'receptionist']);
  if (!session?.user?.id) return { error: 'Sem permissões.' } as const;
  await dbConnect();
  const [clinic, me] = await Promise.all([
    Clinic.findOne({ slug: clinicSlug, isActive: true }).select('name slug').lean(),
    User.findById(session.user.id).select('role clinicIds').lean(),
  ]);
  if (!clinic || !me || !canOperateClinic(me, String(clinic._id)))
    return { error: 'Clínica não encontrada.' } as const;
  if (!clinicHasTwoShifts(clinic.slug))
    return { error: 'Esta clínica tem um fecho único no dia.' } as const;
  return { clinic, userId: session.user.id, role: session.user.role } as const;
}

export async function closeMorningShiftAction(clinicSlug: string): Promise<Result> {
  const g = await gate(clinicSlug);
  if ('error' in g) return { ok: false, error: g.error ?? 'Sem permissões.' };
  const day = todayLisbon();
  const now = new Date();
  // Auditoria 5 (03/12): idempotente. O PRIMEIRO fecho fica ($setOnInsert):
  // um segundo clique (ou dois pedidos ao mesmo tempo) não muda a hora de
  // fecho da manhã. Com o índice único { clinicId, day }, um pedido
  // simultâneo dá E11000 — o turno já está fechado, não é erro.
  try {
    const r = await CashShiftClose.updateOne(
      { clinicId: g.clinic._id, day },
      { $setOnInsert: { closedAt: now, closedByUserId: g.userId } },
      { upsert: true },
    );
    if (r.upsertedCount === 0) return { ok: true }; // já estava fechado
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return { ok: true };
    throw err;
  }
  await logAudit({
    userId: g.userId,
    action: 'update',
    entityType: 'CashShiftClose',
    clinicId: String(g.clinic._id),
    summary: `Turno da manhã fechado (caixa): ${g.clinic.name} · ${day}`,
  });
  revalidatePath('/admin/caixa');
  return { ok: true };
}

export async function reopenMorningShiftAction(
  clinicSlug: string,
  day: string,
): Promise<Result> {
  const g = await gate(clinicSlug);
  if ('error' in g) return { ok: false, error: g.error ?? 'Sem permissões.' };
  if (g.role !== 'admin') return { ok: false, error: 'Só a gestão reabre o turno.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: 'Dia inválido.' };
  await CashShiftClose.deleteOne({ clinicId: g.clinic._id, day });
  await logAudit({
    userId: g.userId,
    action: 'update',
    entityType: 'CashShiftClose',
    clinicId: String(g.clinic._id),
    summary: `Turno da manhã reaberto (caixa): ${g.clinic.name} · ${day}`,
  });
  revalidatePath('/admin/caixa');
  return { ok: true };
}
