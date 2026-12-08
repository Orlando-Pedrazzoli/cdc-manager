// 📄 src/lib/acts-until-billing.ts
// =============================================================================
// Pedidos de 04/12 (ponto 11): o médico acrescenta e corrige atos depois de
// concluir a consulta — até à cobrança. Com a consulta em curso, como antes;
// concluída e ainda por cobrar (closedAt vazio: sem "Tudo OK" desde 08/12, a
// cobrança é que fecha o atendimento), também. Depois da cobrança, corrige-se
// pela fatura (nota de crédito) ou numa nova consulta.
// =============================================================================

export function actsEditable(appt: { status: string; closedAt?: Date | null }): boolean {
  if (appt.status === 'in-progress') return true;
  return appt.status === 'completed' && !appt.closedAt;
}

export const ACTS_LOCKED_MESSAGE =
  'A consulta já foi cobrada — os atos corrigem-se pela fatura (nota de crédito) ou numa nova consulta.';
