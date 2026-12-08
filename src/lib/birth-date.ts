// 📄 src/lib/birth-date.ts
// =============================================================================
// Datas de nascimento (pedidos de 04/12, ponto 09 — Victor)
// -----------------------------------------------------------------------------
// A app grava o nascimento como 00:00Z do dia civil (validations/patient).
// A migração do Dentoral gravou a MEIA-NOITE DE LISBOA (lisbonDate): nos dias
// com hora de verão (e no inverno de 1992–1996, quando Portugal esteve em
// UTC+1) isso é 23:00Z ou 22:00Z do DIA ANTERIOR. Resultado: a ficha (que lia
// toISOString) mostrava um dia a menos e a pesquisa (intervalo em UTC) não a
// encontrava.
// Regra única: o dia de nascimento é o dia civil em Lisboa; a forma canónica
// é 00:00Z desse dia. Para quem já está em 00:00Z não muda nada (Lisboa está
// sempre em UTC+0 a UTC+2, por isso 00:00Z cai no mesmo dia civil).
// =============================================================================

const lisbonDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Lisbon',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 'AAAA-MM-DD' do dia de nascimento (para o campo de data e comparações) */
export function birthDateInput(d: Date | string | null | undefined): string {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return lisbonDay.format(date); // en-CA → AAAA-MM-DD
}

/** Forma canónica (00:00Z do dia civil em Lisboa) */
export function canonicalBirthDate(d: Date): Date {
  return new Date(`${birthDateInput(d)}T00:00:00.000Z`);
}

export function isCanonicalBirthDate(d: Date): boolean {
  return d.getTime() === canonicalBirthDate(d).getTime();
}

/**
 * Intervalo de pesquisa de um dia de nascimento que apanha as duas formas:
 * 00:00Z (canónica) e a meia-noite de Lisboa (22:00Z/23:00Z do dia anterior),
 * sem apanhar o dia seguinte. [D − 2 h, D + 22 h)
 */
export function birthDayRange(y: number, m: number, d: number): { $gte: Date; $lt: Date } {
  const start = Date.UTC(y, m - 1, d) - 2 * 3_600_000;
  return { $gte: new Date(start), $lt: new Date(start + 86_400_000) };
}
