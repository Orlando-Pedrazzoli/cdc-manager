// 📄 scripts/diagnostico/moloni-emissao.ts
// =============================================================================
// Auditoria de 10/12/2026 (P0) — diagnóstico da emissão Moloni. SÓ LÊ: não
// grava na base, não emite, não anula. Não mostra nomes de pacientes.
//
// Na base do CDC:
//   · emissões por confirmar ('reconciliation_required') ou presas
//     ('processing' há mais de 3 min) — faturas, recibos, notas de crédito;
//   · faturas com pagamento, total > 0, sem documento Moloni há mais de 30 min;
//   · faturas/recibos/NC com id Moloni mas sem número;
//   · pagamentos de faturas emitidas sem recibo (desde --desde; por omissão
//     08/12/2026 às 17:00, quando os recibos automáticos foram ligados —
//     os anteriores foram registados à mão no Moloni);
//   · o mesmo documento Moloni associado a dois registos do CDC.
// Com --moloni (lê a API do Moloni, dia a dia entre --de e --ate):
//   · faturas e recibos do Moloni que o CDC não conhece (externo sem
//     referência interna — inclui os registados à mão no Moloni);
//   · faturas com a mesma referência CDC-<id> mais de uma vez (duplicado).
//
//   npx tsx --env-file=.env.local scripts/diagnostico/moloni-emissao.ts
//   npx tsx --env-file=.env.local scripts/diagnostico/moloni-emissao.ts --moloni --de 2026-12-02 --ate 2026-12-10 --out C:\cdc\moloni-diagnostico.csv
// =============================================================================

import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import Invoice from '@/models/Invoice';
import { moloni, companyId, automaticReceiptsFrom } from '@/lib/moloni';
import { emissionGate } from '@/lib/moloni-emission';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
// --moloni precisa das credenciais MOLONI_* (estão na Vercel, não no .env.local)

type Row = { tipo: string; fatura: string; documento: string; detalhe: string };

