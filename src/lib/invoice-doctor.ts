// 📄 src/lib/invoice-doctor.ts
// =============================================================================
// CDC Clínicas — Médico de cada fatura (regras puras, testáveis)
// -----------------------------------------------------------------------------
// Parte 2 do primeiro dia (Victor, 02/12/2026, pontos 01 e 02): filtrar a
// faturação por médico e identificar, em cada fatura, o médico que lançou o
// ato e quem faturou.
// Uma fatura pode ter atos de médicos diferentes: o valor de cada médico é a
// soma das SUAS linhas (valor com desconto, tal como ficou na fatura — nunca
// recalculado pelo catálogo atual). A fatura aparece no filtro de um médico se
// tiver pelo menos uma linha dele.
// =============================================================================

export interface InvoiceLineLike {
  procedureId: unknown;
  priceCents?: number | null;
}

/** Cêntimos de cada médico numa fatura (chave '' = ato sem médico) */
export function invoiceDoctorCents(
  lines: readonly InvoiceLineLike[],
  doctorOfProcedure: ReadonlyMap<string, string | null>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const doctorId = doctorOfProcedure.get(String(l.procedureId)) ?? '';
    out.set(doctorId, (out.get(doctorId) ?? 0) + Math.max(0, Number(l.priceCents ?? 0)));
  }
  return out;
}

/**
 * Período da faturação: um dia, vários dias seguidos (Victor, 04/12/2026:
 * "de dia 10 até dia 15"), um mês ou um ano (parede de Lisboa). No intervalo,
 * `from` e `to` entram os DOIS (o dia 15 conta inteiro).
 */
export type BillingPeriod =
  | { kind: 'day'; day: string }
  | { kind: 'range'; from: string; to: string }
  | { kind: 'month'; month: string }
  | { kind: 'year'; year: string };

/** 'YYYY-MM-DD' que existe no calendário (rejeita 2026-02-31) */
function isCalendarDay(s: string | undefined): s is string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return false;
  const [y, m, d] = (s as string).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseBillingPeriod(
  sp: { dia?: string; ate?: string; mes?: string; ano?: string },
  currentMonth: string,
): BillingPeriod {
  if (isCalendarDay(sp.dia)) {
    // "Até" vazio, inválido ou igual ao início → um só dia (como antes).
    // Datas trocadas (até antes do início) ordenam-se sozinhas.
    if (isCalendarDay(sp.ate) && sp.ate !== sp.dia) {
      const [from, to] = sp.ate < sp.dia ? [sp.ate, sp.dia] : [sp.dia, sp.ate];
      return { kind: 'range', from, to };
    }
    return { kind: 'day', day: sp.dia };
  }
  // Só «Até» preenchido: vale como esse dia
  if (isCalendarDay(sp.ate)) return { kind: 'day', day: sp.ate };
  if (/^\d{4}$/.test(sp.ano ?? '')) return { kind: 'year', year: sp.ano as string };
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes ?? '')) return { kind: 'month', month: sp.mes as string };
  return { kind: 'month', month: currentMonth };
}

/** Datas civis [início, fim) do período ('YYYY-MM-DD') */
export function billingPeriodDays(p: BillingPeriod): [string, string] {
  if (p.kind === 'day') {
    const [y, m, d] = p.day.split('-').map(Number);
    return [p.day, new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)];
  }
  if (p.kind === 'range') {
    const [y, m, d] = p.to.split('-').map(Number);
    return [p.from, new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)];
  }
  if (p.kind === 'year') return [`${p.year}-01-01`, `${Number(p.year) + 1}-01-01`];
  const [y, m] = p.month.split('-').map(Number);
  return [`${p.month}-01`, new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)];
}

// -----------------------------------------------------------------------------
// Auditoria 4 (03/12/2026): pesquisa dos documentos do Dentoral
// -----------------------------------------------------------------------------
// A coleção `legacyinvoices` tem centenas de milhares de documentos. Antes a
// pesquisa usava uma regex SEM âncora em `displayNumber` ("FT CL/156"), que
// não aproveita índice nenhum e lê a coleção da clínica inteira.
// Agora o texto da pesquisa é desmontado nos campos que o documento já tem
// separados (`kind` "FT", `series` "CL", `number` 156): a pesquisa vai ao
// índice { clinicId, number } e afina pela série e pelo tipo. Nada é
// acrescentado aos documentos do Dentoral (nenhuma migração).

