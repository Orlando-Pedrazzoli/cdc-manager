// 📄 src/actions/procedures.ts
// =============================================================================
// CDC Clínicas — Actions: fluxo da consulta (área do médico)
// -----------------------------------------------------------------------------
// TODAS as actions deste ficheiro são do MÉDICO e vivem sob RBAC duplo:
//   1. rota /doutor (proxy) — só role doctor entra
//   2. DADOS — cada action verifica que a marcação pertence ao doctorId da
//      SESSÃO (o médico só mexe nas suas consultas; requisito firme)
//
// Fluxo: iniciar consulta → registar atos + notas → concluir.
//
// PRINCÍPIOS:
// · Máquina de estados respeitada: iniciar percorre as ARESTAS válidas
//   (pending→confirmed→checked-in→in-progress), gravando cada timestamp —
//   o médico pode iniciar mesmo que a receção não tenha feito check-in
// · Ato registado = Procedure 'completed' com SNAPSHOT financeiro completo
//   (PVP, desconto, valor cobrado, custo direto, base e regra de comissão
//   resolvida linha>categoria>médico>ato>clínica) congelado na execução —
//   ver lib/commissions.ts (Fase 1)
// · Never delete: ato errado ANULA-SE (void + autor + motivo)
// · Nota clínica é APPEND-ONLY no ClinicalRecord (1:1 lazy com o paciente)
// · logAudit com clinicId em todos os eventos operacionais
// =============================================================================

'use server';

import { actsEditable, ACTS_LOCKED_MESSAGE } from '@/lib/acts-until-billing';
import { pickPlanItemForAct } from '@/lib/plan-auto-advance';
import TreatmentPlan from '@/models/TreatmentPlan';
import mongoose from 'mongoose';
import { revalidatePath } from 'next/cache';
import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import { parseFollowUp } from '@/lib/follow-up';
import {
  resolveCommission,
  computeLineFinancials,
  type DiscountInput,
} from '@/lib/commissions';
import { needsAdjustmentOnVoid } from '@/lib/commission-accounting';
import { requireDoctorWithPatient } from '@/lib/rbac';
import { doctorNoShowBlock } from '@/lib/doctor-no-show';
import { createVoidAdjustment } from '@/lib/commission-adjustments';
import { reverseStockForProcedure } from '@/lib/stock-consumption';
import {
  spawnRecallForProcedure,
  cancelRecallForProcedure,
} from '@/lib/recalls';
import {
  addProcedureSchema,
  voidProcedureSchema,
  addClinicalNoteSchema,
  completeConsultationSchema,
  updateAnamnesisSchema,
  saveOdontogramSchema,
} from '@/lib/validations/procedure';
import Appointment, { type AppointmentStatus } from '@/models/Appointment';
import Procedure from '@/models/Procedure';
import ClinicalRecord from '@/models/ClinicalRecord';
import {
  activeAlertsOf,
  alertsDiff,
  describeAlertSet,
  parseBaseRevision,
  ANAMNESIS_STALE_PAGE_MESSAGE,
  type AlertSet,
} from '@/lib/anamnesis-alerts';
import {
  writeAnamnesisRevision,
  AnamnesisConflictError,
} from '@/lib/anamnesis-write';
import Odontogram from '@/models/Odontogram';
import {
  expireDoctorMonthFinance,
  expireAllDoctorsMonthFinance,
} from '@/lib/doctor-month-finance';
import Doctor from '@/models/Doctor';
import TreatmentType from '@/models/TreatmentType';
import { getClinicById } from '@/models/Clinic';

// -----------------------------------------------------------------------------
// Tipos de estado (padrão useActionState do projeto)
// -----------------------------------------------------------------------------
export type ConsultationActionState =
  | { error: string }
  | { success: true; warning?: string }
  | undefined;

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

