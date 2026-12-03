// 📄 src/lib/rx-launch.ts
// =============================================================================
// CDC Clínicas — Raio-X: abrir o paciente no software de imagem do posto
// -----------------------------------------------------------------------------
// Paridade com o Dentoral: a ficha do paciente abre esse paciente no iRYS
// (MyRay) ou no Kodak / CS Imaging (Carestream: sensores dos gabinetes e
// panorâmica). As imagens ficam onde estão; nada é importado.
//
// O CDC Clínicas é web, por isso não lança programas: constrói um endereço
// `cdcrx://` que o LANÇADOR instalado no posto (public/rx-agent) recebe,
// valida e converte na mesma linha de comandos que o Dentoral usa.
//
// Formatos confirmados no posto GABINETE4 a 19/11/2026 (captura das chamadas
// do Dentoral — projeto: raio-x/captura-pontes-gabinete-2026-11-19.md):
//
//   iRYS   NNTBridge.exe /PATID P0069163 /NAME "APELIDO" /SURNAME "NOME"
//          · PATID = "P" + n.º de processo com 7 dígitos (o PRXLink do Dentoral)
//          · /NAME leva o apelido e /SURNAME o nome próprio
//   Kodak  TW.exe -P<raiz>\<inicial>.RVG\<código> -N<NOME COMPLETO>
//          · <código> = pasta do paciente (tabela rx_kodak do Dentoral,
//            migrada para Patient.kodakFolder)
//
// Regra do nome no iRYS (confirmada a 19/11/2026 com um paciente de quatro
// nomes): o Dentoral envia só a primeira palavra (nome próprio) e a última
// (apelido); os nomes do meio não vão.
//
// Módulo puro (sem imports do projeto) — testado em scripts/tests.
// =============================================================================

