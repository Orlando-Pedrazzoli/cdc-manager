// 📄 src/components/orcamentos/PrintBudgetLink.tsx
// =============================================================================
// CDC Clínicas — "Ver" e "Imprimir" de um orçamento.
// -----------------------------------------------------------------------------
// 27/11/2026 (Victor): "Imprimir" abre o PDF A4 num separador novo.
// Primeiro dia (Victor, 02/12/2026, ponto 23): "para ver o orçamento é
// preciso imprimir". Passa a haver "Ver", que mostra o mesmo PDF numa janela
// por cima da ficha (sem sair dela nem abrir separadores), e "Imprimir" à
// parte. `area` decide a rota: gestão/receção (/admin) ou médico (/doutor).
// =============================================================================

'use client';

import { useState } from 'react';
import { Eye, Printer } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';

const btn: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  border: '1px solid #D8DEEF',
  borderRadius: 8,
  padding: '4px 10px',
  fontSize: '12.5px',
  fontWeight: 600,
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
  textDecoration: 'none',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
};

export function PrintBudgetLink({
  planId,
  area,
  label = 'Imprimir',
  showView = true,
}: {
  planId: string;
  area: 'admin' | 'doutor';
  label?: string;
  /** Mostra também o botão "Ver" (por omissão, sim) */
  showView?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const href = `/${area}/orcamentos/${planId}/pdf`;
  return (
    <span style={{ display: 'inline-flex', gap: 6 }}>
      {showView && (
        <button
          type='button'
          onClick={() => setOpen(true)}
          title='Ver o orçamento no ecrã'
          style={btn}
        >
          <Eye size={13} />
          Ver
        </button>
      )}
      <a
        href={href}
        target='_blank'
        rel='noopener noreferrer'
        title='Abrir o orçamento em PDF (A4) para imprimir'
        style={btn}
      >
        <Printer size={13} />
        {label}
      </a>
      {showView && (
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          title='Orçamento'
          maxWidth={980}
        >
          {open && (
            <iframe
              src={href}
              title='Orçamento em PDF'
              style={{
                width: '100%',
                height: '75vh',
                border: '1px solid #EEF1F8',
                borderRadius: 8,
              }}
            />
          )}
        </Modal>
      )}
    </span>
  );
}
