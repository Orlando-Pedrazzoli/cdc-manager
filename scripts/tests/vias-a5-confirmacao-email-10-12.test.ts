// 📄 scripts/tests/vias-a5-confirmacao-email-10-12.test.ts
// Receção (Eliza, 10/12/2026):
//  1. "Imprimir 2 vias (A5)" numa fatura paga de uma vez saía em 4 folhas
//     (fatura original + duplicado, recibo original + duplicado).
//  2. Confirmações feitas pelo paciente (link do email) → "Confirmada por email".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument, PageSizes } from 'pdf-lib';
import { pdfToA5, pdfsToA5, receiptsBelongInPrint } from '../../src/lib/invoice-pdf';
import { confirmationSource, confirmedByPatient, statusWithConfirmation } from '../../src/lib/confirmation-label';

async function a4(pages: number) {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage(PageSizes.A4).drawText(`via ${i + 1}`, { x: 50, y: 50 });
  return d.save();
}

(async () => {
  // --- 1. vias ------------------------------------------------------------------
  // paga de uma vez (total) → só a fatura
  assert.equal(receiptsBelongInPrint({ totalCents: 5000, payments: [{ amountCents: 5000 }] }), false);
  assert.equal(receiptsBelongInPrint({ totalCents: 5000, payments: [{ amountCents: 6000 }] }), false);
  // pagamento parcial (queixa de 09/12: 380 € com 190 € pagos) → fatura + recibo
  assert.equal(receiptsBelongInPrint({ totalCents: 38000, payments: [{ amountCents: 19000 }] }), true);
  // em várias vezes → fatura + recibos
  assert.equal(receiptsBelongInPrint({ totalCents: 38000, payments: [{ amountCents: 19000 }, { amountCents: 19000 }] }), true);
  // sem pagamentos → nada a juntar
  assert.equal(receiptsBelongInPrint({ totalCents: 5000, payments: [] }), false);

  // folhas: fatura paga de uma vez, 2 vias → 2 folhas (antes 4)
  const fatura = await a4(2); // o PDF do Moloni traz original + duplicado
  const recibo = await a4(2);
  assert.equal((await PDFDocument.load(await pdfToA5(fatura, 2))).getPageCount(), 2);
  assert.equal((await PDFDocument.load(await pdfToA5(fatura, 1))).getPageCount(), 1);
  // parcial, 2 vias → fatura 2 + recibo 2 (inalterado)
  assert.equal((await PDFDocument.load(await pdfsToA5([fatura, recibo], 2))).getPageCount(), 4);

  const route = readFileSync('src/app/api/faturas/[id]/pdf/route.ts', 'utf8');
  assert.ok(route.includes('receiptsBelongInPrint({'), 'a rota decide pelos pagamentos');
  assert.ok(route.includes('payments.amountCents') && route.includes('totalCents'), 'a rota lê os valores');

  // --- 2. origem da confirmação ------------------------------------------------
  assert.equal(statusWithConfirmation('Confirmada', 'confirmed', 'email'), 'Confirmada por email');
  assert.equal(statusWithConfirmation('Confirmada', 'confirmed', 'portal'), 'Confirmada no portal');
  assert.equal(statusWithConfirmation('Confirmada', 'confirmed', 'front-desk'), 'Confirmada pela receção');
  assert.equal(statusWithConfirmation('Confirmada', 'confirmed', null), 'Confirmada', 'sem origem (Dentoral/antigas)');
  assert.equal(statusWithConfirmation('Confirmada', 'confirmed', 'outra'), 'Confirmada');
  assert.equal(statusWithConfirmation('Chegou', 'checked-in', 'email'), 'Chegou', 'só no estado confirmada');
  assert.equal(confirmationSource('email'), 'por email');
  assert.equal(confirmedByPatient('email'), true);
  assert.equal(confirmedByPatient('portal'), true);
  assert.equal(confirmedByPatient('front-desk'), false);
  assert.equal(confirmedByPatient(null), false);

  // o link do email continua a gravar a origem 'email'
  assert.ok(readFileSync('src/actions/confirm.ts', 'utf8').includes("confirmedVia: 'email'"));
  // a agenda passa a origem ao cartão e mostra-a
  const page = readFileSync('src/app/admin/agenda/page.tsx', 'utf8');
  assert.ok(page.includes('confirmedVia: (a.confirmedVia as string | null | undefined) ?? null'));
  const grid = readFileSync('src/components/agenda/AgendaGrid.tsx', 'utf8');
  assert.equal((grid.match(/statusWithConfirmation\(/g) ?? []).length, 3, 'cartão, dica e painel');
  console.log('vias-a5-confirmacao-email-10-12: ok');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
