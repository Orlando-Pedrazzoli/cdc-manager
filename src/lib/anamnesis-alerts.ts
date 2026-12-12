// 📄 src/lib/anamnesis-alerts.ts
// =============================================================================
// CDC Clínicas — Alertas clínicos da anamnese: declarados, confirmados, ativos
// (auditoria técnica de 12/12/2026, P0 · Problema B)
// -----------------------------------------------------------------------------
// Quatro coisas diferentes que antes viviam misturadas nos mesmos arrays:
//
//   · DECLARADOS  — o que a última ficha de anamnese diz (paciente no portal,
//                   receção com o paciente, ou o médico). Substituídos a cada
//                   gravação da ficha: são o retrato da última declaração.
//                   → ClinicalRecord.declaredAlerts
//   · CONFIRMADOS — a lista que o MÉDICO gravou de forma explícita no resumo
//                   clínico (AnamneseForm). → ClinicalRecord.confirmedAlerts
//   · ATIVOS      — o que aparece no banner da consulta, na ficha rápida da
//                   agenda, etc. (ClinicalRecord.allergies/currentMedications
//                   /systemicConditions — os mesmos campos de sempre, por
//                   isso nenhum ecrã que os lê muda).
//   · HISTÓRICO   — cada versão fica em AnamnesisRevision (nunca se apaga).
//
// Regras (do documento da auditoria):
//   1. A ficha ACRESCENTA aos alertas ativos o que foi declarado de novo.
//   2. A ficha NUNCA remove um alerta ativo sozinha — nem os confirmados pelo
//      médico, nem os que vieram de fichas anteriores ou da migração. Remover
//      é uma ação explícita do médico no resumo clínico, auditada com o que
//      saiu e o que entrou (alertsDiff).
//   3. O que está ativo e a última declaração deixou de referir fica
//      SINALIZADO para o médico rever (staleActiveAlerts) — já não fica
//      esquecido no banner sem ninguém saber porquê.
//
// Puro (sem BD nem React), para ser testado.
// =============================================================================

export interface AlertCondition {
  condition: string;
  detail: string | null;
}

export interface AlertSet {
  allergies: string[];
  medications: string[];
  conditions: AlertCondition[];
}

const norm = (s: string) => s.trim().toLocaleLowerCase('pt-PT');

/** União sem duplicados (maiúsculas/minúsculas e espaços não contam). Mantém a ordem. */
export function unionStrings(current: readonly string[], add: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...current, ...add]) {
    const v = raw.trim();
    if (!v) continue;
    const k = norm(v);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

export function unionConditions(
  current: readonly AlertCondition[],
  add: readonly AlertCondition[],
): AlertCondition[] {
  const seen = new Set<string>();
  const out: AlertCondition[] = [];
  for (const c of [...current, ...add]) {
    const name = c.condition.trim();
    if (!name) continue;
    const k = norm(name);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ condition: name, detail: c.detail ?? null });
  }
  return out;
}

/** Regra 1 + 2: ativos depois de gravar uma ficha = ativos ∪ declarados agora. */
export function mergeDeclaredIntoActive(active: AlertSet, declared: AlertSet): AlertSet {
  return {
    allergies: unionStrings(active.allergies, declared.allergies),
    medications: unionStrings(active.medications, declared.medications),
    conditions: unionConditions(active.conditions, declared.conditions),
  };
}

/**
 * Regra 3: alertas ATIVOS que a última declaração já não refere — a rever
 * pelo médico. Sem declaração registada (fichas antigas / migração) não há
 * com que comparar: devolve listas vazias (nada é sinalizado à toa).
 */
export function staleActiveAlerts(active: AlertSet, declared: AlertSet | null): AlertSet {
  if (!declared) return { allergies: [], medications: [], conditions: [] };
  const has = (list: readonly string[]) => {
    const s = new Set(list.map(norm));
    return (v: string) => s.has(norm(v));
  };
  const inAllergies = has(declared.allergies);
  const inMeds = has(declared.medications);
  const inCond = has(declared.conditions.map(c => c.condition));
  return {
    allergies: active.allergies.filter(a => !inAllergies(a)),
    medications: active.medications.filter(m => !inMeds(m)),
    conditions: active.conditions.filter(c => !inCond(c.condition)),
  };
}

export function isEmptyAlertSet(a: AlertSet): boolean {
  return a.allergies.length + a.medications.length + a.conditions.length === 0;
}

