// 📄 src/actions/doctors.ts
// =============================================================================
// CDC Clínicas — Server Actions: Médicos
// -----------------------------------------------------------------------------
// CRUD de médicos + conta de acesso + exceções de agenda + comissões.
// RBAC: SÓ admin — comissões e horários são informação sensível da gerência
// (a receção consulta médicos via páginas, não gere).
//
// REGRA DE OURO nas mudanças de horário/exceções: marcações existentes NUNCA
// são alteradas nem canceladas automaticamente. O sistema DETETA as marcações
// futuras que ficam fora do novo horário e devolve o aviso — decidir
// (remarcar/contactar) é trabalho humano, com o paciente ao telefone.
//
// Conta do médico: User role 'doctor' + doctorId, criada 'invited' com código
// de ativação por email — o mesmo fluxo dos pacientes. O RBAC da área
// /doutor filtra tudo por esse doctorId (cada médico só vê o seu).
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { auth } from '@/lib/auth';
import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import Doctor from '@/models/Doctor';
import User, { canOperateClinic } from '@/models/User';
import Clinic from '@/models/Clinic';
import Appointment, { BLOCKING_STATUS } from '@/models/Appointment';
import TreatmentType from '@/models/TreatmentType';
import bcrypt from 'bcryptjs';
import ActivationCode from '@/models/ActivationCode';
import { createActivationCode } from '@/lib/activation';
import {
  isValidUsername,
  normalizeUsername,
  passwordProblem,
  placeholderEmail,
} from '@/lib/username';
import { sendActivationEmail } from '@/lib/resend';
import { logAudit } from '@/lib/audit';
import { workingRangesForDate, hhmmToMin, minToHhmm } from '@/lib/availability';
import { doctorExceptionSchema } from '@/lib/validations/doctor';
import {
  doctorErrorsSummary,
  doctorFormRaw,
  validateCreateDoctor,
  validateUpdateDoctor,
  type DoctorFormErrors,
} from '@/lib/doctor-form-errors';

// -----------------------------------------------------------------------------
// Tipos de estado
// -----------------------------------------------------------------------------
export type DoctorFormState =
  | {
      error: string;
      /** Formulário do médico: o que está errado, por campo e por clínica/dia */
      formErrors?: DoctorFormErrors;
    }
  | {
      success: true;
      doctorId: string;
      /** Nº de marcações futuras que ficaram fora do novo horário */
      conflictCount?: number;
      warning?: string;
      manualCode?: string;
    }
  | undefined;

// -----------------------------------------------------------------------------
// RBAC
// -----------------------------------------------------------------------------
async function requireAdmin() {
  const session = await getVerifiedSession(['admin']);
  if (!session?.user?.id) {
    throw new Error('Apenas a administração pode gerir médicos.');
  }
  return session.user;
}

const isObjectId = (v: string) => /^[0-9a-fA-F]{24}$/.test(v);

/** Resposta de erro do formulário do médico, com o detalhe por campo */
function formError(errors: DoctorFormErrors): {
  error: string;
  formErrors: DoctorFormErrors;
} {
  return { error: doctorErrorsSummary(errors), formErrors: errors };
}

/**
 * Falha ao gravar (validação do Mongoose ou base de dados). Sem isto a
 * exceção subia e o ecrã mostrava só o erro genérico do servidor.
 */
function saveFailure(e: unknown): {
  error: string;
  formErrors: DoctorFormErrors;
} {
  console.error('[doctors] falha ao gravar o médico:', e);
  const validation =
    e instanceof Error && e.name === 'ValidationError'
      ? Object.values(
          (e as Error & { errors?: Record<string, { message?: string }> })
            .errors ?? {},
        )
          .map(x => x.message)
          .filter(Boolean)
          .join(' · ')
      : '';
  return formError({
    fields: {},
    schedule: [],
    form: validation
      ? `Não foi possível gravar: ${validation}`
      : 'Não foi possível gravar o profissional. Os dados continuam no ecrã — tente outra vez; se voltar a falhar, avise o suporte.',
  });
}

// -----------------------------------------------------------------------------
// Deteção de conflitos: marcações futuras fora do horário efetivo
// -----------------------------------------------------------------------------
const TZ = 'Europe/Lisbon';
const CONFLICT_HORIZON_DAYS = 90;

/** Instante UTC → { date: 'YYYY-MM-DD', min } na parede de Lisboa */
function utcToLisbon(d: Date): { date: string; min: number } {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(d)) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    min: (Number(p.hour) % 24) * 60 + Number(p.minute),
  };
}

