// 📄 src/components/produtos/SalesTable.tsx
// =============================================================================
// CDC Clínicas — Produtos: vendas recentes (7.ª ronda/B2b)
// -----------------------------------------------------------------------------
// Cada venda com quem vendeu, o que foi, o total e o IVA. Anular (com motivo)
// é só da gestão; a venda anulada fica na lista, riscada.
// 12/12/2026 (Eliza): "Emitir fatura" emite a fatura (e o recibo) no Moloni e
// o n.º fica na coluna "Documento". Anotar o n.º à mão continua possível
// para uma fatura passada fora do CDC.
// =============================================================================

'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  emitSaleInvoiceAction,
  reconcileSaleMoloniAction,
  setSaleFiscalDocumentAction,
  voidProductSaleAction,
} from '@/actions/product-sales';
import { formatEuro, type SaleInvoiceStatus } from '@/lib/product-sales';
import { askNifAndEmitSaleInvoice, printSaleInvoice } from '@/components/produtos/emitSaleInvoice';
import { salePdfUrl } from '@/lib/print-pdf';

export interface SaleRow {
  id: string;
  whenLabel: string;
  clinic: string;
  patientId: string | null;
  patientName: string | null;
  items: string;
  totalCents: number;
  vatCents: number;
  payment: string;
  soldBy: string;
  note: string | null;
  fiscalDocument: string | null;
  voided: { by: string; reason: string } | null;
  /** 12/12/2026: fatura Moloni emitida pelo CDC */
  invoiceStatus: SaleInvoiceStatus;
  invoiceError: string | null;
  patientNif: string | null;
  /** recibo: null = não se aplica (recibos automáticos desligados) */
  receipt:
    | { status: 'issued'; number: string | null }
    | { status: 'missing' | 'processing' | 'reconcile'; error: string | null }
    | null;
}

const th: React.CSSProperties = {
  textAlign: 'left',
  padding: '8px 10px',
  fontSize: '11px',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: '#8A91A6',
  borderBottom: '1px solid #EEF1F8',
  whiteSpace: 'nowrap',
};
const td: React.CSSProperties = {
  padding: '9px 10px',
  fontSize: '13px',
  color: '#1C2233',
  borderBottom: '1px solid #F4F6FB',
  verticalAlign: 'top',
};
const linkBtn: React.CSSProperties = {
  border: 'none',
  background: 'none',
  padding: 0,
  fontSize: '12px',
  fontWeight: 700,
  color: '#2743A6',
  cursor: 'pointer',
};