/** O que saiu e o que entrou entre duas listas — para o registo de auditoria. */
export function alertsDiff(before: AlertSet, after: AlertSet): {
  added: AlertSet;
  removed: AlertSet;
} {
  const minus = (a: readonly string[], b: readonly string[]) => {
    const s = new Set(b.map(norm));
    return a.filter(x => !s.has(norm(x)));
  };
  const minusCond = (a: readonly AlertCondition[], b: readonly AlertCondition[]) => {
    const s = new Set(b.map(c => norm(c.condition)));
    return a.filter(c => !s.has(norm(c.condition)));
  };
  return {
    added: {
      allergies: minus(after.allergies, before.allergies),
      medications: minus(after.medications, before.medications),
      conditions: minusCond(after.conditions, before.conditions),
    },
    removed: {
      allergies: minus(before.allergies, after.allergies),
      medications: minus(before.medications, after.medications),
      conditions: minusCond(before.conditions, after.conditions),
    },
  };
}

/** Texto curto de um AlertSet para o resumo de auditoria ('' se vazio). */
export function describeAlertSet(a: AlertSet): string {
  const parts: string[] = [];
  if (a.allergies.length) parts.push(`alergias: ${a.allergies.join(', ')}`);
  if (a.medications.length) parts.push(`medicação: ${a.medications.join(', ')}`);
  if (a.conditions.length)
    parts.push(`condições: ${a.conditions.map(c => c.condition).join(', ')}`);
  return parts.join('; ');
}

/** Lê um AlertSet de um documento ClinicalRecord (lean ou hidratado). */
export function activeAlertsOf(record: {
  allergies?: readonly (string | null | undefined)[] | null;
  currentMedications?: readonly (string | null | undefined)[] | null;
  systemicConditions?: readonly { condition?: string | null; detail?: string | null }[] | null;
} | null | undefined): AlertSet {
  return {
    allergies: (record?.allergies ?? []).filter((x): x is string => !!x),
    medications: (record?.currentMedications ?? []).filter((x): x is string => !!x),
    conditions: (record?.systemicConditions ?? [])
      .filter(c => !!c?.condition)
      .map(c => ({ condition: String(c.condition), detail: c.detail ?? null })),
  };
}

export function declaredAlertsOf(record: {
  declaredAlerts?: {
    allergies?: readonly (string | null | undefined)[] | null;
    medications?: readonly (string | null | undefined)[] | null;
    conditions?: readonly { condition?: string | null; detail?: string | null }[] | null;
    declaredAt?: Date | string | null;
  } | null;
} | null | undefined): AlertSet | null {
  const d = record?.declaredAlerts;
  if (!d || !d.declaredAt) return null;
  return {
    allergies: (d.allergies ?? []).filter((x): x is string => !!x),
    medications: (d.medications ?? []).filter((x): x is string => !!x),
    conditions: (d.conditions ?? [])
      .filter(c => !!c?.condition)
      .map(c => ({ condition: String(c.condition), detail: c.detail ?? null })),
  };
}

// -----------------------------------------------------------------------------
// Revisão da ficha (P0 · Problema A — concorrência otimista)
// -----------------------------------------------------------------------------
/**
 * Revisão enviada pelo formulário. Obrigatória: sem ela não há como saber
 * sobre que versão a pessoa trabalhou (página antiga em cache) — recusa-se
 * em vez de gravar às cegas. Fichas antigas sem número contam como 0.
 */
export function parseBaseRevision(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

/** Revisão guardada num documento (fichas antigas não têm o campo → 0). */
export function currentRevisionOf(record: { anamnesisRevision?: number | null } | null | undefined): number {
  const r = record?.anamnesisRevision;
  return typeof r === 'number' && Number.isFinite(r) && r >= 0 ? r : 0;
}

/**
 * Filtro MongoDB "a ficha ainda está na revisão X". A revisão 0 também
 * apanha os documentos antigos sem o campo (null casa com campo em falta).
 */
export function revisionFilter(base: number): Record<string, unknown> {
  return base === 0
    ? { anamnesisRevision: { $in: [0, null] } }
    : { anamnesisRevision: base };
}

export const ANAMNESIS_CONFLICT_MESSAGE =
  'Esta ficha foi alterada por outra pessoa depois de a ter aberto. As suas alterações NÃO foram gravadas — recarregue a página para ver a versão atual (o seu rascunho fica disponível para recuperar).';

export const ANAMNESIS_STALE_PAGE_MESSAGE =
  'A página está desatualizada. Recarregue-a antes de gravar a anamnese (as suas respostas ficam no rascunho).';

/** Origem da alteração para o histórico (o documento pede médico/receção/paciente). */
export function anamnesisOrigin(
  role: 'patient' | 'doctor' | 'receptionist' | 'admin',
): 'paciente' | 'medico' | 'rececao' | 'gestao' {
  if (role === 'patient') return 'paciente';
  if (role === 'doctor') return 'medico';
  if (role === 'receptionist') return 'rececao';
  return 'gestao';
}
