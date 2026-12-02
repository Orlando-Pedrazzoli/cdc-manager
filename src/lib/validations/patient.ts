// 📄 src/lib/validations/patient.ts
// =============================================================================
// CDC Clínicas — Validações Zod: Paciente
// -----------------------------------------------------------------------------
// Fonte única de validação dos dados administrativos do paciente, usada por
// actions/patients.ts (server) e reutilizável nos formulários (client).
//
// Decisões:
//   - NIF com CHECKSUM real (módulo 11), não só "9 dígitos": um dígito errado
//     na receção é apanhado na hora, não na primeira fatura Moloni recusada.
//   - Telefone NORMALIZADO para E.164 na validação: aceita como a receção
//     escreve ("912 345 678", "00351912345678", "+351 912345678") e guarda
//     sempre '+351912345678'. Números estrangeiros (+34..., +55...) aceites —
//     pacientes imigrantes são comuns. O WhatsApp (Sprint 6) exige E.164;
//     normalizar À ENTRADA evita uma migração de limpeza depois.
//   - Campos vazios de formulário ("") convertem para null — os inputs HTML
//     enviam string vazia, o Mongo guarda null, e o Zod faz a ponte.
//   - birthDate chega como 'YYYY-MM-DD' (input type=date) e sai como Date.
// =============================================================================

import { z } from 'zod';
import { MARITAL_STATUSES, SEXES, RELATIONSHIPS } from '@/lib/domain';

// -----------------------------------------------------------------------------
// NIF — validação com dígito de controlo (módulo 11)
// -----------------------------------------------------------------------------

/** Valida um NIF português: 9 dígitos + checksum módulo 11 */
export function isValidNif(nif: string): boolean {
  if (!/^\d{9}$/.test(nif)) return false;
  // Prefixos atribuídos pela AT (singulares, coletivas, entidades públicas…)
  if (!/^[123568]|^45|^7[0-9]|^9[0189]/.test(nif)) return false;
  const digits = nif.split('').map(Number);
  const sum = digits.slice(0, 8).reduce((acc, d, i) => acc + d * (9 - i), 0);
  const mod = sum % 11;
  const check = mod < 2 ? 0 : 11 - mod;
  return check === digits[8];
}

// -----------------------------------------------------------------------------
// Telefone — normalização para E.164
// -----------------------------------------------------------------------------

/**
 * Normaliza para E.164 ou devolve null se irreconhecível.
 *   '912 345 678'      → '+351912345678'  (9 dígitos PT: móvel 9x, fixo 2x/3x)
 *   '00351912345678'   → '+351912345678'
 *   '+34 600 111 222'  → '+34600111222'   (internacional mantém o indicativo)
 */
