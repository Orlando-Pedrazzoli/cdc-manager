// 📄 src/app/(auth)/layout.tsx
// =============================================================================
// CDC Clínicas — Layout da área de autenticação (login, ativar, recuperar)
// Split-screen: painel institucional azul à esquerda (produto, versão,
// clínicas, autoria), formulário à direita.
// No telemóvel: fundo azul + marca + formulário num cartão branco
// (.cdc-auth-* no globals.css).
// Nome, versão e autoria vêm de src/lib/app-info.ts.
// Logo servido com <img> nativo (sem otimizador) — máxima compatibilidade.
// =============================================================================

import type { ReactNode } from 'react';
import {
  CalendarDays,
  ClipboardList,
  Receipt,
  ScanLine,
  ShieldCheck,
} from 'lucide-react';
import {
  APP_DESCRIPTION,
  APP_DEVELOPER,
  APP_DEVELOPER_URL,
  APP_NAME,
  APP_VERSION_LABEL,
} from '@/lib/app-info';

const FEATURES = [
  { icon: CalendarDays, label: 'Agenda das duas clínicas' },
  { icon: ClipboardList, label: 'Fichas clínicas e odontograma' },
  { icon: ScanLine, label: 'Raio-X integrado nos gabinetes' },
  { icon: Receipt, label: 'Cobrança e faturação certificada' },
] as const;

function ClinicLogo() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src='/logo-cdc.png'
      alt='Centro Dentário Colombo'
      style={{
        height: '48px',
        width: '48px',
        objectFit: 'contain',
        display: 'block',
      }}
    />
  );
}

export default function AuthLayout({ children }: { children: ReactNode }) {
  const year = new Date().getFullYear();

  return (
    <div className='flex min-h-screen'>
      {/* Painel institucional (oculto em ecrãs < 1024px) */}
      <div
        className='relative hidden w-1/2 flex-col justify-between overflow-hidden p-12 lg:flex'
        style={{
          background:
            'linear-gradient(150deg, #1B2A6B 0%, #2743A6 55%, #4A66D0 100%)',
        }}
      >
        {/* Círculos decorativos */}
        <div
          className='pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full'
          style={{ backgroundColor: 'rgba(255,255,255,0.06)' }}
        />
        <div
          className='pointer-events-none absolute -bottom-32 -left-16 h-80 w-80 rounded-full'
          style={{ backgroundColor: 'rgba(255,255,255,0.05)' }}
        />

        {/* Logo da clínica em cartão branco */}
        <div className='relative z-10'>
          <div
            className='inline-flex items-center gap-3 rounded-xl px-4 py-3'
            style={{ backgroundColor: '#FFFFFF' }}
          >
            <ClinicLogo />
            <span
              className='text-sm font-bold leading-tight'
              style={{ color: '#1B2A6B' }}
            >
              CENTRO DENTÁRIO
              <br />
              COLOMBO
            </span>
          </div>
        </div>

        {/* Produto */}
        <div className='relative z-10 max-w-lg'>
          <p
            className='text-xs font-semibold uppercase'
            style={{ color: '#9FB0F0', letterSpacing: '0.14em' }}
          >
            Gestão clínica integrada
          </p>
          <div className='mt-3 flex items-center gap-3'>
            <h1
              className='text-5xl font-bold leading-none'
              style={{ color: '#FFFFFF', letterSpacing: '-0.02em' }}
            >
              {APP_NAME}
            </h1>
            <span
              className='rounded-full px-2.5 py-1 text-xs font-semibold'
              style={{
                backgroundColor: 'rgba(255,255,255,0.14)',
                color: '#FFFFFF',
                border: '1px solid rgba(255,255,255,0.22)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {APP_VERSION_LABEL}
            </span>
          </div>
          <p className='mt-4 text-lg leading-relaxed' style={{ color: '#C9D4FF' }}>
            {APP_DESCRIPTION} — pacientes, agendas, consultas e faturação num
            só lugar.
          </p>

          <ul className='mt-8 grid grid-cols-2 gap-3'>
            {FEATURES.map(({ icon: Icon, label }) => (
              <li
                key={label}
                className='flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm'
                style={{
                  backgroundColor: 'rgba(255,255,255,0.07)',
                  border: '1px solid rgba(255,255,255,0.10)',
                  color: '#E4EAFF',
                }}
              >
                <Icon className='h-4 w-4 shrink-0' style={{ color: '#9FB0F0' }} />
                {label}
              </li>
            ))}
          </ul>

          <ul
            className='mt-6 flex items-center gap-5 text-sm'
            style={{ color: '#C9D4FF' }}
          >
            {['Clínica Colombo', 'Clínica Buraca'].map(c => (
              <li key={c} className='flex items-center gap-2'>
                <span
                  className='inline-block h-2 w-2 rounded-full'
                  style={{ backgroundColor: '#6EE7A8' }}
                />
                {c}
              </li>
            ))}
          </ul>
        </div>

        {/* Rodapé: clínica + autoria */}
        <div
          className='relative z-10 flex items-end justify-between gap-6 border-t pt-5 text-sm'
          style={{ borderColor: 'rgba(255,255,255,0.14)', color: '#9FB0F0' }}
        >
          <p>© {year} Centro Dentário Colombo</p>
          <p className='text-right'>
            Desenvolvido por{' '}
            <a
              href={APP_DEVELOPER_URL}
              target='_blank'
              rel='noopener noreferrer'
              className='font-semibold hover:underline'
              style={{ color: '#FFFFFF' }}
            >
              {APP_DEVELOPER}
            </a>
          </p>
        </div>
      </div>

      {/* Formulário
          ≥ 1024px: metade direita branca, formulário centrado.
          <  1024px: fundo institucional azul, marca no topo e o formulário
          num cartão branco com borda e sombra (.cdc-auth-* no globals.css) —
          os pacientes entram sobretudo pelo telemóvel. */}
      <div className='cdc-auth-pane'>
        <div className='cdc-auth-brand'>
          <span className='cdc-auth-logo'>
            <ClinicLogo />
          </span>
          <span className='cdc-auth-brand-name'>
            {APP_NAME}
            <span className='cdc-auth-version'>{APP_VERSION_LABEL}</span>
          </span>
          <span className='cdc-auth-brand-sub'>Clínicas Colombo e Buraca</span>
        </div>
        <div className='cdc-auth-card'>{children}</div>
        <div className='cdc-auth-foot'>
          <ShieldCheck className='cdc-auth-foot-icon' aria-hidden='true' />
          <span>
            {APP_NAME} {APP_VERSION_LABEL} · Desenvolvido por{' '}
            <a href={APP_DEVELOPER_URL} target='_blank' rel='noopener noreferrer'>
              {APP_DEVELOPER}
            </a>
          </span>
        </div>
      </div>
    </div>
  );
}