export function SalesTable({
  sales,
  isAdmin,
  invoicingReady,
}: {
  sales: SaleRow[];
  isAdmin: boolean;
  /** null = pode emitir-se no Moloni; texto = porque não */
  invoicingReady: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  const setDocument = async (s: SaleRow) => {
    const value = window.prompt(
      'N.º do documento fiscal desta venda (deixe vazio para remover):',
      s.fiscalDocument ?? '',
    );
    if (value === null) return;
    setBusy(s.id);
    const res = await setSaleFiscalDocumentAction(s.id, value);
    setBusy(null);
    if (res.error) toast.error(res.error);
    else router.refresh();
  };

  const emit = async (s: SaleRow) => {
    setBusy(s.id);
    await askNifAndEmitSaleInvoice({
      saleId: s.id,
      totalCents: s.totalCents,
      patientNif: s.patientNif,
    });
    setBusy(null);
    router.refresh();
  };

  // fatura já emitida: só o recibo (o NIF já não conta)
  const retryReceipt = async (s: SaleRow) => {
    setBusy(s.id);
    const res = await emitSaleInvoiceAction(s.id, '');
    setBusy(null);
    if ('error' in res) toast.error(res.error, { duration: 8000 });
    else if (res.receiptError) toast.error(`Recibo por emitir: ${res.receiptError}`, { duration: 8000 });
    else if (res.receipt) toast.success(`Recibo emitido: ${res.receipt}`);
    router.refresh();
  };

  const reconcile = async (s: SaleRow) => {
    setBusy(s.id);
    const res = await reconcileSaleMoloniAction(s.id);
    setBusy(null);
    if ('error' in res) toast.error(res.error, { duration: 9000 });
    else toast.success(res.message, { duration: 7000 });
    router.refresh();
  };

  const voidSale = async (s: SaleRow) => {
    const reason = window.prompt(
      `Anular a venda de ${formatEuro(s.totalCents)}?${s.fiscalDocument ? `\n\nATENÇÃO: o documento ${s.fiscalDocument} continua válido no Moloni — tem de emitir lá a nota de crédito.` : ''}\n\nEscreva o motivo:`,
    );
    if (reason === null) return;
    setBusy(s.id);
    const res = await voidProductSaleAction(s.id, reason);
    setBusy(null);
    if (res.error) toast.error(res.error);
    else {
      toast.success('Venda anulada.');
      router.refresh();
    }
  };

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={th}>Data</th>
            <th style={th}>Produtos</th>
            <th style={th}>Paciente</th>
            <th style={{ ...th, textAlign: 'right' }}>Total</th>
            <th style={th}>Pagamento</th>
            <th style={th}>Vendido por</th>
            <th style={th}>Documento</th>
            {isAdmin && <th style={th} />}
          </tr>
        </thead>
        <tbody>
          {sales.map(s => (
            <tr key={s.id} style={{ opacity: s.voided ? 0.55 : 1 }}>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                {s.whenLabel}
                <div style={{ fontSize: '11px', color: '#8A91A6' }}>{s.clinic}</div>
              </td>
              <td style={td}>
                <span style={{ textDecoration: s.voided ? 'line-through' : 'none' }}>
                  {s.items}
                </span>
                {s.note && (
                  <div style={{ fontSize: '12px', color: '#6A7186' }}>Obs.: {s.note}</div>
                )}
                {s.voided && (
                  <div style={{ fontSize: '12px', color: '#B3261E' }}>
                    Anulada por {s.voided.by}: {s.voided.reason}
                  </div>
                )}
              </td>
              <td style={td}>
                {s.patientId ? (
                  <Link
                    href={`/admin/pacientes/${s.patientId}`}
                    style={{ color: '#2743A6', fontWeight: 600, textDecoration: 'none' }}
                  >
                    {s.patientName}
                  </Link>
                ) : (
                  <span style={{ color: '#8A91A6' }}>Sem ficha</span>
                )}
              </td>
              <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                <strong>{formatEuro(s.totalCents)}</strong>
                <div style={{ fontSize: '11px', color: '#8A91A6' }}>
                  IVA {formatEuro(s.vatCents)}
                </div>
              </td>
              <td style={td}>{s.payment}</td>
              <td style={td}>{s.soldBy}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                <DocumentCell
                  s={s}
                  isAdmin={isAdmin}
                  invoicingReady={invoicingReady}
                  busy={busy === s.id}
                  onEmit={() => emit(s)}
                  onRetryReceipt={() => retryReceipt(s)}
                  onAnnotate={() => setDocument(s)}
                  onReconcile={() => reconcile(s)}
                />
              </td>
              {isAdmin && (
                <td style={{ ...td, textAlign: 'right' }}>
                  {!s.voided && (
                    <button
                      type='button'
                      style={{ ...linkBtn, color: '#B3261E' }}
                      disabled={busy === s.id}
                      onClick={() => voidSale(s)}
                    >
                      Anular
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const small: React.CSSProperties = { fontSize: '11px', color: '#8A91A6', whiteSpace: 'normal', maxWidth: 240 };
const emitBtn: React.CSSProperties = {
  border: '1px solid #2743A6',
  borderRadius: '8px',
  background: '#2743A6',
  color: '#FFFFFF',
  padding: '4px 10px',
  fontSize: '12px',
  fontWeight: 700,
  cursor: 'pointer',
};

function DocumentCell({
  s,
  isAdmin,
  invoicingReady,
  busy,
  onEmit,
  onRetryReceipt,
  onAnnotate,
  onReconcile,
}: {
  s: SaleRow;
  isAdmin: boolean;
  invoicingReady: string | null;
  busy: boolean;
  onEmit: () => void;
  onRetryReceipt: () => void;
  onAnnotate: () => void;
  onReconcile: () => void;
}) {
  if (s.voided) return <>{s.fiscalDocument ?? '—'}</>;
  const verify = isAdmin ? (
    <button type='button' style={linkBtn} disabled={busy} onClick={onReconcile}>
      Verificar no Moloni
    </button>
  ) : (
    <div style={small}>A gestão tem de verificar no Moloni.</div>
  );

  switch (s.invoiceStatus) {
    case 'issued':
      return (
        <>
          <strong>{s.fiscalDocument}</strong>
          {/* 12/12/2026 (Eliza): imprimir para o paciente sem ir ao Moloni */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
            <button type='button' style={linkBtn} onClick={() => void printSaleInvoice(s.id, 1)}>
              Imprimir A5
            </button>
            <button type='button' style={linkBtn} onClick={() => void printSaleInvoice(s.id, 2)}>
              2 vias
            </button>
            <a href={salePdfUrl(s.id, { paper: 'a4' })} target='_blank' rel='noreferrer' style={{ ...linkBtn, textDecoration: 'none' }}>
              A4
            </a>
          </div>
          {s.receipt?.status === 'issued' && (
            <div style={small}>
              Recibo {s.receipt.number ?? '(n.º por ler)'}{' '}
              <button type='button' style={{ ...linkBtn, fontSize: '11px' }} onClick={() => void printSaleInvoice(s.id, 1, true)}>
                imprimir
              </button>
            </div>
          )}
          {s.receipt && s.receipt.status === 'missing' && (
            <div>
              <span style={{ ...small, color: '#9A6700' }}>Recibo por emitir </span>
              <button type='button' style={linkBtn} disabled={busy} onClick={onRetryReceipt}>
                tentar de novo
              </button>
              {s.receipt.error && <div style={small}>{s.receipt.error}</div>}
            </div>
          )}
          {s.receipt?.status === 'processing' && <div style={small}>Recibo a emitir…</div>}
          {s.receipt?.status === 'reconcile' && (
            <div>
              <div style={{ ...small, color: '#B3261E' }}>Recibo por confirmar no Moloni</div>
              {verify}
            </div>
          )}
        </>
      );
    case 'processing':
      return <span style={{ color: '#6A7186' }}>A emitir no Moloni…</span>;
    case 'reconcile':
      return (
        <>
          <div style={{ color: '#B3261E', fontWeight: 700 }}>Por confirmar no Moloni</div>
          {verify}
        </>
      );
    case 'manual':
      return (
        <>
          <span>{s.fiscalDocument} </span>
          <button type='button' style={linkBtn} disabled={busy} onClick={onAnnotate}>
            alterar
          </button>
        </>
      );
    default:
      return (
        <>
          <span style={{ color: '#9A6700', fontWeight: 700 }}>Por faturar </span>
          {invoicingReady == null ? (
            <button type='button' style={emitBtn} disabled={busy} onClick={onEmit}>
              {busy ? 'A emitir…' : 'Emitir fatura'}
            </button>
          ) : (
            <div style={small}>{invoicingReady}</div>
          )}
          {s.invoiceStatus === 'failed' && s.invoiceError && (
            <div style={{ ...small, color: '#B3261E' }}>Última tentativa: {s.invoiceError}</div>
          )}
          <div>
            <button type='button' style={{ ...linkBtn, fontWeight: 600, fontSize: '11px' }} disabled={busy} onClick={onAnnotate}>
              ou anotar n.º passado à mão
            </button>
          </div>
        </>
      );
  }
}