/**
 * Conta as marcações bloqueantes futuras (próx. 90 dias) do médico que já
 * NÃO cabem inteiras no horário efetivo (novo horário/exceções aplicadas).
 * Só leitura — nada é alterado.
 */
async function countScheduleConflicts(doctorId: string): Promise<number> {
  const doctor = await Doctor.findById(doctorId);
  if (!doctor) return 0;

  const now = new Date();
  const horizon = new Date(now.getTime() + CONFLICT_HORIZON_DAYS * 86_400_000);
  const appts = await Appointment.find({
    doctorId: doctor._id,
    status: { $in: BLOCKING_STATUS },
    startAt: { $gte: now, $lt: horizon },
  })
    .select('startAt endAt clinicId')
    .lean();
  if (appts.length === 0) return 0;

  // Cache de clínicas e de ranges por (clinicId, date)
  const clinicIds = [...new Set(appts.map(a => String(a.clinicId)))];
  const clinics = await Clinic.find({ _id: { $in: clinicIds } });
  const clinicById = new Map(clinics.map(c => [String(c._id), c]));
  const rangeCache = new Map<string, { start: number; end: number }[]>();

  let conflicts = 0;
  for (const a of appts) {
    const clinic = clinicById.get(String(a.clinicId));
    if (!clinic) continue;
    const s = utcToLisbon(a.startAt);
    const e = utcToLisbon(a.endAt);
    const key = `${a.clinicId}|${s.date}`;
    let ranges = rangeCache.get(key);
    if (!ranges) {
      ranges = workingRangesForDate(doctor, clinic, s.date);
      rangeCache.set(key, ranges);
    }
    // Cabe inteira num intervalo? (marcações não atravessam a meia-noite)
    const fits =
      s.date === e.date && ranges.some(r => s.min >= r.start && e.min <= r.end);
    if (!fits) conflicts++;
  }
  return conflicts;
}

// -----------------------------------------------------------------------------
// Convite da conta do médico
// -----------------------------------------------------------------------------
/**
 * O email pode receber o convite deste médico? Devolve a explicação quando
 * não pode. `doctorId` null = médico ainda por criar (verificação ANTES de
 * gravar, para o aviso aparecer no campo do email e não depois de o médico
 * já existir).
 */
function inviteEmailProblem(
  existing: { role: string; status: string; doctorId?: unknown },
  doctorId: string | null,
): string | null {
  if (
    existing.role !== 'doctor' ||
    (existing.doctorId && String(existing.doctorId) !== doctorId)
  ) {
    // 1 email = 1 conta = 1 perfil (o login identifica a conta pelo
    // email e a sessão carrega UM perfil). Mensagem informativa: dizer
    // QUEM detém o email e o caminho prático — a mesma pessoa usa
    // emails distintos por perfil (ex.: profissional vs pessoal, ou
    // alias nome+clinica@gmail.com, que entrega na mesma caixa).
    const roleLabel: Record<string, string> = {
      patient: 'uma conta de PACIENTE',
      admin: 'uma conta de ADMINISTRADOR',
      receptionist: 'uma conta de RECEÇÃO',
      doctor: 'a conta de outro médico',
    };
    return `Este email já pertence a ${roleLabel[existing.role] ?? 'outra conta'}. Cada perfil precisa do seu próprio email — use o email profissional do médico (o pessoal pode ficar para a conta de paciente), ou um alias como nome+cdc@gmail.com.`;
  }
  if (existing.status === 'active') {
    return 'Este médico já tem a conta ativa.';
  }
  return null;
}

