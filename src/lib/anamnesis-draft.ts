// 📄 src/lib/anamnesis-draft.ts
// =============================================================================
// CDC Clínicas — Rascunho local da ficha de anamnese (auditoria 12/12/2026, P1)
// -----------------------------------------------------------------------------
// A ficha é longa: um refresh, um separador fechado por engano ou uma falha
// de rede não podem apagar meia hora de respostas.
//
// Privacidade (dados clínicos):
//   · sessionStorage, NÃO localStorage — vive só nesse separador do browser
//     e desaparece quando o separador fecha; nunca é partilhado com outros
//     separadores nem com outras pessoas que usem o mesmo computador depois;
//   · a chave leva o UTILIZADOR da sessão e o PACIENTE — um rascunho nunca
//     aparece a outro utilizador nem na ficha de outro paciente;
//   · expira ao fim de 8 horas e apaga-se quando a gravação é confirmada
//     pelo servidor, ou quando a pessoa o descarta.
// Sem o utilizador da sessão (draftScope) não se guarda rascunho nenhum.
// Puro (sem React): testado em scripts/tests.
// =============================================================================

export const DRAFT_VERSION = 1;
export const DRAFT_TTL_MS = 8 * 60 * 60 * 1000;

export interface AnamnesisDraft {
  v: number;
  savedAt: number;
  /** Revisão da ficha sobre a qual o rascunho foi escrito */
  baseRevision: number;
  /** Campos do formulário (nome → valores) */
  entries: [string, string][];
  /** Respostas obrigatórias (campos controlados) */
  req: Record<string, unknown>;
  includePediatric: boolean;
  includeAesthetic: boolean;
}

export function draftKey(scope: string | undefined | null, patientId: string | undefined | null): string | null {
  const s = (scope ?? '').trim();
  if (!/^[0-9a-zA-Z_-]{6,64}$/.test(s)) return null;
  const p = (patientId ?? '').trim() || 'portal';
  if (!/^[0-9a-zA-Z_-]{1,64}$/.test(p)) return null;
  return `cdc:anamnese-rascunho:v${DRAFT_VERSION}:${s}:${p}`;
}

/** Lê e valida um rascunho guardado; null se inválido ou expirado. */
export function parseDraft(raw: string | null, now: number = Date.now()): AnamnesisDraft | null {
  if (!raw) return null;
  let d: unknown;
  try {
    d = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!d || typeof d !== 'object') return null;
  const o = d as Partial<AnamnesisDraft>;
  if (o.v !== DRAFT_VERSION) return null;
  if (typeof o.savedAt !== 'number' || now - o.savedAt > DRAFT_TTL_MS || o.savedAt > now + 60_000) return null;
  if (typeof o.baseRevision !== 'number' || !Number.isInteger(o.baseRevision) || o.baseRevision < 0) return null;
  if (!Array.isArray(o.entries)) return null;
  const entries = o.entries.filter(
    (e): e is [string, string] =>
      Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && typeof e[1] === 'string',
  );
  return {
    v: DRAFT_VERSION,
    savedAt: o.savedAt,
    baseRevision: o.baseRevision,
    entries,
    req: o.req && typeof o.req === 'object' ? (o.req as Record<string, unknown>) : {},
    includePediatric: Boolean(o.includePediatric),
    includeAesthetic: Boolean(o.includeAesthetic),
  };
}

/** Campos do formulário que NÃO vão para o rascunho (controlados ou técnicos). */
export const DRAFT_SKIP_FIELDS = new Set([
  'patientId',
  'anamnesisRevision',
  'includePediatric',
  'includeAesthetic',
  'g.surgeryLast12m',
  'g.surgeryWhich',
  'g.anesthesiaReaction',
  'g.anesthesiaReactionWhich',
  'g.takesMedication',
  'g.medicationWhich',
  'g.allergies[]',
  'g.allergiesOther',
  'g.noKnownAllergies',
]);

