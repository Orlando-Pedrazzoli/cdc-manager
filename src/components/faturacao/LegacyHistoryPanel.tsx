// 📄 src/components/faturacao/LegacyHistoryPanel.tsx
// =============================================================================
// CDC Clínicas — Conta-corrente: histórico COMPLETO do Dentoral
// -----------------------------------------------------------------------------
// Primeiro dia (Victor, 02/12/2026, ponto 13): "não aparece o histórico de
// faturas dos pacientes: nem as antigas do Dentoral, nem as novas". As novas
// (CDC) estão na tabela de cima. Do Dentoral só aparecia o que ainda está por
// pagar (LegacyDebtPanel); faturas pagas, recibos, vendas a dinheiro, notas
// de crédito e anuladas ficavam escondidas.
//
// Aqui aparecem TODOS os documentos do Dentoral do paciente (LegacyInvoice,
// arquivo só de leitura — nada é copiado para Invoice nem alterado), do mais
// recente para o mais antigo, com a origem (Colombo/Buraca), o tipo, o total,
// o pago, o que falta e o estado. Server component.
// =============================================================================

import { dbConnect } from '@/lib/mongodb';
import LegacyInvoice from '@/models/LegacyInvoice';
import { formatCents } from '@/lib/commissions';
import {
  isLegacyCreditNote,
  legacyInvoiceDueCents,
  legacyOrigin,
} from '@/lib/legacy-debt';

const MAX_DOCS = 400;

const ptDate = (d: Date) =>
  new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  }).format(d);

const KIND_LABEL: Record<string, string> = {
  FT: 'Fatura',
  FR: 'Fatura-recibo',
  NC: 'Recibo',
  TV: 'Nota de liquidação',
  VD: 'Venda a dinheiro',
};

export async function LegacyHistoryPanel({ patientId }: { patientId: string }) {
  await dbConnect();
  const docs = await LegacyInvoice.find({ patientId })
    .select(
      'legacyId kind docTypeName voided totalCents paidCents relatedLegacyIds issuedAt displayNumber lines.description lines.tooth lines.voided cdcPayments cdcResolved',
    )
    .sort({ issuedAt: -1 })
    .limit(MAX_DOCS)
    .lean();
  if (docs.length === 0) return null;

  const creditNotes = docs.filter(d => d.kind === 'NC');
  const rows = docs.map(d => {
    const creditNote = isLegacyCreditNote(d);
    const due = d.kind === 'FT' ? legacyInvoiceDueCents(d, creditNotes) : 0;
    const lines = ((d.lines ?? []) as {
      description: string;
      tooth?: string | null;
      voided?: boolean;
    }[])
      .filter(l => !l.voided)
      .map(l => (l.tooth ? `${l.description} (${l.tooth})` : l.description));
    const state = d.voided
      ? { label: 'Anulado', color: '#B42318' }
      : creditNote
        ? { label: 'Nota de crédito', color: '#6A7186' }
        : d.kind === 'FT'
          ? due > 0
            ? { label: 'Em dívida', color: '#B54708' }
            : d.cdcResolved
              ? { label: 'Resolvida no CDC', color: '#1F7A4C' }
              : { label: 'Paga', color: '#1F7A4C' }
          : { label: 'Liquidado', color: '#1F7A4C' };
    return {
      id: String(d._id),
      date: d.issuedAt as Date,
      type: creditNote ? 'Nota de crédito' : (KIND_LABEL[d.kind] ?? d.docTypeName),
      number: d.displayNumber,
      origin: legacyOrigin(d.legacyId),
      totalCents: d.totalCents,
      paidCents: d.kind === 'FT' ? (d.paidCents ?? 0) : null,
      dueCents: due,
      state,
      description:
        lines.slice(0, 3).join(' · ') +
        (lines.length > 3 ? ` · +${lines.length - 3}` : ''),
    };
  });
  const invoicesCount = rows.filter(r => r.type === 'Fatura' || r.type === 'Fatura-recibo' || r.type === 'Venda a dinheiro').length;

  const th: React.CSSProperties = {
    textAlign: 'left',
    padding: '8px 10px',
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
    color: '#6A7186',
    borderBottom: '1px solid #EEF1F8',
    whiteSpace: 'nowrap',
  };
  const td: React.CSSProperties = {
    padding: '8px 10px',
    fontSize: '13px',
    color: '#1B2A6B',
    borderBottom: '1px solid #F4F6FB',
    verticalAlign: 'top',
  };
  const num: React.CSSProperties = {
    ...td,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  };

  return (
    <details
      style={{
        border: '1px solid #EEF1F8',
        borderRadius: '12px',
        backgroundColor: '#FFFFFF',
      }}
    >
      <summary
        style={{
          cursor: 'pointer',
          padding: '12px 14px',
          fontSize: '14px',
          fontWeight: 700,
          color: '#1B2A6B',
        }}
      >
        Histórico Dentoral — {docs.length} documento{docs.length === 1 ? '' : 's'}
        <span style={{ fontWeight: 500, color: '#6A7186' }}>
          {' '}
          ({invoicesCount} fatura{invoicesCount === 1 ? '' : 's'}, recibos e notas
          de crédito; só consulta)
        </span>
      </summary>
      <div style={{ overflowX: 'auto', padding: '0 6px 8px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={th}>Data</th>
              <th style={th}>Documento</th>
              <th style={th}>Clínica</th>
              <th style={th}>Atos</th>
              <th style={{ ...th, textAlign: 'right' }}>Total</th>
              <th style={{ ...th, textAlign: 'right' }}>Pago</th>
              <th style={{ ...th, textAlign: 'right' }}>Em dívida</th>
              <th style={th}>Estado</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{ptDate(r.date)}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>
                  <span style={{ color: '#6A7186' }}>{r.type}</span>{' '}
                  <strong>{r.number}</strong>
                </td>
                <td style={{ ...td, color: '#6A7186' }}>{r.origin}</td>
                <td style={{ ...td, color: '#3D4257', maxWidth: 320 }}>
                  {r.description || '—'}
                </td>
                <td style={num}>{formatCents(Math.abs(r.totalCents))}</td>
                <td style={num}>
                  {r.paidCents === null ? '—' : formatCents(r.paidCents)}
                </td>
                <td style={{ ...num, fontWeight: r.dueCents > 0 ? 700 : 400 }}>
                  {r.dueCents > 0 ? formatCents(r.dueCents) : '—'}
                </td>
                <td style={{ ...td, color: r.state.color, fontWeight: 600, whiteSpace: 'nowrap' }}>
                  {r.state.label}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {docs.length >= MAX_DOCS && (
          <p style={{ margin: '8px 10px 0', fontSize: '12px', color: '#6A7186' }}>
            Mostra os {MAX_DOCS} documentos mais recentes.
          </p>
        )}
      </div>
    </details>
  );
}
