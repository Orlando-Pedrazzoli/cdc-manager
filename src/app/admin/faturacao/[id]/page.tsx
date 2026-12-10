// 📄 src/app/admin/faturacao/[id]/page.tsx
// =============================================================================
// CDC Clínicas — Faturação: detalhe do documento
// -----------------------------------------------------------------------------
// Read-only: cabeçalho (nº/estado/datas), paciente + NIF do documento,
// linhas com snapshots imutáveis, total, referências Moloni quando emitida
// (nº certificado, ATCUD, série) e bloco de anulação quando anulada.
// Fase 1 (E2): botão "Anular documento" (admin) com a pergunta "linha de
// balanço? Sim/Não" — ver VoidInvoiceModal.
// 25/11 (Isabel): anular só no próprio dia; depois "Nota de crédito total";
// e "Nota de crédito parcial" (linhas ou valor). Bloco com as notas de
// crédito do documento e o n.º do recibo Moloni de cada pagamento.
// =============================================================================

import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import mongoose from 'mongoose';
import Invoice, { type InvoiceStatus } from '@/models/Invoice';
import Patient from '@/models/Patient';
import { getClinicById } from '@/models/Clinic';
import User from '@/models/User';
import AuditLog from '@/models/AuditLog';
import { formatCents } from '@/lib/commissions';
import { INVOICE_STATUS_LABEL } from '@/lib/labels';
import { paymentMethodsLabel } from '@/lib/checkout-payments';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import { VoidInvoiceModal } from '@/components/faturacao/VoidInvoiceModal';
import { PartialCreditNoteModal } from '@/components/faturacao/PartialCreditNoteModal';
import {
  CREDIT_NOTE_KIND_LABEL,
  canVoidOnDay,
  creditableCents,
  creditedCents,
  type CreditNoteKind,
} from '@/lib/credit-notes';
import { PaymentsPanel } from '@/components/faturacao/PaymentsPanel';
import { MoloniReconcilePanel } from '@/components/faturacao/MoloniReconcilePanel';
import { pendingReconciliations } from '@/lib/moloni-emission';
import {
  MoloniButtons,
  RetryCreditNoteButton,
} from '@/components/faturacao/MoloniButtons';
import { isMoloniEmissionReady, moloniEmitsReceipts, paymentGetsAutomaticReceipt } from '@/lib/moloni';
import { processLabel } from '@/lib/domain';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Documento' };

const STATUS_VARIANT: Record<InvoiceStatus, BadgeVariant> = {
  'awaiting-emission': 'warning',
  issued: 'success',
  pending: 'info',
  voided: 'danger',
};

function lisbonDateTime(d: Date): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Lisbon',
  }).format(d);
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: '10px', fontSize: '13px' }}>
      <span style={{ width: 150, color: '#6A7186', flexShrink: 0 }}>
        {label}
      </span>
      <span style={{ color: '#1C2233', fontWeight: 600 }}>{value}</span>
    </div>
  );
}

