// 📄 src/components/faturacao/MoloniReconcilePanel.tsx
// CDC Clínicas — Emissões Moloni por confirmar (auditoria de 10/12/2026, P0)
// Aparece na fatura quando a emissão de um documento (fatura, recibo ou nota
// de crédito) ficou com resultado incerto: o Moloni pode ou não ter criado o
// documento. Nunca se volta a emitir às cegas. A administração:
//   · "Verificar no Moloni" — procura o documento; se houver exatamente um,
//     associa-o (sem emitir nada);
//   · "Confirmo que não existe" — depois de ver no Moloni, liberta a emissão.
// A receção só vê o aviso.
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { reconcileMoloniAction } from '@/actions/moloni';
import type { ReconcileTarget } from '@/lib/moloni-emission';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

export interface ReconcileItem {
  key: string;
  label: string;
  error: string | null;
  target: ReconcileTarget;
}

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
  if (items.length === 0) return null;

  const run = async (item: ReconcileItem, mode: 'search' | 'absent') => {
    setBusy(`${item.key}:${mode}`);
    const r = await reconcileMoloniAction(invoiceId, item.target, mode);
    setBusy(null);
    if (r.error) return toast.error(r.error, { duration: 9000 });
    const res = r.result;
    if (!res) return;
    if (res.status === 'linked') toast.success(`${item.label}: encontrado no Moloni (${res.number}) e associado.`, { duration: 8000 });
    else if (res.status === 'not-found')
      toast(
        `${item.label}: não foi encontrado automaticamente. Veja no Moloni; se não existir, use "Confirmo que não existe".`,
        { duration: 12000 },
      );
    else if (res.status === 'ambiguous')
      toast.error(
        `${item.label}: há mais de um documento possível no Moloni (${res.numbers.join(', ')}). Possível duplicado — resolver no Moloni.`,
        { duration: 15000 },
      );
    else if (res.status === 'released') toast.success(`${item.label}: libertado. Já pode emitir de novo.`, { duration: 8000 });
    else toast(`${item.label}: já não está por confirmar.`, { duration: 6000 });
    setConfirm(null);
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
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              {item.target.kind !== 'creditNote' && (
                <Button
                  size='sm'
                  loading={busy === `${item.key}:search`}
                  disabled={busy !== null}
                  onClick={() => run(item, 'search')}
                >
                  Verificar no Moloni
                </Button>
              )}
              <Button size='sm' variant='outline' disabled={busy !== null} onClick={() => setConfirm(item)}>
                Confirmo que não existe
              </Button>
            </span>
          )}
        </div>
      ))}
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
