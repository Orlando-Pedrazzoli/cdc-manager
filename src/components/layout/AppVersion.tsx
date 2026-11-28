// 📄 src/components/layout/AppVersion.tsx
// =============================================================================
// CDC Clínicas — Rodapé das sidebars: nome do software, versão e autoria
// -----------------------------------------------------------------------------
// Componente puro (server e client). Lê tudo de src/lib/app-info.ts — a
// versão muda só lá (e no package.json).
// =============================================================================

import {
  APP_DEVELOPER,
  APP_DEVELOPER_URL,
  APP_NAME,
  APP_VERSION_LABEL,
} from '@/lib/app-info';

export function SidebarVersionFooter() {
  return (
    <div
      style={{
        padding: '12px 20px 16px',
        borderTop: '1px solid rgba(255,255,255,0.10)',
        fontSize: '11px',
        lineHeight: 1.5,
        color: 'rgba(255,255,255,0.55)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <span style={{ fontWeight: 600, color: 'rgba(255,255,255,0.75)' }}>
          {APP_NAME}
        </span>
        <span
          title={`Versão ${APP_VERSION_LABEL}`}
          style={{
            padding: '1px 7px',
            borderRadius: '999px',
            backgroundColor: 'rgba(255,255,255,0.10)',
            color: 'rgba(255,255,255,0.8)',
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {APP_VERSION_LABEL}
        </span>
      </div>
      <a
        href={APP_DEVELOPER_URL}
        target='_blank'
        rel='noopener noreferrer'
        style={{ color: 'inherit', textDecoration: 'none' }}
      >
        por {APP_DEVELOPER}
      </a>
    </div>
  );
}
