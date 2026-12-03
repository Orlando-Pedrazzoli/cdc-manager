// 📄 src/app/conta/orcamentos/[id]/pdf/route.ts
// =============================================================================
// CDC Clínicas — Portal do Paciente: ver um orçamento em PDF (auditoria 3,
// 03/12/2026, ponto 23 — "os orçamentos não aparecem no portal").
// GET — só o próprio paciente, e só orçamentos já apresentados e não
// inativos (ver isPlanVisibleToPatient em lib/budgets.ts). Abre no
// visualizador do browser (inline), como na gestão.
// =============================================================================

import { getVerifiedSession } from '@/lib/get-verified-session';
import { budgetPdfResponse } from '@/lib/budget-pdf-data';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getVerifiedSession(['patient']);
  if (!session?.user?.id || !session.user.patientId)
    return new Response('Sem permissões.', { status: 401 });
  const { id } = await params;
  return budgetPdfResponse({
    planId: id,
    userId: session.user.id,
    patientId: session.user.patientId,
  });
}
