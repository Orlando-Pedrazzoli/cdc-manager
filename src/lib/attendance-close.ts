// 📄 src/lib/attendance-close.ts
// =============================================================================
// Fim do atendimento sem "Tudo OK" (pedidos de 04/12, ponto 10; Victor C4 de
// 07/12: "pode retirar o botão Tudo OK, na prática não funcionou").
//   · Com cobrança → o atendimento fecha na hora da fatura (closedAt), para as
//     consultas dos atos cobrados.
//   · Sem cobrança nesse dia (paga depois, ato sem valor faturado) → a saída é
//     o fim da consulta registado pelo médico (completedAt).
// O fim clínico (completedAt) e o administrativo (closedAt) continuam
// separados.
// =============================================================================

/** Consultas a fechar pelos atos cobrados (sem repetidos) */
export function appointmentsToClose(
  procedures: { appointmentId?: unknown }[],
): string[] {
  return [
    ...new Set(
      procedures
        .map(p => (p.appointmentId ? String(p.appointmentId) : ''))
        .filter(id => /^[0-9a-f]{24}$/i.test(id)),
    ),
  ];
}

/** Hora de saída do atendimento: cobrança; sem ela, fim da consulta */
export function attendanceExit(appt: {
  closedAt?: Date | null;
  completedAt?: Date | null;
}): Date | null {
  return appt.closedAt ?? appt.completedAt ?? null;
}
