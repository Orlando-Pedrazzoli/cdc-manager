// 📄 src/lib/legacy-debt-receipt.ts
// =============================================================================
// CDC Clínicas — Comprovativo de pagamento de dívida do Dentoral (A5)
// -----------------------------------------------------------------------------
// Victor (02/12/2026): "aparece a opção de emitir, mas não sai na impressora".
// O Moloni não emite recibos de faturas do Dentoral e a clínica faz o recibo à
// mão ("controle manual"). Este papel é o comprovativo para o paciente do que
// pagou — documento INTERNO, diz claramente que não é fatura nem recibo.
// =============================================================================

import { PDFDocument, PageSizes, StandardFonts, rgb } from 'pdf-lib';

export type LegacyReceiptData = {
  clinicName: string;
  clinicLegalName: string | null;
  clinicNif: string | null;
  clinicAddress: string | null;
  clinicPhone: string | null;
  patientName: string;
  processNumber: string;
  patientNif: string | null;
  invoiceNumber: string;
  invoiceDate: string; // dd/mm/aaaa
  invoiceTotalCents: number;
  paidAt: string; // dd/mm/aaaa hh:mm
  amountCents: number;
  methodLabel: string;
  receiptRef: string | null;
  note: string | null;
  remainingCents: number;
  operator: string;
};

export const eurLabel = (c: number) =>
  `${(c / 100).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;

/** Tira o que a fonte padrão do PDF (WinAnsi) não sabe desenhar */
export function pdfSafe(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7E -ÿ€]/g, '');
}

export async function legacyDebtReceiptPdf(d: LegacyReceiptData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Comprovativo de pagamento - ${pdfSafe(d.invoiceNumber)}`);
  const page = pdf.addPage(PageSizes.A5);
  const { width, height } = page.getSize();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.106, 0.165, 0.42);
  const grey = rgb(0.42, 0.44, 0.53);
  const m = 32;
  let y = height - m;

  const text = (s: string, x: number, size = 9, f = font, color = navy) => {
    page.drawText(pdfSafe(s), { x, y, size, font: f, color });
  };
  const line = (s: string, size = 9, f = font, color = navy, gap = 13) => {
    text(s, m, size, f, color);
    y -= gap;
  };
  const row = (label: string, value: string, strong = false) => {
    text(label, m, 9, font, grey);
    const v = pdfSafe(value);
    const f = strong ? bold : font;
    const size = strong ? 11 : 9;
    page.drawText(v, { x: width - m - f.widthOfTextAtSize(v, size), y, size, font: f, color: navy });
    y -= strong ? 17 : 14;
  };

  line(d.clinicName, 12, bold, navy, 14);
  if (d.clinicLegalName) line(d.clinicLegalName, 8, font, grey, 11);
  if (d.clinicNif) line(`NIF ${d.clinicNif}`, 8, font, grey, 11);
  if (d.clinicAddress) line(d.clinicAddress, 8, font, grey, 11);
  if (d.clinicPhone) line(`Tel. ${d.clinicPhone}`, 8, font, grey, 11);
  y -= 10;
  line('COMPROVATIVO DE PAGAMENTO', 13, bold, navy, 14);
  line('Dívida anterior (sistema Dentoral)', 9, font, grey, 18);

  page.drawLine({ start: { x: m, y: y + 6 }, end: { x: width - m, y: y + 6 }, thickness: 0.5, color: grey });
  y -= 8;
  row('Paciente', d.patientName);
  row('N.º de processo', d.processNumber);
  if (d.patientNif) row('NIF', d.patientNif);
  y -= 6;
  row('Fatura', d.invoiceNumber);
  row('Data da fatura', d.invoiceDate);
  row('Total da fatura', eurLabel(d.invoiceTotalCents));
  y -= 6;
  row('Data do pagamento', d.paidAt);
  row('Meio de pagamento', d.methodLabel);
  if (d.receiptRef) row('Recibo n.º', d.receiptRef);
  row('Valor pago', eurLabel(d.amountCents), true);
  row('Fica em dívida', eurLabel(d.remainingCents));
  if (d.note) {
    y -= 4;
    line(`Nota: ${d.note}`.slice(0, 90), 8, font, grey, 11);
  }
  y -= 4;
  row('Atendido por', d.operator);

  // rodapé: documento interno
  y = m + 34;
  page.drawLine({ start: { x: m, y: y + 12 }, end: { x: width - m, y: y + 12 }, thickness: 0.5, color: grey });
  line('Documento interno de conferência. Não serve de fatura nem de recibo.', 7.5, bold, grey, 10);
  line('O recibo da fatura acima é emitido em separado pela clínica.', 7.5, font, grey, 10);
  line('Processado por CDC Clínicas.', 7.5, font, grey, 10);

  return pdf.save();
}
