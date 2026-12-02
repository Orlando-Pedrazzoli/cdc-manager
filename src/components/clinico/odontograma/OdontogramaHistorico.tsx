// 📄 src/components/clinico/odontograma/OdontogramaHistorico.tsx
// =============================================================================
// CDC Clínicas — Odontograma: histórico de tratamentos no mesmo ecrã
// -----------------------------------------------------------------------------
// 5.ª ronda/03: passou para o LADO do mapa (lista compacta, rolagem
// própria) — antes era uma tabela por baixo e perdia-se o mapa de vista.
// 4.ª ronda (Victor, nov. 2026), ponto 07: todos os atos
// do paciente por data, com dente(s) e faces, médico responsável e
// observações. Com um dente selecionado no mapa, filtra-se por esse dente
// com um clique; clicar no número de um dente na tabela seleciona-o no mapa.
// Dados: lib/odontogram-history.ts (carregados pela página, uma só vez).
//
// 02/12/2026 — "Poder de editar notas do odontograma": as observações de um
// ato corrigem-se aqui mesmo (lápis ao lado do texto). Só aparece a quem pode
// (`canEditNote`: o médico nos seus atos, a gestão em todos); as notas
// clínicas da ficha são permanentes e não têm lápis. O texto anterior fica
// guardado no ato — ver actions/procedure-notes.ts.
// =============================================================================

'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { ClipboardList, Pencil } from 'lucide-react';
import type { OdontogramHistoryEntry } from '@/lib/odontogram-history';
import {
  updateProcedureNoteAction,
  updateProcedurePriceAction,
} from '@/actions/procedure-notes';
import { PROCEDURE_NOTE_MAX, cleanProcedureNote } from '@/lib/procedure-note';

const money = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' });

const STATUS: Record<string, { label: string; color: string }> = {
  planned: { label: 'Planeado', color: '#B26A00' },
  completed: { label: 'Executado', color: '#2743A6' },
  invoiced: { label: 'Executado', color: '#2743A6' },
  void: { label: 'Anulado', color: '#9AA1B4' },
};
const PAGE = 40;

const smallBtn = (primary: boolean, disabled = false): React.CSSProperties => ({
  padding: '5px 12px',
  borderRadius: '8px',
  border: `1px solid ${primary ? '#2743A6' : '#D5DBEA'}`,
  backgroundColor: primary ? '#2743A6' : '#FFFFFF',
  color: primary ? '#FFFFFF' : '#3D4257',
  fontSize: '12px',
  fontWeight: 700,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.6 : 1,
});

const chip = (active: boolean): React.CSSProperties => ({
  padding: '5px 11px',
  borderRadius: '999px',
  border: `1px solid ${active ? '#2743A6' : '#D5DBEA'}`,
  backgroundColor: active ? '#2743A6' : '#FFFFFF',
  color: active ? '#FFFFFF' : '#3D4257',
  fontSize: '12px',
  fontWeight: 700,
  cursor: 'pointer',
});

