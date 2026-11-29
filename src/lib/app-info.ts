// 📄 src/lib/app-info.ts
// =============================================================================
// CDC Clínicas — Identidade do produto (nome, versão, autoria)
// -----------------------------------------------------------------------------
// Fonte única para o nome do software, a versão apresentada aos utilizadores
// (login, menus, rodapés) e a autoria. Sem acesso a base de dados — serve em
// server e client components.
//
// Versão (SemVer MAJOR.MINOR.PATCH):
//   · PATCH — correções sem mudança visível de funcionalidades (1.0.1)
//   · MINOR — funcionalidades novas compatíveis (1.1.0)
//   · MAJOR — mudanças grandes de funcionamento (2.0.0)
// Ao lançar uma versão, atualizar APP_VERSION + APP_RELEASE_DATE e o campo
// "version" do package.json (o teste scripts/tests/app-info.test.ts falha se
// os dois divergirem).
//
// Identificadores técnicos que ficam com o nome antigo, de propósito:
// base MongoDB "cdc-manager", prefixo dos ficheiros no armazenamento
// ("cdc-manager/…"), host da Vercel e repositório GitHub — mudar qualquer um
// deles parte ligações e ficheiros já gravados.
// =============================================================================

export const APP_NAME = 'CDC Clínicas';
export const APP_VERSION = '1.0.0';
/** Data de lançamento desta versão (AAAA-MM-DD) */
export const APP_RELEASE_DATE = '2026-12-03';
export const APP_DESCRIPTION =
  'Software de gestão das clínicas Colombo e Buraca';

/** Clínicas geridas pelo software (apresentação no login e rodapés) */
export const APP_CLINICS = [
  { name: 'Centro Dentário Colombo', place: 'Lisboa' },
  { name: 'Clínica Dentária da Buraca', place: 'Amadora' },
] as const;
export const APP_DEVELOPER = 'Pedrazzoli Digital';
export const APP_DEVELOPER_URL = 'https://pedrazzolidigital.com';
/** Identificador técnico (User-Agent, ferramenta NCBI…) */
export const APP_SLUG = 'cdc-clinicas';

/** "v1.0.0" */
export const APP_VERSION_LABEL = `v${APP_VERSION}`;

/**
 * Nome com que a app se apresentava antes (gravado na Organização em
 * produção). Lido da base é trocado pelo nome atual em toBrand().
 */
export const LEGACY_APP_NAMES = ['CDC Manager'];

export function normalizeAppName(name: string | null | undefined): string {
  const n = (name ?? '').trim();
  if (!n || LEGACY_APP_NAMES.some(l => l.toLowerCase() === n.toLowerCase())) {
    return APP_NAME;
  }
  return n;
}
