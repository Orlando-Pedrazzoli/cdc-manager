// 📄 src/actions/signature-requests.ts
// =============================================================================
// CDC Clínicas — Server Actions: tablet de assinatura (3.ª reunião, out/2026)
// -----------------------------------------------------------------------------
// DUAS portas para o mesmo núcleo (src/lib/signing.ts):
//
// · LADO DA RECEÇÃO (sessão NextAuth, admin/receção/médico)
//   - listTabletsAction              → clínicas com tablet ligado
//   - createGdprSignatureRequestAction / createTemplateSignatureRequestAction
//   - getSignatureRequestStatusAction (polling de 3 s no modal)
//   - cancelSignatureRequestAction
//   - linkTabletAction / unlinkTabletAction (admin — Configurações → Clínicas)
//
// · LADO DO TABLET (cookie de dispositivo, SEM sessão — ver src/lib/kiosk.ts)
//   - kioskStateAction               → clínica + pedido pendente mais antigo
//   - kioskSignAction                → assina → Document gerado
//   O tablet nunca recebe mais do que o pedido que está a mostrar.
// =============================================================================

'use server';

import mongoose from 'mongoose';
import { revalidatePath } from 'next/cache';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import { logAudit } from '@/lib/audit';
import Clinic from '@/models/Clinic';
import Patient from '@/models/Patient';
import Appointment from '@/models/Appointment';
import Doctor from '@/models/Doctor';
import User from '@/models/User';
import DocumentTemplate from '@/models/DocumentTemplate';
import { templateIssueBlock } from '@/lib/template-access';
import SignatureRequest, {
  SIGNATURE_REQUEST_TTL_MS,
  type SignatureRequestStatus,
} from '@/models/SignatureRequest';
import { getOrganization } from '@/models/Organization';
import { gdprConsentText } from '@/lib/domain';
import { isTimeLockedKind } from '@/lib/data/document-templates';
import { clinicBadge } from '@/lib/branding';
import { defaultClinicForPost } from '@/lib/post-clinic';
import {
  finalizeGdprConsent,
  finalizeIssuedDocument,
  validateSignatureDataUrl,
} from '@/lib/signing';
import { getKioskClinic, newKioskToken } from '@/lib/kiosk';

const OID = /^[0-9a-fA-F]{24}$/;
type StaffRole = 'admin' | 'receptionist' | 'doctor';

async function requireStaff(): Promise<{
  userId: string;
  role: StaffRole;
  doctorId: string | null;
  clinicIds: string[];
} | null> {
  const session = await auth();
  const role = session?.user?.role;
  if (
    !session?.user?.id ||
    (role !== 'admin' && role !== 'receptionist' && role !== 'doctor')
  )
    return null;

  await dbConnect();
  const user = await User.findById(session.user.id)
    .select('role status doctorId clinicIds')
    .lean();
  if (!user || user.status !== 'active' || user.role !== role) return null;

  return {
    userId: String(user._id),
    role,
    doctorId: user.doctorId ? String(user.doctorId) : null,
    clinicIds: (user.clinicIds ?? []).map(id => String(id)),
  };
}

async function canAccessSignatureClinic(
  staff: NonNullable<Awaited<ReturnType<typeof requireStaff>>>,
  clinicId: string,
  patientId?: string,
): Promise<boolean> {
  if (staff.role === 'admin') return true;
  if (staff.role === 'receptionist') {
    return staff.clinicIds.length === 0 || staff.clinicIds.includes(clinicId);
  }
  if (!staff.doctorId) return false;
  const doctorWorksHere = await Doctor.exists({
    _id: staff.doctorId,
    active: true,
    'clinicSchedules.clinicId': clinicId,
  });
  if (!doctorWorksHere) return false;
  if (!patientId) return true;
  return Boolean(await Appointment.exists({
    doctorId: staff.doctorId,
    clinicId,
    patientId,
  }));
}

/** Pendentes cuja validade passou → 'expired' (chamado antes de ler filas) */
async function sweepExpired(clinicId?: string) {
  await SignatureRequest.updateMany(
    {
      status: 'pending',
      expiresAt: { $lt: new Date() },
      ...(clinicId ? { clinicId } : {}),
    },
    { $set: { status: 'expired' } },
  );
}

// =============================================================================
// LADO DA RECEÇÃO
// =============================================================================

export interface TabletOption {
  clinicId: string;
  label: string;
  color: string;
  /** Primeiro dia/11: clínica deste posto (ou o Colombo) — vem escolhida */
  preferred?: boolean;
}

