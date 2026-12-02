'use client';
// 📄 src/components/faturacao/LegacyDebtActions.tsx
// =============================================================================
// CDC Clínicas — "Dívida do Dentoral": registar pagamento / dar como resolvida
// (02/12/2026). Regras e permissões em src/actions/legacy-debt.ts.
// =============================================================================

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '@/lib/domain';
import { registerLegacyDebtPaymentAction, resolveLegacyDebtAction } from '@/actions/legacy-debt';
import { printPdf } from '@/lib/print-pdf';

export const legacyReceiptUrl = (legacyInvoiceId: string, paymentId: string) =>
  `/api/dividas-dentoral/${legacyInvoiceId}/comprovativo/${paymentId}`;

/** Imprime o comprovativo A5 de um pagamento (Victor, 02/12: "não sai na impressora") */
export function PrintLegacyReceiptButton({ legacyInvoiceId, paymentId }: { legacyInvoiceId: string; paymentId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size='sm'
      variant='outline'
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const r = await printPdf(legacyReceiptUrl(legacyInvoiceId, paymentId));
        setBusy(false);
        if (r.error) toast.error(r.error);
      }}
    >
      Imprimir comprovativo
    </Button>
  );
}

const field: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 10px',
  fontSize: '14px',
  border: '1px solid #D5DBEA',
  borderRadius: '8px',
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
};
const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: '12px', fontWeight: 600, color: '#3D4257' };

const euros = (c: number) => (c / 100).toFixed(2).replace('.', ',');

export function LegacyDebtActions({
  legacyInvoiceId,
  number,
  dueCents,
  canResolve,
}: {
  legacyInvoiceId: string;
  number: string;
  dueCents: number;
  /** "Dar como resolvida" — só a gestão */
  canResolve: boolean;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<'pay' | 'resolve' | null>(null);
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState(euros(dueCents));
  const [method, setMethod] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [printProof, setPrintProof] = useState(true);

  const open = (m: 'pay' | 'resolve') => {
    setAmount(euros(dueCents));
    setMethod('');
    setReceiptRef('');
    setNote('');
    setReason('');
    setMode(m);
  };

  const submitPay = async () => {
    setBusy(true);
    const r = await registerLegacyDebtPaymentAction(legacyInvoiceId, { amountEuros: amount, method, receiptRef, note });
    setBusy(false);
    if ('error' in r) return void toast.error(r.error);
    toast.success(r.dueCents > 0 ? `Pagamento registado — falta ${euros(r.dueCents)} €.` : 'Pagamento registado — fatura liquidada.');
    setMode(null);
    router.refresh();
    if (printProof && r.paymentId) {
      const pr = await printPdf(legacyReceiptUrl(legacyInvoiceId, r.paymentId));
      if (pr.error) toast.error(`Não foi possível imprimir o comprovativo: ${pr.error}`);
    }
  };

  const submitResolve = async () => {
    setBusy(true);
    const r = await resolveLegacyDebtAction(legacyInvoiceId, reason);
    setBusy(false);
    if ('error' in r) return void toast.error(r.error);
    toast.success('Dívida dada como resolvida.');
    setMode(null);
    router.refresh();
  };

  return (
    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <Button size='sm' onClick={() => open('pay')}>
        Registar pagamento
      </Button>
      {canResolve && (
        <Button size='sm' variant='outline' onClick={() => open('resolve')}>
          Dar como resolvida
        </Button>
      )}

      <Modal open={mode === 'pay'} onClose={() => (busy ? undefined : setMode(null))} title={`Pagamento da dívida — ${number}`} maxWidth={440}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, fontSize: '13px', color: '#3D4257', lineHeight: 1.5 }}>
            Em dívida: <strong>{euros(dueCents)} €</strong>. Entra no diário de caixa; não conta para as comissões (o médico já
            recebeu no Dentoral).
          </p>
          <label style={label}>
            Valor recebido (€)
            <input style={field} inputMode='decimal' value={amount} onChange={e => setAmount(e.target.value)} />
          </label>
          <label style={label}>
            Meio de pagamento
            <select style={field} value={method} onChange={e => setMethod(e.target.value)}>
              <option value=''>Selecionar</option>
              {PAYMENT_METHODS.map(m => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </select>
          </label>
          <label style={label}>
            N.º do recibo emitido (opcional)
            <input style={field} value={receiptRef} maxLength={60} placeholder='ex.: RC CL/1234' onChange={e => setReceiptRef(e.target.value)} />
          </label>
          <label style={label}>
            Nota (opcional)
            <input style={field} value={note} maxLength={300} onChange={e => setNote(e.target.value)} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', color: '#1B2A6B' }}>
            <input type='checkbox' checked={printProof} onChange={e => setPrintProof(e.target.checked)} />
            Imprimir comprovativo para o paciente (A5)
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button size='sm' variant='outline' disabled={busy} onClick={() => setMode(null)}>
              Cancelar
            </Button>
            <Button size='sm' loading={busy} disabled={!method || !amount} onClick={submitPay}>
              Registar pagamento
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={mode === 'resolve'} onClose={() => (busy ? undefined : setMode(null))} title={`Dar como resolvida — ${number}`} maxWidth={440}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, fontSize: '13px', color: '#3D4257', lineHeight: 1.5 }}>
            A fatura sai da dívida ({euros(dueCents)} €) sem entrar na caixa. Use quando já foi paga e o Dentoral não tinha o
            recibo, quando é de uma entidade (ex.: ARS) ou quando a clínica decide não cobrar.
          </p>
          <label style={label}>
            Motivo
            <input style={field} value={reason} maxLength={300} onChange={e => setReason(e.target.value)} />
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button size='sm' variant='outline' disabled={busy} onClick={() => setMode(null)}>
              Cancelar
            </Button>
            <Button size='sm' loading={busy} disabled={reason.trim().length < 3} onClick={submitResolve}>
              Dar como resolvida
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
