// 📄 src/lib/doctor-alert-placement.ts
// =============================================================================
// Aviso "paciente chegou" do médico (pedidos de 04/12, 12): no computador vive
// na barra superior; no telemóvel (sem barra superior) numa faixa no topo do
// conteúdo. Nunca flutua por cima de botões.
// =============================================================================

export const DESKTOP_QUERY = '(min-width: 1024px)';

export type DoctorAlertPlacement = 'topbar' | 'content';

/** A instância desta posição é a que trabalha neste ecrã? */
export function placementActive(
  placement: DoctorAlertPlacement,
  isDesktop: boolean,
): boolean {
  return placement === 'topbar' ? isDesktop : !isDesktop;
}
