// 📄 src/components/faturacao/MoloniReconcilePanel.tsx
// CDC Clínicas — Emissões Moloni por confirmar (auditoria de 10/12/2026, P0)
// Aparece na fatura quando a emissão de um documento (fatura, recibo ou nota
// de crédito) ficou com resultado incerto: o Moloni pode ou não ter criado o
// documento. Nunca se volta a emitir às cegas. A administração:
//   · "Verificar no Moloni" — fatura: procura pela referência CDC-<id> e
//     associa se houver exatamente uma. Recibo / nota de crédito (riscos
//     residuais, P1): mostra os documentos POSSÍVEIS e a administração
//     escolhe um (nunca se associa sozinho). Se o Moloni já tinha confirmado
//     a criação, associa esse documento.
//   · "Confirmo que não existe" — depois de ver no Moloni, liberta a emissão.
//     Só depois da quarentena (o Moloni pode acabar um pedido já recebido).
// A receção só vê o aviso.
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { reconcileMoloniAction } from '@/actions/moloni';
import type { ReconcileTarget } from '@/lib/moloni-emission';
import type { MoloniCandidate } from '@/lib/moloni';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

export interface ReconcileItem {
  key: string;
  label: string;
  error: string | null;
  target: ReconcileTarget;
  /** ISO: a partir de quando se pode confirmar "não existe" (quarentena) */
  releaseFrom?: string | null;
  /** o Moloni confirmou a criação (só falta associar) */
  created?: boolean;
}

const hhmm = (iso: string) =>
  new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const eur = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

