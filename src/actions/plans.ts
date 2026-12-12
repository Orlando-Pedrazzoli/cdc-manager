// 📄 src/actions/plans.ts
// =============================================================================
// CDC Clínicas — Actions: planos de tratamento (área do médico)
// -----------------------------------------------------------------------------
// CICLO: draft → proposed → approved → in-progress → completed
//                     └──► declined
//
// PRINCÍPIOS:
// · PREÇOS congelados na CRIAÇÃO do plano (o orçamento é um compromisso —
//   a tabela pode mudar, o plano entregue ao paciente não)
// · APROVAR gera um Procedure 'planned' por item (com comissão provisória
//   resolvida nesse momento) e liga item↔procedure
// · EXECUTAR um item: procedure planned→completed, comissão RE-resolvida
//   e congelada na execução (regra do snapshot); o plano passa a
//   in-progress no 1º item e a completed no último
// · Validade default: 60 dias a partir da proposta
// · RBAC: mesmo padrão da ficha (médico só mexe em planos seus, de
//   pacientes com quem tem consultas)
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { expireAllDoctorsMonthFinance } from '@/lib/doctor-month-finance';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import {
  resolveCommission,
  computeLineFinancials,
} from '@/lib/commissions';
import { spawnRecallForProcedure } from '@/lib/recalls';
import {
  createPlanSchema,
  planIdSchema,
  executePlanItemSchema,
  type CreatePlanInput,
} from '@/lib/validations/procedure';
import { requireDoctorWithPatient } from '@/lib/rbac';
import { getVerifiedSession } from '@/lib/get-verified-session';
import {
  canEditPlanSameDay,
  canInactivatePlan,
  canReactivatePlan,
} from '@/lib/budgets';
import { executionClinicId } from '@/lib/plan-execution';
import { lisbonToUtc, todayLisbon } from '@/lib/availability';
import Appointment from '@/models/Appointment';
import TreatmentPlan from '@/models/TreatmentPlan';
import TreatmentType from '@/models/TreatmentType';
import Procedure from '@/models/Procedure';
import Doctor from '@/models/Doctor';
import User from '@/models/User';
import { getClinicById } from '@/models/Clinic';

export type PlanActionState = { error: string } | { success: true } | undefined;

const VALIDITY_DAYS = 60;

function fail(e: unknown): { error: string } {
  return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
}

async function requireOwnPlan(planId: string) {
  const session = await auth();
  if (session?.user?.role !== 'doctor' || !session.user.doctorId) {
    throw new Error('Sem permissões.');
  }
  await dbConnect();
  const user = await User.findById(session.user.id)
    .select('role status doctorId')
    .lean();
  if (
    !user ||
    user.status !== 'active' ||
    user.role !== 'doctor' ||
    !user.doctorId ||
    String(user.doctorId) !== session.user.doctorId
  ) {
    throw new Error('Conta inativa ou permissões alteradas.');
  }
  const plan = await TreatmentPlan.findById(planId);
  if (!plan || String(plan.doctorId) !== session.user.doctorId) {
    throw new Error('Plano não encontrado.');
  }
  return { plan, userId: session.user.id, doctorId: session.user.doctorId };
}

// -----------------------------------------------------------------------------
// Linhas do plano a partir do formulário (criar e corrigir)
// -----------------------------------------------------------------------------
// 9.ª ronda (ponto 11): o médico não aplica descontos, nem por linha nem ao
// plano. O valor ao paciente é o PVP aplicado (editável); campos de desconto
// que cheguem no pedido são ignorados.
// Auditoria 3 (ponto 07): cada linha leva o seu tempo (min); sem tempo
// escrito, fica o do catálogo do ato (duração + intervalo).
async function buildPlanItems(dataItems: CreatePlanInput['items']) {
  const treatments = await TreatmentType.find({
    _id: { $in: dataItems.map(i => i.treatmentTypeId) },
  })
    .select('name priceCents durationMin bufferMin')
    .lean();
  const catalog = new Map(treatments.map(t => [String(t._id), t]));
  return dataItems.map(i => {
    const cat = catalog.get(i.treatmentTypeId);
    const catalogMin = cat
      ? Number(cat.durationMin ?? 0) + Number(cat.bufferMin ?? 0)
      : 0;
    return {
      treatmentTypeId: i.treatmentTypeId,
      nameSnapshot: cat?.name ?? '(ato removido)',
      catalogPriceCents: cat?.priceCents ?? null,
      listPriceCents: i.priceEuros,
      priceEdited: cat != null && cat.priceCents !== i.priceEuros,
      discountMode: null,
      discountPct: null,
      discountCents: 0,
      priceCents: i.priceEuros,
      note: i.note,
      toothNumbers: i.toothNumbers,
      phase: i.phase,
      durationMin:
        i.durationMin ??
        (catalogMin >= 5 ? Math.min(480, Math.round(catalogMin / 5) * 5) : null),
      procedureId: null,
    };
  });
}

