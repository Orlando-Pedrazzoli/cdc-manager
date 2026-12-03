// 📄 src/app/conta/documentos/page.tsx
// =============================================================================
// CDC Clínicas — Portal do Paciente: os meus documentos
// -----------------------------------------------------------------------------
// Lista APENAS documentos visibleToPatient: true e não anulados, do próprio
// paciente (patientId da sessão) — os consentimentos RX assinados no gabinete
// aparecem aqui de imediato; as imagens RX da Fase 2 aterram sem mais código.
// A formatação de datas é feita AQUI (servidor, tz Lisboa) — o client
// component só apresenta e pede o download à action, que re-valida tudo.
// Auditoria 3 (03/12/2026, ponto 23): "Ver" nos documentos (PDF/imagem) e
// a secção "Os meus orçamentos" — orçamentos já apresentados e não inativos,
// abertos em PDF pela rota /conta/orcamentos/[id]/pdf.
// =============================================================================

import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import ClinicalDocument from '@/models/Document';
import Invoice from '@/models/Invoice';
import TreatmentPlan from '@/models/TreatmentPlan';
import { budgetNumberLabel } from '@/lib/budgets';
import { formatCents } from '@/lib/commissions';
import { DOCUMENT_CATEGORY_LABEL, type DocumentCategory } from '@/lib/domain';
import MyDocumentsList, {
  type MyDocumentItem,
} from '@/components/portal/MyDocumentsList';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Os meus documentos' };

const PLAN_STATUS_PT: Record<string, string> = {
  proposed: 'Por responder',
  approved: 'Aceite',
  'in-progress': 'Em execução',
  completed: 'Concluído',
  declined: 'Recusado',
  expired: 'Expirado',
};

function lisbonDate(d: Date): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  }).format(d);
}

export default async function MyDocumentsPage() {
  const session = await auth();
  const patientId = session?.user?.patientId;

  await dbConnect();

  const docs = patientId
    ? await ClinicalDocument.find({
        patientId,
        visibleToPatient: true,
        voidedAt: null,
      })
        .select('title category format createdAt')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean()
    : [];

  // 02/12/2026 (Victor): fatura "digital no portal do paciente" — todas as
  // faturas emitidas no Moloni, não anuladas, do próprio paciente
  const invoices = patientId
    ? await Invoice.find({
        patientId,
        status: { $ne: 'voided' },
        moloniDocumentId: { $ne: null },
      })
        .select('createdAt totalCents moloniDocumentNumber')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean()
    : [];

  // Orçamentos do próprio paciente: apresentados (não rascunho) e não postos
  // inativos pela gestão — a mesma regra da rota do PDF
  const plans = patientId
    ? await TreatmentPlan.find({
        patientId,
        status: { $ne: 'draft' },
        inactivatedAt: null,
      })
        .select('number title status totalCents discountCents proposedAt createdAt')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()
    : [];

  const VIEWABLE = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'gif']);
  const items: MyDocumentItem[] = docs.map(d => ({
    id: String(d._id),
    title: d.title,
    categoryLabel:
      DOCUMENT_CATEGORY_LABEL[d.category as DocumentCategory] ?? 'Documento',
    createdAtLabel: lisbonDate(d.createdAt),
    format: d.format ?? null,
    viewable: VIEWABLE.has((d.format ?? '').toLowerCase()),
  }));

  return (
    <div
      style={{
        maxWidth: 640,
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}
    >
      <div>
        <h1
          style={{
            margin: 0,
            fontSize: '20px',
            fontWeight: 700,
            color: '#1B2A6B',
          }}
        >
          Os meus documentos
        </h1>
        <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6A7186' }}>
          Consentimentos assinados, radiografias, faturas e outros documentos
          partilhados pela clínica.
        </p>
      </div>

      <MyDocumentsList documents={items} />

      <div style={{ marginTop: 10 }}>
        <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700, color: '#1B2A6B' }}>
          Os meus orçamentos
        </h2>
        <p style={{ margin: '4px 0 10px', fontSize: '13px', color: '#6A7186' }}>
          Orçamentos apresentados pela clínica, em PDF.
        </p>
        {plans.length === 0 ? (
          <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
            Ainda não tem orçamentos.
          </p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {plans.map(pl => (
              <li
                key={String(pl._id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #EEF1F8',
                  borderRadius: '12px',
                  padding: '12px 14px',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: '14px', fontWeight: 600, color: '#1B2A6B' }}>
                    {typeof pl.number === 'number' ? `${budgetNumberLabel(pl.number)} · ` : ''}
                    {pl.title}
                  </p>
                  <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#6A7186' }}>
                    {lisbonDate((pl.proposedAt ?? pl.createdAt) as Date)} ·{' '}
                    {formatCents(Math.max(0, (pl.totalCents ?? 0) - (pl.discountCents ?? 0)))} ·{' '}
                    {PLAN_STATUS_PT[pl.status] ?? pl.status}
                  </p>
                </div>
                <a
                  href={`/conta/orcamentos/${String(pl._id)}/pdf`}
                  target='_blank'
                  rel='noopener noreferrer'
                  style={{
                    fontSize: '13px',
                    fontWeight: 600,
                    color: '#2743A6',
                    textDecoration: 'none',
                    border: '1px solid #C9D6F5',
                    borderRadius: '8px',
                    padding: '6px 10px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Ver
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div style={{ marginTop: 10 }}>
        <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700, color: '#1B2A6B' }}>
          As minhas faturas
        </h2>
        <p style={{ margin: '4px 0 10px', fontSize: '13px', color: '#6A7186' }}>
          Faturas emitidas pela clínica, em PDF certificado.
        </p>
        {invoices.length === 0 ? (
          <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
            Ainda não tem faturas.
          </p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {invoices.map(i => (
              <li
                key={String(i._id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #EEF1F8',
                  borderRadius: '12px',
                  padding: '12px 14px',
                }}
              >
                <div>
                  <p style={{ margin: 0, fontSize: '14px', fontWeight: 600, color: '#1B2A6B' }}>
                    {i.moloniDocumentNumber ?? 'Fatura'}
                  </p>
                  <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#6A7186' }}>
                    {lisbonDate(i.createdAt as Date)} · {formatCents(i.totalCents)}
                  </p>
                </div>
                <a
                  href={`/api/faturas/${String(i._id)}/pdf?papel=a4&download=1`}
                  style={{
                    fontSize: '13px',
                    fontWeight: 600,
                    color: '#2743A6',
                    textDecoration: 'none',
                    border: '1px solid #C9D6F5',
                    borderRadius: '8px',
                    padding: '6px 10px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Descarregar PDF
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