export interface LegacyDocQuery {
  /** Número do documento (ccorrentes.DocPri) */
  number: number;
  /** Série, em maiúsculas (ex.: 'CL', 'BU1'), se foi escrita */
  series: string | null;
  /** Tipo (ex.: 'FT', 'FR', 'NC', 'RE'), se foi escrito */
  kind: string | null;
}

/**
 * "FT CL/156", "cl/156", "FT 156", "156" → { kind, series, number }.
 * Sem número no fim → null (a pesquisa fica só pelo paciente).
 */
export function parseLegacyDocQuery(raw: string): LegacyDocQuery | null {
  const t = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  const m = /^(?:([A-Z]{1,4})\s+)?(?:([A-Z0-9]{1,10})\s*\/\s*)?(\d{1,9})$/.exec(t);
  if (!m) return null;
  const number = Number(m[3]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return { kind: m[1] ?? null, series: m[2] ?? null, number };
}

/** Cêntimos das linhas de um médico num documento do Dentoral */
export function legacyDoctorCents(
  lines: readonly { doctorId?: unknown; patientCents?: number | null; voided?: boolean | null }[],
  doctorId: string,
): number {
  return lines
    .filter(l => !l.voided && l.doctorId != null && String(l.doctorId) === doctorId)
    .reduce((s, l) => s + Math.max(0, Number(l.patientCents ?? 0)), 0);
}

/**
 * Chave do médico no CDC para o operador que emitiu o documento no Dentoral
 * (`issuedByLegacyOperator` = medicos.Codigo da instalação da clínica):
 * Colombo 'dentoral:<n>', Buraca 'buraca:dentoral:<n>' (os da Buraca que já
 * existiam no Colombo foram ligados pelo nome — legacyData.buraca.codigo).
 */
export function legacyOperatorKeys(
  clinicSlug: string,
  operator: string | number | null | undefined,
): { legacyId: string; buracaCode: number | null } | null {
  const n = Number(operator);
  if (!Number.isInteger(n) || n <= 0) return null;
  return clinicSlug === 'buraca'
    ? { legacyId: `buraca:dentoral:${n}`, buracaCode: n }
    : { legacyId: `dentoral:${n}`, buracaCode: null };
}

// -----------------------------------------------------------------------------
// Paginação da faturação (auditoria 4): antes a lista cortava em 500/2000
// documentos sem avisar, e os filtros de médico e de quem faturou eram
// aplicados DEPOIS do corte — podiam esconder faturas.
// -----------------------------------------------------------------------------
export const BILLING_PAGE_SIZE = 200;
export const LEGACY_PAGE_SIZE = 100;

export function pageWindow(
  total: number,
  pageParam: unknown,
  size: number,
): { page: number; pages: number; skip: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(total / size));
  const raw = Number(pageParam);
  const page = Number.isInteger(raw) && raw >= 1 ? Math.min(raw, pages) : 1;
  const skip = (page - 1) * size;
  return { page, pages, skip, from: total ? skip + 1 : 0, to: Math.min(total, skip + size) };
}

// -----------------------------------------------------------------------------
// Filtro por médico (auditoria de desempenho, 04/12/2026): as faturas
// candidatas são as do mesmo filtro da página (período ou pesquisa, e quem
// faturou), nas clínicas indicadas. Os atos dessas faturas confirmam-se
// depois pelo _id — nunca se percorre o histórico do médico em procedures.
// `base` pode trazer o seu próprio $or (anuladas, pesquisa): por isso, com
// mais condições, junta-se com $and em vez de as misturar no mesmo objeto.
// -----------------------------------------------------------------------------
export function invoiceCandidatesFilter(
  clinicIds: readonly unknown[],
  base: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const clinicPart = { clinicId: { $in: [...clinicIds] } };
  return Object.keys(extra).length
    ? { ...clinicPart, $and: [base, extra] }
    : { ...clinicPart, ...base };
}