async function issueDoctorInvite(params: {
  doctorId: string;
  doctorName: string;
  email: string;
  adminUserId: string;
}): Promise<{ ok: true; manualCode?: string } | { error: string }> {
  const email = params.email.toLowerCase().trim();

  const existing = await User.findOne({ email });
  if (existing) {
    const problem = inviteEmailProblem(existing, params.doctorId);
    if (problem) return { error: problem };
    if (!existing.doctorId) {
      await User.updateOne(
        { _id: existing._id },
        { $set: { doctorId: params.doctorId } },
      );
    }
  } else {
    await User.create({
      name: params.doctorName,
      email,
      role: 'doctor',
      status: 'invited',
      doctorId: params.doctorId,
    });
  }

  const user = await User.findOne({ email }).select('_id');
  if (!user) return { error: 'Falha ao preparar a conta do médico.' };

  const { plainCode, expiresAt } = await createActivationCode({
    userId: user._id.toString(),
    purpose: 'account-activation',
    createdBy: params.adminUserId,
    sentVia: 'email',
  });
  const sent = await sendActivationEmail({
    to: email,
    name: params.doctorName,
    plainCode,
    expiresAt,
  });

  await logAudit({
    userId: params.adminUserId,
    action: 'create',
    entityType: 'ActivationCode',
    entityId: user._id.toString(),
    summary: sent.ok
      ? `Convite de conta enviado ao médico ${params.doctorName}`
      : `Convite do médico ${params.doctorName} criado; FALHA no email (${sent.error})`,
  });

  return sent.ok ? { ok: true } : { ok: true, manualCode: plainCode };
}

// -----------------------------------------------------------------------------
// CONVIDAR CONTA DE MÉDICO EXISTENTE (ficha → painel "Conta de acesso")
// -----------------------------------------------------------------------------
// A criação do médico tem o convite embutido (sendActivationInvite), mas os
// profissionais criados sem conta (ex.: seed) não tinham NENHUM caminho para
// receber acesso — esta action fecha essa lacuna reutilizando o mesmo
// issueDoctorInvite (código de uso único 7 dias, email, audit, fallback
// manual). Também serve de "reenviar" quando o convite expira/perde-se.
// O email é recebido aqui (o modelo Doctor não guarda email — vive no User).
export async function inviteDoctorAccountAction(
  doctorId: string,
  emailRaw: string,
): Promise<{ ok: true; manualCode?: string } | { error: string }> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }

  if (!/^[0-9a-fA-F]{24}$/.test(doctorId)) {
    return { error: 'Profissional inválido.' };
  }
  const email = emailRaw.toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'Indique um email válido.' };
  }

  await dbConnect();
  const doctor = await Doctor.findById(doctorId).select('name active').lean();
  if (!doctor) return { error: 'Profissional não encontrado.' };
  if (!doctor.active) {
    return { error: 'Profissional inativo — reative-o antes de dar acesso.' };
  }

  const result = await issueDoctorInvite({
    doctorId,
    doctorName: doctor.name,
    email,
    adminUserId: admin.id,
  });

  if ('ok' in result) {
    revalidatePath(`/admin/medicos/${doctorId}`);
    revalidatePath('/admin/medicos');
  }
  return result;
}

// -----------------------------------------------------------------------------
// CONTA DO MÉDICO SEM EMAIL — nome de utilizador e senha (9.ª ronda, 25/11/2026)
// -----------------------------------------------------------------------------
// Victor: "alguns médicos não querem vincular o email pessoal com a clínica".
// A gestão cria a conta já ativa, com um nome de utilizador e uma senha
// inicial entregue em mão — o mesmo que já existe para a receção desde
// 12/11 (lib/username.ts). Diferença: como o médico acede a dados clínicos,
// a conta nasce com `mustChangePassword` e ele é obrigado a escolher a sua
// senha no primeiro acesso (/primeira-senha); a gestão deixa de a conhecer.
// Um convite por email ainda pendente é substituído por esta conta.
// -----------------------------------------------------------------------------
export async function createDoctorUsernameAccountAction(
  doctorId: string,
  usernameRaw: string,
  password: string,
): Promise<{ ok: true; username: string } | { error: string }> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!/^[0-9a-fA-F]{24}$/.test(doctorId)) {
    return { error: 'Profissional inválido.' };
  }
  const username = normalizeUsername(usernameRaw ?? '');
  if (!isValidUsername(username)) {
    return {
      error:
        'Nome de utilizador inválido: 3 a 30 caracteres, só letras, números, ponto, hífen ou sublinhado (ex.: ana.silva).',
    };
  }
  const problem = passwordProblem(password ?? '');
  if (problem) return { error: problem };

  await dbConnect();
  const doctor = await Doctor.findById(doctorId).select('name active').lean();
  if (!doctor) return { error: 'Profissional não encontrado.' };
  if (!doctor.active) {
    return { error: 'Profissional inativo — reative-o antes de dar acesso.' };
  }

  const existing = await User.findOne({ doctorId, role: 'doctor' }).select(
    'status',
  );
  if (existing && existing.status !== 'invited') {
    return { error: 'Este profissional já tem uma conta de acesso.' };
  }
  const taken = await User.exists({
    $or: [{ username }, { email: placeholderEmail(username) }],
    ...(existing ? { _id: { $ne: existing._id } } : {}),
  });
  if (taken) {
    return { error: `O nome de utilizador "${username}" já existe.` };
  }

  const account = {
    name: doctor.name,
    username,
    email: placeholderEmail(username),
    status: 'active' as const,
    passwordHash: await bcrypt.hash(password, 12),
    mustChangePassword: true,
    failedLoginAttempts: 0,
    lockedUntil: null,
  };
  let userId: string;
  if (existing) {
    // convite por email que nunca foi ativado: a conta passa a ser esta
    await User.updateOne({ _id: existing._id }, { $set: account });
    await ActivationCode.deleteMany({ userId: existing._id, usedAt: null });
    userId = String(existing._id);
  } else {
    const created = await User.create({ ...account, role: 'doctor', doctorId });
    userId = String(created._id);
  }

  await logAudit({
    userId: admin.id,
    action: 'create',
    entityType: 'User',
    entityId: userId,
    summary: `Conta do médico ${doctor.name} criada com nome de utilizador (${username}), sem email`,
  });
  revalidatePath(`/admin/medicos/${doctorId}`);
  revalidatePath('/admin/medicos');
  return { ok: true, username };
}