export function OdontogramaHistorico({
  history,
  selected,
  onSelect,
}: {
  history: OdontogramHistoryEntry[];
  /** Dente selecionado no mapa (ou null) */
  selected: string | null;
  onSelect: (toothNumber: string) => void;
}) {
  const [onlyTooth, setOnlyTooth] = useState(false);
  const [showPlanned, setShowPlanned] = useState(true);
  const [limit, setLimit] = useState(PAGE);

  // --- corrigir as observações de um ato -------------------------------------
  const router = useRouter();
  const [saving, startSaving] = useTransition();
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  // O que acabou de ser gravado, até a página trazer o texto novo do servidor
  // (`base` = o que o servidor mostrava quando se gravou)
  const [saved, setSaved] = useState<Record<string, { text: string | null; base: string | null }>>({});
  const editCheck = editing ? cleanProcedureNote(editing.text) : null;

  // Primeiro dia/18: alterar o valor de um ato por faturar
  const [priceEdit, setPriceEdit] = useState<{ id: string; text: string } | null>(null);
  const savePrice = () => {
    if (!priceEdit || saving) return;
    const { id, text } = priceEdit;
    startSaving(async () => {
      const r = await updateProcedurePriceAction({ procedureId: id, price: text });
      if ('error' in r) {
        toast.error(r.error);
        return;
      }
      setPriceEdit(null);
      toast.success('Valor do ato alterado. A comissão foi recalculada.');
      router.refresh();
    });
  };

  const saveNote = () => {
    if (!editing || saving) return;
    const { id, text } = editing;
    const base = history.find(h => h.id === id)?.notes ?? null;
    startSaving(async () => {
      const r = await updateProcedureNoteAction({ procedureId: id, notes: text });
      if ('error' in r) {
        toast.error(r.error);
        return;
      }
      setSaved(prev => ({ ...prev, [id]: { text: r.notes, base } }));
      setEditing(null);
      toast.success('Observações guardadas.');
      router.refresh();
    });
  };

  const byTooth = onlyTooth && selected;
  const rows = history.filter(
    h => (showPlanned || h.status !== 'planned') && (!byTooth || h.teeth.includes(selected)),
  );
  const shown = rows.slice(0, limit);
  const hasNotes = history.some(h => h.kind === 'note');

  return (
    <div style={{ backgroundColor: '#FFFFFF', border: '1px solid #EEF1F8', borderRadius: '14px', padding: '16px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <p style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '14px', fontWeight: 700, color: '#1B2A6B' }}>
          <ClipboardList size={16} />
          Histórico de tratamentos
          <span style={{ fontSize: '12px', fontWeight: 500, color: '#6A7186' }}>
            {rows.length} registo{rows.length === 1 ? '' : 's'}
            {hasNotes ? ' · inclui notas clínicas' : ''}
          </span>
        </p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type='button' onClick={() => setOnlyTooth(false)} aria-pressed={!byTooth} style={chip(!byTooth)}>
            Todos os dentes
          </button>
          <button
            type='button'
            onClick={() => setOnlyTooth(true)}
            aria-pressed={!!byTooth}
            disabled={!selected}
            title={selected ? undefined : 'Selecione um dente no mapa'}
            style={{ ...chip(!!byTooth), opacity: selected ? 1 : 0.5, cursor: selected ? 'pointer' : 'default' }}
          >
            {selected ? `Só o dente ${selected}` : 'Só o dente selecionado'}
          </button>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 6, fontSize: '12px', color: '#3D4257', cursor: 'pointer' }}>
            <input type='checkbox' checked={showPlanned} onChange={() => setShowPlanned(v => !v)} />
            Planeados
          </label>
        </div>
      </div>

      {rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
          {byTooth ? `Sem atos registados no dente ${selected}.` : 'Sem atos registados.'}
        </p>
      ) : (
        <div>
          {/* 5.ª ronda/03: lista compacta (cabe na coluna ao lado do mapa):
              data · dente(s) · médico / ato / observações */}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {shown.map(h => {
              const st = h.status ? STATUS[h.status] : null;
              const isVoid = h.status === 'void';
              const justSaved = saved[h.id] && saved[h.id].base === h.notes ? saved[h.id] : null;
              const note = justSaved ? justSaved.text : h.notes;
              const edited = h.noteEdited || !!justSaved;
              const isEditing = editing?.id === h.id;
              return (
                <li
                  key={h.id}
                  style={{
                    padding: '9px 2px',
                    borderBottom: '1px solid #F4F6FB',
                    opacity: isVoid ? 0.55 : 1,
                    backgroundColor: h.kind === 'note' ? '#FAFBFE' : undefined,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px', fontSize: '12px', color: '#6A7186' }}>
                    <span style={{ fontWeight: 700, color: '#1B2A6B', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                      {h.dateLabel ?? <span style={{ color: '#B26A00' }}>A realizar</span>}
                    </span>
                    {h.teeth.map(t => (
                      <button
                        key={t}
                        type='button'
                        onClick={() => onSelect(t)}
                        title={`Selecionar o dente ${t} no mapa`}
                        style={{
                          padding: '1px 7px',
                          borderRadius: '6px',
                          border: `1px solid ${selected === t ? '#2743A6' : '#D5DBEA'}`,
                          backgroundColor: selected === t ? '#EEF2FF' : '#FFFFFF',
                          color: '#1B2A6B',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {t}
                      </button>
                    ))}
                    {h.faces.length > 0 && <span>{h.faces.join('')}</span>}
                    {h.doctorName && <span style={{ marginLeft: 'auto', textAlign: 'right' }}>{h.doctorName}</span>}
                  </div>
                  <div style={{ marginTop: 3, fontSize: '13px', color: '#1C2233', textDecoration: isVoid ? 'line-through' : 'none' }}>
                    <span style={{ fontWeight: h.kind === 'note' ? 500 : 600, fontStyle: h.kind === 'note' ? 'italic' : 'normal' }}>{h.name}</span>
                    {st && h.status !== 'completed' && h.status !== 'invoiced' && (
                      <span style={{ marginLeft: 8, fontSize: '11px', fontWeight: 700, color: st.color }}>{st.label}</span>
                    )}
                    {/* 02/12/2026: valor do ato — base para continuar o tratamento */}
                    {h.kind === 'act' && h.priceCents != null && priceEdit?.id !== h.id && (
                      <span
                        style={{ float: 'right', marginLeft: 8, fontWeight: 700, color: '#1B2A6B', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        title={h.status === 'planned' ? 'Valor previsto' : 'Valor do ato'}
                      >
                        {money.format(h.priceCents / 100)}
                        {h.canEditPrice && (
                          <button
                            type='button'
                            onClick={() =>
                              setPriceEdit({ id: h.id, text: ((h.priceCents ?? 0) / 100).toFixed(2).replace('.', ',') })
                            }
                            disabled={saving}
                            title='Alterar o valor deste ato (enquanto não está faturado)'
                            style={{ all: 'unset', cursor: 'pointer', color: '#2743A6', display: 'inline-flex' }}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                      </span>
                    )}
                    {h.kind === 'act' && priceEdit?.id === h.id && (
                      <span style={{ float: 'right', marginLeft: 8, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <input
                          value={priceEdit.text}
                          onChange={e => setPriceEdit({ id: h.id, text: e.target.value })}
                          onKeyDown={e => {
                            if (e.key === 'Escape') setPriceEdit(null);
                            if (e.key === 'Enter') savePrice();
                          }}
                          inputMode='decimal'
                          autoFocus
                          disabled={saving}
                          aria-label={`Novo valor de ${h.name}`}
                          style={{ width: 80, textAlign: 'right', border: '1.5px solid #B9C3E0', borderRadius: 6, padding: '2px 6px', fontSize: '13px' }}
                        />
                        <span style={{ fontSize: '12px', color: '#6A7186' }}>€</span>
                        <button type='button' onClick={savePrice} disabled={saving} style={smallBtn(true, saving)}>
                          {saving ? '…' : 'Guardar'}
                        </button>
                        <button type='button' onClick={() => setPriceEdit(null)} disabled={saving} style={smallBtn(false, saving)}>
                          Cancelar
                        </button>
                      </span>
                    )}
                  </div>
                  {isEditing && editing ? (
                    <div style={{ marginTop: 6 }}>
                      <textarea
                        value={editing.text}
                        onChange={e => setEditing({ id: h.id, text: e.target.value })}
                        onKeyDown={e => {
                          if (e.key === 'Escape') setEditing(null);
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveNote();
                        }}
                        rows={3}
                        maxLength={PROCEDURE_NOTE_MAX}
                        autoFocus
                        disabled={saving}
                        aria-label={`Observações de ${h.name}`}
                        placeholder='Observações do ato'
                        className='cdc-field'
                        style={{
                          width: '100%',
                          boxSizing: 'border-box',
                          borderRadius: '8px',
                          border: '1.5px solid #B9C3E0',
                          padding: '8px 10px',
                          fontSize: '13px',
                          color: '#1B2A6B',
                          resize: 'vertical',
                          fontFamily: 'inherit',
                        }}
                      />
                      <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '11px', color: editCheck && 'error' in editCheck ? '#B3261E' : '#6A7186' }}>
                          {editCheck && 'error' in editCheck
                            ? editCheck.error
                            : 'O texto anterior fica guardado no registo.'}
                        </span>
                        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
                          <button type='button' onClick={() => setEditing(null)} disabled={saving} style={smallBtn(false, saving)}>
                            Cancelar
                          </button>
                          <button
                            type='button'
                            onClick={saveNote}
                            disabled={saving || !!(editCheck && 'error' in editCheck)}
                            style={smallBtn(true, saving || !!(editCheck && 'error' in editCheck))}
                          >
                            {saving ? 'A guardar…' : 'Guardar'}
                          </button>
                        </span>
                      </div>
                    </div>
                  ) : (
                    (note || h.canEditNote) && (
                      <div style={{ marginTop: 2, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        <div style={{ flex: 1, minWidth: 0, fontSize: '12.5px', color: '#3D4257', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {note}
                          {note && edited && h.kind === 'act' && (
                            <span title='As observações foram corrigidas depois de escritas' style={{ marginLeft: 6, fontSize: '11px', color: '#9AA1B4' }}>
                              (editada)
                            </span>
                          )}
                        </div>
                        {h.canEditNote && (
                          <button
                            type='button'
                            onClick={() => setEditing({ id: h.id, text: note ?? '' })}
                            disabled={saving}
                            title={note ? 'Corrigir as observações deste ato' : 'Escrever observações neste ato'}
                            style={{
                              all: 'unset',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              flexShrink: 0,
                              cursor: 'pointer',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              color: '#2743A6',
                            }}
                          >
                            <Pencil size={12} />
                            {note ? 'Editar' : 'Adicionar nota'}
                          </button>
                        )}
                      </div>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          {rows.length > limit && (
            <div style={{ paddingTop: 10, textAlign: 'center' }}>
              <button type='button' onClick={() => setLimit(l => l + PAGE)} style={chip(false)}>
                Mostrar mais ({rows.length - limit} por ver)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