// -----------------------------------------------------------------------------
// CRIAR (draft) — snapshots de nome+preço congelados já aqui
// -----------------------------------------------------------------------------
export async function createPlanAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = createPlanSchema.safeParse({
      patientId: formData.get('patientId'),
      clinicId: formData.get('clinicId'),
      title: formData.get('title'),
      items: formData.get('items'),
      discountEuros: null,
      notes: formData.get('notes'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }
    const data = parsed.data;

    const { userId, doctorId } = await requireDoctorWithPatient(data.patientId);

    const items = await buildPlanItems(data.items);
    const totalCents = items.reduce((s, i) => s + i.priceCents, 0);
    const editedCount = items.filter(i => i.priceEdited).length;
    const plan = await TreatmentPlan.create({
      clinicId: data.clinicId,
      patientId: data.patientId,
      doctorId,
      title: data.title,
      status: 'draft',
      items,
      totalCents,
      discountCents: 0,
      notes: data.notes,
    });

    await logAudit({
      userId,
      action: 'create',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId: data.patientId,
      clinicId: data.clinicId,
      summary: `Plano criado: ${data.title} (${items.length} ato${items.length === 1 ? '' : 's'}, ${(totalCents / 100).toFixed(2)} €${editedCount ? `, ${editedCount} preço(s) editado(s) pelo médico` : ''})`,
    });

    revalidatePath(`/doutor/pacientes/${data.patientId}/plano`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// PROPOR (draft → proposed) — validade 60 dias
// -----------------------------------------------------------------------------
export async function proposePlanAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = planIdSchema.safeParse({ planId: formData.get('planId') });
    if (!parsed.success) return { error: 'Plano inválido.' };
    const { plan, userId } = await requireOwnPlan(parsed.data.planId);

    if (plan.status !== 'draft') {
      return { error: 'Só um rascunho pode ser proposto.' };
    }
    const now = new Date();
    plan.set('status', 'proposed');
    plan.set('proposedAt', now);
    plan.set(
      'validUntil',
      new Date(now.getTime() + VALIDITY_DAYS * 24 * 60 * 60 * 1000),
    );
    // 9.ª ronda/22: número sequencial do orçamento, dado ao apresentar.
    // Estratégia otimista (como o n.º de processo): max+1 e, se outro
    // orçamento ficar com o número no mesmo instante, tenta o seguinte.
    if (plan.number == null) {
      for (let attempt = 0; ; attempt++) {
        const last = await TreatmentPlan.findOne({ number: { $ne: null } })
          .sort({ number: -1 })
          .select('number')
          .lean();
        plan.set('number', (last?.number ?? 0) + 1);
        try {
          await plan.save();
          break;
        } catch (err) {
          const dup =
            typeof err === 'object' &&
            err !== null &&
            (err as { code?: number }).code === 11000;
          if (!dup || attempt >= 4) throw err;
        }
      }
    } else {
      await plan.save();
    }

    await logAudit({
      userId,
      action: 'update',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId: String(plan.patientId),
      clinicId: String(plan.clinicId),
      summary: `Plano proposto (orçamento n.º ${plan.number}): ${plan.title}`,
    });

    revalidatePath(`/doutor/pacientes/${String(plan.patientId)}/plano`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// APROVAR (presencial) — gera Procedures 'planned' e liga aos itens
// -----------------------------------------------------------------------------
export async function approvePlanAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = planIdSchema.safeParse({ planId: formData.get('planId') });
    if (!parsed.success) return { error: 'Plano inválido.' };
    const { plan, userId, doctorId } = await requireOwnPlan(parsed.data.planId);

    if (plan.status !== 'proposed') {
      return { error: 'Só um plano proposto pode ser aprovado.' };
    }

    const [doctor, clinic, itemTreatments] = await Promise.all([
      Doctor.findById(doctorId)
        .select(
          'commissionRate commissionOverrides commissionCategoryOverrides',
        )
        .lean(),
      getClinicById(String(plan.clinicId)),
      TreatmentType.find({
        _id: { $in: plan.items.map(i => i.treatmentTypeId) },
      })
        .select('commissionRate category costCents')
        .lean(),
    ]);
    if (!doctor || !clinic)
      return { error: 'Dados de comissão indisponíveis.' };
    const treatmentById = new Map(itemTreatments.map(t => [String(t._id), t]));

    // Um Procedure 'planned' por item, com financeiro PROVISÓRIO (o
    // definitivo é congelado na execução — princípio do snapshot).
    // Itens de plano ainda não têm desconto por linha (Fase 4); o custo
    // direto é o do catálogo.
    for (const item of plan.items) {
      const t = treatmentById.get(String(item.treatmentTypeId));
      const commission = resolveCommission({
        overrides: doctor.commissionOverrides,
        categoryOverrides: doctor.commissionCategoryOverrides,
        doctorRate: doctor.commissionRate,
        treatmentRate: t?.commissionRate ?? null,
        clinicDefault: clinic.defaultDoctorCommission,
        treatmentTypeId: String(item.treatmentTypeId),
        category: t?.category ?? null,
      });
      // Fase 4C: o item já traz PVP aplicado + desconto → o Procedure
      // 'planned' nasce com o mesmo financeiro (a execução re-resolve)
      const fin = computeLineFinancials({
        listPriceCents: item.listPriceCents ?? item.priceCents,
        discount:
          item.discountMode === 'percent' && item.discountPct != null
            ? { mode: 'percent', value: item.discountPct }
            : item.discountMode === 'amount'
              ? { mode: 'amount', cents: item.discountCents ?? 0 }
              : null,
        costCents: t?.costCents ?? 0,
        commission,
      });
      const proc = await Procedure.create({
        clinicId: plan.clinicId,
        patientId: plan.patientId,
        doctorId,
        treatmentTypeId: item.treatmentTypeId,
        appointmentId: null,
        treatmentPlanId: plan._id,
        status: 'planned',
        nameSnapshot: item.nameSnapshot,
        categorySnapshot: t?.category ?? null,
        ...fin,
        toothNumbers: item.toothNumbers,
        notes: null,
        executedAt: null,
        createdByUserId: userId, // auditoria 4: quem registou (≠ médico do ato)
      });
      item.procedureId = proc._id;
    }

    plan.set('status', 'approved');
    plan.set('approvedAt', new Date());
    plan.set('approvedVia', 'in-person');
    plan.markModified('items');
    await plan.save();

    await logAudit({
      userId,
      action: 'update',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId: String(plan.patientId),
      clinicId: String(plan.clinicId),
      summary: `Plano aprovado (presencial): ${plan.title} — ${plan.items.length} ato${plan.items.length === 1 ? '' : 's'} planeado${plan.items.length === 1 ? '' : 's'}`,
    });

    revalidatePath(`/doutor/pacientes/${String(plan.patientId)}/plano`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// CORRIGIR / APAGAR no próprio dia (auditoria 3, 03/12/2026, primeiro dia/20)
// -----------------------------------------------------------------------------
// Regra em lib/budgets.ts (canEditPlanSameDay): rascunho, ou apresentado HOJE
// e ainda sem resposta do paciente. O número do orçamento mantém-se ao
// corrigir. Só o médico que fez o orçamento. Tudo fica na auditoria.
export async function updatePlanAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const planId = String(formData.get('planId') ?? '');
    if (!planIdSchema.safeParse({ planId }).success) {
      return { error: 'Plano inválido.' };
    }
    const { plan, userId } = await requireOwnPlan(planId);
    const parsed = createPlanSchema.safeParse({
      patientId: String(plan.patientId),
      clinicId: formData.get('clinicId'),
      title: formData.get('title'),
      items: formData.get('items'),
      discountEuros: null,
      notes: formData.get('notes'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }
    if (!canEditPlanSameDay(plan, todayLisbon())) {
      return {
        error:
          'Este orçamento já não pode ser alterado: só no dia em que foi apresentado e antes da resposta do paciente.',
      };
    }
    const data = parsed.data;
    const before = `${plan.title} · ${(plan.items ?? []).length} ato(s) · ${((plan.totalCents ?? 0) / 100).toFixed(2)} €`;
    const items = await buildPlanItems(data.items);
    const totalCents = items.reduce((s, i) => s + i.priceCents, 0);
    plan.set('title', data.title);
    plan.set('clinicId', data.clinicId);
    plan.set('notes', data.notes);
    plan.set('items', items);
    plan.set('totalCents', totalCents);
    await plan.save();

    await logAudit({
      userId,
      action: 'update',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId: String(plan.patientId),
      clinicId: data.clinicId,
      summary: `Orçamento corrigido no próprio dia (${plan.number != null ? `n.º ${plan.number}` : 'rascunho'}). Antes: ${before}. Agora: ${data.title} · ${items.length} ato(s) · ${(totalCents / 100).toFixed(2)} €`,
    });

    revalidatePath(`/doutor/pacientes/${String(plan.patientId)}/plano`);
    revalidatePath('/admin/orcamentos');
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deletePlanAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = planIdSchema.safeParse({ planId: formData.get('planId') });
    if (!parsed.success) return { error: 'Plano inválido.' };
    const { plan, userId } = await requireOwnPlan(parsed.data.planId);
    if (!canEditPlanSameDay(plan, todayLisbon())) {
      return {
        error:
          'Este orçamento já não pode ser apagado: só no dia em que foi apresentado e antes da resposta do paciente. A gestão pode deixá-lo inativo.',
      };
    }
    const summary = `Orçamento apagado no próprio dia (${plan.number != null ? `n.º ${plan.number}` : 'rascunho'}): ${plan.title} · ${(plan.items ?? []).length} ato(s) · ${((plan.totalCents ?? 0) / 100).toFixed(2)} €`;
    const patientId = String(plan.patientId);
    const clinicId = String(plan.clinicId);
    if (plan.status === 'draft') {
      // Rascunho: nunca foi entregue ao paciente nem tem número
      await TreatmentPlan.deleteOne({ _id: plan._id });
    } else {
      // Apresentado hoje: já tem número e pode ter sido impresso. Não se
      // apaga do registo — sai das listas do médico e do paciente como
      // "Inativo", com o motivo, e a gestão continua a vê-lo.
      const now = new Date();
      plan.set('status', 'declined');
      plan.set('declinedAt', now);
      plan.set('inactivatedAt', now);
      plan.set('inactivatedByUserId', userId);
      plan.set('inactiveReason', 'Apagado pelo médico no próprio dia');
      await plan.save();
    }

    await logAudit({
      userId,
      action: 'delete',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId,
      clinicId,
      summary,
    });

    revalidatePath(`/doutor/pacientes/${patientId}/plano`);
    revalidatePath('/admin/orcamentos');
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// RECUSAR (proposed → declined)
// -----------------------------------------------------------------------------
export async function declinePlanAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = planIdSchema.safeParse({ planId: formData.get('planId') });
    if (!parsed.success) return { error: 'Plano inválido.' };
    const { plan, userId } = await requireOwnPlan(parsed.data.planId);

    if (plan.status !== 'proposed') {
      return { error: 'Só um plano proposto pode ser recusado.' };
    }
    plan.set('status', 'declined');
    plan.set('declinedAt', new Date());
    await plan.save();

    await logAudit({
      userId,
      action: 'update',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId: String(plan.patientId),
      clinicId: String(plan.clinicId),
      summary: `Plano recusado: ${plan.title}`,
    });

    revalidatePath(`/doutor/pacientes/${String(plan.patientId)}/plano`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// INATIVAR / REATIVAR (só a gestão) — pedido do Victor, 30/11/2026:
// "Ter como deixar um orçamento inativo (às vezes o paciente optou por outra
// opção, ou não quer realmente). Opção apenas para gestão."
// O orçamento passa a 'declined' com a marca de que foi a gestão; os atos
// 'planned' que a aprovação tinha criado são anulados (nunca apagados).
// Reativar devolve-o a "Apresentado" — volta às listas de pendentes e, se
// for para avançar, o médico aprova de novo.
// -----------------------------------------------------------------------------
export async function setPlanInactiveAction(
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = planIdSchema.safeParse({ planId: formData.get('planId') });
    if (!parsed.success) return { error: 'Orçamento inválido.' };
    const reactivate = formData.get('reactivate') === '1';
    const reason = String(formData.get('reason') ?? '').trim().slice(0, 300);
    if (!reactivate && reason.length < 3) {
      return { error: 'Indique o motivo.' };
    }

    const session = await getVerifiedSession(['admin']);
    if (!session?.user?.id) return { error: 'Sem permissões.' };
    await dbConnect();

    const plan = await TreatmentPlan.findById(parsed.data.planId);
    if (!plan) return { error: 'Orçamento não encontrado.' };

    if (reactivate) {
      if (!canReactivatePlan(plan)) {
        return { error: 'Só se reativa um orçamento que a gestão inativou.' };
      }
      plan.set('status', 'proposed');
      plan.set('declinedAt', null);
      plan.set('inactivatedAt', null);
      plan.set('inactivatedByUserId', null);
      plan.set('inactiveReason', null);
      plan.set('approvedAt', null);
      plan.set('approvedVia', null);
      await plan.save();
    } else {
      if (!canInactivatePlan(plan.status)) {
        return {
          error:
            plan.status === 'in-progress' || plan.status === 'completed'
              ? 'Este orçamento já tem tratamentos feitos — não pode ficar inativo.'
              : 'Este orçamento não pode ficar inativo.',
        };
      }
      const now = new Date();
      // Aprovado: os atos planeados deixam de contar (ficam anulados)
      await Procedure.updateMany(
        { treatmentPlanId: plan._id, status: 'planned' },
        {
          $set: {
            status: 'void',
            voidedAt: now,
            voidedByUserId: session.user.id,
            voidReason: `Orçamento inativado pela gestão: ${reason}`,
          },
        },
      );
      plan.set('status', 'declined');
      plan.set('declinedAt', now);
      plan.set('inactivatedAt', now);
      plan.set('inactivatedByUserId', session.user.id);
      plan.set('inactiveReason', reason);
      await plan.save();
    }

    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'TreatmentPlan',
      entityId: String(plan._id),
      patientId: String(plan.patientId),
      clinicId: String(plan.clinicId),
      summary: reactivate
        ? `Orçamento reativado pela gestão: ${plan.title}`
        : `Orçamento inativado pela gestão: ${plan.title} — ${reason}`,
    });

    revalidatePath('/admin/orcamentos');
    revalidatePath(`/doutor/pacientes/${String(plan.patientId)}/plano`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// EXECUTAR ITEM — planned → completed; comissão congelada AGORA;
// plano approved → in-progress (1º) → completed (último)
// -----------------------------------------------------------------------------
export async function executePlanItemAction(
  _prev: PlanActionState,
  formData: FormData,
): Promise<PlanActionState> {
  try {
    const parsed = executePlanItemSchema.safeParse({
      procedureId: formData.get('procedureId'),
    });
    if (!parsed.success) return { error: 'Ato inválido.' };

    const session = await auth();
    if (session?.user?.role !== 'doctor' || !session.user.doctorId) {
      return { error: 'Sem permissões.' };
    }
    const doctorId = session.user.doctorId;
    await dbConnect();
    const user = await User.findById(session.user.id)
      .select('role status doctorId')
      .lean();
    if (
      !user ||
      user.status !== 'active' ||
      user.role !== 'doctor' ||
      !user.doctorId ||
      String(user.doctorId) !== doctorId
    ) {
      return { error: 'Conta inativa ou permissões alteradas.' };
    }

    const proc = await Procedure.findById(parsed.data.procedureId);
    if (!proc || String(proc.doctorId) !== doctorId) {
      return { error: 'Ato não encontrado.' };
    }
    if (proc.status !== 'planned') {
      return { error: 'Este ato já não está por executar.' };
    }
    if (!proc.treatmentPlanId) {
      return { error: 'Ato sem plano associado.' };
    }
    const plan = await TreatmentPlan.findById(proc.treatmentPlanId);
    if (!plan || !['approved', 'in-progress'].includes(plan.status)) {
      return { error: 'O plano não está em execução.' };
    }

    // Victor, 01/12/2026: o ato sai pela clínica onde é efetivamente feito —
    // a da consulta do médico com o paciente hoje — e não pela do orçamento
    // (fila de cobrança, série da fatura e comissão por omissão). Sem
    // consulta hoje, fica a clínica do orçamento.
    const today = todayLisbon();
    const todayAppts = await Appointment.find({
      doctorId,
      patientId: proc.patientId,
      startAt: { $gte: lisbonToUtc(today, 0), $lt: lisbonToUtc(today, 24 * 60) },
    })
      .select('clinicId status startAt endAt')
      .lean();
    const executedClinicId =
      executionClinicId(
        todayAppts.map(a => ({
          clinicId: String(a.clinicId),
          status: a.status,
          startMs: a.startAt.getTime(),
          endMs: a.endAt.getTime(),
        })),
        Date.now(),
      ) ?? String(proc.clinicId);

    // Financeiro DEFINITIVO resolvido e congelado na execução. O PVP e o
    // desconto do item (se existir) mantêm-se; o custo direto é o do
    // catálogo NESTE momento (o material é comprado quando se executa).
    const [doctor, clinic, procTreatment] = await Promise.all([
      Doctor.findById(doctorId)
        .select(
          'commissionRate commissionOverrides commissionCategoryOverrides',
        )
        .lean(),
      getClinicById(executedClinicId),
      TreatmentType.findById(proc.treatmentTypeId)
        .select('commissionRate category costCents')
        .lean(),
    ]);
    if (!doctor || !clinic)
      return { error: 'Dados de comissão indisponíveis.' };
    const commission = resolveCommission({
      overrides: doctor.commissionOverrides,
      categoryOverrides: doctor.commissionCategoryOverrides,
      doctorRate: doctor.commissionRate,
      treatmentRate: procTreatment?.commissionRate ?? null,
      clinicDefault: clinic.defaultDoctorCommission,
      treatmentTypeId: String(proc.treatmentTypeId),
      category: procTreatment?.category ?? proc.categorySnapshot ?? null,
    });
    const listPrice = proc.listPriceCents ?? proc.priceCents;
    const fin = computeLineFinancials({
      listPriceCents: listPrice,
      discount:
        proc.discountMode === 'percent' && proc.discountPct != null
          ? { mode: 'percent', value: proc.discountPct }
          : proc.discountMode === 'amount'
            ? { mode: 'amount', cents: proc.discountCents ?? 0 }
            : null,
      costCents: procTreatment?.costCents ?? proc.costCents ?? 0,
      commission,
    });

    const movedClinic = executedClinicId !== String(proc.clinicId);
    if (movedClinic) proc.set('clinicId', executedClinicId);
    proc.set('status', 'completed');
    proc.set('executedAt', new Date());
    proc.set(
      'categorySnapshot',
      procTreatment?.category ?? proc.categorySnapshot ?? null,
    );
    proc.set(fin);
    await proc.save();

    // Estado do plano: in-progress no 1º; completed quando não restar planned
    const remaining = await Procedure.countDocuments({
      treatmentPlanId: plan._id,
      status: 'planned',
    });
    if (remaining === 0) {
      plan.set('status', 'completed');
      plan.set('completedAt', new Date());
    } else if (plan.status === 'approved') {
      plan.set('status', 'in-progress');
    }
    await plan.save();

    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'Procedure',
      entityId: String(proc._id),
      patientId: String(proc.patientId),
      clinicId: String(proc.clinicId),
      summary: `Ato do plano executado: ${proc.nameSnapshot} (${(proc.priceCents / 100).toFixed(2)} €)${movedClinic ? ` — na ${clinic.name}, clínica da consulta de hoje (orçamento de outra clínica)` : ''}`,
    });

    // Recall automático — mesmo contrato do registo direto na consulta:
    // best-effort, clinicId = clínica do ato do plano
    await spawnRecallForProcedure({
      procedureId: String(proc._id),
      clinicId: String(proc.clinicId),
      patientId: String(proc.patientId),
      doctorId,
      treatmentTypeId: String(proc.treatmentTypeId),
      executedAt: proc.executedAt ?? new Date(),
    });

    // Validação 12/12/2026: produção do médico mudou → "O meu mês" recalcula já
    expireAllDoctorsMonthFinance();
    revalidatePath(`/doutor/pacientes/${String(proc.patientId)}/plano`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}
