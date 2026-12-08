// 📄 src/components/faturacao-medico/BillingClient.tsx
// =============================================================================
// Faturação do médico — partes de cliente:
//   · HiddenValues: no acesso do médico os valores abrem OCULTOS (regra de
//     01/12: o paciente pode estar a ver o ecrã). "Mostrar valores" revela-os
//     só nesta visita; nada é guardado.
//   · PrintButton: imprime ou guarda em PDF (diálogo do browser) só o
//     relatório — o menu e os filtros ficam de fora (@media print).
// =============================================================================

'use client';

import { useState, type ReactNode } from 'react';
import { Eye, EyeOff, Printer } from 'lucide-react';

const btn: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  border: '1px solid #D8DEEF',
  borderRadius: 10,
  padding: '7px 12px',
  fontSize: 12,
  fontWeight: 600,
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
  cursor: 'pointer',
};

export function HiddenValues({ startHidden, children }: { startHidden: boolean; children: ReactNode }) {
  const [hidden, setHidden] = useState(startHidden);
  return (
    <div className='cdc-billing' data-hidden={hidden ? 'true' : 'false'}>
      {startHidden && (
        <div className='cdc-no-print' style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
          <button type='button' style={btn} onClick={() => setHidden(h => !h)}>
            {hidden ? <Eye size={14} /> : <EyeOff size={14} />}
            {hidden ? 'Mostrar valores' : 'Ocultar valores'}
          </button>
        </div>
      )}
      {children}
    </div>
  );
}

export function PrintButton({ label = 'PDF / imprimir' }: { label?: string }) {
  return (
    <button type='button' style={btn} className='cdc-no-print' onClick={() => window.print()}>
      <Printer size={14} />
      {label}
    </button>
  );
}
