// 📄 src/lib/doctor-no-show.ts
// =============================================================================
// Quando é que o médico pode marcar falta (Victor, 02/12 e pedidos de 04/12, 18)
// Consulta dele, ainda por iniciar (pendente, confirmada ou "Chegou") e já
// depois da hora marcada — antes da hora o paciente ainda pode chegar.
// A ação no servidor (markNoShowByDoctorAction) aplica a mesma regra.
// =============================================================================

export const DOCTOR_NO_SHOW_FROM = [
  'pending',
  'confirmed',
  'checked-in',
] as const;

export function canDoctorMarkNoShow(
  status: string,
  startAt: Date,
  now: Date = new Date(),
): boolean {
  return (
    (DOCTOR_NO_SHOW_FROM as readonly string[]).includes(status) &&
    startAt.getTime() <= now.getTime()
  );
}
