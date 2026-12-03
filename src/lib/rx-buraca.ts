// 📄 src/lib/rx-buraca.ts
// =============================================================================
// CDC Clínicas — Raio-X: códigos da Buraca guardados na ficha (03/12/2026)
// -----------------------------------------------------------------------------
// A migração da Buraca (scripts/migracao/16-rx-kodak.ts --origem buraca)
// gravou o PRXLink (iRYS) e a pasta Kodak do Dentoral da Buraca em
// legacyData.buraca.prxLink / legacyData.buraca.kodakFolder — nunca em
// Patient.kodakFolder, que é do arquivo do Colombo. Os botões de Raio-X
// (components/rx/RxLaunchButton) levam estes códigos no endereço e só o
// lançador de um posto da Buraca os usa (lib/rx-launch, bpatid / bdir).
// =============================================================================

import type { RxBuracaIds } from '@/lib/rx-launch';

/** Projeção para o .select() do Mongoose */
export const RX_BURACA_SELECT =
  'legacyData.buraca.prxLink legacyData.buraca.kodakFolder legacyData.buraca.kodakFolderAtual';

/** Lê os códigos da Buraca de uma ficha (lean); null se não tiver nenhum */
export function rxBuracaIds(patient: unknown): RxBuracaIds | null {
  const b = (patient as { legacyData?: { buraca?: unknown } } | null)
    ?.legacyData?.buraca as
    | { prxLink?: unknown; kodakFolder?: unknown; kodakFolderAtual?: unknown }
    | null
    | undefined;
  if (!b || typeof b !== 'object') return null;
  const prxLink = typeof b.prxLink === 'string' ? b.prxLink : null;
  const kodakFolder = typeof b.kodakFolder === 'string' ? b.kodakFolder : null;
  // Pasta confirmada no arquivo atual (scripts/kodak-buraca-ligar.ts)
  const kodakFolderAtual =
    typeof b.kodakFolderAtual === 'string' ? b.kodakFolderAtual : null;
  if (!prxLink && !kodakFolder && !kodakFolderAtual) return null;
  return { prxLink, kodakFolder, kodakFolderAtual };
}
