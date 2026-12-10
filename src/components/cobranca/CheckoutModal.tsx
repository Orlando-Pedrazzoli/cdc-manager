// 📄 src/components/cobranca/CheckoutModal.tsx
// =============================================================================
// CDC Clínicas — Cobrança: modal de checkout (Client Component)
// -----------------------------------------------------------------------------
// A receção seleciona os atos a cobrar (todos por defeito — o paciente pode
// pagar só parte hoje), escolhe o meio de pagamento e regista. NIF
// pré-preenchido da ficha (editável; vazio = consumidor final).
// Fluxo incremental de balcão → fica na página (a receção cobra vários
// pacientes em sequência).
// =============================================================================

'use client';

import { useActionState, useMemo, useState } from 'react';
import { invoicePdfUrl, missingReceiptsWarning, printPdf } from '@/lib/print-pdf';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { CalendarPlus, CheckCircle2, ReceiptEuro } from 'lucide-react';
import { checkoutAction, type BillingActionState } from '@/actions/billing';
import { formatCents } from '@/lib/commissions';
import {
  parseEurosField,
  splitCheckoutPayments,
} from '@/lib/checkout-payments';
import {
  checkoutDiscountTotal,
  parseDiscountField,
} from '@/lib/checkout-discount';
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  type PaymentMethod,
} from '@/lib/domain';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { NewAppointmentModal } from '@/components/agenda/NewAppointmentModal';

export interface BillableAct {
  id: string;
  name: string;
  priceCents: number;
  executedAtLabel: string;
  doctorName: string;
}

interface CheckoutModalProps {
  clinicId: string;
  patientId: string;
  patientName: string;
  patientNif: string | null;
  acts: BillableAct[];
  /** Texto do botão que abre o checkout (ex.: "Faturar" na conta-corrente) */
  buttonLabel?: string;
  /**
   * Victor (02/12/2026): "ao faturar, já ter opção dentro da caixa de fazer a
   * marcação da próxima consulta". Com isto, depois de registar a cobrança a
   * caixa fica aberta com "Marcar próxima consulta" (o modal de nova
   * marcação abre já com o paciente). Sem isto, fecha como antes.
   */
  nextBooking?: NextBookingConfig;
}

export interface NextBookingConfig {
  clinic?: { label: string; color: string };
  /** Dia de hoje (YYYY-MM-DD, Lisboa) — o modal abre neste dia */
  today: string;
  doctors: { id: string; name: string }[];
  treatments: { id: string; name: string; category?: string | null }[];
  rooms?: { id: string; name: string }[];
  promo?: string | null;
  /** Médico dos atos cobrados (fica escolhido se trabalhar no dia) */
  suggestedDoctorId?: string | null;
  /** O que o médico pediu ao concluir ("próxima consulta: …") */
  followUp?: string[];
}

/**
 * Revisão de 01/12/2026: o estado do modal (atos escolhidos, "Pago agora",
 * desconto) nascia uma vez e ficava preso enquanto o paciente continuasse na
 * fila. Depois de cobrar só alguns atos, a cobrança seguinte enviava os atos
 * já cobrados e falhava com "Alguns atos já foram cobrados" até recarregar a
 * página; um ato lançado entretanto pelo médico aparecia desmarcado. O modal
 * recomeça sempre que a lista de atos por cobrar muda.
 */
// Victor (02/12/2026): a receção escolhe na hora 1 via ou 2 vias, sempre A5
type InvoiceDelivery = 'print1' | 'print2' | 'digital';
const DELIVERY_KEY = 'cdc.faturaEntrega';
function readDelivery(): InvoiceDelivery {
  try {
    const v = typeof window !== 'undefined' ? localStorage.getItem(DELIVERY_KEY) : null;
    return v === 'digital' || v === 'print2' ? v : 'print1';
  } catch {
    return 'print1';
  }
}

export function CheckoutModal(props: CheckoutModalProps) {
  return (
    <CheckoutModalInner key={props.acts.map(a => a.id).join(',')} {...props} />
  );
}

