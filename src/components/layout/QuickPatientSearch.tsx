// 📄 src/components/layout/QuickPatientSearch.tsx
// =============================================================================
// CDC Clínicas — Pesquisa rápida de paciente (header admin/receção)
// -----------------------------------------------------------------------------
// O gesto nº 1 do balcão: "chegou o Sr. Silva" → ficha em 2 teclas. Disponível
// em QUALQUER página da área admin sem passar pela listagem.
//
// · Debounce 250ms, mínimo 2 caracteres; pesquisa via server action
//   (quickSearchPatientsAction — filtro único de lib/patient-search:
//   processo, telemóvel, NIF, nº de utente, data de nascimento, nome).
// · Cada resultado mostra foto, NIF, utente, telemóvel e nascimento
//   (PatientSearchResult) — apontamento 02 da 2.ª reunião: homónimos.
// · Teclado: Ctrl/Cmd+K foca de qualquer sítio · ↑/↓ navegam · Enter abre a
//   ficha · Esc fecha. Rato: clique no resultado abre; clique fora fecha.
// · Guarda de corridas: cada pedido leva um nº de sequência — respostas
//   fora de ordem (rede) são descartadas, nunca pisam resultados mais novos.
// · Rodapé "Ver todos" → /admin/pacientes?q= para além do top 8.
// · 7.ª ronda/B3 (Victor, 13/11/2026): atalho "ver próximas consultas do
//   paciente" — cada resultado tem o botão "Consultas", que abre a ficha
//   rápida (próximas marcações, faltas, valores por cobrar) sem sair da
//   página. Teclado: Shift+Enter no resultado destacado.
// =============================================================================

'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { CalendarClock, Search } from 'lucide-react';
import {
  quickSearchPatientsAction,
  type QuickSearchResult,
} from '@/actions/patients';
import { PatientSearchResult } from '@/components/pacientes/PatientSearchResult';
import { PatientQuickView } from '@/components/agenda/PatientQuickView';