async function main() {
  await dbConnect();
  const rows: Row[] = [];
  const add = (tipo: string, fatura: unknown, documento: unknown, detalhe: string) =>
    rows.push({ tipo, fatura: String(fatura ?? ''), documento: String(documento ?? ''), detalhe });
  // pagamentos sem recibo: só desde a ligação dos recibos automáticos
  const since = arg('desde') ? new Date(`${arg('desde')}T00:00:00Z`) : automaticReceiptsFrom();
  const now = Date.now();

  const invs = await Invoice.find({})
    .select('status totalCents createdAt moloniDocumentId moloniDocumentNumber moloniEmission payments moloniReceipts creditNotes')
    .lean();

  const seenDoc = new Map<number, string>();
  const seen = (docId: number | null | undefined, who: string) => {
    if (typeof docId !== 'number') return;
    const prev = seenDoc.get(docId);
    if (prev && prev !== who) add('documento Moloni associado duas vezes', who, docId, `também em ${prev}`);
    else seenDoc.set(docId, who);
  };

  for (const inv of invs) {
    const id = String(inv._id);
    const em = inv.moloniEmission;
    const g = emissionGate(em?.state ?? null, em?.startedAt ?? null, now);
    if (!inv.moloniDocumentId && (g === 'reconcile' || g === 'expired'))
      add('fatura por confirmar', id, '', `${em?.state}${g === 'expired' ? ' (expirado)' : ''} · ${em?.lastError ?? ''}`);
    if (
      !inv.moloniDocumentId &&
      inv.status !== 'voided' &&
      (inv.totalCents ?? 0) > 0 &&
      now - new Date(inv.createdAt as Date).getTime() > 30 * 60 * 1000
    )
      add('fatura sem documento Moloni (>30 min)', id, '', `${inv.status} · ${((inv.totalCents ?? 0) / 100).toFixed(2)} €`);
    if (inv.moloniDocumentId && !inv.moloniDocumentNumber) add('fatura sem número', id, inv.moloniDocumentId, '');
    seen(inv.moloniDocumentId, `fatura ${id}`);

    const linked = new Set((inv.moloniReceipts ?? []).map(r => String(r.paymentId)));
    const perPayment = new Map<string, number>();
    for (const r of inv.moloniReceipts ?? []) {
      perPayment.set(String(r.paymentId), (perPayment.get(String(r.paymentId)) ?? 0) + 1);
      if (!r.number) add('recibo sem número', id, r.documentId, `pagamento ${String(r.paymentId)}`);
      seen(r.documentId, `recibo de ${id}`);
    }
    for (const [pid, n] of perPayment) if (n > 1) add('pagamento com mais de um recibo', id, '', `pagamento ${pid} · ${n} recibos`);
    for (const p of inv.payments ?? []) {
      const pg = emissionGate(p.moloniReceiptState ?? null, p.moloniReceiptStartedAt ?? null, now);
      if (!linked.has(String(p._id)) && (pg === 'reconcile' || pg === 'expired'))
        add('recibo por confirmar', id, '', `pagamento ${String(p._id)} · ${(p.amountCents / 100).toFixed(2)} € · ${p.moloniReceiptError ?? ''}`);
      else if (inv.moloniDocumentId && inv.status !== 'voided' && !linked.has(String(p._id)) && new Date(p.paidAt as Date) >= since)
        add('pagamento sem recibo', id, '', `pagamento ${String(p._id)} · ${(p.amountCents / 100).toFixed(2)} €`);
    }
    for (const c of inv.creditNotes ?? []) {
      const cg = emissionGate(c.moloniState ?? null, c.moloniStartedAt ?? null, now);
      if (!c.moloniDocumentId && (cg === 'reconcile' || cg === 'expired'))
        add('nota de crédito por confirmar', id, '', `${String(c._id)} · ${c.moloniError ?? ''}`);
      else if (inv.moloniDocumentId && !c.moloniDocumentId) add('nota de crédito sem documento Moloni', id, '', `${String(c._id)} · ${c.moloniError ?? ''}`);
      if (c.moloniDocumentId && !c.moloniDocumentNumber) add('nota de crédito sem número', id, c.moloniDocumentId, '');
      seen(c.moloniDocumentId, `NC de ${id}`);
    }
  }

  if (flag('moloni')) {
    if (!companyId()) throw new Error('MOLONI_COMPANY_ID em falta.');
    const de = arg('de');
    const ate = arg('ate');
    if (!de || !ate) throw new Error('--moloni precisa de --de AAAA-MM-DD e --ate AAAA-MM-DD');
    const known = new Set(seenDoc.keys());
    for (let d = new Date(`${de}T12:00:00Z`); d <= new Date(`${ate}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      for (const endpoint of ['invoices/getAll', 'receipts/getAll'] as const) {
        const refs = new Map<string, number[]>();
        for (let offset = 0; ; offset += 50) {
          const page = await moloni<{ document_id?: number; number?: number | string; our_reference?: string }[]>(endpoint, {
            company_id: companyId(),
            date,
            qty: 50,
            offset,
          });
          const list = Array.isArray(page) ? page : [];
          for (const doc of list) {
            if (typeof doc.document_id !== 'number') continue;
            if (!known.has(doc.document_id))
              add(`${endpoint === 'invoices/getAll' ? 'fatura' : 'recibo'} do Moloni sem registo no CDC`, '', doc.document_id, `${date} · n.º ${doc.number ?? ''}`);
            const ref = String(doc.our_reference ?? '').trim();
            if (ref.startsWith('CDC-')) (refs.get(ref) ?? refs.set(ref, []).get(ref)!).push(doc.document_id);
          }
          if (list.length < 50) break;
        }
        for (const [ref, ids] of refs)
          if (ids.length > 1) add('POSSÍVEL DUPLICADO (mesma referência)', ref.slice(4), ids.join(' + '), date);
      }
    }
  }

  const byType = new Map<string, number>();
  for (const r of rows) byType.set(r.tipo, (byType.get(r.tipo) ?? 0) + 1);
  console.log(`Faturas lidas: ${invs.length}`);
  if (rows.length === 0) console.log('Nada a assinalar.');
  for (const [t, n] of byType) console.log(`  ${t}: ${n}`);
  const out = arg('out');
  if (out) {
    writeFileSync(out, '\uFEFF' + ['tipo;fatura_cdc;documento_moloni;detalhe', ...rows.map(r => [r.tipo, r.fatura, r.documento, r.detalhe.replace(/;/g, ',')].join(';'))].join('\n'), 'utf8');
    console.log(`CSV: ${out} (${rows.length} linhas, sem nomes)`);
  } else {
    for (const r of rows.slice(0, 50)) console.log(`  · ${r.tipo} | ${r.fatura} | ${r.documento} | ${r.detalhe}`);
    if (rows.length > 50) console.log(`  … e mais ${rows.length - 50} (usar --out)`);
  }
  await mongoose.disconnect();
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
