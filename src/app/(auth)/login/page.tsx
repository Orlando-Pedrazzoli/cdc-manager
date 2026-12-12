// 📄 src/app/(auth)/login/page.tsx
// =============================================================================
// CDC Clínicas — Página de login (único ponto de entrada dos 4 perfis;
// o redirect pós-login é decidido pelo role na action)
// =============================================================================

'use client';

import { Suspense, useActionState, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Eye, EyeOff, Loader2, Lock, Mail } from 'lucide-react';
import { loginAction, type AuthFormState } from '@/actions/auth';
import { APP_NAME } from '@/lib/app-info';
import { purgeAnamnesisDrafts } from '@/lib/anamnesis-draft';

/** useSearchParams exige Suspense — fica isolado neste componente */
function OutsideClinicNotice() {
  if (useSearchParams().get('error') !== 'OutsideClinic') return null;
  return (
    <div
      className='rounded-lg px-4 py-3 text-sm'
      style={{ backgroundColor: '#FFF7E6', color: '#7A4B00' }}
      role='alert'
    >
      O seu acesso só é permitido a partir da rede da clínica. A sessão foi
      interrompida porque está fora da clínica.
    </div>
  );
}

/**
 * Cabeçalho do formulário. Quem chega pelo botão "Área do Paciente" do site
 * público (centrodentariocolombo.com → /login?origem=paciente) vê um texto
 * pensado para o paciente (sem falar no software). É só texto:
 * o login, as permissões e o redirect por perfil não mudam.
 */
function LoginHeading({ patient }: { patient: boolean }) {
  return (
    <>
      <h2 className='text-2xl font-bold' style={{ color: '#1B2A6B' }}>
        {patient ? 'Área do Paciente' : 'Iniciar sessão'}
      </h2>
      <p className='mt-1 text-sm' style={{ color: '#6A7186' }}>
        {patient
          ? 'Entre com o email e a password que definiu ao ativar a sua conta.'
          : `Aceda à sua área no ${APP_NAME}.`}
      </p>
    </>
  );
}

/** useSearchParams exige Suspense — o fallback é o cabeçalho normal */
function LoginHeadingFromUrl() {
  return (
    <LoginHeading patient={useSearchParams().get('origem') === 'paciente'} />
  );
}

export default function LoginPage() {
  const [state, formAction, pending] = useActionState<AuthFormState, FormData>(
    loginAction,
    undefined,
  );
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  // Validação 12/12/2026 (privacidade): quem chega ao login já não tem
  // sessão ("Sair" ou sessão expirada) — os rascunhos de anamnese deste
  // separador (dados clínicos) não podem ficar para o utilizador seguinte
  useEffect(() => {
    try {
      purgeAnamnesisDrafts(window.sessionStorage);
    } catch {
      /* sessionStorage indisponível: nada a apagar */
    }
  }, []);

  return (
    <div>
      <Suspense fallback={<LoginHeading patient={false} />}>
        <LoginHeadingFromUrl />
      </Suspense>

      <form action={formAction} className='mt-8 space-y-5'>
        <div>
          <label
            htmlFor='email'
            className='mb-1.5 block text-sm font-medium'
            style={{ color: '#3A3F4A' }}
          >
            Email ou nome de utilizador
          </label>
          <div className='relative'>
            <Mail
              className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2'
              style={{ color: '#9AA1B4' }}
            />
            <input
              id='email'
              name='email'
              type='text'
              autoComplete='username'
              autoCapitalize='none'
              spellCheck={false}
              autoFocus
              required
              placeholder='email ou nome de utilizador'
              className='w-full rounded-lg border py-2.5 pl-10 pr-3 text-sm outline-none transition-shadow focus:ring-2'
              style={{
                borderColor: '#D8DEEF',
                color: '#1B2A6B',
              }}
            />
          </div>
        </div>

        <div>
          <div className='mb-1.5 flex items-center justify-between'>
            <label
              htmlFor='password'
              className='block text-sm font-medium'
              style={{ color: '#3A3F4A' }}
            >
              Password
            </label>
            <Link
              href='/recuperar-password'
              className='text-xs font-medium hover:underline'
              style={{ color: '#2743A6' }}
            >
              Esqueci a password
            </Link>
          </div>
          <div className='relative'>
            <Lock
              className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2'
              style={{ color: '#9AA1B4' }}
            />
            <input
              id='password'
              name='password'
              type={showPassword ? 'text' : 'password'}
              autoComplete='current-password'
              required
              placeholder='••••••••••'
              onKeyUp={e =>
                setCapsLockOn(e.getModifierState?.('CapsLock') ?? false)
              }
              onBlur={() => setCapsLockOn(false)}
              className='w-full rounded-lg border py-2.5 pl-10 pr-11 text-sm outline-none transition-shadow focus:ring-2'
              style={{
                borderColor: '#D8DEEF',
                color: '#1B2A6B',
              }}
            />
            <button
              type='button'
              onClick={() => setShowPassword(v => !v)}
              aria-label={
                showPassword ? 'Ocultar password' : 'Mostrar password'
              }
              tabIndex={-1}
              className='absolute right-3 top-1/2 -translate-y-1/2'
              style={{ color: '#9AA1B4', cursor: 'pointer' }}
            >
              {showPassword ? (
                <EyeOff className='h-4 w-4' />
              ) : (
                <Eye className='h-4 w-4' />
              )}
            </button>
          </div>
          {capsLockOn && (
            <p
              className='mt-1.5 text-xs font-medium'
              style={{ color: '#8A5A00' }}
              role='status'
            >
              ⚠ Caps Lock está ativo
            </p>
          )}
        </div>

        {/* 5.ª ronda/14: sessão interrompida por estar fora da rede */}
        {!state?.error && (
          <Suspense fallback={null}>
            <OutsideClinicNotice />
          </Suspense>
        )}

        {state?.error && (
          <div
            className='rounded-lg px-4 py-3 text-sm'
            style={{ backgroundColor: '#FDECEC', color: '#B3261E' }}
            role='alert'
          >
            {state.error}
          </div>
        )}

        <button
          type='submit'
          disabled={pending}
          className='flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-semibold transition-opacity disabled:opacity-60'
          style={{ backgroundColor: '#2743A6', color: '#FFFFFF' }}
        >
          {pending && <Loader2 className='h-4 w-4 animate-spin' />}
          {pending ? 'A entrar…' : 'Entrar'}
        </button>
      </form>

      <p
        className='mt-8 border-t pt-6 text-center text-sm'
        style={{ borderColor: '#EEF1F8', color: '#6A7186' }}
      >
        Primeiro acesso?{' '}
        <Link
          href='/ativar'
          className='font-medium hover:underline'
          style={{ color: '#2743A6' }}
        >
          Utilize o código enviado pela clínica
        </Link>
      </p>
    </div>
  );
}