/** Caracteres aceites pelo lançador num nome (o resto é descartado) */
const NAME_DROP = /[^\p{L}\p{M} .'-]/gu;
const NAME_MAX = 60;

/** Nome limpo, em maiúsculas, como o Dentoral o envia às pontes */
export function rxCleanName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFC')
    .replace(NAME_DROP, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleUpperCase('pt-PT')
    .slice(0, NAME_MAX)
    .trim();
}

/** Nome próprio (1.ª palavra) e apelido (última) — regra do Dentoral */
export function rxSplitName(
  name: string | null | undefined,
): { first: string; last: string } | null {
  const words = rxCleanName(name).split(' ').filter(Boolean);
  if (words.length === 0) return null;
  return { first: words[0], last: words[words.length - 1] };
}

/** "P" + n.º de processo com 7 dígitos; null se não houver número válido */
export function irysPatId(processNumber: number | null | undefined): string | null {
  if (processNumber == null || !Number.isInteger(processNumber)) return null;
  if (processNumber < 1 || processNumber > 9_999_999) return null;
  return `P${String(processNumber).padStart(7, '0')}`;
}

/**
 * Endereço que abre o paciente no iRYS do posto. null quando a ficha não
 * tem n.º de processo (pré-marcação) ou nome utilizável — sem botão.
 */
export function irysLaunchUrl(patient: {
  processNumber: number | null | undefined;
  name: string | null | undefined;
  /** Códigos da Buraca (legacyData.buraca) — ver buracaIrysPatId */
  buraca?: RxBuracaIds | null;
}): string | null {
  const patid = irysPatId(patient.processNumber);
  const parts = rxSplitName(patient.name);
  if (!patid || !parts) return null;
  const bpatid = buracaIrysPatId(patient.processNumber, patient.buraca?.prxLink);
  return (
    `cdcrx://irys/?patid=${patid}` +
    `&name=${encodeURIComponent(parts.last)}` +
    `&surname=${encodeURIComponent(parts.first)}` +
    (bpatid ? `&bpatid=${bpatid}` : '')
  );
}

// -----------------------------------------------------------------------------
// Buraca (03/12/2026) — o lançador passa a saber a clínica do posto
// -----------------------------------------------------------------------------
// A Buraca tem um iRYS e um arquivo Kodak PRÓPRIOS (projeto:
// raio-x/levantamento-buraca-2026-11-30.md). Os códigos do Colombo (P +
// processo; Patient.kodakFolder) podem pertencer a OUTRA pessoa na Buraca.
// Por isso o endereço leva também os códigos da Buraca (bpatid / bdir) e o
// lançador de um posto da Buraca usa SÓ esses; o do Colombo ignora-os.
//
//   iRYS  bpatid = legacyData.buraca.prxLink (o código que o Dentoral da
//         Buraca deu ao paciente) ou, se não houver, P + (2 000 000 + n.º de
//         processo do CDC) — fora de tudo o que o Dentoral atribuiu (P + n.º
//         antigo da Buraca, sempre abaixo de 500 000), por isso nunca abre
//         outra pessoa; o iRYS cria o paciente na 1.ª vez.
//   Kodak bdir   = a pasta CONFIRMADA no arquivo atual da Buraca
//         (legacyData.buraca.kodakFolderAtual, gravada à mão por
//         scripts/kodak-buraca-ligar.ts depois de revista) ou, sem ela, a
//         pasta nova do CDC (kodakNewFolder: inicial + 5 000 000 + processo). Ensaio no gabinete a 03/12/2026: os códigos da
//         rx_kodak da Buraca (1 852, em legacyData.buraca.kodakFolder) NÃO
//         correspondem ao arquivo Kodak em uso (32 pacientes; ex.: Niza Seidi
//         é N0000001 no PATIENTS.DBF e não tinha esse código na ficha). A
//         Buraca teve três arquivos e a numeração recomeçou em cada um: um
//         código antigo pode ser OUTRA pessoa no arquivo atual. Até se ligarem
//         esses pacientes às pastas certas, o código antigo não se usa.

export interface RxBuracaIds {
  prxLink?: string | null;
  /** Código da rx_kodak do Dentoral da Buraca — NÃO se usa (ver acima) */
  kodakFolder?: string | null;
  /** Pasta confirmada no arquivo Kodak atual do gabinete da Buraca */
  kodakFolderAtual?: string | null;
}

export const BURACA_IRYS_NEW_OFFSET = 2_000_000;

/** Código do paciente no iRYS da Buraca (null sem n.º de processo válido) */
export function buracaIrysPatId(
  processNumber: number | null | undefined,
  prxLink: string | null | undefined,
): string | null {
  const legacy = (prxLink ?? '').trim().toUpperCase();
  if (/^P\d{7}$/.test(legacy)) return legacy;
  if (processNumber == null || !Number.isInteger(processNumber)) return null;
  if (processNumber < 1) return null;
  return irysPatId(BURACA_IRYS_NEW_OFFSET + processNumber);
}

/**
 * Pasta do paciente no arquivo Kodak da Buraca (código, sem caminho): a
 * pasta confirmada no arquivo atual ou, sem ela, a pasta nova. O código
 * antigo da rx_kodak da Buraca nunca entra aqui (ver o comentário acima).
 */
export function buracaKodakFolder(
  processNumber: number | null | undefined,
  name: string | null | undefined,
  confirmedFolder?: string | null,
): string | null {
  const raw = (confirmedFolder ?? '').trim();
  const confirmed = /[\\/]/.test(raw) ? null : normalizeKodakFolder(raw);
  return confirmed ?? kodakNewFolder(processNumber, name);
}

/** Código de pasta do CS Imaging: inicial (letra, dígito ou "(") + 7 dígitos */
const KODAK_FOLDER = /^[\p{L}\d(]\d{7}$/u;

/**
 * Código de pasta normalizado (maiúsculas, sem caminho) ou null se não tiver
 * o formato do arquivo Carestream. Aceita o código simples ("j0002369") ou um
 * caminho que termine nele ("Z:\J.RVG\J0002369") — é o que a migração da
 * rx_kodak usa para limpar os valores do Dentoral.
 */
export function normalizeKodakFolder(raw: string | null | undefined): string | null {
  const last = (raw ?? '').trim().split(/[\\/]/).filter(Boolean).pop() ?? '';
  const code = last.toLocaleUpperCase('pt-PT');
  return KODAK_FOLDER.test(code) ? code : null;
}

/**
 * Pasta Kodak de um paciente que ainda não tem nenhuma (02/12/2026).
 * Era o Dentoral que atribuía o código (inicial do nome + sequência) no
 * primeiro clique em "Kodak"; sem Dentoral, as fichas criadas no CDC Clínicas
 * ficavam sem pasta e sem botão (Victor, 02/12: "em fichas de primeira vez").
 * Regra: inicial do nome (como o Dentoral) + (5 000 000 + n.º de processo)
 *   ex.: YAROSLAV SHYYAN, processo 91480 → Y5091480 (Y.RVG\Y5091480)
 * · as sequências do Dentoral andam nos milhares — nunca chegam a 5 000 000,
 *   por isso não há colisão com as pastas migradas;
 * · é gravada na ficha na primeira vez (lib/rx-folder.ensureKodakFolder):
 *   corrigir o nome depois não muda a pasta.
 * null sem n.º de processo válido (pré-marcação) ou sem nome.
 */
export const KODAK_NEW_OFFSET = 5_000_000;
export function kodakNewFolder(
  processNumber: number | null | undefined,
  name: string | null | undefined,
): string | null {
  if (processNumber == null || !Number.isInteger(processNumber)) return null;
  if (processNumber < 1 || processNumber >= KODAK_NEW_OFFSET) return null;
  const initial = rxCleanName(name).match(/\p{L}/u)?.[0];
  if (!initial) return null;
  return normalizeKodakFolder(`${initial}${KODAK_NEW_OFFSET + processNumber}`);
}

/**
 * Endereço que abre o paciente no CS Imaging do posto, a partir do código
 * da pasta (ex.: "J0002369" → J.RVG\J0002369). null se o código for inválido.
 * A raiz (Z:\ nos gabinetes) é configuração do posto, não vai no endereço.
 */
export function kodakLaunchUrl(patient: {
  folder: string | null | undefined;
  name: string | null | undefined;
  /** Para a pasta da Buraca (bdir) — ver buracaKodakFolder */
  processNumber?: number | null;
  buraca?: RxBuracaIds | null;
}): string | null {
  const raw = (patient.folder ?? '').trim();
  // Só o código simples: um caminho aqui seria um erro de quem chama
  const folder = /[\\/]/.test(raw) ? null : normalizeKodakFolder(raw);
  const name = rxCleanName(patient.name);
  if (!folder || !name) return null;
  const dir = `${folder[0]}.RVG\\${folder}`;
  const bfolder = buracaKodakFolder(
    patient.processNumber,
    patient.name,
    patient.buraca?.kodakFolderAtual,
  );
  return (
    `cdcrx://kodak/?dir=${encodeURIComponent(dir)}` +
    `&name=${encodeURIComponent(name)}` +
    // novo=1: se a pasta ainda não existir no arquivo (1.ª radiografia), o
    // lançador deixa o Kodak criá-la (postos com "kodakCriar", por omissão)
    `&novo=1` +
    (bfolder
      ? `&bdir=${encodeURIComponent(`${bfolder[0]}.RVG\\${bfolder}`)}`
      : '')
  );
}
