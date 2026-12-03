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

/** Período da faturação: um dia, um mês ou um ano (parede de Lisboa) */
export type BillingPeriod =
  | { kind: 'day'; day: string }
  | { kind: 'month'; month: string }
  | { kind: 'year'; year: string };

export function parseBillingPeriod(
  sp: { dia?: string; mes?: string; ano?: string },
  currentMonth: string,
): BillingPeriod {
  if (/^\d{4}-\d{2}-\d{2}$/.test(sp.dia ?? '')) return { kind: 'day', day: sp.dia as string };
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
  if (p.kind === 'year') return [`${p.year}-01-01`, `${Number(p.year) + 1}-01-01`];
  const [y, m] = p.month.split('-').map(Number);
  return [`${p.month}-01`, new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)];
}
