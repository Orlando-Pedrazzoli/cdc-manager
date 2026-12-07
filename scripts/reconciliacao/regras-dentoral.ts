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
