// 📄 src/components/faturacao/VoidInvoiceModal.tsx
// =============================================================================
// CDC Clínicas — Faturação: anular documento (Fase 1, E2)
// -----------------------------------------------------------------------------
// Reproduz a interação pedida pela Isabel: ao anular uma fatura (nota de
// crédito), o sistema pergunta "Quer criar uma linha de balanço?"
//   · SIM → o erro está nos tratamentos: atos anulados a negativo (estorno
//     de comissão se o mês já fechou)
//   · NÃO → o erro está no documento: os atos voltam à fila de cobrança
// Só a administração vê este botão (RBAC no servidor também).
// 25/11 (Isabel): "Anular" só no próprio dia da emissão; depois, o mesmo
// fluxo chama-se "Nota de crédito total" (mode 'credit-total').
// =============================================================================

'use client';

import { useActionState, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { Ban } from 'lucide-react';
import { voidInvoiceAction, type VoidInvoiceState } from '@/actions/billing';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';

export function VoidInvoiceModal({
  invoiceId,
  docLabel,
  lineCount,
  mode = 'void',
}: {
  invoiceId: string;
  docLabel: string;
  lineCount: number;
  mode?: 'void' | 'credit-total';
}) {
  const isVoid = mode === 'void';
  const verb = isVoid ? 'Anular documento' : 'Nota de crédito total';
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [voidProcedures, setVoidProcedures] = useState<'true' | 'false'>(
    'true',
  );
  // Efeitos do resultado (toast, fechar, refresh) corridos no PRÓPRIO
  // callback da action — não num useEffect a observar `state` (padrão que
  // o React Compiler rejeita: setState síncrono dentro de effect).
  const [, action, pending] = useActionState<VoidInvoiceState, FormData>(
    async (prev, formData) => {
      const result = await voidInvoiceAction(prev, formData);
      if (result && 'error' in result) toast.error(result.error);
      if (result && 'success' in result) {
        toast.success(
          result.voidedProcedures > 0
            ? `${isVoid ? 'Documento anulado' : 'Nota de crédito emitida'} — ${result.voidedProcedures} ato(s) anulado(s)${result.adjustments > 0 ? `, ${result.adjustments} estorno(s) de comissão` : ''}`
            : `${isVoid ? 'Documento anulado' : 'Nota de crédito emitida'} — atos devolvidos à cobrança`,
        );
        // Revisão de 01/12/2026: a falha da nota de crédito no Moloni deixou
        // de ser muda — o documento fica anulado aqui e por enviar lá
        if (result.moloniError) {
          toast.error(
            `A nota de crédito NÃO saiu no Moloni: ${result.moloniError} — repita o envio nesta página ("Enviar ao Moloni").`,
            { duration: 15000 },
          );
        }
        setOpen(false);
        router.refresh();
      }
      return result;
    },
    undefined,
  );

  const optionStyle = (active: boolean): React.CSSProperties => ({
    display: 'flex',
    gap: '10px',
    alignItems: 'flex-start',
    border: `1.5px solid ${active ? '#2743A6' : '#D8DEEF'}`,
    backgroundColor: active ? '#EEF2FF' : '#FFFFFF',
    borderRadius: '10px',
    padding: '10px 12px',
    cursor: 'pointer',
  });

  return (
    <>
      <Button type='button' variant='danger' onClick={() => setOpen(true)}>
        <Ban size={15} style={{ marginRight: 6 }} />
        {verb}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={isVoid ? `Anular ${docLabel}` : `Nota de crédito total — ${docLabel}`}
        maxWidth={560}
      >
        <form
          action={action}
          style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
        >
          <input type='hidden' name='invoiceId' value={invoiceId} />
          <input type='hidden' name='voidProcedures' value={voidProcedures} />
          <input type='hidden' name='mode' value={mode} />

          <p style={{ margin: 0, fontSize: '14px', color: '#3D4257' }}>
            {isVoid
              ? 'Anulação no próprio dia da emissão. '
              : 'Já passou o dia da emissão: o documento só pode ser corrigido com nota de crédito, que fica registada na ficha do paciente. '}
            O documento fica anulado (nunca é apagado). Quer criar uma{' '}
            <strong>linha de balanço</strong> para os {lineCount} tratamento
            {lineCount === 1 ? '' : 's'} desta fatura?
          </p>

          <label style={optionStyle(voidProcedures === 'true')}>
            <input
              type='radio'
              name='_choice'
              checked={voidProcedures === 'true'}
              onChange={() => setVoidProcedures('true')}
              style={{ marginTop: 3, accentColor: '#2743A6' }}
            />
            <span style={{ fontSize: '13px', color: '#1C2233' }}>
              <strong>Sim</strong> — o erro está nos tratamentos. Cada linha é
              contabilizada a negativo: os atos ficam anulados e, se o mês já
              estiver fechado, a comissão do médico é estornada no mês corrente.
            </span>
          </label>

          <label style={optionStyle(voidProcedures === 'false')}>
            <input
              type='radio'
              name='_choice'
              checked={voidProcedures === 'false'}
              onChange={() => setVoidProcedures('false')}
              style={{ marginTop: 3, accentColor: '#2743A6' }}
            />
            <span style={{ fontSize: '13px', color: '#1C2233' }}>
              <strong>Não</strong> — o erro está só no documento (NIF, meio de
              pagamento…). Os tratamentos mantêm-se válidos e voltam à fila de
              cobrança para nova fatura.
            </span>
          </label>

          <Input
            name='reason'
            label={isVoid ? 'Motivo da anulação *' : 'Motivo da nota de crédito *'}
            required
            minLength={3}
            placeholder='ex.: valor errado na coroa do dente 26'
          />

          <div
            style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}
          >
            <Button
              type='button'
              variant='secondary'
              onClick={() => setOpen(false)}
            >
              Cancelar
            </Button>
            <Button type='submit' variant='danger' loading={pending}>
              {verb}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
