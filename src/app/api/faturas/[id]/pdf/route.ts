// 📄 src/app/api/faturas/[id]/pdf/route.ts
// =============================================================================
// CDC Clínicas — PDF certificado da fatura, para imprimir ou descarregar
// (02/12/2026, pedido do Victor: imprimir na hora, em A5, ou digital no portal)
// -----------------------------------------------------------------------------
// GET /api/faturas/<id>/pdf?papel=a5|a4[&vias=1|2][&download=1][&recibo=<pagamento>]
// · recibo=<id do pagamento>: o RECIBO desse pagamento (áudio do Victor de
//   07/12: pagamento em duas vezes — imprimir o recibo do que foi pago).
// · Receção / administração: faturas das clínicas em que operam.
// · Paciente (portal): só as SUAS faturas.
// O conteúdo é o PDF do Moloni (documento certificado); em A5 só é reduzido.
// =============================================================================

import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Invoice from '@/models/Invoice';
import User, { canOperateClinic } from '@/models/User';
import { documentPdfLink } from '@/lib/moloni';
import { fetchMoloniPdf, parseCopies, parsePaper, pdfToA5 } from '@/lib/invoice-pdf';

export const dynamic = 'force-dynamic';

const OID = /^[0-9a-fA-F]{24}$/;
const text = (msg: string, status: number) =>
  new NextResponse(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const role = session?.user?.role ?? '';
  if (!session?.user?.id) return text('Não autorizado', 401);
  const { id } = await params;
  if (!OID.test(id)) return text('Não encontrado', 404);

  await dbConnect();
  const inv = await Invoice.findById(id)
    .select('clinicId patientId status moloniDocumentId moloniDocumentNumber moloniReceipts')
    .lean();
  if (!inv) return text('Não encontrado', 404);

  if (role === 'patient') {
    if (!session.user.patientId || String(inv.patientId) !== String(session.user.patientId)) {
      return text('Não encontrado', 404);
    }
  } else if (role === 'admin' || role === 'receptionist') {
    const user = await User.findById(session.user.id).select('role status clinicIds').lean();
    if (!user || user.status !== 'active' || user.role !== role || !canOperateClinic(user, String(inv.clinicId))) {
      return text('Não encontrado', 404);
    }
  } else {
    return text('Não autorizado', 403);
  }

  if (!inv.moloniDocumentId) {
    return text('Esta fatura ainda não foi emitida no Moloni.', 409);
  }
  const receiptFor = new URL(req.url).searchParams.get('recibo');
  const receipt = receiptFor
    ? (inv.moloniReceipts ?? []).find(r => String(r.paymentId) === receiptFor)
    : null;
  if (receiptFor && !receipt) {
    return text('O recibo deste pagamento ainda não foi emitido no Moloni (botão "Emitir recibo" na fatura).', 409);
  }

  try {
    const url = await documentPdfLink(receipt ? receipt.documentId : inv.moloniDocumentId);
    if (!url) return text('O Moloni não devolveu o PDF.', 502);
    const original = await fetchMoloniPdf(url);
    const sp = new URL(req.url).searchParams;
    const paper = parsePaper(sp.get('papel'));
    // vias=1|2 (só em A5): 1 = só o original; sem o parâmetro, o PDF inteiro
    const bytes = paper === 'a5' ? await pdfToA5(original, parseCopies(sp.get('vias'))) : original;
    const name = `${((receipt ? receipt.number : inv.moloniDocumentNumber) ?? (receipt ? 'recibo' : 'fatura')).replace(/[^\w.-]+/g, '_')}${paper === 'a5' ? '-A5' : ''}.pdf`;
    const download = new URL(req.url).searchParams.get('download') === '1';
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (e) {
    console.error('[fatura pdf]', e);
    return text(e instanceof Error ? e.message : 'Não foi possível obter o PDF da fatura.', 502);
  }
}