// -----------------------------------------------------------------------------
// REPOR A SENHA DE UM MÉDICO SEM EMAIL (pela gestão)
// -----------------------------------------------------------------------------
// Só para contas com nome de utilizador: quem tem email recupera a senha
// sozinho. A senha nova volta a ser provisória (troca obrigatória no próximo
// acesso) e a conta é desbloqueada se estava bloqueada por tentativas.
// -----------------------------------------------------------------------------
export async function resetDoctorPasswordAction(
  doctorId: string,
  password: string,
): Promise<{ ok: true } | { error: string }> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!/^[0-9a-fA-F]{24}$/.test(doctorId)) {
    return { error: 'Profissional inválido.' };
  }
  const problem = passwordProblem(password ?? '');
  if (problem) return { error: problem };

  await dbConnect();
  const user = await User.findOne({ doctorId, role: 'doctor' }).select(
    'name status username',
  );
  if (!user || !user.username) {
    return {
      error:
        'Só é possível repor a senha de contas com nome de utilizador. Quem tem email recupera a senha em "Esqueci-me da password".',
    };
  }
  if (user.status !== 'active') {
    return { error: 'Conta desativada — reative o profissional primeiro.' };
  }

  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        passwordHash: await bcrypt.hash(password, 12),
        mustChangePassword: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    },
  );
  await logAudit({
    userId: admin.id,
    action: 'update',
    entityType: 'User',
    entityId: String(user._id),
    summary: `Senha do médico ${user.name} reposta pela gestão (troca obrigatória no próximo acesso)`,
    changedFields: ['passwordHash'],
  });
  revalidatePath(`/admin/medicos/${doctorId}`);
  return { ok: true };
}

// -----------------------------------------------------------------------------
// Clínicas dos horários: têm de existir e estar ativas
// -----------------------------------------------------------------------------
async function inactiveClinicError(
  schedules: { clinicId: string }[],
): Promise<DoctorFormErrors | null> {
  const clinicIds = schedules.map(s => s.clinicId);
  const active = await Clinic.find({ _id: { $in: clinicIds }, isActive: true })
    .select('_id')
    .lean();
  const activeIds = new Set(active.map(c => String(c._id)));
  const missing = clinicIds.filter(id => !activeIds.has(id));
  if (missing.length === 0) return null;
  return {
    fields: {},
    schedule: missing.map(clinicId => ({
      clinicId,
      weekday: null,
      message:
        'Esta clínica já não está ativa — recarregue a página e volte a definir os horários.',
    })),
  };
}

