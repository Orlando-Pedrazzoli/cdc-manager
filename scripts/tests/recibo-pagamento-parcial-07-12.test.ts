// 📄 scripts/tests/recibo-pagamento-parcial-07-12.test.ts
// Áudio do Victor (07/12): pagamento em duas vezes — imprimir o recibo do
// que foi pago, não só a fatura total.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync('src/app/api/faturas/[id]/pdf/route.ts', 'utf8');
assert.ok(route.includes("searchParams.get('recibo')"));
assert.ok(route.includes('documentPdfLink(receipt ? receipt.documentId : inv.moloniDocumentId)'));
const panel = readFileSync('src/components/faturacao/PaymentsPanel.tsx', 'utf8');
assert.ok(panel.includes('&recibo=${p.id}'));
const page = readFileSync('src/app/admin/faturacao/[id]/page.tsx', 'utf8');
assert.ok(page.includes('receiptPrintable: receiptOf.has(String(p._id))'));
console.log('recibo-pagamento-parcial-07-12: ok');
