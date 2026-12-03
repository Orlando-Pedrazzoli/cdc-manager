// 📄 src/app/admin/caixa/pdf/route.ts
// =============================================================================
// CDC Clínicas — PDF do fecho de caixa por turno (auditoria 3, 03/12/2026,
// primeiro dia/14). GET — gestão e receção (só das clínicas onde podem
// operar). Mesmos filtros da página /admin/caixa.
// =============================================================================

import { getVerifiedSession } from '@/lib/get-verified-session';
import { dbConnect } from '@/lib/mongodb';
import { getActiveClinics } from '@/models/Clinic';
import User, { canOperateClinic } from '@/models/User';
import { documentLogoDataUrl } from '@/lib/document-logo';
import { logAudit } from '@/lib/audit';
import {
  defaultShiftBoundary,
  parseBoundary,
  parseShift,
} from '@/lib/cash-close';
import { loadCashClose } from '@/lib/cash-close-data';
import { renderCashClosePdf } from '@/lib/cash-close-pdf';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const session = await getVerifiedSession(['admin', 'receptionist']);
  if (!session?.user?.id) return new Response('Sem permissões.', { status: 401 });
  const url = new URL(req.url);
  const date = url.searchParams.get('data') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return new Response('Data inválida.', { status: 400 });

  await dbConnect();
  const [clinics, me] = await Promise.all([
    getActiveClinics(),
    User.findById(session.user.id).select('role clinicIds name').lean(),
  ]);
  const clinic = clinics.find(c => c.slug === url.searchParams.get('clinic'));
  if (!clinic || !me || !canOperateClinic(me, String(clinic._id)))
    return new Response('Clínica não encontrada.', { status: 404 });

  const shift = parseShift(url.searchParams.get('turno'));
  const boundary = parseBoundary(url.searchParams.get('troca'), defaultShiftBoundary(clinic.slug));
  const data = await loadCashClose({ clinicId: String(clinic._id), date, shift, boundary });

  const shiftLabel =
    shift === 'manha'
      ? `Manhã (até às ${boundary})`
      : shift === 'noite'
        ? `Noite (a partir das ${boundary})`
        : 'Dia todo';
  const printedAt = new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Lisbon',
  }).format(new Date());
  const pdf = await renderCashClosePdf({
    clinicName: clinic.name,
    logoDataUrl: await documentLogoDataUrl(),
    dateLabel: date.split('-').reverse().join('/'),
    shiftLabel,
    printedAtLabel: `${printedAt} · ${me.name ?? ''}`,
    data,
  });

  await logAudit({
    userId: session.user.id,
    action: 'export',
    entityType: 'Invoice',
    entityId: String(clinic._id),
    clinicId: String(clinic._id),
    summary: `Fecho de caixa (PDF): ${clinic.name} · ${date} · ${shiftLabel} · ${data.count} pagamento(s)`,
  });

  return new Response(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="fecho-caixa-${clinic.slug}-${date}-${shift}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