export function QuickPatientSearch() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<QuickSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1); // índice destacado (teclado)
  const [loading, setLoading] = useState(false);
  // 7.ª ronda/B3: ficha rápida (próximas consultas) aberta a partir da pesquisa
  const [quick, setQuick] = useState<{ id: string; name: string } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0); // guarda de corridas

  // Ctrl/Cmd+K foca a pesquisa de qualquer sítio da área admin
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Clique fora fecha o dropdown
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setActive(-1);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Mudança do texto: os resets síncronos vivem AQUI (handler), não no
  // effect — o React Compiler rejeita setState síncrono dentro de useEffect.
  const onQueryChange = (value: string) => {
    setQ(value);
    if (value.trim().length < 2) {
      setResults([]);
      setOpen(false);
      setActive(-1);
      setLoading(false);
    } else {
      setLoading(true);
    }
  };

  // Pesquisa com debounce + descarte de respostas fora de ordem. O effect
  // só agenda o pedido; os setState correm no callback assíncrono.
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const timer = setTimeout(async () => {
      const seq = ++seqRef.current;
      try {
        const rows = await quickSearchPatientsAction(term);
        if (seq !== seqRef.current) return; // resposta obsoleta — descartar
        setResults(rows);
        setOpen(true);
        setActive(rows.length > 0 ? 0 : -1);
      } catch {
        if (seq === seqRef.current) {
          setResults([]);
          setOpen(true);
          setActive(-1);
        }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const goTo = (id: string) => {
    setOpen(false);
    setActive(-1);
    setQ('');
    setResults([]);
    router.push(`/admin/pacientes/${id}`);
  };

  const openQuick = (hit: QuickSearchResult) => {
    setOpen(false);
    setActive(-1);
    setQuick({ id: hit.id, name: hit.name });
  };

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(a => Math.min(a + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(a => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      if (active >= 0 && results[active]) {
        e.preventDefault();
        if (e.shiftKey) openQuick(results[active]);
        else goTo(results[active].id);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActive(-1);
      inputRef.current?.blur();
    }
  };

  return (
    <div
      ref={rootRef}
      style={{ position: 'relative', flex: 1, maxWidth: '480px' }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          border: '1px solid #D8DEEF',
          borderRadius: '10px',
          padding: '7px 12px',
          backgroundColor: '#F8FAFE',
        }}
      >
        <Search size={15} color='#6A7186' style={{ flexShrink: 0 }} />
        <input
          ref={inputRef}
          id='quick-patient-search'
          value={q}
          onChange={e => onQueryChange(e.target.value)}
          onKeyDown={onInputKey}
          onFocus={() => {
            if (results.length > 0) setOpen(true);
          }}
          placeholder='Paciente — nome, telemóvel, NIF, utente, nascimento ou n.º do paciente'
          title='Pesquise o paciente; em cada resultado, "Consultas" mostra as próximas marcações'
          style={{
            flex: 1,
            minWidth: 0,
            border: 'none',
            outline: 'none',
            backgroundColor: 'transparent',
            fontSize: '13px',
            color: '#1C2233',
          }}
        />
        <span
          style={{
            flexShrink: 0,
            fontSize: '11px',
            fontWeight: 600,
            color: '#9AA1B4',
            border: '1px solid #E4E8F2',
            borderRadius: '6px',
            padding: '1px 6px',
            backgroundColor: '#FFFFFF',
          }}
        >
          Ctrl K
        </span>
      </div>

      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            right: 0,
            backgroundColor: '#FFFFFF',
            border: '1px solid #E4E8F2',
            borderRadius: '12px',
            boxShadow: '0 12px 32px rgba(27, 42, 107, 0.12)',
            overflow: 'hidden',
            zIndex: 60,
          }}
        >
          {results.length === 0 ? (
            <p
              style={{
                margin: 0,
                padding: '14px 16px',
                fontSize: '13px',
                color: '#9AA1B4',
              }}
            >
              {loading ? 'A pesquisar…' : 'Nenhum paciente encontrado.'}
            </p>
          ) : (
            <>
              {results.map((r, i) => (
                <div
                  key={r.id}
                  style={{
                    display: 'flex',
                    alignItems: 'stretch',
                    backgroundColor: i === active ? '#F2F5FC' : '#FFFFFF',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <PatientSearchResult
                      hit={r}
                      active={i === active}
                      first={i === 0}
                      onSelect={() => goTo(r.id)}
                      onHover={() => setActive(i)}
                    />
                  </div>
                  <button
                    type='button'
                    onClick={() => openQuick(r)}
                    onMouseEnter={() => setActive(i)}
                    title='Ver as próximas consultas deste paciente (Shift+Enter)'
                    style={{
                      flexShrink: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      margin: '8px 10px 8px 0',
                      padding: '0 9px',
                      border: '1px solid #D8DEEF',
                      borderRadius: '8px',
                      backgroundColor: '#FFFFFF',
                      color: '#2743A6',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      alignSelf: 'center',
                      height: 30,
                    }}
                  >
                    <CalendarClock size={14} /> Consultas
                  </button>
                </div>
              ))}
              <Link
                href={`/admin/pacientes?q=${encodeURIComponent(q.trim())}`}
                onClick={() => {
                  setOpen(false);
                  setActive(-1);
                }}
                style={{
                  display: 'block',
                  padding: '10px 16px',
                  fontSize: '13px',
                  fontWeight: 600,
                  color: '#2743A6',
                  textDecoration: 'none',
                  borderTop: '1px solid #EEF1F8',
                  backgroundColor: '#FAFBFE',
                }}
              >
                Ver todos os resultados →
              </Link>
            </>
          )}
        </div>
      )}
      <PatientQuickView
        patientId={quick?.id ?? null}
        fallbackName={quick?.name}
        onClose={() => setQuick(null)}
      />
    </div>
  );
}
