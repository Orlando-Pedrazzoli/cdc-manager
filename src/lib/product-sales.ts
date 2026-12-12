// 📄 src/lib/product-sales.ts
// =============================================================================
// CDC Clínicas — Venda de produtos ao balcão: contas (7.ª ronda/B2b)
// -----------------------------------------------------------------------------
// Victor (11 e 13/11/2026): a receção precisa de lançar produtos vendidos
// diretamente ao balcão (ex.: bisnaga de branqueamento). "Estes produtos não
// passam pelos médicos, por isso não devem ser lançados por eles nem contar
// para a sua faturação." No menu, "Produtos" por baixo de "Tratamentos".
//
// Regras:
//   · o preço do catálogo é o PVP, COM IVA incluído (é o que a receção diz
//     ao paciente);
//   · cada produto tem a sua taxa de IVA (0, 6, 13 ou 23%), definida pela
//     gestão — os atos médicos são isentos, os produtos normalmente não;
//   · a venda não tem médico nem comissão.
// Contas em cêntimos, sem vírgula flutuante nos totais. Funções puras.
// =============================================================================

export const VAT_RATES = [0, 6, 13, 23] as const;
export type VatRate = (typeof VAT_RATES)[number];

export const VAT_RATE_LABEL: Record<VatRate, string> = {
  0: 'Isento (0%)',
  6: 'Reduzida (6%)',
  13: 'Intermédia (13%)',
  23: 'Normal (23%)',
};

export const SALE_MAX_LINES = 20;
export const SALE_MAX_QTY = 99;

export function isVatRate(v: unknown): v is VatRate {
  return typeof v === 'number' && (VAT_RATES as readonly number[]).includes(v);
}

export interface SaleLineInput {
  unitPriceCents: number;
  quantity: number;
  vatRate: number;
}

export interface SaleLineTotals {
  /** Total da linha, com IVA */
  totalCents: number;
  /** IVA contido no total */
  vatCents: number;
  /** Total sem IVA */
  netCents: number;
}

/** IVA contido num valor que já o inclui: total − total / (1 + taxa) */
export function vatIncluded(totalCents: number, vatRate: number): number {
  if (vatRate <= 0 || totalCents <= 0) return 0;
  return Math.round(totalCents - (totalCents * 100) / (100 + vatRate));
}

export function saleLineTotals(line: SaleLineInput): SaleLineTotals {
  const totalCents = Math.max(0, Math.round(line.unitPriceCents)) * line.quantity;
  const vatCents = vatIncluded(totalCents, line.vatRate);
  return { totalCents, vatCents, netCents: totalCents - vatCents };
}

export function saleTotals(lines: SaleLineInput[]): SaleLineTotals {
  return lines.reduce<SaleLineTotals>(
    (acc, l) => {
      const t = saleLineTotals(l);
      return {
        totalCents: acc.totalCents + t.totalCents,
        vatCents: acc.vatCents + t.vatCents,
        netCents: acc.netCents + t.netCents,
      };
    },
    { totalCents: 0, vatCents: 0, netCents: 0 },
  );
}

/** "12,50" / "12.5" / "12" → 1250; null se não for um preço válido */
export function parsePriceToCents(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(clean)) return null;
  return Math.round(Number(clean) * 100);
}

export function formatEuro(cents: number): string {
  return new Intl.NumberFormat('pt-PT', {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);
}

// -----------------------------------------------------------------------------
// 12/12/2026 (Eliza, receção): fatura da venda ao balcão emitida no Moloni,
// a partir da própria venda (botão "Emitir fatura"). Antes a receção tinha de
// a passar à mão e anotar o n.º.
// -----------------------------------------------------------------------------

/** Referência interna gravada na fatura Moloni da venda (para reconciliar) */
export const saleOurReference = (saleId: string) => `CDC-VENDA-${saleId}`;

/** Referência do artigo no Moloni (máx. 30 caracteres; única por produto) */
export const saleProductReference = (productId: string) => `PRD-${productId}`.slice(0, 30);

/**
 * Preço unitário SEM IVA, em euros, para o Moloni (que soma o IVA por cima).
 * Com 5 casas decimais, preço × (1 + taxa) volta a dar o PVP ao cêntimo:
 * 40,00 € a 23% → 32,52033 → 40,00.
 */
export function netUnitPrice(grossCents: number, vatRate: number): number {
  const gross = Math.max(0, Math.round(grossCents)) / 100;
  if (vatRate <= 0) return gross;
  return Math.round((gross / (1 + vatRate / 100)) * 100_000) / 100_000;
}

/** Total com IVA que o Moloni vai calcular para uma linha (para conferir) */
export function grossFromNet(netUnit: number, quantity: number, vatRate: number): number {
  const net = Math.round(netUnit * quantity * 100) / 100;
  const vat = Math.round(net * vatRate) / 100;
  return Math.round((net + vat) * 100);
}

export interface SaleLineForInvoice {
  productId: unknown;
  name: string;
  quantity: number;
  unitPriceCents: number;
  vatRate: number;
}

/** Linhas da fatura Moloni de uma venda: artigo "produto" (tipo 1), com IVA */
export function saleInvoiceLines(lines: SaleLineForInvoice[]) {
  return lines.map(l => {
    const unitPrice = netUnitPrice(l.unitPriceCents, l.vatRate);
    return {
      reference: saleProductReference(String(l.productId)),
      name: l.name,
      priceCents: Math.round(unitPrice * 100),
      unitPrice,
      qty: l.quantity,
      vatRate: l.vatRate,
      productType: 1 as const,
    };
  });
}

/** NIF da fatura: 9 dígitos, ou vazio = consumidor final. null = inválido */
export function parseInvoiceNif(raw: unknown): string | '' | null {
  const s = String(raw ?? '').replace(/\s/g, '');
  if (s === '' || s === '999999990') return '';
  return /^\d{9}$/.test(s) ? s : null;
}

/**
 * Estado da fatura Moloni de uma venda, para a lista e para as regras.
 *   'none'        por emitir (pode emitir-se)
 *   'manual'      n.º anotado à mão (fatura passada fora do CDC)
 *   'processing'  a emitir agora noutro posto
 *   'failed'      o Moloni recusou ou nada foi enviado — pode tentar de novo
 *   'reconcile'   resultado incerto — a gestão verifica no Moloni
 *   'issued'      emitida pelo CDC
 */
export type SaleInvoiceStatus = 'none' | 'manual' | 'processing' | 'failed' | 'reconcile' | 'issued';

export function saleInvoiceStatus(s: {
  fiscalDocument?: string | null;
  moloniInvoice?: {
    documentId?: number | null;
    state?: string | null;
    createdDocumentId?: number | null;
  } | null;
}): SaleInvoiceStatus {
  const m = s.moloniInvoice ?? null;
  if (m?.documentId) return 'issued';
  if (m?.createdDocumentId) return 'reconcile';
  if (m?.state === 'processing') return 'processing';
  if (m?.state === 'reconciliation_required') return 'reconcile';
  if (s.fiscalDocument) return 'manual';
  if (m?.state === 'failed') return 'failed';
  return 'none';
}
