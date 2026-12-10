// 📄 scripts/tests/fatura-imprimir-a5.test.ts
// 02/12/2026 (Victor): fatura impressa na hora em A5, ou só digital no portal.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PageSizes, StandardFonts } from 'pdf-lib';
import { findMoloniDownloadHref, parseCopies, parsePaper, pdfToA5 } from '../../src/lib/invoice-pdf';
import { requireDocumentId } from '../../src/lib/moloni';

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

  // 1 via = só a 1.ª página (original); 2 vias = as duas; sem parâmetro = todas
  assert.equal(parseCopies('1'), 1);
  assert.equal(parseCopies('2'), 2);
  assert.equal(parseCopies(null), null);
  assert.equal(parseCopies('3'), null);
  const bytesA4 = await a4.save();
  assert.equal((await PDFDocument.load(await pdfToA5(bytesA4, 1))).getPageCount(), 1);
  assert.equal((await PDFDocument.load(await pdfToA5(bytesA4, 2))).getPageCount(), 2);
  assert.equal((await PDFDocument.load(await pdfToA5(bytesA4, null))).getPageCount(), 2);

  // página de download do Moloni → link "Descarregar"
  const page = '<a href="https://www.moloni.pt/downloads/?h=x&amp;i=1">EN</a><a class="btn" href="https://www.moloni.pt/index.php?action=getDownload&amp;h=abc&amp;d=9&amp;e=a%40b.pt&amp;i=1">Descarregar</a>';
  assert.equal(
    findMoloniDownloadHref(page, 'https://www.moloni.pt/downloads/index.php?h=abc'),
    'https://www.moloni.pt/index.php?action=getDownload&h=abc&d=9&e=a%40b.pt&i=1',
  );
  assert.equal(findMoloniDownloadHref("<a href='/index.php?action=getDownload&amp;h=z'>D</a>", 'https://www.moloni.pt/downloads/'), 'https://www.moloni.pt/index.php?action=getDownload&h=z');
  assert.equal(findMoloniDownloadHref('<p>sem link</p>', 'https://www.moloni.pt/'), null);

  // resposta do Moloni sem document_id → erro (antes ficava com o número de outra fatura)
  assert.equal(requireDocumentId({ valid: 1, document_id: 123 }, 'invoices/insert'), 123);
  for (const bad of [{ valid: 1 }, [], null, { document_id: 0 }, { document_id: '5' }]) {
    assert.throws(() => requireDocumentId(bad, 'invoices/insert'), /resposta sem document_id/);
  }
  // 0,00 €: não se emite no Moloni
  const emission = read('src/lib/moloni-emission.ts');
  assert.match(emission, /return \{ status: 'zero' \}/);
  assert.match(emission, /Documento de 0,00 €: não há fatura a emitir no Moloni\./);

  // cobrança: escolha imprimir / digital, imprime só depois de emitida
  const modal = read('src/components/cobranca/CheckoutModal.tsx');
  assert.match(modal, /Imprimir 1 via \(A5\)/);
  assert.match(modal, /Imprimir 2 vias \(A5\)/);
  assert.match(modal, /Só digital \(portal do paciente\)/);
  assert.match(modal, /delivery !== 'digital' && result\.invoiceId/);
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
