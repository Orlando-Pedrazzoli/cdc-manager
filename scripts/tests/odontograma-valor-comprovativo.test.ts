// 📄 scripts/tests/odontograma-valor-comprovativo.test.ts
// 02/12/2026 — valor do ato no histórico do odontograma; comprovativo A5 do
// pagamento de dívida do Dentoral (Victor: "não sai na impressora").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PageSizes } from 'pdf-lib';
import { eurLabel, legacyDebtReceiptPdf, pdfSafe } from '../../src/lib/legacy-debt-receipt';

const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');

async function main() {
  // odontograma: valor em cada ato
  assert.match(read('src/lib/odontogram-history.ts'), /priceCents: typeof p\.priceCents === 'number'/);
  assert.match(read('src/components/clinico/odontograma/OdontogramaHistorico.tsx'), /money\.format\(h\.priceCents \/ 100\)/);

  // texto seguro para a fonte do PDF
  assert.equal(pdfSafe('Conceição — “ok” €'), 'Conceição - "ok" €');
  assert.equal(pdfSafe('中文 ok'), ' ok');
  assert.equal(eurLabel(22500), '225,00 EUR');

  const bytes = await legacyDebtReceiptPdf({
    clinicName: 'Centro Dentário Colombo',
    clinicLegalName: 'D. Amaral - Assistência e Prevenção Dentária, Lda.',
    clinicNif: '505887533',
    clinicAddress: 'Av. Lusíada, n.º 2, Loja 507, piso -1, 1500-392 Lisboa',
    clinicPhone: '+351 933 522 580',
    patientName: 'MARIA DA CONCEIÇÃO GONÇALVES',
    processNumber: '12345',
    patientNif: null,
    invoiceNumber: 'FT CL/2588',
    invoiceDate: '08/03/2023',
    invoiceTotalCents: 52500,
    paidAt: '02/12/2026, 12:40',
    amountCents: 22500,
    methodLabel: 'Multibanco / cartão',
    receiptRef: 'RC CL/99',
    note: 'Pagou parte — o resto em janeiro',
    remainingCents: 30000,
    operator: 'KARLA FERRAZ',
  });
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - PageSizes.A5[0]) < 0.01 && Math.abs(height - PageSizes.A5[1]) < 0.01, 'A5');

  // fica registado na conta-corrente e imprime depois de registar
  assert.match(read('src/components/faturacao/LegacyDebtPanel.tsx'), /Pagamentos e resoluções no CDC/);
  assert.match(read('src/components/faturacao/LegacyDebtActions.tsx'), /Imprimir comprovativo para o paciente \(A5\)/);
  assert.match(read('src/actions/legacy-debt.ts'), /return \{ success: true, dueCents: newDue, paymentId \}/);
  console.log('✔ odontograma-valor-comprovativo');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
