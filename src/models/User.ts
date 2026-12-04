// 📄 src/models/User.ts
// =============================================================================
// CDC Clínicas — Model: User
// -----------------------------------------------------------------------------
// Conta de acesso ao sistema. Um User existe para QUALQUER pessoa que faz
// login: admin, rececionista, médico ou paciente. Os dados de domínio vivem
// nos models próprios (Doctor, Patient) ligados por referência — o User trata
// apenas de identidade, credenciais, role e estado da conta.
//
// MULTI-CLÍNICA — quem vê o quê:
//   - admin:        tudo, sempre (clinicIds ignorado; convenção: deixar [])
//   - receptionist: clinicIds define as clínicas cuja operação pode ver/gerir
//                   (rececionista da Buraca não mexe na agenda do Colombo).
//                   [] = todas (rececionista "volante" entre as duas casas)
//   - doctor:       clinicIds NÃO se usa — as clínicas do médico derivam de
//                   Doctor.clinicSchedules (fonte única, nada a sincronizar)
//   - patient:      global por natureza (a ficha segue a pessoa)
//   A imposição é feita no RBAC das actions/queries, não aqui.
//
// Fluxo de vida da conta:
//   invited  → criada pelo admin, sem password, à espera de ativação por código
//   active   → ativada (password definida pelo próprio) ou criada já ativa
//   disabled → desativada pela gerência; login bloqueado imediatamente
// =============================================================================

import mongoose, { Schema, type Model, type InferSchemaType } from 'mongoose';
import './_sem-indices-automaticos';

export const USER_ROLES = [
  'admin',
  'receptionist',
  'doctor',
  'patient',
] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUS = ['invited', 'active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUS)[number];

const UserSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Nome é obrigatório'],
      trim: true,
      maxlength: 120,
    },
    email: {
      type: String,
      required: [true, 'Email é obrigatório'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Email inválido'],
    },
    // Login só com nome e senha (Victor, 11/11/2026): contas da receção
    // sem email. Único quando existe; AUSENTE (não null) nas restantes —
    // o índice é sparse e só ignora documentos sem o campo. Ver
    // lib/username.ts (o `email` destas contas é um endereço interno).
    username: {
      type: String,
      lowercase: true,
      trim: true,
      maxlength: 30,
      index: { unique: true, sparse: true },
    },
    // Hash bcrypt (custo 12). Ausente enquanto status === 'invited'.
    // select: false → NUNCA vem em queries por defeito; só com .select('+passwordHash')
    passwordHash: {
      type: String,
      select: false,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: USER_STATUS,
      default: 'invited',
      index: true,
    },
    // Clínicas que este STAFF pode operar (só relevante para receptionist —
    // ver cabeçalho). [] = todas. Admin ignora; doctor deriva do Doctor;
    // patient não usa.
    clinicIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Clinic' }],
      default: [],
    },
    // 8.ª ronda/03 (Victor, 17/11/2026): abrir e fechar dias da agenda é só
    // da gestão, mas "vou dar acesso também à Karla, coordenadora da receção,
    // para que, quando eu não estiver, ela consiga resolver". Permissão dada
    // pela gestão a uma conta da receção. Admin ignora (pode sempre).
    canManageAgendaDays: {
      type: Boolean,
      default: false,
    },
    // Referências ao perfil de domínio (preenchida conforme o role)
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      default: null,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      default: null,
    },
    // Telemóvel para envio de códigos/notificações (formato E.164: +3519...)
    phone: {
      type: String,
      trim: true,
      default: null,
    },
    // 9.ª ronda (Victor, 25/11/2026): contas de médico criadas pela gestão
    // só com nome de utilizador e senha (sem email). A senha inicial é
    // entregue em mão; enquanto este campo for true, o médico é levado a
    // /primeira-senha e só entra na sua área depois de escolher a dele.
    // Volta a true quando a gestão repõe a senha.
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    // Rate limiting de login (protecção brute-force)
    failedLoginAttempts: {
      type: Number,
      default: 0,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true, // createdAt / updatedAt automáticos
  },
);

// Índice composto: listagens do admin filtram por role+status constantemente
UserSchema.index({ role: 1, status: 1 });

export type UserDoc = InferSchemaType<typeof UserSchema> & {
  _id: mongoose.Types.ObjectId;
};

// Padrão Next.js: em hot-reload o model pode já estar registado
const User: Model<UserDoc> =
  (mongoose.models.User as Model<UserDoc>) ??
  mongoose.model<UserDoc>('User', UserSchema);

export default User;

// -----------------------------------------------------------------------------
// Helper de RBAC multi-clínica (puro, sem BD)
// -----------------------------------------------------------------------------

/**
 * O user pode operar esta clínica?
 *   admin → sempre; receptionist → clinicIds vazio OU contém a clínica;
 *   restantes roles → false (médico e paciente não "operam" clínicas —
 *   têm as suas próprias regras de acesso)
 */
export function canOperateClinic(
  user: Pick<UserDoc, 'role' | 'clinicIds'>,
  clinicId: string,
): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'receptionist') {
    if (user.clinicIds.length === 0) return true;
    return user.clinicIds.some(id => id.toString() === clinicId);
  }
  return false;
}

/**
 * Pode abrir, fechar e repor dias da agenda dos médicos?
 *   admin → sempre; receptionist → só com a permissão dada pela gestão.
 */
export function canManageAgendaDays(
  user: { role?: string | null; canManageAgendaDays?: boolean | null },
): boolean {
  if (user.role === 'admin') return true;
  return user.role === 'receptionist' && user.canManageAgendaDays === true;
}