// -----------------------------------------------------------------------------
// RBAC de dados: a marcação tem de pertencer ao médico da sessão
// -----------------------------------------------------------------------------
async function requireOwnAppointment(appointmentId: string) {
  const session = await getVerifiedSession(['doctor']);
  if (!session?.user?.doctorId) {
    throw new Error('Sem permissões.');
  }
  if (!OBJECT_ID.test(appointmentId)) {
    throw new Error('Marcação inválida.');
  }
  await dbConnect();
  const appt = await Appointment.findById(appointmentId);
  if (!appt) throw new Error('Marcação não encontrada.');
  if (String(appt.doctorId) !== session.user.doctorId) {
    throw new Error('Esta consulta não lhe pertence.');
  }
  return { appt, userId: session.user.id, doctorId: session.user.doctorId };
}

function fail(e: unknown): { error: string } {
  return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
}

// -----------------------------------------------------------------------------
// INICIAR CONSULTA — percorre as arestas válidas até in-progress
// -----------------------------------------------------------------------------
const START_PATH: Partial<Record<AppointmentStatus, AppointmentStatus>> = {
  pending: 'confirmed',
  confirmed: 'checked-in',
  'checked-in': 'in-progress',
};

const STATUS_TIMESTAMP: Partial<Record<AppointmentStatus, string>> = {
  confirmed: 'confirmedAt',
  'checked-in': 'checkedInAt',
  'in-progress': 'startedAt',
};

export async function startConsultationAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const appointmentId = String(formData.get('appointmentId') ?? '');
    const { appt, userId } = await requireOwnAppointment(appointmentId);

    if (appt.status === 'in-progress') return { success: true }; // idempotente
    if (!(appt.status in START_PATH)) {
      return { error: `Não é possível iniciar uma consulta "${appt.status}".` };
    }

    const now = new Date();
    let cursor = appt.status as AppointmentStatus;
    while (cursor !== 'in-progress') {
      const next = START_PATH[cursor];
      if (!next) break;
      const tsField = STATUS_TIMESTAMP[next];
      appt.set('status', next);
      if (tsField) appt.set(tsField, now);
      cursor = next;
    }
    await appt.save();

    await logAudit({
      userId,
      action: 'update',
      entityType: 'Appointment',
      entityId: String(appt._id),
      patientId: String(appt.patientId),
      clinicId: String(appt.clinicId),
      summary: 'Consulta iniciada pelo médico',
    });

    revalidatePath(`/doutor/consulta/${appointmentId}`);
    revalidatePath('/doutor/dashboard');
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// MARCAR FALTA PELO MÉDICO (Victor, 02/12/2026)
// "Os médicos terem a opção de clicar e marcar falta, quando o paciente não
// vem." Só na marcação do próprio médico, ainda por iniciar e depois da hora
// marcada (antes da hora o paciente ainda pode chegar). A falta conta para o
// histórico do paciente como as que a receção marca (lib/attendance.ts).
// -----------------------------------------------------------------------------

