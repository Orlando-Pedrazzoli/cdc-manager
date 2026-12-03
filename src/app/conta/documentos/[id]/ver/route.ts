// 📄 src/app/conta/documentos/[id]/ver/route.ts
// =============================================================================
// CDC Clínicas — Portal do Paciente: VER um documento no browser (auditoria
// 3, 03/12/2026, ponto 23 — "no portal os documentos só se transferem").
// GET — o próprio paciente; as mesmas três guardas da transferência
// (do paciente, visível ao paciente, não anulado), na própria query. Responde
// com um redirecionamento para uma URL assinada "inline" (PDF no
// visualizador, imagem em tamanho real), de curta duração.
// =============================================================================

import mongoose from 'mongoose';
import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import ClinicalDocument from '@/models/Document';
import { contentTypeForFormat, viewUrl } from '@/lib/storage';
import { logAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getVerifiedSession(['patient']);
  const patientId = session?.user?.patientId;
  if (!session?.user?.id || !patientId)
    return new Response('Sem permissões.', { status: 401 });
  const { id } = await params;
  if (!mongoose.isValidObjectId(id))
    return new Response('Documento não encontrado.', { status: 404 });

  await dbConnect();
  const doc = await ClinicalDocument.findOne({
    _id: id,
    patientId,
    visibleToPatient: true,
    voidedAt: null,
  })
    .select('publicId title format')
    .lean();
  if (!doc) return new Response('Documento não encontrado.', { status: 404 });

  const url = await viewUrl(doc.publicId, {
    contentType: contentTypeForFormat(doc.format ?? null),
  });
  await logAudit({
    userId: session.user.id,
    action: 'view',
    entityType: 'Document',
    entityId: String(doc._id),
    patientId,
    summary: `Visto pelo próprio paciente no portal: ${doc.title}`,
  });
  return new Response(null, {
    status: 302,
    headers: { Location: url, 'Cache-Control': 'private, no-store' },
  });
}
