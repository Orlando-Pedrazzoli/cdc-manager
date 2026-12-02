// 📄 src/components/faturacao/LegacyDebtPanel.tsx
// =============================================================================
// CDC Clínicas — Conta-corrente: "Dívida do Dentoral" (02/12/2026).
// Faturas (FT) do sistema antigo que ficaram por pagar. Só consulta — não
// entra no "Em dívida" do CDC nem nas comissões. Regras em lib/legacy-debt.ts.
// =============================================================================

import { formatCents } from '@/lib/commissions';
import { loadLegacyDebt } from '@/lib/legacy-debt-data';
import { auth } from '@/lib/auth';
import { LegacyDebtActions, PrintLegacyReceiptButton } from '@/components/faturacao/LegacyDebtActions';

const ptDate = (d: Date) =>
  new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Lisbon',
  }).format(d);

const ptDateTime = (d: Date) =>
  new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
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
  const [debt, session] = await Promise.all([loadLegacyDebt(patientId), auth()]);
  const role = session?.user?.role ?? '';
  // 02/12/2026: receção e gestão registam pagamentos; só a gestão dá como resolvida
  const canPay = role === 'admin' || role === 'receptionist';
  if (debt.totalCents <= 0 && debt.movements.length === 0) return null;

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
            Dívida do Dentoral
          </h3>
          <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#6A7186' }}>
            Faturas do sistema antigo que ficaram por pagar. Não entram no &quot;Em dívida&quot; abaixo nem nas comissões. Quando o paciente paga, use &quot;Registar pagamento&quot;: a fatura sai daqui quando estiver toda paga.
          </p>
        </div>
        <p style={{ margin: 0, fontSize: '20px', fontWeight: 700, color: '#B3261E', fontVariantNumeric: 'tabular-nums' }}>
          {formatCents(debt.totalCents)}
        </p>
      </div>

      {debt.invoices.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <p style={{ margin: '0 0 4px', fontSize: '12px', fontWeight: 700, color: '#1B2A6B' }}>
            Faturas por pagar · {debt.invoices.length}
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Data</th>
                <th style={th}>Documento</th>
                <th style={th}>Atos</th>
                <th style={th}>Clínica</th>
                <th style={{ ...th, textAlign: 'right' }}>Total</th>
                <th style={{ ...th, textAlign: 'right' }}>Pago / creditado</th>
                <th style={{ ...th, textAlign: 'right' }}>Por pagar</th>
                {canPay && <th style={th} />}
              </tr>
            </thead>
            <tbody>
              {debt.invoices.map(i => (
                <tr key={i.id}>
                  <td style={td}>{ptDate(i.date)}</td>
                  <td style={td}>{i.number}</td>
                  <td style={{ ...td, fontSize: '12px', color: '#3D4257' }}>{i.description || '—'}</td>
                  <td style={td}>{i.origin}</td>
                  <td style={money}>{formatCents(i.totalCents)}</td>
                  <td style={{ ...money, color: '#0F7B4D' }}>{formatCents(i.paidCents + i.creditedCents)}</td>
                  <td style={{ ...money, color: '#B3261E', fontWeight: 700 }}>
                    {formatCents(i.dueCents)}
                    {i.cdcPaidCents > 0 && (
                      <div style={{ fontSize: '11px', fontWeight: 500, color: '#0F7B4D' }}>
                        recebido no CDC {formatCents(i.cdcPaidCents)}
                      </div>
                    )}
                  </td>
                  {canPay && (
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <LegacyDebtActions
                        legacyInvoiceId={i.id}
                        number={i.number}
                        dueCents={i.dueCents}
                        canResolve={role === 'admin'}
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* 02/12/2026 (Victor): o que foi pago fica registado na conta-corrente */}
      {debt.movements.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <p style={{ margin: '0 0 4px', fontSize: '12px', fontWeight: 700, color: '#1B2A6B' }}>
            Pagamentos e resoluções no CDC · {debt.movements.length}
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Data</th>
                <th style={th}>Fatura</th>
                <th style={th}>Meio / motivo</th>
                <th style={th}>Recibo</th>
                <th style={{ ...th, textAlign: 'right' }}>Valor</th>
                {canPay && <th style={th} />}
              </tr>
            </thead>
            <tbody>
              {debt.movements.map(m => (
                <tr key={`${m.invoiceId}-${m.paymentId ?? 'resolvida'}`}>
                  <td style={td}>{ptDateTime(m.date)}</td>
                  <td style={td}>{m.number}</td>
                  <td style={td}>
                    {m.paymentId ? m.methodLabel : <span style={{ color: '#6A7186' }}>Dada como resolvida — {m.note}</span>}
                    {m.paymentId && m.note && <div style={{ fontSize: '11px', color: '#6A7186' }}>{m.note}</div>}
                  </td>
                  <td style={td}>{m.receiptRef ?? '—'}</td>
                  <td style={{ ...money, color: m.paymentId ? '#0F7B4D' : '#6A7186', fontWeight: 700 }}>{formatCents(m.amountCents)}</td>
                  {canPay && (
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      {m.paymentId && <PrintLegacyReceiptButton legacyInvoiceId={m.invoiceId} paymentId={m.paymentId} />}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