// -----------------------------------------------------------------------------
// CRIAR MÉDICO
// -----------------------------------------------------------------------------
export async function createDoctorAction(
  _prev: DoctorFormState,
  formData: FormData,
): Promise<DoctorFormState> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }

  const validated = validateCreateDoctor(doctorFormRaw(formData));
  if (!validated.ok) return formError(validated.errors);
  const data = validated.data;

  await dbConnect();

  // As clínicas dos horários têm de existir e estar ativas
  const clinicProblem = await inactiveClinicError(data.clinicSchedules);
  if (clinicProblem) return formError(clinicProblem);

  // Email do convite já usado por outra conta: avisar ANTES de criar o
  // médico. Antes, o médico era criado, o convite falhava e o aviso passava
  // num toast já na ficha — repetir o formulário criava um duplicado.
  if (data.sendActivationInvite && data.email) {
    const existing = await User.findOne({ email: data.email })
      .select('role status doctorId')
      .lean();
    const problem = existing ? inviteEmailProblem(existing, null) : null;
    if (problem) {
      return formError({ fields: { email: problem }, schedule: [] });
    }
  }

  let doctor;
  try {
    doctor = await Doctor.create({
      name: data.name,
      fullName: data.fullName ?? null,
      licenseNumber: data.licenseNumber,
      birthDate: data.birthDate
        ? new Date(`${data.birthDate}T12:00:00Z`)
        : null,
      specialties: data.specialties,
      clinicSchedules: data.clinicSchedules,
      commissionRate: data.commissionRate,
      monthlyGoalCents: data.monthlyGoalCents,
      color: data.color,
      active: true,
    });
  } catch (e) {
    return saveFailure(e);
  }

  await logAudit({
    userId: admin.id,
    action: 'create',
    entityType: 'Doctor',
    entityId: doctor._id.toString(),
    summary: `Médico criado: ${data.name}`,
  });

  let warning: string | undefined;
  let manualCode: string | undefined;
  if (data.sendActivationInvite && data.email) {
    const invite = await issueDoctorInvite({
      doctorId: doctor._id.toString(),
      doctorName: data.name,
      email: data.email,
      adminUserId: admin.id,
    });
    if ('error' in invite) {
      warning = invite.error;
    } else if (invite.manualCode) {
      manualCode = invite.manualCode;
      warning = 'O email do convite falhou — envie o código manualmente.';
    }
  }

  revalidatePath('/admin/medicos');
  revalidatePath('/admin/agenda');
  return {
    success: true,
    doctorId: doctor._id.toString(),
    warning,
    manualCode,
  };
}

// -----------------------------------------------------------------------------
// ATUALIZAR MÉDICO (dados + horários; deteta conflitos após mudança)
// -----------------------------------------------------------------------------
export async function updateDoctorAction(
  doctorId: string,
  _prev: DoctorFormState,
  formData: FormData,
): Promise<DoctorFormState> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!isObjectId(doctorId)) return { error: 'Médico inválido.' };

  const validated = validateUpdateDoctor(doctorFormRaw(formData));
  if (!validated.ok) return formError(validated.errors);
  const data = validated.data;

  await dbConnect();
  const doctor = await Doctor.findById(doctorId);
  if (!doctor) return { error: 'Médico não encontrado.' };

  const schedulesChanged = data.clinicSchedules !== undefined;
  if (schedulesChanged) {
    const clinicProblem = await inactiveClinicError(data.clinicSchedules!);
    if (clinicProblem) return formError(clinicProblem);
  }

  const $set: Record<string, unknown> = {};
  const changed: string[] = [];
  const map: Record<string, unknown> = {
    name: data.name,
    // undefined = o formulário não trouxe o campo → não mexe
    fullName: data.fullName,
    licenseNumber: data.licenseNumber,
    // undefined = o formulário não trouxe o campo → não mexe
    birthDate:
      data.birthDate === undefined
        ? undefined
        : data.birthDate
          ? new Date(`${data.birthDate}T12:00:00Z`)
          : null,
    specialties: data.specialties,
    clinicSchedules: data.clinicSchedules,
    commissionRate: data.commissionRate,
    monthlyGoalCents: data.monthlyGoalCents,
    color: data.color,
  };
  for (const [k, v] of Object.entries(map)) {
    if (v !== undefined) {
      $set[k] = v;
      changed.push(k);
    }
  }
  if (changed.length > 0) {
    try {
      await Doctor.updateOne({ _id: doctor._id }, { $set });
    } catch (e) {
      return saveFailure(e);
    }
    await logAudit({
      userId: admin.id,
      action: 'update',
      entityType: 'Doctor',
      entityId: doctorId,
      summary: `Médico atualizado: ${doctor.name}`,
      changedFields: changed,
    });
  }

  // Horários mudaram → detetar (SEM tocar) marcações que ficaram de fora
  let conflictCount: number | undefined;
  let warning: string | undefined;
  if (schedulesChanged) {
    conflictCount = await countScheduleConflicts(doctorId);
    if (conflictCount > 0) {
      warning = `${conflictCount} marcação(ões) futura(s) ficaram fora do novo horário — nada foi alterado; reveja a agenda do médico para remarcar.`;
    }
  }

  revalidatePath('/admin/medicos');
  revalidatePath(`/admin/medicos/${doctorId}`);
  revalidatePath('/admin/agenda');
  return { success: true, doctorId, conflictCount, warning };
}