/** Clínicas ativas com tablet ligado — alimenta o botão "Enviar para o tablet" */
export async function listTabletsAction(): Promise<TabletOption[]> {
  const staff = await requireStaff();
  if (!staff) return [];
  const clinicFilter: Record<string, unknown> = {};
  if (staff.role === 'receptionist' && staff.clinicIds.length > 0) {
    clinicFilter._id = { $in: staff.clinicIds };
  } else if (staff.role === 'doctor') {
    if (!staff.doctorId) return [];
    const doctor = await Doctor.findOne({ _id: staff.doctorId, active: true })
      .select('clinicSchedules.clinicId')
      .lean();
    const ids = (doctor?.clinicSchedules ?? []).map(s => String(s.clinicId));
    if (ids.length === 0) return [];
    clinicFilter._id = { $in: ids };
  }
  const clinics = await Clinic.find({
    isActive: true,
    kioskToken: { $ne: null },
    ...clinicFilter,
  })
    .select('slug name shortName color isDefault')
    .sort({ slug: 1 })
    .lean();
  const preferred = await defaultClinicForPost(clinics);
  return clinics.map((c, i) => {
    const b = clinicBadge(c, i);
    return {
      clinicId: String(c._id),
      label: b.label,
      color: b.fg,
      preferred: preferred ? String(preferred._id) === String(c._id) : false,
    };
  });
}

export interface SignatureRequestState {
  id: string;
  status: SignatureRequestStatus;
  documentId: string | null;
  lastError: string | null;
}

