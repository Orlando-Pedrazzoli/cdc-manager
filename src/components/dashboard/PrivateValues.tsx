// 📄 src/components/dashboard/PrivateValues.tsx
// =============================================================================
// CDC Clínicas — Painel do médico: valores de faturação ocultos por omissão
// -----------------------------------------------------------------------------
// Pedido do Orlando/Victor (01/12/2026): "na dashboard dos doutores temos que
// deixar por padrão oculto os valores de faturação deles, e se eles clicarem
// em visualizar aparece — evita que o paciente olhe no computador e veja o
// valor na tela."
// · Abre sempre oculto (não se guarda a escolha: cada vez que a página é
//   aberta, os valores voltam a estar escondidos).
// · Depois de mostrados, voltam a esconder-se sozinhos ao fim de 2 minutos,
//   para o caso de o médico se esquecer com o paciente na cadeira.
// · Enquanto ocultos, os valores nem são desenhados no ecrã.
// =============================================================================

'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';

const AUTO_HIDE_MS = 2 * 60 * 1000;

const button: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  border: '1px solid #D8DEEF',
  borderRadius: 8,
  padding: '7px 12px',
  fontSize: 13,
  fontWeight: 600,
  color: '#1B2A6B',
  backgroundColor: '#FFFFFF',
  cursor: 'pointer',
};

export function PrivateValues({
  label,
  children,
}: {
  /** O que está escondido, ex.: "Os meus valores do mês" */
  label: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setShown(false), AUTO_HIDE_MS);
    return () => clearTimeout(t);
  }, [shown]);

  if (!shown) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: 12,
          padding: '12px 18px',
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 600, color: '#1B2A6B' }}>
          {label}
          <span style={{ marginLeft: 8, fontWeight: 400, color: '#6A7186' }}>
            · ocultos
          </span>
        </span>
        <button type='button' onClick={() => setShown(true)} style={button}>
          <Eye size={15} />
          Visualizar
        </button>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type='button' onClick={() => setShown(false)} style={button}>
          <EyeOff size={15} />
          Ocultar valores
        </button>
      </div>
      {children}
    </div>
  );
}