// -----------------------------------------------------------------------------
// EXCEÇÕES (férias / dia especial)
// -----------------------------------------------------------------------------
export async function addDoctorExceptionAction(
  doctorId: string,
  _prev: DoctorFormState,
  formData: FormData,
): Promise<DoctorFormState> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!isObjectId(doctorId)) return { error: 'Médico inválido.' };

  const parsed = doctorExceptionSchema.safeParse(
    Object.fromEntries(formData.entries()),
  );
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message };
  }
  const ex = parsed.data;

  await dbConnect();
  const doctor = await Doctor.findById(doctorId).select('name exceptions');
  if (!doctor) return { error: 'Médico não encontrado.' };

  const duplicate = doctor.exceptions.some(
    e =>
      e.date === ex.date &&
      String(e.clinicId ?? '') === String(ex.clinicId ?? ''),
  );
  if (duplicate) {
    return {
      error:
        'Já existe uma exceção para essa data/clínica — remova-a primeiro.',
    };
  }

  await Doctor.updateOne(
    { _id: doctorId },
    {
      $push: {
        exceptions: {
          date: ex.date,
          clinicId: ex.clinicId,
          type: ex.type,
          ranges: ex.ranges,
          reason: ex.reason,
        },
      },
    },
  );
  await logAudit({
    userId: admin.id,
    action: 'update',
    entityType: 'Doctor',
    entityId: doctorId,
    summary: `Exceção adicionada (${ex.date}${ex.clinicId ? '' : ', ambas as clínicas'}): ${ex.type === 'unavailable' ? 'indisponível' : 'horário especial'}`,
    changedFields: ['exceptions'],
  });

  const conflictCount = await countScheduleConflicts(doctorId);
  revalidatePath(`/admin/medicos/${doctorId}`);
  return {
    success: true,
    doctorId,
    conflictCount,
    warning:
      conflictCount > 0
        ? `${conflictCount} marcação(ões) futura(s) em conflito com a exceção — reveja a agenda para remarcar.`
        : undefined,
  };
}

export async function removeDoctorExceptionAction(
  doctorId: string,
  date: string,
  clinicId: string | null,
): Promise<{ error?: string }> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!isObjectId(doctorId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { error: 'Dados inválidos.' };
  }

  await dbConnect();
  await Doctor.updateOne(
    { _id: doctorId },
    { $pull: { exceptions: { date, clinicId: clinicId ?? null } } },
  );
  await logAudit({
    userId: admin.id,
    action: 'update',
    entityType: 'Doctor',
    entityId: doctorId,
    summary: `Exceção removida (${date})`,
    changedFields: ['exceptions'],
  });
  revalidatePath(`/admin/medicos/${doctorId}`);
  return {};
}

// -----------------------------------------------------------------------------
// REMUNERAÇÃO (Fase 1, E9): overrides por ATO e por CATEGORIA, cada um em
// percentagem ou valor fixo. Só as linhas preenchidas chegam (JSON).
// -----------------------------------------------------------------------------
type OverrideRow = {
  mode: 'percent' | 'fixed';
  ratePercent?: number | null;
  fixedEuros?: number | null;
};
type TreatmentOverrideRow = OverrideRow & { treatmentTypeId: string };
type CategoryOverrideRow = OverrideRow & { category: string };

function normalizeRule(r: OverrideRow): {
  mode: 'percent' | 'fixed';
  rate: number | null;
  fixedCents: number | null;
} | null {
  if (r.mode === 'percent') {
    if (
      typeof r.ratePercent !== 'number' ||
      !Number.isFinite(r.ratePercent) ||
      r.ratePercent < 0 ||
      r.ratePercent > 100
    )
      return null;
    return { mode: 'percent', rate: r.ratePercent / 100, fixedCents: null };
  }
  if (r.mode === 'fixed') {
    if (
      typeof r.fixedEuros !== 'number' ||
      !Number.isFinite(r.fixedEuros) ||
      r.fixedEuros < 0 ||
      r.fixedEuros > 100_000
    )
      return null;
    return {
      mode: 'fixed',
      rate: null,
      fixedCents: Math.round(r.fixedEuros * 100),
    };
  }
  return null;
}