export default async function InvoiceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user) return null;
  if (!mongoose.isValidObjectId(id)) notFound();

  await dbConnect();
  const inv = await Invoice.findById(id).lean();
  if (!inv) notFound();

  // Fase 5C: nomes de quem recebeu cada pagamento
  const receiverIds = Array.from(
    new Set((inv.payments ?? []).map(p => String(p.receivedByUserId))),
  );
  const receivers = receiverIds.length
    ? await User.find({ _id: { $in: receiverIds } })
        .select('name')
        .lean()
    : [];
  const receiverName = new Map(receivers.map(u => [String(u._id), u.name]));
  const paidCents = inv.paidCents ?? inv.totalCents;
  const [patient, clinic, issuer] = await Promise.all([
    Patient.findById(inv.patientId).select('name processNumber nif').lean(),
    getClinicById(String(inv.clinicId)),
    User.findById(inv.issuedByUserId).select('name').lean(),
  ]);

  // 6.ª ronda/11: histórico do documento — todas as ações registadas na
  // auditoria (cobrança, emissão no Moloni, pagamentos, anulação), com o
  // utilizador e a hora de cada uma.
  const history = await AuditLog.find({ entityType: 'Invoice', entityId: inv._id })
    .sort({ createdAt: 1 })
    .select('userId summary action createdAt')
    .lean();
  const historyUserIds = [
    ...new Set(
      [
        ...history.map(h => (h.userId ? String(h.userId) : '')),
        inv.voidedByUserId ? String(inv.voidedByUserId) : '',
      ].filter(Boolean),
    ),
  ];
  const historyUsers = historyUserIds.length
    ? await User.find({ _id: { $in: historyUserIds } })
        .select('name')
        .lean()
    : [];
  const historyUserName = new Map(
    historyUsers.map(u => [String(u._id), u.name]),
  );
  const voidLog = history.find(h => h.action === 'invoice-void');
  const voidedByName =
    historyUserName.get(
      inv.voidedByUserId
        ? String(inv.voidedByUserId)
        : voidLog?.userId
          ? String(voidLog.userId)
          : '',
    ) ?? '—';

  const docLabel =
    inv.moloniDocumentNumber ??
    `Interno #${String(inv._id).slice(-6).toUpperCase()}`;
  const when = (inv.paidAt ?? inv.createdAt) as Date;
  const creditNotes = inv.creditNotes ?? [];
  const credited = creditedCents(inv);
  const creditable = creditableCents(inv);
  const creditedLineIdx = new Set(creditNotes.flatMap(c => c.lineIndexes ?? []));
  const receiptOf = new Map(
    (inv.moloniReceipts ?? []).map(r => [String(r.paymentId), r.number ?? null]),
  );
  // 30/11: sem recibos automáticos (pagamentos registados à mão no Moloni)
  // não há "recibos em falta" nem botão "Emitir recibo".
  const missingReceipts =
    inv.moloniDocumentId && moloniEmitsReceipts()
      ? (inv.payments ?? []).filter(
          p => !receiptOf.has(String(p._id)) && paymentGetsAutomaticReceipt(p.paidAt as Date),
        ).length
      : 0;
  // Auditoria de 10/12/2026 (P0): emissões com resultado por confirmar
  const toReconcile = pendingReconciliations(inv);
  const sameDay = canVoidOnDay(inv.createdAt as Date, new Date());
  const cnUserIds = creditNotes.map(c => String(c.createdByUserId));
  const cnUsers = cnUserIds.length
    ? await User.find({ _id: { $in: cnUserIds } }).select('name').lean()
    : [];
  const cnUserName = new Map(cnUsers.map(u => [String(u._id), u.name]));

  return (
    <div
      style={{
        padding: '24px',
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        maxWidth: 860,
      }}
    >
      <div>
        <Link
          href='/admin/faturacao'
          style={{
            fontSize: '13px',
            color: '#6A7186',
            textDecoration: 'none',
          }}
        >
          ← Faturação
        </Link>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            marginTop: '6px',
          }}
        >
          <h1
            style={{
              margin: 0,
              fontSize: '20px',
              fontWeight: 700,
              color: '#1C2233',
            }}
          >
            {docLabel}
          </h1>
          <Badge variant={STATUS_VARIANT[inv.status]}>
            {INVOICE_STATUS_LABEL[inv.status]}
          </Badge>
          {inv.status !== 'voided' && (
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <MoloniButtons
                invoiceId={String(inv._id)}
                emitted={inv.moloniDocumentId != null}
                ready={
                  isMoloniEmissionReady() &&
                  // fatura com emissão por confirmar: sem botão "Emitir"
                  (inv.moloniDocumentId != null || !toReconcile.some(i => i.target.kind === 'invoice'))
                }
                missingReceipts={missingReceipts}
                summary={[
                  { label: 'Paciente', value: patient?.name ?? '—' },
                  { label: 'NIF', value: inv.nifSnapshot ?? 'Consumidor final' },
                  { label: 'Linhas', value: String(inv.lines.length) },
                  { label: 'Total', value: formatCents(inv.totalCents) },
                ]}
              />
            </div>
          )}
          {session.user.role === 'admin' &&
            inv.status !== 'voided' &&
            creditable > 0 && (
              <div style={{ display: 'flex', gap: 8 }}>
                <PartialCreditNoteModal
                  invoiceId={String(inv._id)}
                  docLabel={docLabel}
                  creditableCents={creditable}
                  lines={inv.lines.map((l, i) => ({
                    index: i,
                    description: l.description,
                    priceCents: l.priceCents,
                    credited: creditedLineIdx.has(i),
                  }))}
                />
                <VoidInvoiceModal
                  invoiceId={String(inv._id)}
                  docLabel={docLabel}
                  lineCount={inv.lines.length}
                  mode={sameDay ? 'void' : 'credit-total'}
                />
              </div>
            )}
        </div>
      </div>

      {inv.status === 'awaiting-emission' && (
        <div
          style={{
            backgroundColor: '#FEF3E0',
            border: '1px solid #F2D9AE',
            borderRadius: '10px',
            padding: '10px 14px',
            fontSize: '13px',
            color: '#B06000',
          }}
        >
          Pagamento registado no balcão — a fatura certificada ainda não foi
          emitida no Moloni. Nada se perde: a emissão pendente fica nesta fila.
        </div>
      )}

      <MoloniReconcilePanel
        invoiceId={String(inv._id)}
        items={toReconcile}
        isAdmin={session.user.role === 'admin'}
      />

      {/* Identificação */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          padding: '18px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <InfoRow
          label='Paciente'
          value={
            patient
              ? `${patient.name} (proc. ${processLabel(patient.processNumber)})`
              : 'Paciente removido'
          }
        />
        <InfoRow
          label='NIF no documento'
          value={inv.nifSnapshot ?? 'Consumidor final'}
        />
        {/* E12: seguradora no cabeçalho — o paciente pede o reembolso */}
        {inv.insuranceSnapshot?.company && (
          <InfoRow
            label='Seguradora / nº cartão'
            value={`${inv.insuranceSnapshot.company}${inv.insuranceSnapshot.cardNumber ? ` · ${inv.insuranceSnapshot.cardNumber}` : ''}`}
          />
        )}
        <InfoRow label='Clínica' value={clinic?.name ?? '—'} />
        <InfoRow label='Data' value={lisbonDateTime(when)} />
        <InfoRow
          label='Meio de pagamento'
          value={paymentMethodsLabel(inv)}
        />
        <InfoRow label='Registado por' value={issuer?.name ?? '—'} />
      </div>

      {/* Linhas */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          overflow: 'hidden',
        }}
      >
        <div className='cdc-table-scroll'>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ backgroundColor: '#F8F9FD' }}>
                <th
                  style={{
                    textAlign: 'left',
                    padding: '10px 14px',
                    fontSize: '12px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.4px',
                    color: '#6A7186',
                    borderBottom: '1px solid #EEF1F8',
                  }}
                >
                  Descrição
                </th>
                <th
                  style={{
                    textAlign: 'right',
                    padding: '10px 14px',
                    fontSize: '12px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.4px',
                    color: '#6A7186',
                    borderBottom: '1px solid #EEF1F8',
                  }}
                >
                  Valor
                </th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l, i) => (
                <tr key={i} style={{ borderBottom: '1px solid #F4F6FB' }}>
                  <td
                    style={{
                      padding: '10px 14px',
                      fontSize: '14px',
                      color: '#1C2233',
                    }}
                  >
                    {l.description}
                  </td>
                  <td
                    style={{
                      padding: '10px 14px',
                      fontSize: '14px',
                      color: '#1C2233',
                      textAlign: 'right',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {formatCents(l.priceCents)}
                  </td>
                </tr>
              ))}
              <tr>
                <td
                  style={{
                    padding: '12px 14px',
                    fontSize: '14px',
                    fontWeight: 700,
                    color: '#1B2A6B',
                  }}
                >
                  Total (IVA isento — art. 9.º CIVA)
                </td>
                <td
                  style={{
                    padding: '12px 14px',
                    fontSize: '16px',
                    fontWeight: 700,
                    color: '#1B2A6B',
                    textAlign: 'right',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formatCents(inv.totalCents)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Fase 5C: pagamentos / recibos / saldo */}
      {inv.status !== 'voided' && (
        <PaymentsPanel
          invoiceId={String(inv._id)}
          totalCents={inv.totalCents}
          paidCents={paidCents}
          creditedCents={credited}
          payments={(inv.payments ?? []).map(p => ({
            receiptNumber: receiptOf.get(String(p._id)) ?? null,
            receiptPrintable: receiptOf.has(String(p._id)),
            id: String(p._id),
            amountCents: p.amountCents,
            method: p.method,
            paidAtLabel: lisbonDateTime(p.paidAt as Date),
            receivedBy: receiverName.get(String(p.receivedByUserId)) ?? '—',
            note: (p.note as string | null) ?? null,
          }))}
          canRegister={
            session.user.role === 'admin' ||
            session.user.role === 'receptionist'
          }
        />
      )}

      {/* Referências fiscais (quando emitida) */}
      {inv.moloniDocumentId !== null && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <h2
            style={{
              margin: '0 0 4px',
              fontSize: '14px',
              fontWeight: 700,
              color: '#1C2233',
            }}
          >
            Documento certificado (Moloni)
          </h2>
          <InfoRow label='Número' value={inv.moloniDocumentNumber ?? '—'} />
          <InfoRow label='ATCUD' value={inv.atcud ?? '—'} />
          <InfoRow label='ID Moloni' value={String(inv.moloniDocumentId)} />
        </div>
      )}

      {/* 25/11 (Isabel): notas de crédito do documento */}
      {creditNotes.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <h2
            style={{
              margin: '0 0 4px',
              fontSize: '14px',
              fontWeight: 700,
              color: '#1C2233',
            }}
          >
            Notas de crédito ({formatCents(credited)})
          </h2>
          {creditNotes.map(c => (
            <div
              key={String(c._id)}
              style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
            >
            <InfoRow
              label={lisbonDateTime(c.createdAt as Date)}
              value={`${CREDIT_NOTE_KIND_LABEL[c.kind as CreditNoteKind]} · ${formatCents(c.totalCents)}${
                c.kind === 'lines' && c.lineIndexes?.length
                  ? ` · linha(s) ${c.lineIndexes.map(i => i + 1).join(', ')}`
                  : ''
              }${c.kind === 'value' && c.description ? ` · ${c.description}` : ''} · ${c.reason} · ${
                cnUserName.get(String(c.createdByUserId)) ?? '—'
              }${
                c.moloniDocumentId
                  ? ` · Moloni ${c.moloniDocumentNumber ?? `id ${c.moloniDocumentId}`}`
                  : inv.moloniDocumentId
                    ? ` · Moloni por emitir${c.moloniError ? ` (${c.moloniError})` : ''}`
                    : ''
              }`}
            />
            {/* Revisão de 01/12/2026: nota de crédito que não saiu no Moloni
                — a gestão repete o envio aqui */}
            {session.user.role === 'admin' &&
              inv.moloniDocumentId != null &&
              !c.moloniDocumentId &&
              c.moloniState !== 'reconciliation_required' &&
              isMoloniEmissionReady() && (
                <div>
                  <RetryCreditNoteButton
                    invoiceId={String(inv._id)}
                    creditNoteId={String(c._id)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Anulação */}
      {inv.status === 'voided' && (
        <div
          style={{
            backgroundColor: '#FDEDED',
            border: '1px solid #F3C4C1',
            borderRadius: '14px',
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <h2
            style={{
              margin: '0 0 4px',
              fontSize: '14px',
              fontWeight: 700,
              color: '#B3261E',
            }}
          >
            Documento anulado
          </h2>
          <InfoRow
            label='Anulada em'
            value={inv.voidedAt ? lisbonDateTime(inv.voidedAt as Date) : '—'}
          />
          <InfoRow label='Anulada por' value={voidedByName} />
          <InfoRow label='Motivo' value={inv.voidReason ?? '—'} />
          <InfoRow
            label='Nota de crédito'
            value={
              creditNotes.find(c => c.kind === 'void' || c.kind === 'total')
                ?.moloniDocumentNumber ??
              (inv.creditNoteMoloniId !== null
                ? `Moloni #${inv.creditNoteMoloniId}`
                : '—')
            }
          />
        </div>
      )}

      {/* 6.ª ronda/11: quem fez cada ação neste documento */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <h2
          style={{
            margin: '0 0 4px',
            fontSize: '14px',
            fontWeight: 700,
            color: '#1C2233',
          }}
        >
          Histórico do documento
        </h2>
        {history.length === 0 ? (
          <InfoRow
            label={lisbonDateTime(inv.createdAt as Date)}
            value={`Cobrança registada · ${issuer?.name ?? '—'}`}
          />
        ) : (
          history.map(h => (
            <InfoRow
              key={String(h._id)}
              label={lisbonDateTime(h.createdAt as Date)}
              value={`${h.summary ?? h.action} · ${
                h.userId
                  ? (historyUserName.get(String(h.userId)) ?? '—')
                  : 'Sistema'
              }`}
            />
          ))
        )}
      </div>
    </div>
  );
}
