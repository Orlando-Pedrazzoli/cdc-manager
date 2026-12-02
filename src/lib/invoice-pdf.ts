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

/** Reduz todas as páginas para A5 ao alto, centradas, mantendo a proporção */
export async function pdfToA5(bytes: Uint8Array | ArrayBuffer): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  out.setTitle(src.getTitle() ?? 'Fatura');
  const [w, h] = PageSizes.A5;
  const embedded = await out.embedPages(src.getPages());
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
  return out.save();
}
