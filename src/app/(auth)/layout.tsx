// 📄 src/app/(auth)/layout.tsx
// =============================================================================
// CDC Clínicas — Layout da área de autenticação (login, ativar, recuperar)
// -----------------------------------------------------------------------------
// Porta de entrada ÚNICA para pacientes, médicos e equipa das clínicas.
// A marca no topo é a do SOFTWARE: logótipo CDC + "CDC Clínicas". As duas
// clínicas que ele gere — Centro Dentário Colombo e Clínica Dentária da
// Buraca — aparecem à parte, como clínicas servidas, para não parecer que
// o software se chama "Centro Dentário Colombo".
//
// ≥ 1024px: painel institucional azul à esquerda + formulário à direita.
// <  1024px: fundo azul, marca no topo e formulário num cartão branco
//            (.cdc-auth-* no globals.css) — os pacientes entram sobretudo
//            pelo telemóvel.
// Nome, versão, clínicas e autoria vêm de src/lib/app-info.ts.
// =============================================================================

import type { ReactNode } from 'react';
import {
  MapPin,
  ShieldCheck,
  Stethoscope,
  UserRound,
  Users,
} from 'lucide-react';
import {
  APP_CLINICS,
  APP_DEVELOPER,
  APP_DEVELOPER_URL,
  APP_NAME,
  APP_VERSION_LABEL,
} from '@/lib/app-info';

// Quem entra por esta página — cada um é levado para a sua área
const AUDIENCES = [
  {
    icon: UserRound,
    title: 'Pacientes',
    text: 'Marcações, documentos e orçamentos',
  },
  {
    icon: Stethoscope,
    title: 'Médicos',
    text: 'Agenda, fichas clínicas e odontograma',
  },
  {
    icon: Users,
    title: 'Equipa das clínicas',
    text: 'Receção, cobranças e gestão',
  },
] as const;

function CdcLogo({ size }: { size: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src='/logo-cdc.png'
      alt='CDC Clínicas'
      style={{
        height: `${size}px`,
        width: `${size}px`,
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

        {/* Marca do software */}
        <div className='relative z-10 flex items-center gap-3'>
          <span
            className='flex shrink-0 items-center justify-center rounded-xl'
            style={{ backgroundColor: '#FFFFFF', padding: '8px' }}
          >
            <CdcLogo size={40} />
          </span>
          <div className='leading-tight'>
            <div className='flex items-center gap-2'>
              <span className='text-xl font-bold' style={{ color: '#FFFFFF' }}>
                {APP_NAME}
              </span>
              <span
                className='rounded-full px-2 py-0.5 text-[11px] font-semibold'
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
            <span className='text-sm' style={{ color: '#9FB0F0' }}>
              Gestão clínica integrada
            </span>
          </div>
        </div>

        {/* Mensagem + públicos */}
        <div className='relative z-10 max-w-lg'>
          <h1
            className='text-4xl font-bold leading-tight'
            style={{ color: '#FFFFFF', letterSpacing: '-0.02em' }}
          >
            Uma só entrada para pacientes, médicos e equipa.
          </h1>
          <p
            className='mt-4 text-lg leading-relaxed'
            style={{ color: '#C9D4FF' }}
          >
            Inicie sessão e é levado diretamente para a sua área.
          </p>

          <ul className='mt-8 space-y-3'>
            {AUDIENCES.map(({ icon: Icon, title, text }) => (
              <li
                key={title}
                className='flex items-center gap-4 rounded-xl px-4 py-3'
                style={{
                  backgroundColor: 'rgba(255,255,255,0.07)',
                  border: '1px solid rgba(255,255,255,0.10)',
                }}
              >
                <span
                  className='flex h-10 w-10 shrink-0 items-center justify-center rounded-lg'
                  style={{ backgroundColor: 'rgba(255,255,255,0.12)' }}
                >
                  <Icon className='h-5 w-5' style={{ color: '#FFFFFF' }} />
                </span>
                <span>
                  <span
                    className='block text-sm font-semibold'
                    style={{ color: '#FFFFFF' }}
                  >
                    {title}
                  </span>
                  <span className='block text-sm' style={{ color: '#C9D4FF' }}>
                    {text}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        {/* Clínicas servidas + autoria */}
        <div className='relative z-10'>
          <p
            className='text-xs font-semibold uppercase'
            style={{ color: '#9FB0F0', letterSpacing: '0.14em' }}
          >
            Ao serviço de
          </p>
          <ul className='mt-3 grid grid-cols-2 gap-3'>
            {APP_CLINICS.map(c => (
              <li
                key={c.name}
                className='rounded-xl px-4 py-3'
                style={{ backgroundColor: 'rgba(255,255,255,0.95)' }}
              >
                <span
                  className='block text-sm font-bold leading-snug'
                  style={{ color: '#1B2A6B' }}
                >
                  {c.name}
                </span>
                <span
                  className='mt-0.5 flex items-center gap-1 text-xs'
                  style={{ color: '#5B6584' }}
                >
                  <MapPin className='h-3.5 w-3.5' />
                  {c.place}
                </span>
              </li>
            ))}
          </ul>

          <div
            className='mt-6 flex items-end justify-between gap-6 border-t pt-5 text-sm'
            style={{ borderColor: 'rgba(255,255,255,0.14)', color: '#9FB0F0' }}
          >
            <p>
              © {year} {APP_NAME}
            </p>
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
      </div>

      {/* Formulário */}
      <div className='cdc-auth-pane'>
        <div className='cdc-auth-brand'>
          <span className='cdc-auth-logo'>
            <CdcLogo size={48} />
          </span>
          <span className='cdc-auth-brand-name'>
            {APP_NAME}
            <span className='cdc-auth-version'>{APP_VERSION_LABEL}</span>
          </span>
          <span className='cdc-auth-brand-sub'>
            {APP_CLINICS.map(c => c.name).join(' · ')}
          </span>
        </div>
        <div className='cdc-auth-card'>{children}</div>
        <div className='cdc-auth-foot'>
          <ShieldCheck className='cdc-auth-foot-icon' aria-hidden='true' />
          <span>
            {APP_NAME} {APP_VERSION_LABEL} · Desenvolvido por{' '}
            <a
              href={APP_DEVELOPER_URL}
              target='_blank'
              rel='noopener noreferrer'
            >
              {APP_DEVELOPER}
            </a>
          </span>
        </div>
      </div>
    </div>
  );
}
