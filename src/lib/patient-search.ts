// 📄 src/lib/patient-search.ts
// =============================================================================
// CDC Clínicas — Pesquisa de paciente: UM filtro e UM formato de resultado
// -----------------------------------------------------------------------------
// Apontamento 02 da 2.ª reunião: "muitos pacientes com o mesmo nome e data
// de nascimento — na marcação ou ao abrir a ficha é difícil confirmar se é
// a pessoa certa". Até aqui havia 4 cópias do filtro (header, agenda,
// listagem admin, listagem do médico) com 3 caminhos (processo, telefone,
// nome). Passa a haver um só, com 6 caminhos, e um resultado com o que
// identifica inequivocamente a pessoa: foto, NIF, nº de utente, telemóvel
// e data de nascimento.
//
// Caminhos do filtro (todos em $or — o termo bate em QUALQUER um):
//   · nº de processo   — termo só dígitos, 1–6 (n e 500000+n — Buraca)
//   · telemóvel        — ≥6 dígitos → contido no número guardado (E.164)
//                        (índice phoneKeys — lib/patient-search-keys)
//   · NIF              — exatamente 9 dígitos (igualdade)
//   · nº de utente SNS — exatamente 9 dígitos (igualdade)
//   · data nascimento  — dd/mm/aaaa, dd-mm-aaaa ou aaaa-mm-dd (dia exato;
//                        birthDate é guardado a 00:00Z — ver validations)
//   · nome             — todas as palavras têm de aparecer (ordem livre,
//                        sem distinguir acentos — índice nameKeys)
//
// Um termo de 9 dígitos tenta telefone + NIF + utente ao mesmo tempo: o
// utilizador não precisa de dizer o que está a colar.
//
// SERVER-ONLY (usa as URLs pré-assinadas de lib/storage). Os componentes de cliente
// importam apenas o TIPO PatientSearchHit (`import type` — apagado no build).
// =============================================================================

import { birthDayRange } from '@/lib/birth-date';
import { previewUrl } from '@/lib/storage';
import { PROCESS_NUMBER_RESERVED_FROM } from '@/lib/domain';
import Patient from '@/models/Patient';
import {
  nameSearchClauses,
  numberedPatientsFilter,
  phoneSearchClauses,
  processNumberClause,
} from '@/lib/patient-search-keys';

export interface PatientSearchHit {
  id: string;
  processNumber: number;
  name: string;
  phone: string | null;
  nif: string | null;
  snsNumber: string | null;
  /** dd/mm/aaaa (Lisboa) — já formatada */
  birth: string | null;
  /** Miniatura pré-assinada (R2) ou null sem foto */
  photoUrl: string | null;
  /** Texto de uma linha para inputs que mostram o paciente escolhido */
  label: string;
}

/** Campos a pedir ao Mongo para construir um PatientSearchHit */
export const PATIENT_SEARCH_SELECT =
  'processNumber name phone nif snsNumber birthDate photoPublicId';

const birthFmt = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Lisbon',
});

