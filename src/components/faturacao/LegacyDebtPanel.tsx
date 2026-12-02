// 📄 src/components/faturacao/LegacyDebtPanel.tsx
// =============================================================================
// CDC Clínicas — Conta-corrente: "Dívida do Dentoral" (02/12/2026).
// Mostra o que o paciente devia no Dentoral antes do arranque: atos feitos e
// por faturar (ou faturados em parte) e faturas por pagar. Só consulta — não
// entra no "Em dívida" do CDC nem nas comissões. Regras em lib/legacy-debt.ts.
// =============================================================================

import { formatCents } from '@/lib/commissions';
import { loadLegacyDebt } from '@/lib/legacy-debt-data';

const ptDate = (d: Date) =>
  new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  }).format(d);

const th: React.CSSProperties = {
  textAlign: 'left',
  padding: '7px 10px',
  fontSize: '11px',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
  color: '#8A5A00',
  borderBottom: '1px solid #F3E3C3',
  whiteSpace: 'nowrap',
};
const td: React.CSSProperties = {
  padding: '8px 10px',
  fontSize: '13px',
  color: '#1B2A6B',
  borderBottom: '1px solid #FBF1DE',
};
const money: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };

export async function LegacyDebtPanel({ patientId }: { patientId: string }) {
  const debt = await loadLegacyDebt(patientId);
  if (debt.totalCents <= 0) return null;

  return (
    <section
      style={{
        border: '1px solid #F0D9A8',
        backgroundColor: '#FFFBF3',
        borderRadius: '10px',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: '#8A5A00' }}>
            Dívida do Dentoral (antes de 02/12/2026)
          </h3>
          <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#6A7186' }}>
            O que estava por pagar no sistema antigo. Só consulta: não entra no &quot;Em dívida&quot; acima nem nas comissões.
          </p>
        </div>
        <p style={{ margin: 0, fontSize: '20px', fontWeight: 700, color: '#B3261E', fontVariantNumeric: 'tabular-nums' }}>
          {formatCents(debt.totalCents)}
        </p>
      </div>

      {debt.acts.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <p style={{ margin: '0 0 4px', fontSize: '12px', fontWeight: 700, color: '#1B2A6B' }}>
            Atos feitos e não faturados · {formatCents(debt.actsCents)}
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Data</th>
                <th style={th}>Ato</th>
                <th style={th}>Dente</th>
                <th style={th}>Médico</th>
                <th style={th}>Clínica</th>
                <th style={{ ...th, textAlign: 'right' }}>Valor</th>
              </tr>
            </thead>
            <tbody>
              {debt.acts.map(a => (
                <tr key={a.id}>
                  <td style={td}>{ptDate(a.date)}</td>
                  <td style={td}>
                    {a.name}
                    {a.partial && (
                      <span style={{ marginLeft: 6, fontSize: '11px', color: '#8A5A00', fontWeight: 600 }}>
                        faturado em parte — confirmar o que falta
                      </span>
                    )}
                  </td>
                  <td style={td}>{a.teeth.join(', ') || '—'}</td>
                  <td style={td}>{a.doctorName}</td>
                  <td style={td}>{a.origin}</td>
                  <td style={money}>{formatCents(a.cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {debt.invoices.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <p style={{ margin: '0 0 4px', fontSize: '12px', fontWeight: 700, color: '#1B2A6B' }}>
            Faturas por pagar · {formatCents(debt.invoicesCents)}
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Data</th>
                <th style={th}>Documento</th>
                <th style={th}>Clínica</th>
                <th style={{ ...th, textAlign: 'right' }}>Total</th>
                <th style={{ ...th, textAlign: 'right' }}>Pago</th>
                <th style={{ ...th, textAlign: 'right' }}>Por pagar</th>
              </tr>
            </thead>
            <tbody>
              {debt.invoices.map(i => (
                <tr key={i.id}>
                  <td style={td}>{ptDate(i.date)}</td>
                  <td style={td}>{i.number}</td>
                  <td style={td}>{i.origin}</td>
                  <td style={money}>{formatCents(i.totalCents)}</td>
                  <td style={{ ...money, color: '#0F7B4D' }}>{formatCents(i.paidCents)}</td>
                  <td style={{ ...money, color: '#B3261E', fontWeight: 700 }}>{formatCents(i.dueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
