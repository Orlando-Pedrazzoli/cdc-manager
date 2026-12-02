// 📄 src/app/conta/documentos/page.tsx
// =============================================================================
// CDC Clínicas — Portal do Paciente: os meus documentos
// -----------------------------------------------------------------------------
// Lista APENAS documentos visibleToPatient: true e não anulados, do próprio
// paciente (patientId da sessão) — os consentimentos RX assinados no gabinete
// aparecem aqui de imediato; as imagens RX da Fase 2 aterram sem mais código.
// A formatação de datas é feita AQUI (servidor, tz Lisboa) — o client
// component só apresenta e pede o download à action, que re-valida tudo.
// =============================================================================

import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import ClinicalDocument from '@/models/Document';
import Invoice from '@/models/Invoice';
import { formatCents } from '@/lib/commissions';
import { DOCUMENT_CATEGORY_LABEL, type DocumentCategory } from '@/lib/domain';
import MyDocumentsList, {
  type MyDocumentItem,
} from '@/components/portal/MyDocumentsList';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Os meus documentos' };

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

  const items: MyDocumentItem[] = docs.map(d => ({
    id: String(d._id),
    title: d.title,
    categoryLabel:
      DOCUMENT_CATEGORY_LABEL[d.category as DocumentCategory] ?? 'Documento',
    createdAtLabel: lisbonDate(d.createdAt),
    format: d.format ?? null,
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
