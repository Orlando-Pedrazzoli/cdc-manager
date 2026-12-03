// 📄 src/lib/kodak-buraca-match.ts
// =============================================================================
// CDC Clínicas — Raio-X Buraca: ligar os pacientes do arquivo Kodak atual às
// fichas do CDC (03/12/2026)
// -----------------------------------------------------------------------------
// No gabinete da Buraca o Kodak (Dental Imaging Software 6.14.7) tem um
// arquivo LOCAL com ~32 pacientes (PATIENTS.DBF). Os códigos da rx_kodak do
// Dentoral da Buraca NÃO correspondem a este arquivo (projeto:
// raio-x/lancador-buraca-2026-12-03.md), por isso o botão "Abrir no Kodak"
// dá uma pasta nova a cada paciente. Para os que já têm imagens neste
// arquivo, a pasta certa é gravada à mão (confirmada) em
// legacyData.buraca.kodakFolderAtual — scripts/kodak-buraca-ligar.ts.
//
// Aqui só a parte pura (testada em scripts/tests/kodak-buraca-match.test.ts):
//   · ler as linhas da lista do Kodak ("L0000005LUIS SILVA 19000101 L0000005")
//   · comparar nomes como o Dentoral da Buraca os enviava ao Kodak:
//     1.ª palavra (-N) e última (-F), sem acentos
// =============================================================================

import { normalizeKodakFolder } from '@/lib/rx-launch';

export interface KodakEntry {
  folder: string;
  name: string;
}

/** Linha da lista do PATIENTS.DBF (como o PowerShell a mostra) → entrada */
export function parseKodakLine(line: string): KodakEntry | null {
  const m = line
    .trim()
    .match(/^([\p{L}\d(]\d{7})(.+?)\s+\d{8}\s+([\p{L}\d(]\d{7})$/u);
  if (!m) return null;
  const folder = normalizeKodakFolder(m[1]);
  if (!folder || folder !== normalizeKodakFolder(m[3])) return null;
  const name = m[2].replace(/\s+/g, ' ').trim();
  return name ? { folder, name } : null;
}

/** Maiúsculas, sem acentos, só letras e espaços */
export function plainName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "1.ª palavra|última palavra" — chave de comparação (null sem nome) */
export function firstLastKey(name: string | null | undefined): string | null {
  const w = plainName(name).split(' ').filter(Boolean);
  if (!w.length) return null;
  return `${w[0]}|${w[w.length - 1]}`;
}

/** Fichas de teste do Kodak (não se ligam a ninguém) */
export function isTestEntry(e: KodakEntry): boolean {
  return /\bTESTE\b/.test(plainName(e.name));
}

export interface MatchCandidate {
  processNumber: number;
  name: string;
  /** Ficha com dados da Buraca (legacyData.buraca) */
  buraca: boolean;
}

/**
 * Proposta automática só quando é inequívoca: um único candidato com dados
 * da Buraca. Tudo o resto fica para rever (o Victor escolhe).
 */
export function proposeMatch(cands: MatchCandidate[]): {
  status: 'PROPOSTO' | 'REVER' | 'SEM FICHA';
  processNumber: number | null;
} {
  if (!cands.length) return { status: 'SEM FICHA', processNumber: null };
  const fromBuraca = cands.filter(c => c.buraca);
  if (fromBuraca.length === 1) {
    return { status: 'PROPOSTO', processNumber: fromBuraca[0].processNumber };
  }
  return { status: 'REVER', processNumber: null };
}