function CheckoutModalInner({
  clinicId,
  patientId,
  patientName,
  patientNif,
  acts,
  buttonLabel = 'Cobrar',
  nextBooking,
}: CheckoutModalProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // 02/12/2026: depois de cobrar — "Marcar próxima consulta" na mesma caixa
  const [done, setDone] = useState<string | null>(null);
  const [booking, setBooking] = useState(false);
  const finish = () => {
    setDone(null);
    setBooking(false);
    setOpen(false);
    router.refresh();
  };
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(acts.map(a => a.id)),
  );
  const [method, setMethod] = useState<PaymentMethod>('card');
  // Ponto 23 (Giulia, 27/11): segundo meio de pagamento, opcional
  const [secondMethod, setSecondMethod] = useState<PaymentMethod | ''>('');
  const [secondEuros, setSecondEuros] = useState('');
  // 5.ª ronda/05 (Victor, nov. 2026): "Confirmação antes de emitir, com o
  // resumo dos dados do documento, para evitar erros com um só clique."
  // 1.º passo = preencher; 2.º passo = rever o resumo e confirmar.
  const [review, setReview] = useState(false);
  const [nif, setNif] = useState(patientNif ?? '');
  // 02/12/2026: imprimir na hora ou só digital — fica a última escolha do posto
  const [delivery, setDelivery] = useState<InvoiceDelivery>(() => readDelivery());
  const chooseDelivery = (v: InvoiceDelivery) => {
    setDelivery(v);
    try {
      localStorage.setItem(DELIVERY_KEY, v);
    } catch {
      /* sem armazenamento: fica só nesta cobrança */
    }
  };

  // Efeitos do resultado no próprio callback da action (sem useEffect)
  const [, action, pending] = useActionState<BillingActionState, FormData>(
    async (prev, formData) => {
      const result = await checkoutAction(prev, formData);
      if (result && 'error' in result)
        toast.error(result.error, { duration: 7000 });
      if (result && 'success' in result) {
        // Revisão de 01/12/2026: dizer o que aconteceu à fatura no Moloni
        const moloni = result.moloni;
        if (moloni?.status === 'emitted') {
          toast.success(
            moloni.number
              ? `Cobrança registada — fatura ${moloni.number} emitida no Moloni`
              : 'Cobrança registada — fatura emitida no Moloni',
            { duration: 6000 },
          );
          if (delivery !== 'digital' && result.invoiceId) {
            const copies = delivery === 'print2' ? 2 : 1;
            // 10/12/2026 (receção): com pagamento parcial, a fatura e o
            // recibo saem juntos; paga de uma vez, só a fatura (o servidor
            // decide — 2 vias = 2 folhas)
            const id = toast.loading(`A preparar a fatura para imprimir (A5, ${copies} via${copies > 1 ? 's' : ''})…`);
            void printPdf(invoicePdfUrl(result.invoiceId, 'a5', false, copies, true)).then(r => {
              toast.dismiss(id);
              if (r.error)
                toast.error(`Não foi possível imprimir: ${r.error} — use "Imprimir A5" na fatura, em Faturação.`, {
                  duration: 12000,
                });
              // Auditoria de 10/12/2026 (P1): impressão sem todos os recibos
              const warn = r.receipts ? missingReceiptsWarning(r.receipts.expected, r.receipts.included) : null;
              if (warn) toast.error(warn, { duration: 15000 });
            });
          } else if (delivery === 'digital') {
            toast.success('Fatura disponível no portal do paciente.', { duration: 5000 });
          }
        } else if (moloni?.status === 'zero') {
          toast.success('Cobrança de 0,00 € registada — sem fatura a emitir.', { duration: 6000 });
        } else if (moloni?.status === 'uncertain') {
          // Auditoria de 10/12/2026: o Moloni pode ter criado a fatura — não
          // se manda emitir de novo (duplicaria)
          toast.success('Cobrança registada.', { duration: 6000 });
          toast.error(
            'A ligação ao Moloni falhou a meio: não se sabe se a fatura foi criada. NÃO emita de novo — a administração verifica em Faturação ("Verificar no Moloni").',
            { duration: 15000 },
          );
        } else if (moloni?.status === 'failed') {
          toast.success('Cobrança registada.', { duration: 6000 });
          toast.error(
            `A fatura NÃO saiu no Moloni: ${moloni.error} — emita-a em Faturação ("Emitir no Moloni").`,
            { duration: 15000 },
          );
        } else {
          toast.success('Cobrança registada — documento fiscal aguarda Moloni', {
            duration: 6000,
          });
        }
        setReview(false);
        // 28/11: se o paciente ficar na fila (cobrança de só alguns atos), a
        // próxima cobrança não herda o segundo meio da anterior
        setSecondMethod('');
        setSecondEuros('');
        if (nextBooking) {
          // A caixa fica aberta com a marcação da próxima consulta; a página
          // só atualiza ao fechar (senão o paciente sai da fila e a caixa
          // desaparece antes de se marcar)
          setDone(
            moloni?.status === 'emitted' && moloni.number
              ? `Cobrança registada — fatura ${moloni.number}.`
              : 'Cobrança registada.',
          );
        } else {
          setOpen(false);
          router.refresh();
        }
      }
      if (result && 'error' in result) setReview(false);
      return result;
    },
    undefined,
  );

  const toggle = (id: string) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Respostas de 25/11 (A1): desconto no momento da faturação (% ou €)
  const [discountMode, setDiscountMode] = useState<'percent' | 'amount'>('percent');
  const [discountValue, setDiscountValue] = useState('');
  const grossCents = useMemo(
    () =>
      acts
        .filter(a => selected.has(a.id))
        .reduce((s, a) => s + a.priceCents, 0),
    [acts, selected],
  );
  const discountInfo = useMemo(() => {
    const parsed = parseDiscountField(discountMode, discountValue);
    if (parsed === 'invalid') {
      return {
        cents: 0,
        error:
          discountMode === 'percent'
            ? 'Indique uma percentagem entre 0 e 100'
            : 'Indique um valor em euros',
      };
    }
    if (!parsed) return { cents: 0, error: null };
    if (parsed.mode === 'amount' && parsed.cents > grossCents) {
      return { cents: 0, error: 'Maior do que o total dos atos' };
    }
    const cents = checkoutDiscountTotal(
      acts.filter(a => selected.has(a.id)).map(a => ({ id: a.id, priceCents: a.priceCents })),
      parsed,
    );
    if (cents >= grossCents && grossCents > 0) {
      return { cents: 0, error: 'O documento não pode ficar a 0,00 €' };
    }
    return { cents, error: null };
  }, [acts, selected, discountMode, discountValue, grossCents]);
  const discountCents = discountInfo.cents;
  const totalCents = grossCents - discountCents;
  const discountLabel =
    discountMode === 'percent' && discountCents > 0
      ? `${discountValue.trim().replace('%', '')}%`
      : null;
  const [paidNow, setPaidNow] = useState('');
  const partialInfo = useMemo(() => {
    const s = paidNow.trim().replace(',', '.');
    if (s === '') return null;
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return null;
    const cents = Math.round(n * 100);
    return cents < totalCents ? { paid: cents, due: totalCents - cents } : null;
  }, [paidNow, totalCents]);

  // Ponto 23: divisão do que é pago agora pelos dois meios (mesma regra do
  // servidor — lib/checkout-payments.ts)
  const paidNowCents = partialInfo ? partialInfo.paid : totalCents;
  const splitInfo = useMemo(
    () =>
      splitCheckoutPayments({
        paidNowCents,
        method,
        secondMethod: secondMethod || null,
        secondCents: secondMethod ? parseEurosField(secondEuros) : null,
      }),
    [paidNowCents, method, secondMethod, secondEuros],
  );
  const splitError =
    'error' in splitInfo && secondMethod && secondEuros.trim() !== ''
      ? splitInfo.error
      : secondMethod && secondMethod === method
        ? 'Tem de ser diferente do primeiro meio'
        : null;
  const paidLabel =
    'parts' in splitInfo && splitInfo.parts.length > 1
      ? splitInfo.parts
          .map(p => `${formatCents(p.amountCents)} ${PAYMENT_METHOD_LABEL[p.method]}`)
          .join(' + ')
      : `${formatCents(paidNowCents)} · ${PAYMENT_METHOD_LABEL[method]}`;

  return (
    <>
      <Button type='button' onClick={() => setOpen(true)}>
        <ReceiptEuro size={15} style={{ marginRight: 6 }} />
        {buttonLabel}
      </Button>

      {/* Só montado ao marcar: a fila de cobranças tem um destes por
          paciente e o modal pede dados ao servidor quando está montado */}
      {nextBooking && booking && (
        <NewAppointmentModal
          open
          onClose={finish}
          clinicId={clinicId}
          clinic={nextBooking.clinic}
          initialDate={nextBooking.today}
          initialDoctorId={nextBooking.suggestedDoctorId ?? ''}
          initialPatient={{ id: patientId, label: patientName }}
          doctors={nextBooking.doctors}
          treatments={nextBooking.treatments}
          rooms={nextBooking.rooms ?? []}
          promo={nextBooking.promo ?? null}
        />
      )}

      <Modal
        open={open && done !== null && !booking}
        onClose={finish}
        title={`Cobrança registada — ${patientName}`}
        maxWidth={520}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p
            style={{
              margin: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: '14px',
              fontWeight: 600,
              color: '#14432B',
            }}
          >
            <CheckCircle2 size={18} color='#1F7A4C' />
            {done}
          </p>
          {(nextBooking?.followUp ?? []).map((t, i) => (
            <p
              key={i}
              style={{
                margin: 0,
                padding: '8px 12px',
                borderRadius: 8,
                backgroundColor: '#FFF6E5',
                border: '1px solid #F5C96B',
                fontSize: '13px',
                fontWeight: 700,
                color: '#8A5A00',
              }}
            >
              {t}
            </p>
          ))}
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <Button type='button' variant='outline' onClick={finish}>
              Fechar
            </Button>
            <Button type='button' onClick={() => setBooking(true)}>
              <CalendarPlus size={15} style={{ marginRight: 6 }} />
              Marcar próxima consulta
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={open && done === null}
        onClose={() => {
          setOpen(false);
          setReview(false);
        }}
        title={review ? `Confirmar cobrança — ${patientName}` : `Cobrar — ${patientName}`}
      >
        <form
          action={action}
          onSubmit={e => {
            // Enter num campo do 1.º passo nunca regista sem passar pelo resumo
            if (!review) {
              e.preventDefault();
              if (selected.size > 0 && !discountInfo.error) setReview(true);
            }
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
        >
          <input type='hidden' name='clinicId' value={clinicId} />
          <input type='hidden' name='patientId' value={patientId} />
          <input
            type='hidden'
            name='procedureIds'
            value={JSON.stringify([...selected])}
          />

          {/* 5.ª ronda/05: resumo para confirmar (2.º passo) */}
          {review && (
            <div
              style={{
                border: '1px solid #C9D6F5',
                backgroundColor: '#F4F7FF',
                borderRadius: '10px',
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                fontSize: '13px',
                color: '#1C2233',
              }}
            >
              <p style={{ margin: 0, fontWeight: 700, color: '#1B2A6B' }}>
                Confirme os dados antes de registar
              </p>
              <SummaryRow label='Paciente' value={patientName} />
              <SummaryRow
                label='NIF no documento'
                value={nif.trim() || 'Consumidor final (sem NIF)'}
                warn={!nif.trim()}
              />
              <div>
                <span style={{ color: '#6A7186' }}>Atos ({selected.size})</span>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {acts
                    .filter(a => selected.has(a.id))
                    .map(a => (
                      <li key={a.id}>
                        {a.name} — {formatCents(a.priceCents)}
                      </li>
                    ))}
                </ul>
              </div>
              {discountCents > 0 && (
                <>
                  <SummaryRow label='Soma dos atos' value={formatCents(grossCents)} />
                  <SummaryRow
                    label={`Desconto${discountLabel ? ` (${discountLabel})` : ''}`}
                    value={`−${formatCents(discountCents)}`}
                    warn
                  />
                </>
              )}
              <SummaryRow label='Total do documento' value={formatCents(totalCents)} strong />
              <SummaryRow
                label='Pago hoje'
                value={paidLabel}
                strong
              />
              {partialInfo && (
                <SummaryRow label='Fica em dívida (segunda vez)' value={formatCents(partialInfo.due)} warn />
              )}
            </div>
          )}

          {/* 1.º passo: os campos ficam no formulário (escondidos no 2.º) */}
          <div style={{ display: review ? 'none' : 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Atos selecionáveis */}
          <div
            style={{
              border: '1px solid #EEF1F8',
              borderRadius: '10px',
              overflow: 'hidden',
            }}
          >
            {acts.map(a => (
              <label
                key={a.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '9px 14px',
                  borderBottom: '1px solid #F4F6FB',
                  cursor: 'pointer',
                  opacity: selected.has(a.id) ? 1 : 0.55,
                }}
              >
                <input
                  type='checkbox'
                  checked={selected.has(a.id)}
                  onChange={() => toggle(a.id)}
                  style={{ width: 15, height: 15, accentColor: '#2743A6' }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p
                    style={{
                      margin: 0,
                      fontSize: '13px',
                      fontWeight: 600,
                      color: '#1B2A6B',
                    }}
                  >
                    {a.name}
                  </p>
                  <p
                    style={{
                      margin: '1px 0 0',
                      fontSize: '11px',
                      color: '#6A7186',
                    }}
                  >
                    {a.executedAtLabel} · {a.doctorName}
                  </p>
                </div>
                <span
                  style={{
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#1B2A6B',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {formatCents(a.priceCents)}
                </span>
              </label>
            ))}
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '10px',
            }}
          >
            <Select
              name='paymentMethod'
              label='Meio de pagamento *'
              value={method}
              onChange={e => {
                const next = e.target.value as PaymentMethod;
                setMethod(next);
                // o segundo meio não pode ser igual ao primeiro
                if (next === secondMethod) {
                  setSecondMethod('');
                  setSecondEuros('');
                }
              }}
              required
            >
              {PAYMENT_METHODS.map(m => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
            <Input
              name='nif'
              label='NIF no documento'
              value={nif}
              onChange={e => setNif(e.target.value)}
              placeholder='Vazio = consumidor final'
              inputMode='numeric'
              maxLength={9}
            />
            {/* Respostas de 25/11 (A1): desconto dado pela gestão ou receção */}
            <Select
              name='discountMode'
              label='Desconto em'
              value={discountMode}
              onChange={e => setDiscountMode(e.target.value as 'percent' | 'amount')}
            >
              <option value='percent'>Percentagem (%)</option>
              <option value='amount'>Valor (€)</option>
            </Select>
            <Input
              name='discountValue'
              label={discountMode === 'percent' ? 'Desconto (%)' : 'Desconto (€)'}
              inputMode='decimal'
              value={discountValue}
              onChange={e => setDiscountValue(e.target.value)}
              placeholder='Vazio = sem desconto'
              error={discountInfo.error ?? undefined}
              help={
                discountCents > 0
                  ? `Desconta ${formatCents(discountCents)} ao total dos atos selecionados`
                  : 'Aplica-se ao conjunto dos atos selecionados'
              }
            />
            {/* Fase 5C (P16): pagamento em 2x — vazio = paga tudo agora.
                01/12 (Victor): nomes mais claros — a entrada escreve-se aqui;
                o campo dos dois meios não é a "segunda vez" */}
            <Input
              name='paidNowEuros'
              label='Valor pago hoje (€)'
              inputMode='decimal'
              value={paidNow}
              onChange={e => setPaidNow(e.target.value)}
              placeholder={(totalCents / 100).toFixed(2).replace('.', ',')}
              help={
                partialInfo
                  ? `Entrada de hoje. Ficam ${formatCents(partialInfo.due)} em dívida — a segunda vez regista-se depois, na fatura`
                  : 'Vazio = paga tudo hoje. Em duas vezes: escreva aqui a entrada'
              }
            />
            <span />
            {/* Ponto 23 (Giulia, 27/11): pagar em dois meios — ex.: 10 € em
                numerário e 30 € em multibanco */}
            <Select
              name='secondMethod'
              label='Hoje paga com dois meios?'
              value={secondMethod}
              onChange={e => {
                setSecondMethod(e.target.value as PaymentMethod | '');
                if (e.target.value === '') setSecondEuros('');
              }}
              help='Não é a segunda vez: só quando o valor de hoje se divide por dois meios (ex.: parte em numerário, parte em cartão)'
            >
              <option value=''>— Não, um só meio —</option>
              {PAYMENT_METHODS.filter(m => m !== method).map(m => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
            {secondMethod ? (
              <Input
                name='secondEuros'
                label={`Valor em ${PAYMENT_METHOD_LABEL[secondMethod]} (€)`}
                inputMode='decimal'
                value={secondEuros}
                onChange={e => setSecondEuros(e.target.value)}
                placeholder='0,00'
                error={splitError ?? undefined}
                help={
                  'parts' in splitInfo && splitInfo.parts.length > 1
                    ? `O resto, ${formatCents(splitInfo.parts[0].amountCents)}, fica em ${PAYMENT_METHOD_LABEL[method]}`
                    : `O resto do valor pago agora fica em ${PAYMENT_METHOD_LABEL[method]}`
                }
              />
            ) : (
              <span />
            )}
          </div>

          <div
            style={{
              backgroundColor: '#F4F6FB',
              borderRadius: '10px',
              padding: '12px 16px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <span style={{ fontSize: '13px', color: '#3D4257' }}>
              {selected.size} ato{selected.size === 1 ? '' : 's'} selecionado
              {selected.size === 1 ? '' : 's'}
            </span>
            <span
              style={{ fontSize: '18px', fontWeight: 700, color: '#1B2A6B' }}
            >
              {discountCents > 0 && (
                <span
                  style={{
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#6A7186',
                    marginRight: 8,
                  }}
                >
                  {formatCents(grossCents)} − {formatCents(discountCents)} =
                </span>
              )}
              {formatCents(totalCents)}
            </span>
          </div>

          {/* 02/12/2026 (Victor): imprimir a fatura na hora, em A5, ou só
              digital (fica no portal do paciente, em "As minhas faturas") */}
          <fieldset
            style={{
              margin: 0,
              border: '1px solid #EEF1F8',
              borderRadius: '10px',
              padding: '10px 12px',
              display: 'flex',
              gap: 16,
              flexWrap: 'wrap',
              alignItems: 'center',
            }}
          >
            <legend style={{ fontSize: '12px', fontWeight: 700, color: '#3D4257', padding: '0 4px' }}>
              Fatura
            </legend>
            {(
              [
                ['print1', 'Imprimir 1 via (A5)'],
                ['print2', 'Imprimir 2 vias (A5)'],
                ['digital', 'Só digital (portal do paciente)'],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', color: '#1B2A6B', cursor: 'pointer' }}
              >
                <input
                  type='radio'
                  name='invoiceDelivery'
                  value={value}
                  checked={delivery === value}
                  onChange={() => chooseDelivery(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>

          </div>

          <div
            style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}
          >
            {review ? (
              <>
                <Button
                  type='button'
                  variant='secondary'
                  disabled={pending}
                  onClick={() => setReview(false)}
                >
                  Voltar e corrigir
                </Button>
                <Button type='submit' disabled={pending || selected.size === 0}>
                  {pending
                    ? 'A registar…'
                    : partialInfo
                      ? `Confirmar: registar ${formatCents(partialInfo.paid)} (fica ${formatCents(partialInfo.due)})`
                      : `Confirmar e registar (${formatCents(totalCents)})`}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type='button'
                  variant='secondary'
                  onClick={() => setOpen(false)}
                >
                  Cancelar
                </Button>
                <Button
                  type='button'
                  disabled={
                    selected.size === 0 ||
                    !!discountInfo.error ||
                    // ponto 23: segundo meio escolhido sem valor válido
                    (!!secondMethod && 'error' in splitInfo)
                  }
                  onClick={() => setReview(true)}
                >
                  Rever e confirmar ({formatCents(totalCents)})
                </Button>
              </>
            )}
          </div>
        </form>
      </Modal>
    </>
  );
}

function SummaryRow({
  label,
  value,
  strong,
  warn,
}: {
  label: string;
  value: string;
  strong?: boolean;
  warn?: boolean;
}) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span style={{ color: '#6A7186' }}>{label}</span>
      <span
        style={{
          fontWeight: strong || warn ? 700 : 600,
          color: warn ? '#9A6700' : '#1C2233',
          textAlign: 'right',
        }}
      >
        {value}
      </span>
    </div>
  );
}