export function draftEntriesFrom(fd: FormData): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of fd.entries()) {
    if (DRAFT_SKIP_FIELDS.has(k)) continue;
    if (typeof v !== 'string') continue;
    out.push([k, v.slice(0, 2000)]);
  }
  return out;
}

/** Valores por nome (para repor os campos não controlados). */
export function groupEntries(entries: readonly [string, string][]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const [k, v] of entries) {
    const list = m.get(k);
    if (list) list.push(v);
    else m.set(k, [v]);
  }
  return m;
}

export const DRAFT_PREFIX = 'cdc:anamnese-rascunho:';

/**
 * Validação de 12/12/2026 (privacidade): apaga do sessionStorage os
 * rascunhos de anamnese que não devem continuar no browser — todos (página
 * de login: quem chega lá já não tem sessão, por "Sair" ou por sessão
 * expirada), ou todos exceto `keepKey` (ficha aberta: rascunhos de OUTROS
 * utilizadores/pacientes deste separador e os expirados saem). Devolve
 * quantos apagou. Nunca lança.
 */
export function purgeAnamnesisDrafts(
  storage: Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'> | null | undefined,
  keepKey: string | null = null,
  now: number = Date.now(),
): number {
  if (!storage) return 0;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      if (k === keepKey && parseDraft(storage.getItem(k), now)) continue;
      doomed.push(k);
    }
    for (const k of doomed) storage.removeItem(k);
    return doomed.length;
  } catch {
    return 0;
  }
}

// -----------------------------------------------------------------------------
// Rascunho no SERVIDOR (auditoria de 12/12/2026): o browser deixa de guardar
// dados clínicos. O conteúdo enviado é validado e limitado antes de gravar.
// -----------------------------------------------------------------------------
export interface DraftPayload {
  entries: [string, string][];
  req: Record<string, unknown>;
  includePediatric: boolean;
  includeAesthetic: boolean;
}

const REQ_KEYS: Record<string, 'bool' | 'string' | 'list'> = {
  surgeryLast12m: 'bool',
  surgeryWhich: 'string',
  anesthesiaReaction: 'bool',
  anesthesiaReactionWhich: 'string',
  takesMedication: 'bool',
  medicationWhich: 'string',
  allergies: 'list',
  allergiesOther: 'string',
  noKnownAllergies: 'bool',
};

/** Valida o rascunho vindo do browser; null se não tiver a forma esperada. */
export function sanitizeDraftPayload(input: unknown): DraftPayload | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  if (!Array.isArray(o.entries) || o.entries.length > 400) return null;
  const entries: [string, string][] = [];
  for (const e of o.entries) {
    if (!Array.isArray(e) || e.length !== 2) return null;
    const [k, v] = e as unknown[];
    if (typeof k !== 'string' || typeof v !== 'string') return null;
    if (!/^[gpa]\.[A-Za-z0-9_]{1,60}(\[\])?$/.test(k) || DRAFT_SKIP_FIELDS.has(k)) return null;
    entries.push([k, v.slice(0, 2000)]);
  }
  const req: Record<string, unknown> = {};
  const rawReq = o.req && typeof o.req === 'object' ? (o.req as Record<string, unknown>) : {};
  for (const [k, kind] of Object.entries(REQ_KEYS)) {
    const v = rawReq[k];
    if (v === undefined) continue;
    if (kind === 'bool' && (v === null || typeof v === 'boolean')) req[k] = v;
    else if (kind === 'string' && typeof v === 'string') req[k] = v.slice(0, 500);
    else if (kind === 'list' && Array.isArray(v) && v.length <= 30 && v.every(x => typeof x === 'string'))
      req[k] = (v as string[]).map(x => x.slice(0, 60));
    else return null;
  }
  return {
    entries,
    req,
    includePediatric: o.includePediatric === true,
    includeAesthetic: o.includeAesthetic === true,
  };
}
