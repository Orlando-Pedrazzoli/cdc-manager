// 📄 scripts/tests/fatura-com-recibo-cobranca-10-12.test.ts
// Receção (09/12): fatura de 380 € com 190 € pagos na cobrança — "só saiu a
// fatura, o recibo não saiu". A cobrança passa a imprimir fatura + recibos.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument, PageSizes } from 'pdf-lib';
import { pdfsToA5, pdfToA5 } from '../../src/lib/invoice-pdf';
import { invoicePdfUrl } from '../../src/lib/print-pdf';

async function a4(pages: number) {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage(PageSizes.A4).drawText(`via ${i + 1}`, { x: 50, y: 50 });
  return d.save();
}

(async () => {
  const fatura = await a4(2); // original + duplicado
  const recibo = await a4(2);
  const [w, h] = PageSizes.A5;

  // 1 via: 1.ª página da fatura + 1.ª do recibo
  const um = await PDFDocument.load(await pdfsToA5([fatura, recibo], 1));
  assert.equal(um.getPageCount(), 2);
  for (const p of um.getPages()) {
    assert.equal(Math.round(p.getWidth()), Math.round(w));
    assert.equal(Math.round(p.getHeight()), Math.round(h));
  }
  // 2 vias: 2 + 2
  assert.equal((await PDFDocument.load(await pdfsToA5([fatura, recibo], 2))).getPageCount(), 4);
  // pdfToA5 continua igual
  assert.equal((await PDFDocument.load(await pdfToA5(fatura, 1))).getPageCount(), 1);

  // URL: só A5 leva os recibos
  assert.equal(invoicePdfUrl('x', 'a5', false, 1, true), '/api/faturas/x/pdf?papel=a5&vias=1&comRecibos=1');
  assert.equal(invoicePdfUrl('x', 'a4', false, undefined, true), '/api/faturas/x/pdf?papel=a4');
  assert.equal(invoicePdfUrl('x', 'a5', false, 2), '/api/faturas/x/pdf?papel=a5&vias=2');

  const modal = readFileSync('src/components/cobranca/CheckoutModal.tsx', 'utf8');
  assert.ok(modal.includes("invoicePdfUrl(result.invoiceId, 'a5', false, copies, true)"));
  const route = readFileSync('src/app/api/faturas/[id]/pdf/route.ts', 'utf8');
  assert.ok(route.includes("sp.get('comRecibos') === '1'"));
  assert.ok(route.includes('pdfsToA5([original, ...extra], copies)'));
  console.log('fatura-com-recibo-cobranca-10-12: ok');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