function parseJsonArray<T>(raw: FormDataEntryValue | null): T[] | null {
  try {
    const v = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(v) ? (v as T[]) : null;
  } catch {
    return null;
  }
}

export async function setCommissionOverridesAction(
  doctorId: string,
  _prev: DoctorFormState,
  formData: FormData,
): Promise<DoctorFormState> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!isObjectId(doctorId)) return { error: 'Médico inválido.' };

  const rows = parseJsonArray<TreatmentOverrideRow>(formData.get('overrides'));
  const catRows = parseJsonArray<CategoryOverrideRow>(
    formData.get('categoryOverrides'),
  );
  if (!rows || !catRows) return { error: 'Dados de comissões inválidos.' };

  // --- por ato ---
  const treatmentOverrides: {
    treatmentTypeId: string;
    mode: 'percent' | 'fixed';
    rate: number | null;
    fixedCents: number | null;
  }[] = [];
  for (const r of rows) {
    if (!isObjectId(r.treatmentTypeId)) {
      return { error: 'Ato inválido nas comissões.' };
    }
    const rule = normalizeRule(r);
    if (!rule) return { error: 'Comissão inválida numa das linhas de ato.' };
    treatmentOverrides.push({ treatmentTypeId: r.treatmentTypeId, ...rule });
  }
  const ids = treatmentOverrides.map(r => r.treatmentTypeId);
  if (new Set(ids).size !== ids.length) {
    return { error: 'Ato duplicado nas comissões.' };
  }

  // --- por categoria ---
  const categoryOverrides: {
    category: string;
    mode: 'percent' | 'fixed';
    rate: number | null;
    fixedCents: number | null;
  }[] = [];
  for (const r of catRows) {
    const category = String(r.category ?? '').trim();
    if (!category || category.length > 60) {
      return { error: 'Categoria inválida nas comissões.' };
    }
    const rule = normalizeRule(r);
    if (!rule)
      return { error: `Comissão inválida na categoria «${category}».` };
    categoryOverrides.push({ category, ...rule });
  }
  const cats = categoryOverrides.map(c => c.category.toUpperCase());
  if (new Set(cats).size !== cats.length) {
    return { error: 'Categoria duplicada nas comissões.' };
  }

  await dbConnect();
  if (ids.length > 0) {
    const validCount = await TreatmentType.countDocuments({
      _id: { $in: ids },
    });
    if (validCount !== ids.length) {
      return { error: 'Ato inexistente nas comissões.' };
    }
  }

  await Doctor.updateOne(
    { _id: doctorId },
    {
      $set: {
        commissionOverrides: treatmentOverrides,
        commissionCategoryOverrides: categoryOverrides,
      },
    },
  );
  await logAudit({
    userId: admin.id,
    action: 'update',
    entityType: 'Doctor',
    entityId: doctorId,
    summary: `Remuneração atualizada (${treatmentOverrides.length} por ato, ${categoryOverrides.length} por categoria)`,
    changedFields: ['commissionOverrides', 'commissionCategoryOverrides'],
  });

  revalidatePath(`/admin/medicos/${doctorId}`);
  return { success: true, doctorId };
}

