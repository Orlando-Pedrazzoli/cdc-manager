// 📄 src/lib/print-pdf.ts
// =============================================================================
// CDC Clínicas — Imprimir um PDF sem sair da página (02/12/2026)
// -----------------------------------------------------------------------------
// Descarrega o PDF, abre-o numa moldura escondida e chama a impressão do
// browser: aparece logo a janela de imprimir, com a folha já no tamanho do PDF
// (A5 nas faturas). Se o browser não deixar imprimir a moldura, abre o PDF
// num separador novo. Só no cliente.
// =============================================================================

export async function printPdf(
  url: string,
): Promise<{ error?: string; receipts?: { expected: number; included: number } }> {
  let blobUrl: string;
  let receipts: { expected: number; included: number } | undefined;
  try {
    // 10/12/2026 (P2): nunca fica à espera para sempre
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(75_000) });
    if (!res.ok) return { error: (await res.text()) || `Erro ${res.status}` };
    // 10/12/2026: fatura + recibos — quantos deviam vir e quantos vieram
    const exp = res.headers.get('X-Recibos-Esperados');
    const inc = res.headers.get('X-Recibos-Incluidos');
    if (exp !== null && inc !== null) receipts = { expected: Number(exp), included: Number(inc) };
    blobUrl = URL.createObjectURL(await res.blob());
  } catch (e) {
    if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'))
      return { error: 'O PDF demorou demasiado. Tente imprimir de novo (nada foi emitido).' };
    return { error: 'Sem ligação para obter o PDF.' };
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  frame.src = blobUrl;
  const cleanup = () => {
    frame.remove();
    URL.revokeObjectURL(blobUrl);
  };
  frame.onload = () => {
    setTimeout(() => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        window.open(blobUrl, '_blank', 'noopener');
      }
      // dá tempo à janela de impressão; depois limpa
      setTimeout(cleanup, 120_000);
    }, 300);
  };
  document.body.appendChild(frame);
  return receipts ? { receipts } : {};
}

/** Endereço do PDF certificado da fatura (A5 por omissão; `copies` 1 ou 2 vias;
 *  `withReceipts`: a fatura seguida dos recibos já emitidos — 10/12/2026) */
export const invoicePdfUrl = (
  invoiceId: string,
  paper: 'a5' | 'a4' = 'a5',
  download = false,
  copies?: 1 | 2,
  withReceipts = false,
) =>
  `/api/faturas/${invoiceId}/pdf?papel=${paper}${copies ? `&vias=${copies}` : ''}${
    withReceipts && paper === 'a5' ? '&comRecibos=1' : ''
  }${download ? '&download=1' : ''}`;

/** Texto do aviso quando a impressão não traz todos os recibos (ou null) */
export function missingReceiptsWarning(expected: number, included: number): string | null {
  if (!(expected > included)) return null;
  const missing = expected - included;
  return `Atenção: a impressão tem a fatura e ${included} de ${expected} recibo${expected > 1 ? 's' : ''} — ${
    missing > 1 ? `faltam ${missing} recibos` : 'falta 1 recibo'
  }. Imprima o que falta em Faturação → fatura → "Imprimir A5" no pagamento (se ainda não tiver recibo, use "Emitir recibo").`;
}

/** 12/12/2026: PDF da fatura (ou do recibo) de uma venda ao balcão */
export const salePdfUrl = (
  saleId: string,
  opts: { paper?: 'a5' | 'a4'; copies?: 1 | 2; receipt?: boolean; download?: boolean } = {},
) =>
  `/api/vendas/${saleId}/pdf?papel=${opts.paper ?? 'a5'}${opts.copies ? `&vias=${opts.copies}` : ''}${
    opts.receipt ? '&doc=recibo' : ''
  }${opts.download ? '&download=1' : ''}`;
