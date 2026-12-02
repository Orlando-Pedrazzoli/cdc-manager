// 📄 src/app/api/faturas/[id]/pdf/route.ts
// =============================================================================
// CDC Clínicas — PDF certificado da fatura, para imprimir ou descarregar
// (02/12/2026, pedido do Victor: imprimir na hora, em A5, ou digital no portal)
// -----------------------------------------------------------------------------
// GET /api/faturas/<id>/pdf?papel=a5|a4[&download=1]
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
import { parsePaper, pdfToA5 } from '@/lib/invoice-pdf';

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
    .select('clinicId patientId status moloniDocumentId moloniDocumentNumber')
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

  try {
    const url = await documentPdfLink(inv.moloniDocumentId);
    if (!url) return text('O Moloni não devolveu o PDF.', 502);
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return text(`O Moloni não entregou o PDF (${res.status}).`, 502);
    const original = new Uint8Array(await res.arrayBuffer());
    const paper = parsePaper(new URL(req.url).searchParams.get('papel'));
    const bytes = paper === 'a5' ? await pdfToA5(original) : original;
    const name = `${(inv.moloniDocumentNumber ?? 'fatura').replace(/[^\w.-]+/g, '_')}${paper === 'a5' ? '-A5' : ''}.pdf`;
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
    return text('Não foi possível obter o PDF da fatura.', 502);
  }
}
