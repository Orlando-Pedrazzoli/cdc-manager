// 📄 src/components/produtos/emitSaleInvoice.ts
// =============================================================================
// CDC Clínicas — Produtos: emitir a fatura Moloni de uma venda (12/12/2026)
// -----------------------------------------------------------------------------
// Usado na lista de vendas ("Emitir fatura") e logo a seguir a registar uma
// venda. Pede o NIF (pré-preenchido com o da ficha; vazio = consumidor
// final), emite e diz à receção o n.º da fatura e do recibo.
// =============================================================================

import toast from 'react-hot-toast';
import { emitSaleInvoiceAction } from '@/actions/product-sales';
import { formatEuro } from '@/lib/product-sales';

/** true se a fatura ficou emitida */
export async function askNifAndEmitSaleInvoice(s: {
  saleId: string;
  totalCents: number;
  patientNif: string | null;
}): Promise<boolean> {
  const nif = window.prompt(
    `Emitir a fatura de ${formatEuro(s.totalCents)} no Moloni.\nNIF na fatura (deixe vazio para consumidor final):`,
    s.patientNif ?? '',
  );
  if (nif === null) return false;
  const t = toast.loading('A emitir a fatura no Moloni…');
  const res = await emitSaleInvoiceAction(s.saleId, nif);
  toast.dismiss(t);
  if ('error' in res) {
    toast.error(res.error, { duration: 8000 });
    return false;
  }
  toast.success(
    `Fatura emitida: ${res.number ?? '(n.º por ler)'}${res.receipt ? ` · Recibo ${res.receipt}` : ''}`,
    { duration: 6000 },
  );
  if (res.receiptError) toast.error(`Recibo por emitir: ${res.receiptError}`, { duration: 8000 });
  return true;
}
