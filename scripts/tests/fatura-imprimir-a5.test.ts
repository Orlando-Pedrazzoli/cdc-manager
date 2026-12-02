// 📄 scripts/tests/fatura-imprimir-a5.test.ts
// 02/12/2026 (Victor): fatura impressa na hora em A5, ou só digital no portal.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PageSizes, StandardFonts } from 'pdf-lib';
import { parsePaper, pdfToA5 } from '../../src/lib/invoice-pdf';

const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');

async function main() {
  // papel: A5 por omissão; A4 só se pedido
  assert.equal(parsePaper(null), 'a5');
  assert.equal(parsePaper('a5'), 'a5');
  assert.equal(parsePaper('a4'), 'a4');
  assert.equal(parsePaper('x'), 'a5');

  // um PDF A4 de 2 páginas (como o do Moloni) passa a 2 folhas A5
  const a4 = await PDFDocument.create();
  const font = await a4.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) {
    const p = a4.addPage(PageSizes.A4);
    p.drawText(`FT COL2026/${i} ATCUD teste`, { x: 50, y: 780, size: 12, font });
  }
  const out = await PDFDocument.load(await pdfToA5(await a4.save()));
  assert.equal(out.getPageCount(), 2);
  for (const p of out.getPages()) {
    const { width, height } = p.getSize();
    assert.ok(Math.abs(width - PageSizes.A5[0]) < 0.01, `largura A5 (${width})`);
    assert.ok(Math.abs(height - PageSizes.A5[1]) < 0.01, `altura A5 (${height})`);
  }

  // cobrança: escolha imprimir / digital, imprime só depois de emitida
  const modal = read('src/components/cobranca/CheckoutModal.tsx');
  assert.match(modal, /Imprimir agora \(A5\)/);
  assert.match(modal, /Só digital \(portal do paciente\)/);
  assert.match(modal, /delivery === 'print' && result\.invoiceId/);
  assert.match(read('src/actions/billing.ts'), /invoiceId: invoiceId \? String\(invoiceId\) : undefined/);

  // rota: paciente só as suas faturas; receção/gestão pela clínica
  const route = read('src/app/api/faturas/[id]/pdf/route.ts');
  assert.match(route, /String\(inv\.patientId\) !== String\(session\.user\.patientId\)/);
  assert.match(route, /canOperateClinic\(user, String\(inv\.clinicId\)\)/);

  // portal: "As minhas faturas"
  assert.match(read('src/app/conta/documentos/page.tsx'), /As minhas faturas/);
  console.log('✔ fatura-imprimir-a5');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
