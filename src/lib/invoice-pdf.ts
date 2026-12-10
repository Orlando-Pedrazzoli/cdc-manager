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
 * Receção (Eliza, 10/12/2026, 11:18): fatura paga de uma vez com "Imprimir 2
 * vias (A5)" saía em 4 folhas — fatura (original + duplicado) e recibo
 * (original + duplicado). O recibo junta-se à fatura só quando o pagamento
 * NÃO a liquidou de uma só vez (pagamento parcial ou em várias vezes — a
 * queixa de 09/12 que levou a juntar os recibos). Paga de uma vez → só a
 * fatura. O recibo continua emitido no Moloni e imprime-se em Faturação.
 */
export function receiptsBelongInPrint(input: {
  totalCents: number;
  payments: { amountCents: number }[];
}): boolean {
  const ps = input.payments ?? [];
  if (ps.length === 0) return false;
  return !(ps.length === 1 && ps[0].amountCents >= input.totalCents);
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

// --- 10/12/2026 (riscos residuais, P2): descarga do PDF com limites ----------
/** Tempo máximo de cada pedido do PDF ao Moloni */
export const PDF_FETCH_TIMEOUT_MS = 20_000;
/** Tamanho máximo aceite (um PDF de fatura tem dezenas de KB) */
export const PDF_MAX_BYTES = 8 * 1024 * 1024;
/** Página HTML de download: muito mais pequena */
const HTML_MAX_BYTES = 512 * 1024;

/**
 * Só se seguem ligações do próprio Moloni (moloni.pt/.com/…, e subdomínios),
 * e só por HTTPS (10/12/2026, correções adicionais: documentos fiscais nunca
 * por HTTP, mesmo num domínio legítimo).
 */
export function isMoloniHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && /(^|\.)moloni\.[a-z]{2,3}$/i.test(u.hostname);
  } catch {
    return false;
  }
}
/** Redirecionamentos seguidos no máximo (cada destino validado ANTES do pedido) */
export const PDF_MAX_REDIRECTS = 5;

/** Lê o corpo até `max` bytes; aborta (e liberta a ligação) se passar */
export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`O Moloni enviou um ficheiro grande demais (${Math.round(declared / 1024)} KB).`);
  }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        throw new Error('O Moloni enviou um ficheiro grande demais.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Tipo de conteúdo aceite: PDF/binário, ou a página HTML de download */
export function pdfContentKind(contentType: string | null): 'pdf' | 'html' | 'other' {
  const t = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!t || t === 'application/pdf' || t === 'application/octet-stream' || t === 'application/x-pdf' || t === 'binary/octet-stream')
    return 'pdf';
  if (t === 'text/html' || t === 'application/xhtml+xml') return 'html';
  return 'other';
}

async function getWithLimits(url: string, signal: AbortSignal) {
  let current = url;
  for (let hop = 0; ; hop++) {
    if (!isMoloniHost(current)) {
      console.error('[fatura pdf] ligação recusada (fora do Moloni ou sem HTTPS):', (() => {
        try {
          const u = new URL(current);
          return `${u.protocol}//${u.hostname}`;
        } catch {
          return '?';
        }
      })());
      throw new Error(
        hop === 0
          ? 'Ligação do PDF fora do Moloni ou sem HTTPS — recusada.'
          : 'O Moloni redirecionou o PDF para fora do Moloni ou para HTTP — recusado.',
      );
    }
    let res: Response;
    try {
      // redirecionamentos à mão: o destino é validado antes de ser pedido
      res = await fetch(current, { cache: 'no-store', redirect: 'manual', signal });
    } catch (e) {
      throw new Error(
        e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
          ? 'O Moloni não entregou o PDF a tempo. Tente imprimir de novo.'
          : 'Sem ligação ao Moloni para obter o PDF.',
      );
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      if (!loc) throw new Error(`O Moloni respondeu ${res.status} sem destino.`);
      if (hop + 1 > PDF_MAX_REDIRECTS) throw new Error('O Moloni redirecionou o PDF demasiadas vezes — recusado.');
      try {
        current = new URL(loc, current).toString();
      } catch {
        throw new Error('O Moloni redirecionou o PDF para um endereço inválido — recusado.');
      }
      continue;
    }
    // (defesa) a URL final também tem de ser Moloni + HTTPS
    if (res.url && !isMoloniHost(res.url)) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error('O Moloni redirecionou o PDF para fora do Moloni ou para HTTP — recusado.');
    }
    return Object.assign(res, { finalUrl: current });
  }
}

/**
 * Descarrega o PDF certificado a partir do link do Moloni (segue a página de
 * download). Só LÊ: nunca emite nem altera documentos. Limites: tempo total
 * (PDF_FETCH_TIMEOUT_MS para os dois pedidos), tamanho, tipo de conteúdo e
 * ligações só do domínio do Moloni.
 */
export async function fetchMoloniPdf(url: string, timeoutMs = PDF_FETCH_TIMEOUT_MS): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(timeoutMs);
  const first = await getWithLimits(url, signal);
  if (!first.ok) {
    await first.body?.cancel().catch(() => undefined);
    throw new Error(`O Moloni respondeu ${first.status}.`);
  }
  const kind = pdfContentKind(first.headers.get('content-type'));
  if (kind === 'other') {
    await first.body?.cancel().catch(() => undefined);
    throw new Error(`O Moloni devolveu um conteúdo inesperado (${first.headers.get('content-type')}).`);
  }
  const firstBytes = await readCapped(first, kind === 'html' ? HTML_MAX_BYTES : PDF_MAX_BYTES).catch(e => {
    throw signal.aborted ? new Error('O Moloni não entregou o PDF a tempo. Tente imprimir de novo.') : e;
  });
  if (isPdf(firstBytes)) return firstBytes;
  if (kind !== 'html') throw new Error('O Moloni não devolveu um PDF.');
  const html = new TextDecoder('utf-8').decode(firstBytes);
  const dl = findMoloniDownloadHref(html, first.finalUrl);
  if (!dl) throw new Error('A página do Moloni não tem o link do PDF.');
  const second = await getWithLimits(dl, signal);
  if (!second.ok) {
    await second.body?.cancel().catch(() => undefined);
    throw new Error(`O Moloni não entregou o PDF (${second.status}).`);
  }
  if (pdfContentKind(second.headers.get('content-type')) !== 'pdf') {
    await second.body?.cancel().catch(() => undefined);
    throw new Error(`O Moloni devolveu um conteúdo inesperado (${second.headers.get('content-type')}).`);
  }
  const bytes = await readCapped(second, PDF_MAX_BYTES).catch(e => {
    throw signal.aborted ? new Error('O Moloni não entregou o PDF a tempo. Tente imprimir de novo.') : e;
  });
  if (!isPdf(bytes)) throw new Error('O Moloni não devolveu um PDF.');
  return bytes;
}
