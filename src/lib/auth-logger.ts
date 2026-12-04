// 📄 src/lib/auth-logger.ts
// =============================================================================
// Auditoria 04/12/2026, passo 6: os logins recusados (senha errada, utilizador
// desconhecido, conta inativa/bloqueada) apareciam como ERRO nos logs da
// Vercel ("[auth][error] CredentialsSignin" + stack trace) — 46 em 7 dias,
// todos esperados — e escondiam os erros verdadeiros. O motivo de cada um já
// fica na auditoria (action 'login-failed', ver lib/auth.ts); aqui passam a
// uma linha de aviso. Qualquer outro erro de autenticação continua como erro.
// =============================================================================

export function isCredentialsSignin(error: unknown): boolean {
  const e = error as { type?: unknown; name?: unknown } | null;
  return !!e && (e.type === 'CredentialsSignin' || e.name === 'CredentialsSignin');
}

export function authLoggerError(error: Error): void {
  if (isCredentialsSignin(error)) {
    console.warn('[auth] login recusado (CredentialsSignin) — motivo na auditoria (login-failed)');
    return;
  }
  console.error(`[auth][error] ${error.name}: ${error.message}`, error);
}
