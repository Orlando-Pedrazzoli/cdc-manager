// 📄 src/lib/doctor-no-show.ts
// =============================================================================
// Quando é que o médico pode marcar falta (Victor, 02/12; pedidos de 04/12,
// ponto 18; resposta C6 de 07/12: "só no dia da consulta")
// Consulta dele, ainda por iniciar (pendente, confirmada ou "Chegou"), já
// depois da hora marcada (antes da hora o paciente ainda pode chegar) e no
// PRÓPRIO DIA (hora de Lisboa). A ação no servidor (markNoShowByDoctorAction)
// aplica a mesma regra.
// =============================================================================

export const DOCTOR_NO_SHOW_FROM = ['pending', 'confirmed', 'checked-in'] as const;

const lisbonDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Lisbon',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function sameLisbonDay(a: Date, b: Date): boolean {
  return lisbonDay.format(a) === lisbonDay.format(b);
}

/** Motivo para recusar, ou null se pode marcar */
export function doctorNoShowBlock(
  status: string,
  startAt: Date,
  now: Date = new Date(),
): string | null {
  if (!(DOCTOR_NO_SHOW_FROM as readonly string[]).includes(status)) {
    return 'Só se marca falta numa consulta que ainda não começou.';
  }
  if (startAt.getTime() > now.getTime()) {
    return 'Ainda não chegou a hora da consulta — a falta só se marca depois.';
  }
  if (!sameLisbonDay(startAt, now)) {
    return 'A falta só se marca no dia da consulta.';
  }
  return null;
}

export function canDoctorMarkNoShow(
  status: string,
  startAt: Date,
  now: Date = new Date(),
): boolean {
  return doctorNoShowBlock(status, startAt, now) === null;
}
