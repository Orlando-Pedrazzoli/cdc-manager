// 📄 src/components/clinico/PlanEditor.tsx
// =============================================================================
// CDC Clínicas — Clínico: planos de tratamento (Client Components)
// -----------------------------------------------------------------------------
//   PlanEditor  — compor um plano novo: título, clínica, linhas de atos
//                 (ato com lupa → PVP de tabela EDITÁVEL pelo médico com
//                 aviso "tabela: X", dentes FDI, fase); itens viajam em
//                 hidden JSON. 9.ª ronda (ponto 11): sem descontos — o
//                 médico altera o PVP, mas não aplica desconto.
//                 Fase 4C (P13): pode nascer pré-preenchido a partir do
//                 odontograma (`initialTeeth`).
//   PlanActions — botões do ciclo de vida conforme o estado + execução
//                 faseada por item (fase a fase, como no consultório)
//   Auditoria 3 (03/12/2026, primeiro dia):
//     07 — cada linha tem o seu tempo (min), com a duração do ato por
//          omissão; a nova marcação usa-o no "Marcar este";
//     20 — o mesmo editor corrige um orçamento no próprio dia (`editing`),
//          e PlanSameDayButtons tem "Corrigir" e "Apagar".
// =============================================================================

'use client';

import {
  useActionState,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { Plus, Trash2, Send, Check, X, Play, Pencil } from 'lucide-react';
import {
  createPlanAction,
  updatePlanAction,
  deletePlanAction,
  proposePlanAction,
  approvePlanAction,
  declinePlanAction,
  executePlanItemAction,
  type PlanActionState,
} from '@/actions/plans';
import { formatCents } from '@/lib/commissions';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Input';
import { TreatmentPicker } from '@/components/clinico/TreatmentPicker';

export interface TreatmentOption {
  id: string;
  name: string;
  category?: string | null;
  code?: string | null;
  priceCents: number;
  /** Duração do ato no catálogo (ato + intervalo), em minutos */
  durationMin?: number | null;
}

export interface ClinicOption {
  id: string;
  name: string;
}

// -----------------------------------------------------------------------------
// EDITOR (criar rascunho)
// -----------------------------------------------------------------------------
interface ItemRow {
  key: number;
  treatmentTypeId: string;
  priceEuros: string;
  note: string;
  toothNumbers: string;
  phase: string;
  /** Auditoria 3 (ponto 07): tempo da linha em minutos */
  durationMin: string;
}
const emptyRow = (key: number, teeth = ''): ItemRow => ({
  key,
  treatmentTypeId: '',
  priceEuros: '',
  note: '',
  toothNumbers: teeth,
  phase: '1',
  durationMin: '',
});

/** Orçamento a corrigir no próprio dia (auditoria 3, ponto 20) */
export interface PlanEditing {
  planId: string;
  title: string;
  clinicId: string;
  notes: string;
  numberLabel: string | null;
  items: {
    treatmentTypeId: string;
    priceCents: number;
    note: string;
    toothNumbers: string;
    phase: number;
    durationMin: number | null;
  }[];
}

const roundTo5 = (n: number) => Math.round(n / 5) * 5;

/** 9.ª ronda/13: o odontograma acrescenta linhas ao orçamento */
export interface PlanEditorHandle {
  /** Nova linha para este dente (ou preenche a 1.ª, se ainda estiver vazia) */
  addTooth: (tooth: string) => void;
}

export function PlanEditor({
  patientId,
  treatments,
  clinics,
  initialTeeth = '',
  ref,
  onCancel,
  editing,
}: {
  patientId: string;
  treatments: TreatmentOption[];
  clinics: ClinicOption[];
  /** Corrigir um orçamento existente (no próprio dia) em vez de criar */
  editing?: PlanEditing;
  /** Vindo do odontograma: "26" ou "26, 27" — pré-preenche a 1.ª linha */
  initialTeeth?: string;
  ref?: React.Ref<PlanEditorHandle>;
  /** Embutido no odontograma: "Cancelar" fecha o painel em vez de navegar */
  onCancel?: () => void;
}) {
  const router = useRouter();
  // Chaves das linhas: as do orçamento em correção usam 1…n
  const nextKey = useRef(editing ? editing.items.length + 1 : 1);
  const [rows, setRows] = useState<ItemRow[]>(() =>
    editing && editing.items.length > 0
      ? editing.items.map((i, idx) => ({
          key: idx + 1,
          treatmentTypeId: i.treatmentTypeId,
          priceEuros: (i.priceCents / 100).toFixed(2).replace('.', ','),
          note: i.note,
          toothNumbers: i.toothNumbers,
          phase: String(i.phase),
          durationMin: i.durationMin != null ? String(i.durationMin) : '',
        }))
      : [emptyRow(0, initialTeeth)],
  );

  useImperativeHandle(
    ref,
    () => ({
      addTooth(tooth: string) {
        const key = nextKey.current++;
        setRows(prev => {
          const only = prev.length === 1 ? prev[0] : null;
          // Orçamento ainda em branco: o dente vai para a linha que já existe
          if (only && !only.treatmentTypeId && !only.toothNumbers.trim()) {
            return [{ ...only, toothNumbers: tooth }];
          }
          return [...prev, emptyRow(key, tooth)];
        });
      },
    }),
    [],
  );

  const [state, action, pending] = useActionState<PlanActionState, FormData>(
    editing ? updatePlanAction : createPlanAction,
    undefined,
  );
  const handled = useRef<PlanActionState>(undefined);

  useEffect(() => {
    if (!state || handled.current === state) return;
    handled.current = state;
    if ('error' in state) toast.error(state.error);
    if ('success' in state) {
      toast.success(editing ? 'Orçamento corrigido' : 'Plano criado (rascunho)');
      // Form de página inteira → fechar e voltar à lista de planos
      router.push(`/doutor/pacientes/${patientId}/plano`);
      router.refresh();
    }
  }, [state, router, patientId, editing]);

  const setRow = (key: number, patch: Partial<ItemRow>) =>
    setRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)));

  const onTreatmentChange = (key: number, id: string) => {
    const t = treatments.find(x => x.id === id);
    setRow(key, {
      treatmentTypeId: id,
      priceEuros: t ? (t.priceCents / 100).toFixed(2).replace('.', ',') : '',
      durationMin:
        t?.durationMin && t.durationMin >= 5
          ? String(Math.min(480, roundTo5(t.durationMin)))
          : '',
    });
  };

  const parseEuros = (s: string): number => {
    const n = Number(s.trim().replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  };
  const totalCents = useMemo(
    () => rows.reduce((s, r) => s + parseEuros(r.priceEuros), 0),
    [rows],
  );

  const itemsJson = JSON.stringify(
    rows
      .filter(r => r.treatmentTypeId)
      .map(r => ({
        treatmentTypeId: r.treatmentTypeId,
        priceEuros: r.priceEuros,
        note: r.note,
        toothNumbers: r.toothNumbers,
        phase: r.phase || '1',
        durationMin: r.durationMin.trim(),
      })),
  );

  const box: React.CSSProperties = {
    backgroundColor: '#FFFFFF',
    border: '1px solid #EEF1F8',
    borderRadius: '14px',
    padding: '18px 20px',
  };

  return (
    <form
      action={action}
      style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
    >
      <input type='hidden' name='patientId' value={patientId} />
      <input type='hidden' name='items' value={itemsJson} />
      {editing && <input type='hidden' name='planId' value={editing.planId} />}
      {editing && (
        <p
          style={{
            margin: 0,
            padding: '8px 12px',
            borderRadius: 10,
            backgroundColor: '#FFF8E6',
            border: '1px solid #F2D48A',
            fontSize: '13px',
            color: '#7A5A00',
          }}
        >
          A corrigir o orçamento{editing.numberLabel ? ` ${editing.numberLabel}` : ''}.
          {editing.numberLabel
            ? ' O número mantém-se; se já o imprimiu, volte a imprimir depois de gravar.'
            : ''}
        </p>
      )}

      <div
        style={{
          ...box,
          display: 'grid',
          gridTemplateColumns: '2fr 1fr',
          gap: '12px',
        }}
      >
        <Input
          name='title'
          label='Título do plano *'
          required
          placeholder='ex.: Reabilitação do 1º quadrante'
          defaultValue={editing?.title}
        />
        <Select
          name='clinicId'
          label='Clínica *'
          required
          defaultValue={editing?.clinicId ?? clinics[0]?.id ?? ''}
        >
          {clinics.map(c => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>

      {/* Linhas de atos */}
      <div
        style={{
          ...box,
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <p
          style={{
            margin: 0,
            fontSize: '13px',
            fontWeight: 700,
            color: '#1B2A6B',
          }}
        >
          Atos propostos
        </p>
        {rows.map(r => {
          const t = treatments.find(x => x.id === r.treatmentTypeId);
          const edited =
            t != null &&
            r.priceEuros.trim() !== '' &&
            parseEuros(r.priceEuros) !== t.priceCents;
          return (
            <div
              key={r.key}
              style={{
                display: 'grid',
                gridTemplateColumns: '3fr 1fr 1fr 64px 88px 34px',
                gap: '8px',
                alignItems: 'end',
                padding: '10px',
                border: '1px solid #EEF1F8',
                borderRadius: '10px',
                backgroundColor: '#F8F9FD',
              }}
            >
              <TreatmentPicker
                name={`_pick_${r.key}`}
                label='Ato *'
                required={false}
                options={treatments.map(x => ({
                  id: x.id,
                  name: x.name,
                  category: x.category ?? null,
                  code: x.code ?? null,
                  priceCents: x.priceCents,
                }))}
                value={r.treatmentTypeId}
                onChange={id => onTreatmentChange(r.key, id)}
              />
              <Input
                label='PVP (€) *'
                value={r.priceEuros}
                inputMode='decimal'
                required
                placeholder='0,00'
                onChange={e => setRow(r.key, { priceEuros: e.target.value })}
                help={
                  edited && t
                    ? `Tabela: ${formatCents(t.priceCents)}`
                    : 'Editável'
                }
                style={
                  edited
                    ? { borderColor: '#B26A00', backgroundColor: '#FFF9EC' }
                    : undefined
                }
              />
              <Input
                label='Dentes (FDI)'
                value={r.toothNumbers}
                placeholder='ex.: 26'
                onChange={e => setRow(r.key, { toothNumbers: e.target.value })}
              />
              <Input
                label='Fase'
                value={r.phase}
                inputMode='numeric'
                onChange={e => setRow(r.key, { phase: e.target.value })}
              />
              <Input
                label='Tempo (min)'
                value={r.durationMin}
                inputMode='numeric'
                placeholder='30'
                title='Tempo de cadeira desta linha, de 5 em 5 minutos — a receção usa-o ao marcar'
                onChange={e => setRow(r.key, { durationMin: e.target.value })}
                onBlur={e => {
                  const n = Number(e.target.value.trim());
                  if (e.target.value.trim() && Number.isFinite(n)) {
                    setRow(r.key, {
                      durationMin: String(Math.min(480, Math.max(5, roundTo5(n)))),
                    });
                  }
                }}
              />
              <button
                type='button'
                aria-label='Remover linha'
                disabled={rows.length === 1}
                onClick={() =>
                  setRows(prev => prev.filter(x => x.key !== r.key))
                }
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: rows.length === 1 ? '#C7CEE0' : '#B3261E',
                  cursor: rows.length === 1 ? 'default' : 'pointer',
                  paddingBottom: '10px',
                }}
              >
                <Trash2 size={16} />
              </button>
              <div style={{ gridColumn: '1 / span 6' }}>
                <input
                  className='cdc-field'
                  value={r.note}
                  maxLength={300}
                  placeholder='Observação desta linha (opcional) — ex.: preço especial por ser retratamento'
                  onChange={e => setRow(r.key, { note: e.target.value })}
                  style={{ ...miniInput, width: '100%' }}
                />
              </div>
            </div>
          );
        })}
        <div>
          <Button
            type='button'
            variant='secondary'
            onClick={() =>
              setRows(prev => [...prev, emptyRow(nextKey.current++)])
            }
          >
            <Plus size={14} style={{ marginRight: 5 }} />
            Adicionar ato
          </Button>
        </div>
      </div>

      {/* Notas + total */}
      <div
        style={{
          ...box,
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <Textarea
          name='notes'
          label='Notas do plano'
          rows={2}
          defaultValue={editing?.notes}
        />
        <p
          style={{
            margin: 0,
            fontSize: '15px',
            fontWeight: 700,
            color: '#1B2A6B',
            textAlign: 'right',
          }}
        >
          Total: {formatCents(totalCents)}
        </p>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
        <Button
          type='button'
          variant='secondary'
          onClick={() =>
            onCancel ? onCancel() : router.push(`/doutor/pacientes/${patientId}/plano`)
          }
        >
          Cancelar
        </Button>
        <Button type='submit' disabled={pending}>
          {editing
            ? pending
              ? 'A gravar…'
              : 'Gravar correção'
            : pending
              ? 'A criar…'
              : 'Criar plano (rascunho)'}
        </Button>
      </div>
    </form>
  );
}

// -----------------------------------------------------------------------------
// AÇÕES DE CICLO DE VIDA + EXECUÇÃO POR ITEM
// -----------------------------------------------------------------------------
function LifecycleButton({
  action: serverAction,
  hidden,
  label,
  pendingLabel,
  icon,
  variant = 'primary',
  successMessage,
}: {
  action: (prev: PlanActionState, fd: FormData) => Promise<PlanActionState>;
  hidden: Record<string, string>;
  label: string;
  pendingLabel: string;
  icon: React.ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  successMessage: string;
}) {
  const [state, action, pending] = useActionState<PlanActionState, FormData>(
    serverAction,
    undefined,
  );
  const handled = useRef<PlanActionState>(undefined);
  useEffect(() => {
    if (!state || handled.current === state) return;
    handled.current = state;
    if ('error' in state) toast.error(state.error);
    if ('success' in state) toast.success(successMessage);
  }, [state, successMessage]);

  return (
    <form action={action} style={{ display: 'inline-block' }}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type='hidden' name={k} value={v} />
      ))}
      <Button type='submit' variant={variant} disabled={pending}>
        {icon}
        {pending ? pendingLabel : label}
      </Button>
    </form>
  );
}

export function PlanLifecycleButtons({
  planId,
  status,
}: {
  planId: string;
  status: string;
}) {
  if (status === 'draft') {
    return (
      <LifecycleButton
        action={proposePlanAction}
        hidden={{ planId }}
        label='Propor ao paciente'
        pendingLabel='A propor…'
        icon={<Send size={14} style={{ marginRight: 5 }} />}
        successMessage='Plano proposto (validade 60 dias)'
      />
    );
  }
  if (status === 'proposed') {
    return (
      <span style={{ display: 'inline-flex', gap: '8px' }}>
        <LifecycleButton
          action={approvePlanAction}
          hidden={{ planId }}
          label='Aprovado (presencial)'
          pendingLabel='A aprovar…'
          icon={<Check size={14} style={{ marginRight: 5 }} />}
          successMessage='Plano aprovado — atos planeados criados'
        />
        <LifecycleButton
          action={declinePlanAction}
          hidden={{ planId }}
          label='Recusado'
          pendingLabel='A registar…'
          icon={<X size={14} style={{ marginRight: 5 }} />}
          variant='danger'
          successMessage='Plano recusado'
        />
      </span>
    );
  }
  return null;
}

/**
 * Auditoria 3 (03/12/2026, primeiro dia/20): "Corrigir" e "Apagar" um
 * orçamento no próprio dia (a página só os mostra quando a regra deixa; o
 * servidor volta a verificar).
 */
export function PlanSameDayButtons({
  planId,
  editHref,
  isDraft,
}: {
  planId: string;
  editHref: string;
  isDraft: boolean;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<PlanActionState, FormData>(
    deletePlanAction,
    undefined,
  );
  const handled = useRef<PlanActionState>(undefined);
  useEffect(() => {
    if (!state || handled.current === state) return;
    handled.current = state;
    if ('error' in state) toast.error(state.error);
    if ('success' in state) {
      toast.success('Orçamento apagado');
      router.refresh();
    }
  }, [state, router]);
  return (
    <span style={{ display: 'inline-flex', gap: 8 }}>
      <Button
        type='button'
        variant='secondary'
        onClick={() => router.push(editHref)}
        title='Corrigir este orçamento (só hoje e antes da resposta do paciente)'
      >
        <Pencil size={14} style={{ marginRight: 5 }} />
        Corrigir
      </Button>
      <form
        action={action}
        onSubmit={e => {
          const ok = window.confirm(
            isDraft
              ? 'Apagar este rascunho?'
              : 'Apagar este orçamento? Sai da lista do médico e do paciente; a gestão continua a vê-lo como inativo.',
          );
          if (!ok) e.preventDefault();
        }}
        style={{ display: 'inline-block' }}
      >
        <input type='hidden' name='planId' value={planId} />
        <Button type='submit' variant='danger' disabled={pending}>
          <Trash2 size={14} style={{ marginRight: 5 }} />
          {pending ? 'A apagar…' : 'Apagar'}
        </Button>
      </form>
    </span>
  );
}

export function ExecuteItemButton({ procedureId }: { procedureId: string }) {
  return (
    <LifecycleButton
      action={executePlanItemAction}
      hidden={{ procedureId }}
      label='Executar'
      pendingLabel='A executar…'
      icon={<Play size={13} style={{ marginRight: 4 }} />}
      variant='secondary'
      successMessage='Ato executado — disponível para cobrança'
    />
  );
}

const miniInput: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  boxSizing: 'border-box',
  border: '1.5px solid #B9C3E0',
  borderRadius: '8px',
  padding: '9px 10px',
  fontSize: '14px',
  color: '#1B2A6B',
  backgroundColor: '#FBFCFF',
};
