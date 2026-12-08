// 📄 scripts/reconciliacao/regras-dentoral.ts
// =============================================================================
// Regras do Dentoral confirmadas nos relatórios de 01/12/2026 (Victor, 04/12):
// comissão = 40 % fixo sobre o valor líquido do ato, arredondada ATO A ATO,
// devida mesmo que o ato ainda não esteja pago (Dra. Nataliia: 253,80 € com
// 90 € por receber). Ex.: 39,99 € → 16,00 € (Dra. Christina fecha em 366,00 €).
// =============================================================================

export const DENTORAL_COMMISSION_RATE = 0.4;

/** Comissão de um ato no Dentoral, em cêntimos (arredondada ao cêntimo). */
export function dentoralCommissionCents(priceCents: number): number {
  return Math.round(priceCents * DENTORAL_COMMISSION_RATE);
}

/** Soma das comissões ato a ato (é assim que o apuramento do Dentoral fecha). */
export function dentoralCommissionTotalCents(pricesCents: number[]): number {
  return pricesCents.reduce((t, p) => t + dentoralCommissionCents(p), 0);
}

// -----------------------------------------------------------------------------
// Ato do Dentoral → linha da fatura que o cobrou
// -----------------------------------------------------------------------------
// O "Tratamentos realizados" e o "Apuramento de comissões" do Dentoral usam o
// valor FATURADO (doclin.ValPac, já com o desconto do documento) e deixam de
// fora os atos sem fatura. O tratexec.ValuePac (o que a migração copiou) é o
// valor do registo do ato. Reconciliação de 07/12: com o valor faturado, 01/12
// dá 114 atos, 6 427,49 € e 2 571,00 € — igual aos relatórios do Victor.
// Liga-se pelo mesmo paciente + código + médico; atos iguais repetidos
// (ex.: 2 restaurações 028) consomem as linhas pela ordem.

export type DentoralAct = { aux: number; pac: number; code: string; clinico: number };
export type DentoralDocLine = {
  terc: number;
  code: string;
  clinico: number;
  doc: string; // ex.: 'FR 177699'
  netCents: number; // doclin.ValPac (já líquido)
  discountPct: number; // doclin.Desconto (percentagem, ex.: 10)
};

export function matchActsToDocLines(
  acts: DentoralAct[],
  lines: DentoralDocLine[],
): Map<number, DentoralDocLine | null> {
  const free = new Map<string, DentoralDocLine[]>();
  for (const l of lines) {
    const k = `${l.terc}|${l.code}|${l.clinico}`;
    (free.get(k) ?? free.set(k, []).get(k)!).push(l);
  }
  const out = new Map<number, DentoralDocLine | null>();
  for (const a of [...acts].sort((x, y) => x.aux - y.aux)) {
    out.set(a.aux, free.get(`${a.pac}|${a.code}|${a.clinico}`)?.shift() ?? null);
  }
  return out;
}

export type SemFatura = 'anular' | 'cobrar' | 'manter';

export type ActFix = {
  priceCents: number;
  discountMode: 'percent' | null;
  discountPct: number | null;
  discountCents: number;
  commissionRate: number;
  commissionBaseCents: number;
  commissionCents: number;
  status: 'invoiced' | 'completed' | 'void';
  documento: string | null;
};

/**
 * O que o ato do CDC deve ficar a ter, segundo o Dentoral.
 * · com fatura → valor faturado, desconto do documento, comissão 40 % fixa
 * · sem fatura → segundo a decisão do Victor:
 *     anular  → fora da produção e da comissão (como no apuramento do Dentoral)
 *     cobrar  → volta à fila de Cobranças (dívida), comissão 40 % ao faturar
 *     manter  → fica como está (faturado, 0 % de comissão) — conta na produção
 */
export function plannedFix(
  registeredCents: number,
  line: DentoralDocLine | null,
  semFatura: SemFatura,
): ActFix {
  if (line) {
    const pct = line.discountPct > 0 ? line.discountPct : null;
    return {
      priceCents: line.netCents,
      discountMode: pct ? 'percent' : null,
      discountPct: pct,
      discountCents: pct ? Math.max(0, registeredCents - line.netCents) : 0,
      commissionRate: DENTORAL_COMMISSION_RATE,
      commissionBaseCents: line.netCents,
      commissionCents: dentoralCommissionCents(line.netCents),
      status: 'invoiced',
      documento: line.doc,
    };
  }
  const base = {
    priceCents: registeredCents,
    discountMode: null,
    discountPct: null,
    discountCents: 0,
    documento: null,
  } as const;
  if (semFatura === 'anular') {
    return { ...base, commissionRate: 0, commissionBaseCents: 0, commissionCents: 0, status: 'void' };
  }
  if (semFatura === 'cobrar') {
    return {
      ...base,
      commissionRate: DENTORAL_COMMISSION_RATE,
      commissionBaseCents: registeredCents,
      commissionCents: dentoralCommissionCents(registeredCents),
      status: 'completed',
    };
  }
  return { ...base, commissionRate: 0, commissionBaseCents: 0, commissionCents: 0, status: 'invoiced' };
}
