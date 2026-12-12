// 📄 src/app/api/vendas/[id]/pdf/route.ts
// =============================================================================
// CDC Clínicas — PDF certificado da fatura (ou do recibo) de uma venda ao
// balcão, para imprimir ou descarregar (12/12/2026, Eliza: "não conseguimos
// repassar a fatura impressa para o paciente" e a receção não tem acesso ao
// Moloni).
// -----------------------------------------------------------------------------
// GET /api/vendas/<id>/pdf?papel=a5|a4[&vias=1|2][&doc=recibo][&download=1]
// Como nas faturas dos atos (api/faturas/[id]/pdf): o conteúdo é o PDF do
// Moloni; em A5 só é reduzido. Venda paga de uma vez → só a fatura (o recibo
// imprime-se à parte, com doc=recibo). Receção e gestão das clínicas em que
// operam.
// =============================================================================

import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import ProductSale from '@/models/ProductSale';
import User, { canOperateClinic } from '@/models/User';
import { documentPdfLink } from '@/lib/moloni';
import { fetchMoloniPdf, parseCopies, parsePaper, pdfToA5 } from '@/lib/invoice-pdf';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const OID = /^[0-9a-fA-F]{24}$/;
const text = (msg: string, status: number) =>
  new NextResponse(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const role = session?.user?.role ?? '';
  if (!session?.user?.id) return text('Não autorizado', 401);
  if (role !== 'admin' && role !== 'receptionist') return text('Não autorizado', 403);
  const { id } = await params;
  if (!OID.test(id)) return text('Não encontrado', 404);

  await dbConnect();
  const [sale, user] = await Promise.all([
    ProductSale.findById(id).select('clinicId moloniInvoice moloniReceipt').lean(),
    User.findById(session.user.id).select('role status clinicIds').lean(),
  ]);
  if (!sale) return text('Não encontrado', 404);
  if (!user || user.status !== 'active' || user.role !== role || !canOperateClinic(user, String(sale.clinicId))) {
    return text('Não encontrado', 404);
  }

  const sp = new URL(req.url).searchParams;
  const wantReceipt = sp.get('doc') === 'recibo';
  const doc = wantReceipt ? sale.moloniReceipt : sale.moloniInvoice;
  if (!doc?.documentId) {
    return text(
      wantReceipt
        ? 'O recibo desta venda ainda não foi emitido no Moloni.'
        : 'A fatura desta venda ainda não foi emitida no Moloni.',
      409,
    );
  }

  try {
    const url = await documentPdfLink(doc.documentId);
    if (!url) return text('O Moloni não devolveu o PDF.', 502);
    const original = await fetchMoloniPdf(url);
    const paper = parsePaper(sp.get('papel'));
    const copies = parseCopies(sp.get('vias'));
    const bytes = paper === 'a5' ? await pdfToA5(original, copies) : original;
    const name = `${(doc.number ?? (wantReceipt ? 'recibo' : 'fatura')).replace(/[^\w.-]+/g, '_')}${paper === 'a5' ? '-A5' : ''}.pdf`;
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${sp.get('download') === '1' ? 'attachment' : 'inline'}; filename="${name}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (e) {
    console.error('[venda pdf]', e);
    return text(e instanceof Error ? e.message : 'Não foi possível obter o PDF.', 502);
  }
}
