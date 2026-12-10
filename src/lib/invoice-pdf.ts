// 📄 src/lib/invoice-pdf.ts
// =============================================================================
// CDC Clínicas — PDF da fatura para imprimir (02/12/2026, pedido do Victor)
// -----------------------------------------------------------------------------
// "Ao emitir fatura ela não sai direto na impressora […] O ideal é ter opção:
// digital no portal do paciente, ou imprimir direto na hora, já em A5."
//
// O documento impresso é SEMPRE o PDF certificado do Moloni (com ATCUD e QR):
// aqui só se reduz cada página A4 para uma folha A5, sem tocar no conteúdo.
// =============================================================================

import { PDFDocument, PageSizes } from 'pdf-lib';

export type InvoicePaper = 'a4' | 'a5';

export function parsePaper(v: string | null | undefined): InvoicePaper {
  return v === 'a4' ? 'a4' : 'a5';
}

/** Vias a imprimir: 1 = só o original (1.ª página); 2 = original e duplicado */
export function parseCopies(v: string | null | undefined): 1 | 2 | null {
  return v === '1' ? 1 : v === '2' ? 2 : null;
}

/**
 * Reduz as páginas para A5 ao alto, centradas, mantendo a proporção.
 * `maxPages` (Victor, 02/12/2026: "a receção escolhe na hora" 1 ou 2 vias):
 * o PDF do Moloni traz o original e o duplicado, uma via por página.
 */
export async function pdfToA5(bytes: Uint8Array | ArrayBuffer, maxPages?: number | null): Promise<Uint8Array> {
  return pdfsToA5([bytes], maxPages);
}

/**
 * Auditoria de 10/12/2026 (P1): quantos recibos a impressão "fatura + recibos"
 * devia trazer. Com recibos automáticos, um por pagamento registado (um
 * pagamento ainda sem recibo conta como em falta); sem eles (pagamentos
 * registados à mão no Moloni), os que estão associados à fatura.
 */
export function receiptsExpected(input: {
  automaticReceipts: boolean;
  paymentIds: string[];
  linkedPaymentIds: string[];
}): number {
  if (!input.automaticReceipts) return input.linkedPaymentIds.length;
  return new Set([...input.paymentIds, ...input.linkedPaymentIds]).size;
}

/**
 * 10/12/2026 (queixa da receção: fatura de 380 € paga em parte, 190 € — "só
 * saiu a fatura, o recibo não saiu"): vários documentos do Moloni (a fatura e
 * os recibos dos pagamentos) num só PDF A5, pela ordem dada, para uma única
 * janela de impressão. `maxPages` aplica-se a cada documento (vias).
 */
export async function pdfsToA5(sources: (Uint8Array | ArrayBuffer)[], maxPages?: number | null): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const [w, h] = PageSizes.A5;
  for (const bytes of sources) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    if (out.getPageCount() === 0) out.setTitle(src.getTitle() ?? 'Fatura');
    const pages = src.getPages();
    const embedded = await out.embedPages(maxPages ? pages.slice(0, Math.max(1, maxPages)) : pages);
    for (const p of embedded) {
      const scale = Math.min(w / p.width, h / p.height);
      const page = out.addPage([w, h]);
      page.drawPage(p, {
        x: (w - p.width * scale) / 2,
        y: (h - p.height * scale) / 2,
        xScale: scale,
        yScale: scale,
      });
    }
  }
  return out.save();
}

const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF

/**
 * Link "Descarregar" da página de download do Moloni. O `documents/getPDFLink`
 * devolve uma página HTML ("… | Powered by Moloni") e não o PDF; o ficheiro
 * está no link `index.php?action=getDownload&h=…&d=…&e=…&i=…` dessa página
 * (visto em produção a 02/12/2026).
 */
export function findMoloniDownloadHref(html: string, pageUrl: string): string | null {
  const m = html.match(/href\s*=\s*["']([^"']*action=getDownload[^"']*)["']/i);
  if (!m) return null;
  const href = m[1].replace(/&amp;/g, '&');
  try {
    return new URL(href, pageUrl).toString();
  } catch {
    return null;
  }
}

/** Descarrega o PDF certificado a partir do link do Moloni (segue a página de download) */
export async function fetchMoloniPdf(url: string): Promise<Uint8Array> {
  const first = await fetch(url, { cache: 'no-store', redirect: 'follow' });
  if (!first.ok) throw new Error(`O Moloni respondeu ${first.status}.`);
  const firstBytes = new Uint8Array(await first.arrayBuffer());
  if (isPdf(firstBytes)) return firstBytes;
  const html = new TextDecoder('utf-8').decode(firstBytes);
  const dl = findMoloniDownloadHref(html, first.url || url);
  if (!dl) throw new Error('A página do Moloni não tem o link do PDF.');
  const second = await fetch(dl, { cache: 'no-store', redirect: 'follow' });
  if (!second.ok) throw new Error(`O Moloni não entregou o PDF (${second.status}).`);
  const bytes = new Uint8Array(await second.arrayBuffer());
  if (!isPdf(bytes)) throw new Error('O Moloni não devolveu um PDF.');
  return bytes;
}
