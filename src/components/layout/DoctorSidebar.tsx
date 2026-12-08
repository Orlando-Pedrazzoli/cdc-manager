// 📄 src/components/layout/DoctorSidebar.tsx
// =============================================================================
// CDC Clínicas — Layout: Sidebar da área do Médico
// -----------------------------------------------------------------------------
// Mesmo padrão visual da AdminSidebar (marca, estados ativos, badges "soon").
// Client Component apenas pelo usePathname; sem dados de sessão — esses
// vivem na Topbar do layout (server).
//
// Os itens marcados `soon` correspondem a páginas ainda vazias no repo:
// NUNCA linkar page.tsx vazia (rebenta em runtime). À medida que o Sprint 3
// avança, remove-se o `soon` do item entregue.
// =============================================================================

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BrandMark, type BrandMarkProps } from './BrandMark';
import {
  Smile,
  BookOpenText,
  GraduationCap,
  CalendarDays,
  LayoutDashboard,
  ScanSearch,
  Users,
  ClipboardList,
  Euro,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { SidebarVersionFooter } from './AppVersion';

type NavItem = {
  href: string;
  label: string;
  icon: ComponentType<{ size?: number | string; style?: React.CSSProperties }>;
  /** Item ainda por construir → desativado com hint do sprint */
  soon?: string;
};

const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'Consulta',
    items: [
      { href: '/doutor/dashboard', label: 'O meu dia', icon: LayoutDashboard },
      { href: '/doutor/agenda', label: 'Agenda', icon: CalendarDays },
      { href: '/doutor/pacientes', label: 'Pacientes', icon: Users },
      // 5.ª ronda/12: qualquer paciente da clínica (consulta) pelo odontograma
      { href: '/doutor/odontograma', label: 'Odontograma', icon: Smile },
      // Ferramenta de "cadeira": explicar causas + porquê do RX ao paciente
      { href: '/doutor/atlas', label: 'Atlas Dentário', icon: ScanSearch },
      // Leitura para os intervalos: publicações recentes (PubMed, sem chave)
      {
        href: '/doutor/novidades',
        label: 'Novidades científicas',
        icon: BookOpenText,
      },
      // 8.ª ronda/08: como usar o sistema (versão Médicos)
      { href: '/doutor/treinamento', label: 'Treinamento', icon: GraduationCap },
      // 9.ª ronda/06: protocolos da clínica e tabela de preços, só leitura
      { href: '/doutor/protocolos', label: 'Protocolos', icon: ClipboardList },
      { href: '/doutor/precos', label: 'Tabela de preços', icon: Euro },
      // Pedidos de 04/12 (01): os seus atos e documentos, valores ocultos
      { href: '/doutor/faturacao', label: 'A minha faturação', icon: Euro },
    ],
  },
];

export function DoctorSidebar({
  brand,
  onNavigate,
}: {
  brand: BrandMarkProps;
  onNavigate?: () => void;
}) {
  const pathname = usePathname() ?? '';

  return (
    <aside
      style={{
        width: 232,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: brand.primaryColor,
        height: '100%',
        overflowY: 'auto',
      }}
    >
      {/* Logo */}
      <div style={{ padding: '18px 20px' }}>
        <BrandMark
          brand={brand}
          href='/doutor/dashboard'
          subtitle='Área Clínica'
        />
      </div>

      {/* Navegação */}
      <nav
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '18px',
          padding: '8px 12px 24px',
          flex: 1,
        }}
      >
        {NAV.map(group => (
          <div key={group.section}>
            <p
              style={{
                margin: '0 0 6px',
                padding: '0 10px',
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.8px',
                color: '#8FA0DC',
              }}
            >
              {group.section}
            </p>
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}
            >
              {group.items.map(item => {
                const Icon = item.icon;
                const active =
                  pathname === item.href ||
                  pathname.startsWith(`${item.href}/`);

                if (item.soon) {
                  return (
                    <span
                      key={item.href}
                      title={`Disponível no ${item.soon}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        padding: '9px 10px',
                        borderRadius: '8px',
                        fontSize: '14px',
                        color: '#5D6DB0',
                        cursor: 'default',
                      }}
                    >
                      <Icon size={17} />
                      <span style={{ flex: 1 }}>{item.label}</span>
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          color: '#5D6DB0',
                          border: '1px solid #3A4C96',
                          borderRadius: '999px',
                          padding: '1px 7px',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.soon}
                      </span>
                    </span>
                  );
                }

                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      padding: '9px 10px',
                      borderRadius: '8px',
                      fontSize: '14px',
                      fontWeight: active ? 700 : 500,
                      textDecoration: 'none',
                      color: active ? '#FFFFFF' : '#C9D4FF',
                      backgroundColor: active ? '#2743A6' : 'transparent',
                    }}
                  >
                    <Icon size={17} />
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <SidebarVersionFooter />
    </aside>
  );
}
