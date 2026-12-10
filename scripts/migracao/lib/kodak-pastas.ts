// 📄 scripts/migracao/lib/kodak-pastas.ts
// Regra do passo 22 (pastas Kodak calculadas em fichas do Dentoral) — sem
// base de dados, para poder ser testada.
import { normalizeKodakFolder } from '../../../src/lib/rx-launch';

export type KodakFolderCase = {
  motivo: 'repor' | 'partilhada' | 'formato inválido' | 'sem pasta no Dentoral' | 'ok';
  dentoralFolder: string | null;
  sharedWith: number;
};

/**
 * · ok          → a ficha tem uma pasta que não é a calculada (do Dentoral ou
 *                 escolhida à mão), ou não tem pasta nem nada a repor
 * · repor       → tem a pasta calculada (ou nenhuma) e o Dentoral tinha uma
 *                 pasta só deste paciente
 * · partilhada  → o Dentoral tinha uma pasta usada por mais de um paciente
 * · formato inválido → a rx_kodak tem algo que não é um código Kodak
 * · sem pasta no Dentoral → pasta calculada, e o Dentoral não tinha nenhuma
 *                 (correto: o paciente nunca fez radiografias no Kodak)
 */
export function classifyKodakFolder(input: {
  current: string | null;
  calculated: string | null;
  dentoralRaw: string | null;
  patientsPerFolder: Map<string, number>;
}): KodakFolderCase {
  const { current, calculated, dentoralRaw, patientsPerFolder } = input;
  const usesCalculated = current === null || (calculated !== null && current === calculated);
  if (!usesCalculated) return { motivo: 'ok', dentoralFolder: null, sharedWith: 0 };
  if (dentoralRaw === null || dentoralRaw.trim() === '') {
    return current === null
      ? { motivo: 'ok', dentoralFolder: null, sharedWith: 0 }
      : { motivo: 'sem pasta no Dentoral', dentoralFolder: null, sharedWith: 0 };
  }
  const code = normalizeKodakFolder(dentoralRaw);
  if (!code) return { motivo: 'formato inválido', dentoralFolder: null, sharedWith: 0 };
  const n = patientsPerFolder.get(code) ?? 1;
  if (n > 1) return { motivo: 'partilhada', dentoralFolder: code, sharedWith: n };
  return { motivo: 'repor', dentoralFolder: code, sharedWith: 1 };
}

/**
 * Auditoria de 10/12/2026 (P1): o que o --apply pode fazer a uma ficha.
 * Nome + data de nascimento NÃO identificam uma pessoa (há homónimos com a
 * mesma data) — uma pasta partilhada nunca se repõe sozinha, mesmo que as
 * fichas tenham o mesmo nome e data. Só ficha a ficha, com --processo,
 * --incluir-partilhadas e quem aprovou (--aprovado-por).
 * · apply  → pasta exclusiva do paciente ("repor"), ou partilhada aprovada
 * · review → partilhada sem aprovação: vai para o relatório
 * · skip   → nada a fazer
 */
export function kodakApplyDecision(input: {
  motivo: KodakFolderCase['motivo'];
  includeShared: boolean;
  onlyProcess: number | null;
  approvedBy: string | null;
}): 'apply' | 'review' | 'skip' {
  if (input.motivo === 'repor') return 'apply';
  if (input.motivo !== 'partilhada') return 'skip';
  return input.includeShared && input.onlyProcess && input.approvedBy ? 'apply' : 'review';
}