export async function createGdprSignatureRequestAction(input: {
  patientId: string;
  clinicId: string;
}): Promise<{ error?: string; request?: SignatureRequestState }> {
  try {
    const staff = await requireStaff();
    if (!staff || staff.role === 'doctor') return { error: 'Sem permissões.' };
    if (!OID.test(input.patientId) || !OID.test(input.clinicId))
      return { error: 'Dados inválidos.' };
    await dbConnect();
    const [patient, clinic, org] = await Promise.all([
      Patient.findById(input.patientId).select('name status').lean(),
      Clinic.findOne({ _id: input.clinicId, isActive: true })
        .select('+kioskToken')
        .lean(),
      getOrganization(),
    ]);
    if (!patient || patient.status !== 'active')
      return { error: 'Paciente não encontrado ou inativo.' };
    if (!clinic?.kioskToken)
      return { error: 'Esta clínica não tem tablet ligado.' };
    if (!(await canAccessSignatureClinic(staff, input.clinicId)))
      return { error: 'Sem permissões para esta clínica.' };

    // Um pedido pendente por paciente+tipo nesta clínica: reenviar substitui o anterior
    await SignatureRequest.updateMany(
      { clinicId: clinic._id, patientId: patient._id, kind: 'gdpr', status: 'pending' },
      { $set: { status: 'cancelled', cancelledAt: new Date() } },
    );
    const req = await SignatureRequest.create({
      clinicId: clinic._id,
      patientId: patient._id,
      patientName: patient.name,
      kind: 'gdpr',
      title: 'Consentimento RGPD',
      body: gdprConsentText(org),
      requestedByUserId: staff.userId,
      expiresAt: new Date(Date.now() + SIGNATURE_REQUEST_TTL_MS),
    });
    return {
      request: {
        id: String(req._id),
        status: 'pending',
        documentId: null,
        lastError: null,
      },
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

export async function createTemplateSignatureRequestAction(input: {
  templateId: string;
  patientId: string;
  clinicId: string;
  title: string;
  body: string;
  visibleToPatient: boolean;
}): Promise<{ error?: string; request?: SignatureRequestState }> {
  try {
    const staff = await requireStaff();
    if (!staff) return { error: 'Sem permissões.' };
    if (
      !OID.test(input.templateId) ||
      !OID.test(input.patientId) ||
      !OID.test(input.clinicId)
    )
      return { error: 'Dados inválidos.' };
    const title = input.title.trim().slice(0, 120);
    const body = input.body.replace(/\r/g, '').trim();
    if (title.length < 3 || body.length < 10)
      return { error: 'Título ou texto em falta.' };
    await dbConnect();
    const [patient, clinic, t] = await Promise.all([
      Patient.findById(input.patientId).select('name status').lean(),
      Clinic.findOne({ _id: input.clinicId, isActive: true })
        .select('+kioskToken')
        .lean(),
      DocumentTemplate.findById(input.templateId)
        .select('active allowStaff restrictedToDoctors allowedDoctorIds title kind')
        .lean(),
    ]);
    if (!patient || patient.status !== 'active')
      return { error: 'Paciente não encontrado ou inativo.' };
    if (!clinic?.kioskToken)
      return { error: 'Esta clínica não tem tablet ligado.' };
    if (!(await canAccessSignatureClinic(staff, input.clinicId, input.patientId)))
      return { error: 'Sem permissões para este paciente nesta clínica.' };
    if (!t || !t.active) return { error: 'Modelo indisponível.' };
    // 9.ª ronda (c): mesma regra da emissão ao balcão (receção só allowStaff;
    // médico fora da lista de um modelo restrito não o usa)
    const block = templateIssueBlock(t, {
      role: staff.role,
      doctorId: staff.role === 'doctor' ? staff.doctorId : null,
    });
    if (block) return { error: block };
    // 9.ª ronda/20: o texto destes comprovativos é feito no servidor com as
    // horas registadas; pelo tablet viajaria o texto do browser
    if (isTimeLockedKind(t.kind))
      return {
        error: 'Os comprovativos de presença emitem-se diretamente, sem tablet.',
      };

    const req = await SignatureRequest.create({
      clinicId: clinic._id,
      patientId: patient._id,
      patientName: patient.name,
      kind: 'template',
      templateId: t._id,
      doctorId: staff.role === 'doctor' ? staff.doctorId : null,
      visibleToPatient: input.visibleToPatient,
      title,
      body,
      requestedByUserId: staff.userId,
      expiresAt: new Date(Date.now() + SIGNATURE_REQUEST_TTL_MS),
    });
    return {
      request: {
        id: String(req._id),
        status: 'pending',
        documentId: null,
        lastError: null,
      },
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

/** Polling do modal da receção (3 s) */
export async function getSignatureRequestStatusAction(
  id: string,
): Promise<{ error?: string; request?: SignatureRequestState }> {
  try {
    const staff = await requireStaff();
    if (!staff) return { error: 'Sem permissões.' };
    if (!OID.test(id)) return { error: 'Pedido inválido.' };
    await dbConnect();
    const r = await SignatureRequest.findById(id)
      .select('status documentId lastError patientId clinicId doctorId')
      .lean();
    if (!r) return { error: 'Pedido não encontrado.' };
    if (!(await canAccessSignatureClinic(staff, String(r.clinicId), String(r.patientId))))
      return { error: 'Pedido não encontrado.' };
    if (staff.role === 'doctor' && String(r.doctorId ?? '') !== staff.doctorId)
      return { error: 'Pedido não encontrado.' };
    await sweepExpired(String(r.clinicId));
    if (r.status === 'signed') {
      // A ficha do paciente mostra o novo documento sem F5
      revalidatePath(`/admin/pacientes/${String(r.patientId)}`);
      revalidatePath(`/doutor/pacientes/${String(r.patientId)}`);
    }
    return {
      request: {
        id,
        status: r.status as SignatureRequestStatus,
        documentId: r.documentId ? String(r.documentId) : null,
        lastError: r.lastError ?? null,
      },
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

export async function cancelSignatureRequestAction(
  id: string,
): Promise<{ error?: string }> {
  try {
    const staff = await requireStaff();
    if (!staff) return { error: 'Sem permissões.' };
    if (!OID.test(id)) return { error: 'Pedido inválido.' };
    await dbConnect();
    const request = await SignatureRequest.findById(id)
      .select('clinicId patientId doctorId')
      .lean();
    if (!request) return { error: 'Pedido não encontrado.' };
    if (!(await canAccessSignatureClinic(staff, String(request.clinicId), String(request.patientId))))
      return { error: 'Pedido não encontrado.' };
    if (staff.role === 'doctor' && String(request.doctorId ?? '') !== staff.doctorId)
      return { error: 'Pedido não encontrado.' };
    await SignatureRequest.updateOne(
      { _id: id, status: 'pending', clinicId: request.clinicId },
      { $set: { status: 'cancelled', cancelledAt: new Date() } },
    );
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

// --- Admin: ligar / desligar o tablet de uma clínica ---------------------------

export async function linkTabletAction(
  clinicId: string,
): Promise<{ error?: string; url?: string }> {
  try {
    const staff = await requireStaff();
    if (!staff || staff.role !== 'admin') return { error: 'Sem permissões.' };
    if (!OID.test(clinicId)) return { error: 'Clínica inválida.' };
    await dbConnect();
    const token = newKioskToken();
    const r = await Clinic.updateOne(
      { _id: clinicId, isActive: true },
      { $set: { kioskToken: token, kioskTokenAt: new Date() } },
    );
    if (!r.matchedCount) return { error: 'Clínica não encontrada.' };
    await logAudit({
      userId: staff.userId,
      action: 'update',
      entityType: 'Clinic',
      entityId: clinicId,
      clinicId,
      summary: 'Tablet de assinatura ligado (novo token)',
      changedFields: ['kioskToken'],
    });
    revalidatePath('/admin/configuracoes');
    return { url: `/quiosque/ligar/${token}` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

export async function unlinkTabletAction(
  clinicId: string,
): Promise<{ error?: string }> {
  try {
    const staff = await requireStaff();
    if (!staff || staff.role !== 'admin') return { error: 'Sem permissões.' };
    if (!OID.test(clinicId)) return { error: 'Clínica inválida.' };
    await dbConnect();
    await Clinic.updateOne(
      { _id: clinicId },
      { $set: { kioskToken: null, kioskTokenAt: null } },
    );
    await logAudit({
      userId: staff.userId,
      action: 'update',
      entityType: 'Clinic',
      entityId: clinicId,
      clinicId,
      summary: 'Tablet de assinatura desligado',
      changedFields: ['kioskToken'],
    });
    revalidatePath('/admin/configuracoes');
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}

// =============================================================================
// LADO DO TABLET (cookie de dispositivo)
// =============================================================================

export interface KioskState {
  linked: boolean;
  clinic: { name: string; label: string; color: string } | null;
  org: { name: string; logoUrl: string | null } | null;
  request: {
    id: string;
    patientName: string;
    title: string;
    body: string;
    kind: 'gdpr' | 'template';
  } | null;
}

/** Polling do tablet (3 s): o pedido pendente mais antigo da sua clínica */
export async function kioskStateAction(): Promise<KioskState> {
  await dbConnect();
  const clinic = await getKioskClinic();
  if (!clinic) return { linked: false, clinic: null, org: null, request: null };
  await sweepExpired(String(clinic._id));
  const [org, r] = await Promise.all([
    getOrganization(),
    SignatureRequest.findOne({ clinicId: clinic._id, status: 'pending' })
      .sort({ createdAt: 1 })
      .select('patientName title body kind')
      .lean(),
  ]);
  const badge = clinicBadge(clinic);
  return {
    linked: true,
    clinic: { name: clinic.name, label: badge.label, color: badge.fg },
    org: { name: org.name, logoUrl: org.logoUrl ?? null },
    request: r
      ? {
          id: String(r._id),
          patientName: r.patientName,
          title: r.title,
          body: r.body,
          kind: r.kind as 'gdpr' | 'template',
        }
      : null,
  };
}

export async function kioskSignAction(input: {
  requestId: string;
  signatureDataUrl: string;
}): Promise<{ error?: string; ok?: true }> {
  try {
    await dbConnect();
    const clinic = await getKioskClinic();
    if (!clinic) return { error: 'Tablet não ligado.' };
    if (!OID.test(input.requestId)) return { error: 'Pedido inválido.' };
    const v = validateSignatureDataUrl(input.signatureDataUrl);
    if (v.error) return v;

    // Só pedidos DESTA clínica, ainda pendentes e dentro da validade
    const r = await SignatureRequest.findOne({
      _id: input.requestId,
      clinicId: clinic._id,
      status: 'pending',
      expiresAt: { $gt: new Date() },
    });
    if (!r) return { error: 'Este pedido já não está disponível.' };

    const res =
      r.kind === 'gdpr'
        ? await finalizeGdprConsent({
            patientId: String(r.patientId),
            signatureDataUrl: input.signatureDataUrl,
            userId: String(r.requestedByUserId),
            via: 'tablet',
          })
        : await finalizeIssuedDocument({
            templateId: String(r.templateId),
            patientId: String(r.patientId),
            clinicId: String(r.clinicId),
            doctorId: r.doctorId ? String(r.doctorId) : null,
            title: r.title,
            body: r.body,
            signatureDataUrl: input.signatureDataUrl,
            visibleToPatient: r.visibleToPatient !== false,
            userId: String(r.requestedByUserId),
            via: 'tablet',
          });

    if (res.error) {
      r.lastError = res.error;
      await r.save();
      return { error: res.error };
    }
    r.status = 'signed';
    r.signedAt = new Date();
    r.documentId = res.documentId
      ? new mongoose.Types.ObjectId(res.documentId)
      : null;
    r.lastError = null;
    await r.save();
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erro inesperado.' };
  }
}