export function normalizePhonePT(raw: string): string | null {
  // Remove tudo o que não é dígito ou '+' inicial
  let s = raw.trim().replace(/[\s().\-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;

  if (s.startsWith('+')) {
    const digits = s.slice(1);
    if (!/^\d{7,15}$/.test(digits)) return null; // E.164: máx. 15 dígitos
    // Caso PT explícito: exigir os 9 dígitos nacionais corretos
    if (digits.startsWith('351')) {
      const national = digits.slice(3);
      return /^[239]\d{8}$/.test(national) ? `+351${national}` : null;
    }
    return `+${digits}`;
  }

  // Sem indicativo: assumir PT se forem 9 dígitos a começar por 2, 3 ou 9
  if (/^[239]\d{8}$/.test(s)) return `+351${s}`;

  return null;
}

// -----------------------------------------------------------------------------
// Blocos reutilizáveis
// -----------------------------------------------------------------------------

// '' → null; string preenchida → trim
const emptyToNull = (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? null : v;

const nifField = z.preprocess(
  emptyToNull,
  z
    .string()
    .trim()
    .refine(isValidNif, 'NIF inválido — verifique os 9 dígitos')
    .nullable(),
);

export const phoneField = z.preprocess(
  emptyToNull,
  z
    .string()
    .transform((v, ctx) => {
      const normalized = normalizePhonePT(v);
      if (!normalized) {
        ctx.addIssue({
          code: 'custom',
          message:
            'Telefone inválido — 9 dígitos (PT) ou indicativo internacional +…',
        });
        return z.NEVER;
      }
      return normalized;
    })
    .nullable(),
);

export const emailField = z.preprocess(
  emptyToNull,
  z.email('Email inválido').toLowerCase().nullable(),
);

const birthDateField = z.preprocess(
  emptyToNull,
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida')
    .transform((v, ctx) => {
      const d = new Date(`${v}T00:00:00.000Z`);
      if (Number.isNaN(d.getTime())) {
        ctx.addIssue({ code: 'custom', message: 'Data inválida' });
        return z.NEVER;
      }
      if (d > new Date()) {
        ctx.addIssue({
          code: 'custom',
          message: 'Data de nascimento no futuro',
        });
        return z.NEVER;
      }
      if (d.getUTCFullYear() < 1900) {
        ctx.addIssue({ code: 'custom', message: 'Data demasiado antiga' });
        return z.NEVER;
      }
      return d;
    })
    .nullable(),
);

const postalCodeField = z.preprocess(
  v => {
    const x = emptyToNull(v);
    if (typeof x !== 'string') return x;
    // Defesa em profundidade (a UI já mascara): aceitar "1234567",
    // "1234 567" ou "1234-567" e normalizar para o formato canónico
    const digits = x.replace(/[\s-]/g, '');
    if (/^\d{7}$/.test(digits)) {
      return `${digits.slice(0, 4)}-${digits.slice(4)}`;
    }
    return x.trim();
  },
  z
    .string()
    .regex(/^\d{4}-\d{3}$/, 'Código postal inválido (formato 0000-000)')
    .nullable(),
);

const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullable());

const objectIdField = z.preprocess(
  emptyToNull,
  z
    .string()
    .regex(/^[0-9a-fA-F]{24}$/, 'Identificador inválido')
    .nullable(),
);

// -----------------------------------------------------------------------------
// Schema principal — criação de paciente
// -----------------------------------------------------------------------------
export const createPatientSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, 'Nome demasiado curto')
    .max(160, 'Nome demasiado longo'),
  birthDate: birthDateField.default(null),
  nif: nifField.default(null),
  phone: phoneField.default(null),
  email: emailField.default(null),
  street: optionalText(200).default(null),
  postalCode: postalCodeField.default(null),
  city: optionalText(100).default(null),
  profession: optionalText(100).default(null),
  maritalStatus: z.preprocess(
    v => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.enum(MARITAL_STATUSES).nullable().default(null),
  ),
  nationality: optionalText(60).default(null),
  referredBy: optionalText(120).default(null),
  // --- Fase 3 ---
  sex: z.preprocess(
    v => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.enum(SEXES).nullable().default(null),
  ),
  snsNumber: z.preprocess(
    v => (typeof v === 'string' ? v.replace(/\s/g, '') : v),
    z
      .union([
        z.literal(''),
        z.string().regex(/^\d{9}$/, 'Nº de utente deve ter 9 dígitos'),
      ])
      .transform(v => (v === '' ? null : v))
      .nullable()
      .default(null),
  ),
  homePhone: optionalText(30).default(null),
  emergencyName: optionalText(120).default(null),
  emergencyPhone: optionalText(30).default(null),
  insuranceCompany: optionalText(120).default(null),
  insuranceCardNumber: optionalText(60).default(null),
  // Familiares: JSON serializado pelo editor do formulário
  relatives: z.preprocess(
    v => {
      if (typeof v !== 'string' || v.trim() === '') return [];
      try {
        return JSON.parse(v);
      } catch {
        return 'invalid';
      }
    },
    z
      .array(
        z.object({
          patientId: z
            .string()
            .regex(/^[0-9a-fA-F]{24}$/)
            .nullable()
            .default(null),
          name: z.string().trim().min(2, 'Nome do familiar em falta').max(120),
          phone: z.string().trim().max(30).nullable().default(null),
          relationship: z.enum(RELATIONSHIPS, {
            error: 'Indique o grau de parentesco',
          }),
        }),
      )
      .max(10, 'Máximo 10 familiares')
      .default([]),
  ),
  preferredChannel: z
    .enum(['whatsapp', 'sms', 'email', 'phone'])
    .default('whatsapp'),
  preferredDoctorId: objectIdField.default(null),
  notes: optionalText(2000).default(null),
  // RGPD — checkboxes do formulário ('on' | ausente). A action converte
  // true → Date atual no campo consents.*At correspondente
  consentDataProcessing: z.coerce.boolean().default(false),
  consentReminders: z.coerce.boolean().default(false),
  consentMarketing: z.coerce.boolean().default(false),
  // Convite de ativação do portal no ato da criação (exige email OU telefone)
  sendActivationInvite: z.coerce.boolean().default(false),
  // 6.ª ronda/07 (Victor, nov. 2026): opções que deixam terminar a ficha
  // sem o campo obrigatório correspondente
  noNif: z.coerce.boolean().default(false),
  noSnsNumber: z.coerce.boolean().default(false),
  noPhone: z.coerce.boolean().default(false),
  noEmail: z.coerce.boolean().default(false),
  // 6.ª ronda/07: clínica cujo tablet recebe o consentimento RGPD ao criar
  // a ficha ('' = não enviar / sem tablet ligado)
  gdprTabletClinicId: objectIdField.default(null),
});