// -----------------------------------------------------------------------------
// ESTENDER HORÁRIO DE UM DIA (Fase 4B, P3 — "termos a opção de estender
// horários de marcações"). Cria/atualiza uma exceção 'custom' do médico
// nesta clínica e data com o horário do dia prolongado até `until`
// (ex.: 18:00 → 20:00). Se o dia não tinha horário, abre das `from` às
// `until`. Admin e receção (é operação de balcão).
// -----------------------------------------------------------------------------
export async function extendDoctorDayAction(input: {
  doctorId: string;
  clinicId: string;
  date: string; // YYYY-MM-DD
  until: string; // HH:mm
  from?: string; // HH:mm — só quando o dia estava sem horário
}): Promise<{ error?: string; ranges?: { start: string; end: string }[] }> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.id || (role !== 'admin' && role !== 'receptionist')) {
    return { error: 'Sem permissões.' };
  }
  if (!isObjectId(input.doctorId) || !isObjectId(input.clinicId)) {
    return { error: 'Dados inválidos.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date))
    return { error: 'Data inválida.' };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.until)) {
    return { error: 'Hora inválida.' };
  }
  await dbConnect();

  // A sessão pode estar desatualizada. Confirmar o estado, o perfil e
  // o âmbito de clínicas diretamente na BD antes de alterar o horário.
  const actor = await User.findById(session.user.id)
    .select('role status clinicIds')
    .lean();
  if (
    !actor ||
    actor.status !== 'active' ||
    actor.role !== role ||
    !canOperateClinic(actor, input.clinicId)
  ) {
    return { error: 'Sem permissões para esta clínica.' };
  }

  const [doctor, clinic] = await Promise.all([
    Doctor.findById(input.doctorId),
    Clinic.findById(input.clinicId),
  ]);
  if (!doctor || !clinic) return { error: 'Médico ou clínica inválidos.' };

  const untilMin = hhmmToMin(input.until);
  const current = workingRangesForDate(doctor, clinic, input.date);
  let ranges: { start: string; end: string }[];
  if (current.length === 0) {
    const from =
      input.from && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.from)
        ? input.from
        : '09:00';
    if (hhmmToMin(from) >= untilMin)
      return { error: 'Hora de fim tem de ser depois do início.' };
    ranges = [{ start: from, end: input.until }];
  } else {
    const last = current[current.length - 1];
    if (untilMin <= last.end) {
      return { error: `O horário já vai até às ${minToHhmm(last.end)}.` };
    }
    ranges = current.map((r, i) => ({
      start: minToHhmm(r.start),
      end: i === current.length - 1 ? input.until : minToHhmm(r.end),
    }));
  }

  // Substitui exceção existente desta data/clínica (se houver) e grava
  await Doctor.updateOne(
    { _id: input.doctorId },
    { $pull: { exceptions: { date: input.date, clinicId: clinic._id } } },
  );
  await Doctor.updateOne(
    { _id: input.doctorId },
    {
      $push: {
        exceptions: {
          date: input.date,
          clinicId: clinic._id,
          type: 'custom',
          ranges,
          reason: `Horário estendido até às ${input.until} (agenda)`,
        },
      },
    },
  );
  await logAudit({
    userId: session.user.id,
    action: 'update',
    entityType: 'Doctor',
    entityId: input.doctorId,
    clinicId: input.clinicId,
    summary: `Horário de ${input.date} estendido até às ${input.until} em ${clinic.name}`,
    changedFields: ['exceptions'],
  });
  revalidatePath('/admin/agenda');
  revalidatePath(`/admin/medicos/${input.doctorId}`);
  return { ranges };
}

// -----------------------------------------------------------------------------
// ATIVAR / DESATIVAR
// -----------------------------------------------------------------------------
export async function setDoctorActiveAction(
  doctorId: string,
  active: boolean,
): Promise<{ error?: string; futureAppointments?: number }> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!isObjectId(doctorId)) return { error: 'Médico inválido.' };

  await dbConnect();
  const doctor = await Doctor.findById(doctorId).select('name active');
  if (!doctor) return { error: 'Médico não encontrado.' };

  // Desativar com marcações futuras: informa (não bloqueia — decisão humana)
  let futureAppointments: number | undefined;
  if (!active) {
    futureAppointments = await Appointment.countDocuments({
      doctorId,
      status: { $in: BLOCKING_STATUS },
      startAt: { $gte: new Date() },
    });
  }

  await Doctor.updateOne({ _id: doctorId }, { $set: { active } });
  // A conta de acesso acompanha o estado do médico. Nuance: ao REATIVAR, só
  // contas 'disabled' voltam a 'active' — uma conta ainda 'invited' (nunca
  // ativou, sem password) tem de continuar 'invited', senão ficava "ativa"
  // sem password e o login partia-se
  if (active) {
    await User.updateOne(
      { doctorId, role: 'doctor', status: 'disabled' },
      { $set: { status: 'active' } },
    );
  } else {
    await User.updateOne(
      { doctorId, role: 'doctor', status: { $ne: 'invited' } },
      { $set: { status: 'disabled' } },
    );
  }
  await logAudit({
    userId: admin.id,
    action: active ? 'update' : 'delete',
    entityType: 'Doctor',
    entityId: doctorId,
    summary: active
      ? `Médico reativado: ${doctor.name}`
      : `Médico desativado: ${doctor.name}`,
    changedFields: ['active'],
  });

  revalidatePath('/admin/medicos');
  revalidatePath(`/admin/medicos/${doctorId}`);
  revalidatePath('/admin/agenda');
  return { futureAppointments };
}
