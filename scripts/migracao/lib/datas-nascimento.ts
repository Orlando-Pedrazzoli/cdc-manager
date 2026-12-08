// 📄 scripts/migracao/lib/datas-nascimento.ts
// Comparação do dia de nascimento do CDC com o do Dentoral (passo 23).

/** 'igual' · 'menos-um-dia' (o sinal do erro de 04/12) · 'diferente' */
export function compareWithDentoral(cdcDay: string, dentoralDay: string): 'igual' | 'menos-um-dia' | 'diferente' {
  if (cdcDay === dentoralDay) return 'igual';
  const prev = new Date(`${dentoralDay}T00:00:00.000Z`);
  // O Dentoral aceita dias impossíveis (ex.: 1990-02-30, 1985-00-12)
  if (Number.isNaN(prev.getTime()) || prev.toISOString().slice(0, 10) !== dentoralDay) return 'diferente';
  prev.setUTCDate(prev.getUTCDate() - 1);
  return prev.toISOString().slice(0, 10) === cdcDay ? 'menos-um-dia' : 'diferente';
}