export type CreatePatientInput = z.infer<typeof createPatientSchema>;

// -----------------------------------------------------------------------------
// 6.ª ronda/07 — campos obrigatórios da FICHA COMPLETA
// -----------------------------------------------------------------------------
// "A ficha só é guardada depois de preenchidos." NIF, nº de utente,
// telemóvel e email têm cada um a sua saída ("não indica" / "não tem"),
// para se conseguir terminar a ficha. Função pura: usada na criação e ao
// completar uma pré-marcação (a edição de fichas antigas, migradas do
// Dentoral com campos em falta, não é bloqueada).
export interface RequiredPatientFields {
  birthDate?: Date | null;
  nif?: string | null;
  sex?: string | null;
  snsNumber?: string | null;
  nationality?: string | null;
  phone?: string | null;
  email?: string | null;
  noNif?: boolean;
  noSnsNumber?: boolean;
  noPhone?: boolean;
  noEmail?: boolean;
}

export function missingRequiredFields(d: RequiredPatientFields): string[] {
  const missing: string[] = [];
  if (!d.birthDate) missing.push('Data de nascimento');
  if (!d.nif && !d.noNif) missing.push('NIF (ou "Paciente não indica NIF")');
  if (!d.sex) missing.push('Sexo');
  if (!d.snsNumber && !d.noSnsNumber)
    missing.push('N.º de utente (ou "Não tem")');
  if (!d.nationality) missing.push('Nacionalidade');
  if (!d.phone && !d.noPhone)
    missing.push('Telemóvel (ou "Não tem telemóvel")');
  if (!d.email && !d.noEmail) missing.push('Email (ou "Não tem email")');
  return missing;
}

export function missingRequiredMessage(missing: string[]): string {
  return `Campos obrigatórios por preencher: ${missing.join(' · ')}.`;
}

/** Limiar legal: fatura a consumidor final de valor igual ou superior a
 *  1.000 € tem de identificar o adquirente com nome e morada. */
export const FINAL_CONSUMER_ADDRESS_THRESHOLD_CENTS = 100_000;

// -----------------------------------------------------------------------------
// Edição — mesmos campos, todos opcionais (PATCH semantics)
// -----------------------------------------------------------------------------
export const updatePatientSchema = createPatientSchema
  .omit({ sendActivationInvite: true })
  .partial()
  .extend({
    // Falecido — só faz sentido em edição (nunca no registo de balcão)
    deceased: z.coerce.boolean().default(false),
  });

export type UpdatePatientInput = z.infer<typeof updatePatientSchema>;

// -----------------------------------------------------------------------------
// Pesquisa/listagem (query params da página /admin/pacientes)
// -----------------------------------------------------------------------------
export const searchPatientsSchema = z.object({
  // Texto livre: nome, telefone (qualquer formato) ou nº de processo
  q: z.string().trim().max(80).optional().default(''),
  // 02/12/2026 (Victor): 'first' = primeira vez — pré-marcações sem ficha
  status: z
    .enum(['active', 'inactive', 'all', 'first'])
    .optional()
    .default('active'),
  page: z.coerce.number().int().min(1).optional().default(1),
  perPage: z.coerce.number().int().min(5).max(100).optional().default(25),
});

export type SearchPatientsInput = z.infer<typeof searchPatientsSchema>;