export async function markNoShowByDoctorAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const appointmentId = String(formData.get('appointmentId') ?? '');
    const { appt, userId } = await requireOwnAppointment(appointmentId);

    if (appt.status === 'no-show') return { success: true }; // idempotente
    // Regra única (lib/doctor-no-show): por iniciar, depois da hora e só no
    // dia da consulta (Victor, C6 de 07/12)
    const block = doctorNoShowBlock(appt.status, appt.startAt as Date);
    if (block) return { error: block };

    const from = appt.status;
    const res = await Appointment.updateOne(
      { _id: appt._id, status: from },
      { $set: { status: 'no-show' } },
    );
    if (res.modifiedCount !== 1) {
      return { error: 'A marcação foi alterada entretanto — recarregue.' };
    }

    await logAudit({
      userId,
      action: 'update',
      entityType: 'Appointment',
      entityId: String(appt._id),
      patientId: String(appt.patientId),
      clinicId: String(appt.clinicId),
      summary: `Falta marcada pelo médico (${from} → no-show)`,
      changedFields: ['status'],
    });

    revalidatePath(`/doutor/consulta/${appointmentId}`);
    revalidatePath('/doutor/dashboard');
    revalidatePath('/doutor/agenda');
    revalidatePath('/admin/agenda');
    revalidatePath('/admin/sala-espera');
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// REGISTAR ATO — snapshot de preço + comissão, status 'completed'
// -----------------------------------------------------------------------------
export async function addProcedureAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const parsed = addProcedureSchema.safeParse({
      appointmentId: formData.get('appointmentId'),
      treatmentTypeId: formData.get('treatmentTypeId'),
      priceEuros: formData.get('priceEuros'),
      // 9.ª ronda (ponto 11): o médico não aplica descontos. Os campos de
      // desconto do formulário são ignorados, mesmo que cheguem preenchidos.
      discountMode: null,
      discountPct: null,
      discountEuros: null,
      costEuros: formData.get('costEuros'),
      toothNumbers: formData.get('toothNumbers'),
      faces: formData.get('faces') ?? '',
      notes: formData.get('notes'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }
    const data = parsed.data;

    const { appt, userId, doctorId } = await requireOwnAppointment(
      data.appointmentId,
    );
    // Pedidos de 04/12 (11): também depois de concluir, até à cobrança
    if (!actsEditable({ status: appt.status, closedAt: appt.closedAt as Date | null })) {
      return {
        error:
          appt.status === 'completed'
            ? ACTS_LOCKED_MESSAGE
            : 'Só é possível registar atos com a consulta em curso.',
      };
    }

    const [treatment, doctor, clinic] = await Promise.all([
      TreatmentType.findById(data.treatmentTypeId).lean(),
      Doctor.findById(doctorId)
        .select(
          'commissionRate commissionOverrides commissionCategoryOverrides',
        )
        .lean(),
      getClinicById(String(appt.clinicId)),
    ]);
    if (!treatment) return { error: 'Ato não encontrado no catálogo.' };
    if (!doctor || !clinic)
      return { error: 'Dados de comissão indisponíveis.' };

    // Paridade Dentoral «Controla Dente»: este ato não faz sentido clínico
    // sem dente (extração, endodontia, restauração…) — exige ≥1 dente FDI.
    // A flag vive no catálogo (Tratamentos) e é o Victor quem a define.
    if (treatment.controlsTooth && data.toothNumbers.length === 0) {
      return {
        error: `«${treatment.name}» exige indicar o(s) dente(s) — preencha o campo Dentes (notação FDI).`,
      };
    }

    // Cadeia: override linha > override categoria > taxa base do médico >
    // taxa do ato > default da clínica (ver lib/commissions.ts)
    const commission = resolveCommission({
      overrides: doctor.commissionOverrides,
      categoryOverrides: doctor.commissionCategoryOverrides,
      doctorRate: doctor.commissionRate,
      treatmentRate: treatment.commissionRate ?? null,
      clinicDefault: clinic.defaultDoctorCommission,
      treatmentTypeId: data.treatmentTypeId,
      category: treatment.category ?? null,
    });

    // 9.ª ronda (ponto 11): sem desconto do médico; ele altera o PVP.
    const discount: DiscountInput = null;

    // Custo direto (E6): o médico pode ajustar; vazio = custo do catálogo
    const costCents = data.costEuros ?? treatment.costCents ?? 0;

    const fin = computeLineFinancials({
      listPriceCents: data.priceEuros, // PVP em cêntimos (ver validations)
      discount,
      costCents,
      commission,
    });

    const now = new Date();
    const proc = await Procedure.create({
      clinicId: appt.clinicId, // a clínica do ato é a da consulta REAL
      patientId: appt.patientId,
      doctorId,
      treatmentTypeId: data.treatmentTypeId,
      appointmentId: appt._id,
      status: 'completed',
      nameSnapshot: treatment.name,
      categorySnapshot: treatment.category ?? null,
      ...fin,
      toothNumbers: data.toothNumbers,
      faces: data.faces, // pintam o odontograma (restauração/selante/faceta)
      notes: data.notes,
      executedAt: now,
      createdByUserId: userId, // auditoria 4: quem registou (≠ médico do ato)
    });

    // Pedidos de 04/12 (15): o item igual de um orçamento aprovado fica
    // feito — a fase do orçamento avança sozinha (best-effort)
    await advancePlanForAct({
      procedureId: String(proc._id),
      patientId: String(appt.patientId),
      treatmentTypeId: data.treatmentTypeId,
      toothNumbers: data.toothNumbers,
      userId,
    });

    const discountLabel =
      fin.discountCents > 0
        ? fin.discountMode === 'percent'
          ? `, desconto ${fin.discountPct}%`
          : `, desconto ${(fin.discountCents / 100).toFixed(2)} €`
        : '';
    await logAudit({
      userId,
      action: 'create',
      entityType: 'Procedure',
      entityId: String(proc._id),
      patientId: String(appt.patientId),
      clinicId: String(appt.clinicId),
      summary: `Ato registado: ${treatment.name} (PVP ${(fin.listPriceCents / 100).toFixed(2)} €${discountLabel} → ${(fin.priceCents / 100).toFixed(2)} €; custo ${(fin.costCents / 100).toFixed(2)} €; comissão ${(fin.commissionCents / 100).toFixed(2)} €)`,
    });

    // Recall automático se o ato tem recallIntervalMonths (best-effort:
    // nunca reverte o registo do ato; clinicId = clínica do ato)
    await spawnRecallForProcedure({
      procedureId: String(proc._id),
      clinicId: String(appt.clinicId),
      patientId: String(appt.patientId),
      doctorId,
      treatmentTypeId: data.treatmentTypeId,
      executedAt: now,
    });

    // Validação 12/12/2026: produção do médico mudou → "O meu mês" recalcula já
    expireDoctorMonthFinance(String(doctorId));
    revalidatePath(`/doutor/consulta/${data.appointmentId}`);
    revalidatePath(`/doutor/pacientes/${String(appt.patientId)}/odontograma`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// ANULAR ATO — never delete; só atos ainda não faturados
// -----------------------------------------------------------------------------
export async function voidProcedureAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const parsed = voidProcedureSchema.safeParse({
      procedureId: formData.get('procedureId'),
      reason: formData.get('reason'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }

    // 6.ª ronda/03 (Victor, nov. 2026): "Médico e gestão podem corrigir
    // lançamentos errados (tratamento errado ou dente errado). A receção
    // não corrige lançamentos clínicos." Médico: só os seus; gestão: todos.
    const session = await getVerifiedSession(['doctor', 'admin']);
    const isAdmin = session?.user?.role === 'admin';
    if (!session?.user?.id || (!isAdmin && !session.user.doctorId)) {
      return { error: 'Sem permissões.' };
    }
    await dbConnect();

    const proc = await Procedure.findById(parsed.data.procedureId);
    if (!proc) return { error: 'Ato não encontrado.' };
    if (!isAdmin && String(proc.doctorId) !== session.user.doctorId) {
      return { error: 'Este ato não lhe pertence.' };
    }
    if (proc.status === 'void') return { success: true }; // idempotente
    if (proc.status === 'invoiced' || proc.invoiceId) {
      return {
        error:
          'Ato já faturado — a anulação faz-se pela fatura (nota de crédito).',
      };
    }

    const voidedAt = new Date();
    proc.set('status', 'void');
    proc.set('voidedAt', voidedAt);
    proc.set('voidedByUserId', session.user.id);
    proc.set('voidReason', parsed.data.reason);
    await proc.save();

    // Ato de mês já FECHADO (já pago ao médico) → estorno a negativo no mês
    // corrente. No próprio mês não há ajuste: o ato sai da produção.
    // (regra em lib/commission-accounting.ts)
    let adjusted = false;
    if (needsAdjustmentOnVoid(proc.executedAt, voidedAt)) {
      await createVoidAdjustment({
        proc,
        reason: 'procedure-void',
        invoiceId: null,
        effectiveAt: voidedAt,
        userId: session.user.id,
        note: parsed.data.reason,
      });
      adjusted = true;
    }

    await logAudit({
      userId: session.user.id,
      action: 'update',
      entityType: 'Procedure',
      entityId: String(proc._id),
      patientId: String(proc.patientId),
      clinicId: String(proc.clinicId),
      summary: `Ato anulado${isAdmin ? ' pela gestão' : ''}: ${proc.nameSnapshot} — ${parsed.data.reason}${adjusted ? ' (estorno de comissão lançado no mês corrente)' : ''}`,
    });

    // Ato anulado não deve convidar ninguém: fecha o ciclo de recall que
    // este ato originou (best-effort)
    await cancelRecallForProcedure(String(proc._id));

    // Se a consulta já tinha sido concluída (stock consumido), devolve os
    // materiais — estorno pelos movimentos REAIS, idempotente, best-effort
    await reverseStockForProcedure({
      procedureId: String(proc._id),
      userId: session.user.id,
      reason: parsed.data.reason,
    });

    // Auditoria 12/12/2026: produção/estornos do médico recalculam já
    expireAllDoctorsMonthFinance();
    if (proc.appointmentId) {
      revalidatePath(`/doutor/consulta/${String(proc.appointmentId)}`);
    }
    revalidatePath(`/admin/pacientes/${String(proc.patientId)}/odontograma`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// NOTA CLÍNICA — append-only na ficha (ClinicalRecord lazy 1:1)
// -----------------------------------------------------------------------------
export async function addClinicalNoteAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const parsed = addClinicalNoteSchema.safeParse({
      appointmentId: formData.get('appointmentId'),
      text: formData.get('text'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }

    const { appt, userId, doctorId } = await requireOwnAppointment(
      parsed.data.appointmentId,
    );

    // Ficha clínica criada lazy no primeiro toque clínico do paciente
    await ClinicalRecord.updateOne(
      { patientId: appt.patientId },
      {
        $setOnInsert: { patientId: appt.patientId },
        $push: {
          notes: {
            doctorId,
            appointmentId: appt._id,
            text: parsed.data.text,
            createdAt: new Date(),
          },
        },
      },
      { upsert: true },
    );

    await logAudit({
      userId,
      action: 'create',
      entityType: 'ClinicalRecord',
      patientId: String(appt.patientId),
      clinicId: String(appt.clinicId),
      summary: 'Nota clínica registada em consulta',
    });

    revalidatePath(`/doutor/consulta/${parsed.data.appointmentId}`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// CONCLUIR CONSULTA — in-progress → completed (+ nota final opcional)
// -----------------------------------------------------------------------------
export async function completeConsultationAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const parsed = completeConsultationSchema.safeParse({
      appointmentId: formData.get('appointmentId'),
      finalNote: formData.get('finalNote'),
      followUpAnswer: formData.get('followUpAnswer'),
      followUpReason: formData.get('followUpReason'),
      followUpMinutes: formData.get('followUpMinutes'),
      followUpNote: formData.get('followUpNote'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }

    const { appt, userId, doctorId } = await requireOwnAppointment(
      parsed.data.appointmentId,
    );
    if (appt.status === 'completed') return { success: true }; // idempotente
    if (appt.status !== 'in-progress') {
      return { error: 'Só é possível concluir uma consulta em curso.' };
    }
    // Ponto 35 (Giulia, 27/11): a pergunta é obrigatória para concluir
    const follow = parseFollowUp({
      answer: parsed.data.followUpAnswer,
      reason: parsed.data.followUpReason,
      minutes: parsed.data.followUpMinutes,
      note: parsed.data.followUpNote,
    });
    if ('error' in follow) return { error: follow.error };

    appt.set('status', 'completed');
    appt.set('completedAt', new Date());
    appt.set('followUp', { ...follow.followUp, answeredAt: new Date() });
    await appt.save();

    if (parsed.data.finalNote) {
      await ClinicalRecord.updateOne(
        { patientId: appt.patientId },
        {
          $setOnInsert: { patientId: appt.patientId },
          $push: {
            notes: {
              doctorId,
              appointmentId: appt._id,
              text: parsed.data.finalNote,
              createdAt: new Date(),
            },
          },
        },
        { upsert: true },
      );
    }

    const actsCount = await Procedure.countDocuments({
      appointmentId: appt._id,
      status: 'completed',
    });

    await logAudit({
      userId,
      action: 'update',
      entityType: 'Appointment',
      entityId: String(appt._id),
      patientId: String(appt.patientId),
      clinicId: String(appt.clinicId),
      summary: `Consulta concluída (${actsCount} ato${actsCount === 1 ? '' : 's'})`,
    });

    // Stock por LOCAL (set/2026, pedido da Isabel): a consulta NUNCA dá
    // baixa de stock. O consumo apura-se por contagem no gabinete
    // (lib/stock-locations.ts). A BOM é só consumo TEÓRICO para a variância.

    revalidatePath(`/doutor/consulta/${parsed.data.appointmentId}`);
    // Auditoria 12/12/2026: "O meu mês" do médico recalcula já (cache curta)
    expireDoctorMonthFinance(String(doctorId));
    revalidatePath('/doutor/dashboard');
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// ATUALIZAR ANAMNESE — secção estruturada da ficha (substituição integral)
// -----------------------------------------------------------------------------
export async function updateAnamnesisAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const parsed = updateAnamnesisSchema.safeParse({
      patientId: formData.get('patientId'),
      allergies: formData.get('allergies'),
      currentMedications: formData.get('currentMedications'),
      systemicConditions: formData.get('systemicConditions'),
      smoker: formData.get('smoker'),
      anamnesisNotes: formData.get('anamnesisNotes'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }
    const data = parsed.data;

    const { userId, doctorId } = await requireDoctorWithPatient(data.patientId);

    // Auditoria 12/12/2026 (P0 · A e B): revisão obrigatória — se outra
    // pessoa gravou a anamnese depois de o médico abrir a ficha, recusa-se.
    // É AQUI (ação explícita do médico) que um alerta ativo pode sair; fica
    // registado o que saiu e o que entrou.
    const baseRevision = parseBaseRevision(formData.get('anamnesisRevision'));
    if (baseRevision == null) return { error: ANAMNESIS_STALE_PAGE_MESSAGE };

    const now = new Date();
    const confirmed: AlertSet = {
      allergies: data.allergies,
      medications: data.currentMedications,
      conditions: data.systemicConditions.map(c => ({
        condition: c.condition,
        detail: c.detail ?? null,
      })),
    };
    let result;
    try {
      result = await writeAnamnesisRevision({
        patientId: data.patientId,
        baseRevision,
        kind: 'clinical-summary',
        author: { userId, role: 'doctor', doctorId: String(doctorId) },
        build: current => ({
          set: {
            allergies: confirmed.allergies,
            currentMedications: confirmed.medications,
            systemicConditions: confirmed.conditions,
            smoker: data.smoker,
            anamnesisNotes: data.anamnesisNotes,
            anamnesisUpdatedAt: now,
            anamnesisUpdatedBy: doctorId,
            confirmedAlerts: {
              allergies: confirmed.allergies,
              medications: confirmed.medications,
              conditions: confirmed.conditions,
              confirmedAt: now,
              confirmedByDoctorId: doctorId,
            },
          },
          extra: alertsDiff(
            activeAlertsOf(current as Parameters<typeof activeAlertsOf>[0]),
            confirmed,
          ),
        }),
      });
    } catch (e) {
      if (e instanceof AnamnesisConflictError) return { error: e.message };
      throw e;
    }
    const removed = describeAlertSet(result.extra.removed);
    const added = describeAlertSet(result.extra.added);

    await logAudit({
      userId,
      action: 'update',
      entityType: 'ClinicalRecord',
      patientId: data.patientId,
      summary: `Anamnese atualizada (${data.allergies.length} alergia${data.allergies.length === 1 ? '' : 's'}, ${data.systemicConditions.length} condição${data.systemicConditions.length === 1 ? '' : 'ões'}) · revisão ${result.revision}${added ? ` · acrescentado: ${added}` : ''}${removed ? ` · REMOVIDO pelo médico: ${removed}` : ''}`,
    });

    revalidatePath(`/doutor/pacientes/${data.patientId}`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// GRAVAR ODONTOGRAMA — nova VERSÃO (snapshot completo; versões antigas
// nunca se alteram — histórico "como estava em janeiro")
// -----------------------------------------------------------------------------
export async function saveOdontogramAction(
  _prev: ConsultationActionState,
  formData: FormData,
): Promise<ConsultationActionState> {
  try {
    const parsed = saveOdontogramSchema.safeParse({
      patientId: formData.get('patientId'),
      teeth: formData.get('teeth'),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
    }
    const data = parsed.data;

    const { userId, doctorId } = await requireDoctorWithPatient(data.patientId);

    // Versão sequencial otimista com retry E11000 (índice único
    // {patientId, version}) — mesmo padrão do processNumber dos pacientes
    let saved = false;
    let version = 0;
    for (let attempt = 0; attempt < 3 && !saved; attempt++) {
      const latest = await Odontogram.findOne({ patientId: data.patientId })
        .sort({ version: -1 })
        .select('version')
        .lean();
      version = (latest?.version ?? 0) + 1;
      try {
        await Odontogram.create({
          patientId: data.patientId,
          version,
          teeth: data.teeth,
          updatedBy: doctorId,
          appointmentId: null,
        });
        saved = true;
      } catch (err) {
        const isDup =
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code?: number }).code === 11000;
        if (!isDup) throw err;
        // colisão de versão (gravação concorrente) → reler e tentar de novo
      }
    }
    if (!saved) return { error: 'Conflito ao gravar — tente novamente.' };

    await logAudit({
      userId,
      action: 'update',
      entityType: 'Odontogram',
      patientId: data.patientId,
      summary: `Odontograma v${version} gravado (${data.teeth.length} dente${data.teeth.length === 1 ? '' : 's'} assinalado${data.teeth.length === 1 ? '' : 's'})`,
    });

    revalidatePath(`/doutor/pacientes/${data.patientId}/odontograma`);
    return { success: true };
  } catch (e) {
    return fail(e);
  }
}

// -----------------------------------------------------------------------------
// Pedidos de 04/12 (15): ato registado na consulta = item do orçamento feito
// -----------------------------------------------------------------------------
async function advancePlanForAct(input: {
  procedureId: string;
  patientId: string;
  treatmentTypeId: string;
  toothNumbers: (string | number)[];
  userId: string;
}): Promise<void> {
  // Auditoria de 10/12/2026 (P1): tudo numa TRANSAÇÃO (o Atlas é replica set;
  // a cobrança e a agenda já usam transações). Ou fica tudo — ato planeado
  // anulado, ato feito ligado ao orçamento, item a apontar para ele, estado
  // do orçamento — ou nada. Dois atos ao mesmo tempo no mesmo orçamento: o
  // MongoDB deteta o conflito e o withTransaction repete com dados frescos
  // (antes, o estado do orçamento podia voltar para trás). Uma falha não
  // impede o registo do ato (best-effort), mas fica registada.
  const session = await mongoose.startSession();
  let linked: { planId: string; plannedId: string; planStatus: string } | null = null;
  try {
    await session.withTransaction(async () => {
      linked = null;
      const plans = await TreatmentPlan.find({
        patientId: input.patientId,
        status: { $in: ['approved', 'in-progress'] },
        'items.treatmentTypeId': input.treatmentTypeId,
      })
        .select('_id status items')
        .session(session)
        .lean();
      if (plans.length === 0) return;
      const itemProcIds = plans.flatMap(p =>
        (p.items ?? []).flatMap(i => (i.procedureId ? [String(i.procedureId)] : [])),
      );
      const planned = await Procedure.find({ _id: { $in: itemProcIds }, status: 'planned' })
        .select('_id')
        .session(session)
        .lean();
      const plannedIds = new Set(planned.map(p => String(p._id)));
      const candidates = plans.flatMap(p =>
        (p.items ?? [])
          .filter(i => i.procedureId && plannedIds.has(String(i.procedureId)))
          .map(i => ({
            procedureId: String(i.procedureId),
            planId: String(p._id),
            treatmentTypeId: String(i.treatmentTypeId),
            toothNumbers: ((i.toothNumbers ?? []) as unknown as (string | number)[]),
            phase: Number(i.phase ?? 1),
          })),
      );
      const pick = pickPlanItemForAct(candidates, {
        treatmentTypeId: input.treatmentTypeId,
        toothNumbers: input.toothNumbers,
      });
      if (!pick) return;

      // O ato 'planned' do orçamento sai (nunca foi executado: sem
      // executedAt, não conta na produção); o item passa a apontar para o ato
      // feito na consulta. Condicional: se outro ato já o consumiu, nada muda.
      const res = await Procedure.updateOne(
        { _id: pick.procedureId, status: 'planned' },
        {
          $set: {
            status: 'void',
            voidedAt: new Date(),
            voidedByUserId: input.userId,
            voidReason: `Feito na consulta (ato ${input.procedureId})`,
          },
        },
        { session },
      );
      if (res.modifiedCount !== 1) return;
      const done = await Procedure.updateOne(
        { _id: input.procedureId, treatmentPlanId: null },
        { $set: { treatmentPlanId: pick.planId } },
        { session },
      );
      if (done.modifiedCount !== 1) throw new Error('ato feito já ligado a um orçamento');
      const item = await TreatmentPlan.updateOne(
        { _id: pick.planId, 'items.procedureId': new mongoose.Types.ObjectId(pick.procedureId) },
        { $set: { 'items.$.procedureId': new mongoose.Types.ObjectId(input.procedureId) } },
        { session },
      );
      if (item.modifiedCount !== 1) throw new Error('item do orçamento não encontrado');
      const stillPlanned = await Procedure.countDocuments({
        treatmentPlanId: pick.planId,
        status: 'planned',
      }).session(session);
      const plan = plans.find(p => String(p._id) === pick.planId)!;
      const planStatus = stillPlanned === 0 ? 'completed' : plan.status === 'approved' ? 'in-progress' : plan.status;
      if (planStatus !== plan.status)
        await TreatmentPlan.updateOne(
          { _id: pick.planId },
          { $set: { status: planStatus, ...(planStatus === 'completed' ? { completedAt: new Date() } : {}) } },
          { session },
        );
      linked = { planId: pick.planId, plannedId: pick.procedureId, planStatus };
    });
  } catch (e) {
    console.error(
      '[advancePlanForAct] FALHOU — orçamento por avançar (nada ficou a meio)',
      JSON.stringify({
        procedureId: input.procedureId,
        patientId: input.patientId,
        treatmentTypeId: input.treatmentTypeId,
        erro: e instanceof Error ? e.message : String(e),
      }),
    );
  } finally {
    await session.endSession();
  }
  const l = linked as { planId: string; plannedId: string; planStatus: string } | null;
  if (l)
    await logAudit({
      userId: input.userId,
      action: 'update',
      entityType: 'TreatmentPlan',
      entityId: l.planId,
      patientId: input.patientId,
      summary: `Orçamento: item feito na consulta (ato ${input.procedureId} substitui o planeado ${l.plannedId}) — orçamento ${l.planStatus}`,
    });
}