export function MoloniReconcilePanel({
  invoiceId,
  items,
  isAdmin,
}: {
  invoiceId: string;
  items: ReconcileItem[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ReconcileItem | null>(null);
  const [choices, setChoices] = useState<{ item: ReconcileItem; candidates: MoloniCandidate[] } | null>(null);
  const [picked, setPicked] = useState<MoloniCandidate | null>(null);
  if (items.length === 0) return null;

  const run = async (item: ReconcileItem, mode: 'search' | 'absent' | 'link', documentId?: number) => {
    setBusy(`${item.key}:${mode}`);
    const r = await reconcileMoloniAction(invoiceId, item.target, mode, documentId);
    setBusy(null);
    if (r.error) return toast.error(r.error, { duration: 9000 });
    const res = r.result;
    if (!res) return;
    if (res.status === 'candidates') {
      setChoices({ item, candidates: res.candidates });
      setPicked(null);
      return;
    }
    if (res.status === 'linked') toast.success(`${item.label}: associado a ${res.number} do Moloni (sem nova emissão).`, { duration: 8000 });
    else if (res.status === 'not-found')
      toast(
        `${item.label}: não foi encontrado no Moloni. Confirme no Moloni; se não existir, use "Confirmo que não existe".`,
        { duration: 12000 },
      );
    else if (res.status === 'ambiguous')
      toast.error(
        `${item.label}: há mais de um documento possível no Moloni (${res.numbers.join(', ')}). Possível duplicado — resolver no Moloni.`,
        { duration: 15000 },
      );
    else if (res.status === 'too-early')
      toast.error(
        `${item.label}: ainda não é seguro libertar — o Moloni pode estar a terminar o pedido. Volte a verificar depois das ${hhmm(res.until)}.`,
        { duration: 12000 },
      );
    else if (res.status === 'exists')
      toast.error(`${item.label}: o Moloni confirmou que criou este documento. Use "Verificar no Moloni" para o associar.`, { duration: 12000 });
    else if (res.status === 'released') toast.success(`${item.label}: libertado. Já pode emitir de novo.`, { duration: 8000 });
    else toast(`${item.label}: já não está por confirmar.`, { duration: 6000 });
    setConfirm(null);
    setChoices(null);
    setPicked(null);
    router.refresh();
  };

  return (
    <div
      style={{
        backgroundColor: '#FDECEC',
        border: '1px solid #F3C2C2',
        borderRadius: '10px',
        padding: '12px 14px',
        fontSize: '13px',
        color: '#8A1C1C',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ fontWeight: 700 }}>Emissão no Moloni por confirmar</div>
      <div style={{ lineHeight: 1.5 }}>
        A ligação ao Moloni falhou a meio e não se sabe se o documento foi criado. Para não haver
        documentos duplicados, <strong>não volte a emitir</strong>.{' '}
        {isAdmin
          ? 'Verifique no Moloni com os botões abaixo.'
          : 'A administração tem de verificar no Moloni.'}
      </div>
      {items.map(item => (
        <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600 }}>{item.label}</span>
          {item.error && <span style={{ color: '#6A7186' }}>· {item.error}</span>}
          {isAdmin && (
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
              <Button
                size='sm'
                loading={busy === `${item.key}:search`}
                disabled={busy !== null}
                onClick={() => run(item, 'search')}
              >
                {item.created ? 'Associar documento do Moloni' : 'Verificar no Moloni'}
              </Button>
              {!item.created &&
                (item.releaseFrom ? (
                  <span style={{ color: '#6A7186' }}>&quot;Não existe&quot; a partir das {hhmm(item.releaseFrom)}</span>
                ) : (
                  <Button size='sm' variant='outline' disabled={busy !== null} onClick={() => setConfirm(item)}>
                    Confirmo que não existe
                  </Button>
                ))}
            </span>
          )}
        </div>
      ))}

      {/* Recibo / NC: a administração escolhe — nunca se associa sozinho */}
      <Modal
        open={choices !== null}
        onClose={() => (busy ? undefined : (setChoices(null), setPicked(null)))}
        title='Documentos possíveis no Moloni'
        maxWidth={520}
      >
        {choices && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, fontSize: '13px', color: '#3D4257', lineHeight: 1.5 }}>
              {choices.candidates.length === 1
                ? 'Encontrámos um documento com o mesmo cliente, data, valor e fatura.'
                : `Encontrámos ${choices.candidates.length} documentos com o mesmo cliente, data, valor e fatura.`}{' '}
              Estes dados <strong>não chegam para ter a certeza</strong> de que é o de{' '}
              <strong>{choices.item.label.toLowerCase()}</strong> (dois pagamentos iguais no mesmo dia
              dão o mesmo resultado). Confirme no Moloni e escolha o certo. Fica registado na auditoria.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {choices.candidates.map(c => (
                <label
                  key={c.documentId}
                  style={{
                    display: 'flex',
                    gap: 8,
                    alignItems: 'center',
                    padding: '8px 10px',
                    border: `1px solid ${picked?.documentId === c.documentId ? '#2B59C3' : '#E4E7EF'}`,
                    borderRadius: 8,
                    fontSize: '13px',
                    color: '#1B1F2E',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type='radio'
                    name='moloni-candidate'
                    checked={picked?.documentId === c.documentId}
                    onChange={() => setPicked(c)}
                  />
                  <strong>{c.number}</strong>
                  <span style={{ color: '#6A7186' }}>
                    · {c.date ?? '—'} · {eur(c.valueCents)}
                  </span>
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button size='sm' variant='outline' disabled={busy !== null} onClick={() => (setChoices(null), setPicked(null))}>
                Cancelar
              </Button>
              <Button
                size='sm'
                disabled={!picked || busy !== null}
                loading={busy === `${choices.item.key}:link`}
                onClick={() => picked && run(choices.item, 'link', picked.documentId)}
              >
                {picked ? `Associar ${picked.number}` : 'Escolha um documento'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={confirm !== null}
        onClose={() => (busy ? undefined : setConfirm(null))}
        title='Confirmar que o documento não existe no Moloni'
        maxWidth={460}
      >
        {confirm && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, fontSize: '13px', color: '#3D4257', lineHeight: 1.5 }}>
              Confirme que viu no Moloni e que <strong>{confirm.label.toLowerCase()}</strong> deste
              paciente não foi criado(a). Depois disto, a emissão fica livre e pode ser repetida. Se
              o documento existir e emitir de novo, fica duplicado (só se corrige com nota de
              crédito). Fica registado na auditoria.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button size='sm' variant='outline' disabled={busy !== null} onClick={() => setConfirm(null)}>
                Cancelar
              </Button>
              <Button size='sm' loading={busy === `${confirm.key}:absent`} onClick={() => run(confirm, 'absent')}>
                Confirmo: não existe no Moloni
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
