// 📄 scripts/migracao/lib/buraca.ts
// =============================================================================
// Migração da Buraca — regras puras (testadas em scripts/tests/migracao-buraca.test.ts)
//
// · Nomes: comparação sem acentos, maiúsculas, pontuação nem espaços a mais.
// · Junção de pacientes (decisão do Orlando, 30/11/2026 — "juntar só os
//   seguros"): o paciente da Buraca junta-se à ficha do Colombo SÓ quando
//     1. o NIF é válido e igual, e há UMA única ficha do Colombo com esse NIF;
//     2. e o nome bate (igual, ou primeiro + último nome iguais) OU a data de
//        nascimento é a mesma.
//   Todo o resto entra como ficha nova e, se parecer a mesma pessoa, vai para
//   a lista de revisão do Victor.
// =============================================================================

/** Nome normalizado: sem acentos, maiúsculas, só letras e espaços simples */
export function normName(name: unknown): string {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const TITLES = new Set(['DR', 'DRA', 'DRO', 'DOUTOR', 'DOUTORA', 'PROF', 'PROFA']);

/** Nome de profissional sem o título, no início ou no fim ("DRª JERUSA X" / "VANESSA Y DRª" / "Dra. Ana") */
export function personName(name: unknown): string {
  const parts = normName(name).split(' ').filter(Boolean);
  while (parts.length > 1 && TITLES.has(parts[0])) parts.shift();
  while (parts.length > 1 && TITLES.has(parts[parts.length - 1])) parts.pop();
  return parts.join(' ');
}

/** Tem título de médico (DR/DRA/DOUTOR…) no início ou no fim do nome */
export function hasDoctorTitle(name: unknown): boolean {
  const parts = normName(name).split(' ').filter(Boolean);
  return parts.length > 1 && (TITLES.has(parts[0]) || TITLES.has(parts[parts.length - 1]));
}

/** Primeiro + último nome (ex.: "MARIA DA SILVA SANTOS" → "MARIA SANTOS") */
export function firstLast(name: unknown): string {
  const parts = normName(name).split(' ').filter(Boolean);
  if (parts.length < 2) return parts.join(' ');
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

/** Mesmo nome: igual depois de normalizado, ou primeiro + último nome iguais */
export function namesMatch(a: unknown, b: unknown): boolean {
  const na = normName(a);
  const nb = normName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const fa = firstLast(na);
  return fa.includes(' ') && fa === firstLast(nb);
}

const lisbonDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Lisbon' });

/** Data (YYYY-MM-DD, hora de Lisboa) ou null */
export function dayKey(d: Date | null | undefined): string | null {
  return d instanceof Date && !Number.isNaN(d.getTime()) ? lisbonDay.format(d) : null;
}

/** Mesma data de nascimento (dia em Lisboa; aceita 00:00Z e 00:00 de Lisboa) */
export function sameDay(a: Date | null | undefined, b: Date | null | undefined): boolean {
  const ka = dayKey(a);
  return ka !== null && ka === dayKey(b);
}

export type MergeCandidate = {
  _id: unknown;
  name: string;
  birthDate: Date | null;
  processNumber: number | null;
  status: string;
};

export type MergeDecision =
  | { kind: 'merge'; target: MergeCandidate; by: 'nome' | 'nascimento' | 'nome+nascimento' }
  | { kind: 'new'; review: null }
  | { kind: 'new'; review: { reason: string; others: MergeCandidate[] } };

/**
 * Decide se um paciente da Buraca se junta a uma ficha existente do Colombo.
 * @param byNif   fichas do Colombo (não anonimizadas) com o MESMO NIF válido
 * @param byNameBirth fichas do Colombo com o mesmo nome normalizado e o mesmo
 *                dia de nascimento (só para a lista de revisão)
 */
export function decideMerge(
  buraca: { name: string; birthDate: Date | null; nif: string | null },
  byNif: MergeCandidate[],
  byNameBirth: MergeCandidate[],
): MergeDecision {
  const usable = byNif.filter(c => c.status !== 'anonymized');
  if (buraca.nif && usable.length === 1) {
    const t = usable[0];
    const n = namesMatch(buraca.name, t.name);
    const b = sameDay(buraca.birthDate, t.birthDate);
    if (n || b) return { kind: 'merge', target: t, by: n && b ? 'nome+nascimento' : n ? 'nome' : 'nascimento' };
    return { kind: 'new', review: { reason: 'NIF igual, mas nome e data de nascimento diferentes', others: usable } };
  }
  if (buraca.nif && usable.length > 1) {
    return { kind: 'new', review: { reason: `NIF igual em ${usable.length} fichas do Colombo`, others: usable } };
  }
  const similar = byNameBirth.filter(c => c.status !== 'anonymized');
  if (similar.length) {
    return { kind: 'new', review: { reason: 'Mesmo nome e data de nascimento, sem NIF que confirme', others: similar } };
  }
  return { kind: 'new', review: null };
}

/** Uma linha CSV (separador ;) com aspas onde é preciso */
export function csvLine(values: unknown[]): string {
  return values
    .map(v => {
      const s = v === null || v === undefined ? '' : v instanceof Date ? (dayKey(v) ?? '') : String(v);
      return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    })
    .join(';');
}