/** dd/mm/aaaa · dd-mm-aaaa · aaaa-mm-dd → intervalo do dia (lib/birth-date.birthDayRange) ou null */
function birthRangeFromTerm(term: string): { $gte: Date; $lt: Date } | null {
  let y: number, m: number, d: number;
  let match = term.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (match) {
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  } else {
    match = term.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const start = new Date(Date.UTC(y, m - 1, d));
  if (start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return null;
  // Pedidos de 04/12 (09): apanha também as fichas migradas, gravadas à
  // meia-noite de Lisboa (22:00Z/23:00Z do dia anterior) — lib/birth-date
  return birthDayRange(y, m, d);
}

/**
 * Devolve as cláusulas $or para o termo, ou [] se o termo não dá para
 * pesquisar (menos de 2 caracteres úteis). O chamador junta o resto do
 * filtro (status, _id $in, …).
 */
export function patientSearchOr(rawTerm: string): Record<string, unknown>[] {
  const term = rawTerm.trim();
  if (term.length < 2) return [];

  const digits = term.replace(/\D/g, '');
  const or: Record<string, unknown>[] = [];

  // Uma data escrita (10/10/1980) tem 8 dígitos — não é um telemóvel
  const birth = birthRangeFromTerm(term);
  if (birth) {
    or.push({ birthDate: birth });
  }
  if (/^\d{1,6}$/.test(term)) {
    const n = Number(term);
    // Buraca (migração 30/11/2026): o n.º antigo 1234 é hoje o 501234 — a
    // receção da Buraca continua a encontrá-lo pelo número que conhece
    // Desempenho 2c (04/12): com $type para poder usar o índice parcial
    or.push(
      n > 0 && n < PROCESS_NUMBER_RESERVED_FROM
        ? processNumberClause([n, PROCESS_NUMBER_RESERVED_FROM + n])
        : processNumberClause(n),
    );
  }
  if (!birth && digits.length >= 6) {
    // Desempenho 2/7 (04/12): por fragmentos indexados (phoneKeys)
    or.push(...phoneSearchClauses(digits));
  }
  const compact = term.replace(/\s/g, '');
  if (/^\d{9}$/.test(compact)) {
    or.push({ nif: compact });
    or.push({ snsNumber: compact });
  }
  // Nome: só quando o termo tem letras — um termo numérico puro não deve
  // fazer regex sobre todos os nomes da base
  // Desempenho 2/7 (04/12): por fragmentos indexados (nameKeys) e
  // confirmação no nome normalizado — mesma regra, sem distinguir acentos
  if (/\p{L}/u.test(term)) {
    or.push(...nameSearchClauses(term));
  }
  return or;
}

/** Documento lean do Patient (com PATIENT_SEARCH_SELECT) → hit.
 *  Assíncrono: a URL da foto é pré-assinada (lib/storage). */
export async function toPatientSearchHit(p: {
  _id: unknown;
  processNumber?: number | null;
  name?: string | null;
  phone?: string | null;
  nif?: string | null;
  snsNumber?: string | null;
  birthDate?: Date | null;
  photoPublicId?: string | null;
}): Promise<PatientSearchHit> {
  const name = p.name ?? '';
  const processNumber = p.processNumber ?? 0;
  const phone = p.phone ?? null;
  const birth = p.birthDate ? birthFmt.format(p.birthDate) : null;
  return {
    id: String(p._id),
    processNumber,
    name,
    phone,
    nif: p.nif ?? null,
    snsNumber: p.snsNumber ?? null,
    birth,
    photoUrl: p.photoPublicId
      ? await previewUrl(p.photoPublicId, { width: 96, fresh: true })
      : null,
    // Pré-marcação (1.ª vez, sem ficha): sem n.º de processo
    label: `${processNumber || 'Pré-marcação'} · ${name}${birth ? ` · ${birth}` : ''}${phone ? ` · ${phone}` : ''}`,
  };
}

/**
 * Victor (02/12/2026): "ter a opção de pesquisar pacientes que não têm
 * ficha, os que são de primeira vez". As pré-marcações não têm n.º de
 * processo: ordenadas por número ficavam no fim e o limite de 8 cortava-as.
 * Aqui vão à parte (no máximo metade da lista, as mais recentes primeiro) e
 * as fichas numeradas enchem o resto.
 */
export async function findPatientsForSearch(
  base: Record<string, unknown>,
  limit = 8,
): Promise<PatientSearchHit[]> {
  const firstMax = Math.max(1, Math.floor(limit / 2));
  const [firsts, numbered] = await Promise.all([
    Patient.find({ ...base, provisional: true })
      .sort({ createdAt: -1 })
      .limit(firstMax)
      .select(PATIENT_SEARCH_SELECT)
      .lean(),
    // Desempenho 2c: numeradas com $type → ordem pelo índice do n.º
    Patient.find(numberedPatientsFilter(base))
      .sort({ processNumber: -1 })
      .limit(limit)
      .select(PATIENT_SEARCH_SELECT)
      .lean(),
  ]);
  return Promise.all(
    [...firsts, ...numbered].slice(0, limit).map(toPatientSearchHit),
  );
}
