// 📄 src/lib/confirmation-label.ts
// =============================================================================
// CDC Clínicas — Por onde foi confirmada a marcação (Eliza, 10/12/2026)
// -----------------------------------------------------------------------------
// "Nas confirmações feitas pelo próprio paciente (através do email), aparecer
// no sistema como 'Confirmada por email', ou algo que identifique que foi
// feito por outro meio que não a receção."
// O campo Appointment.confirmedVia já é gravado em cada confirmação:
//   email      — link "Confirmar presença" do email (actions/confirm.ts)
//   portal     — portal do paciente (actions/portal.ts)
//   front-desk — receção / gestão (actions/appointments.ts)
//   whatsapp / sms — previstos no modelo
// Marcações confirmadas antes de existir o campo (ou vindas do Dentoral) não
// têm origem: ficam só "Confirmada".
// =============================================================================

const SOURCE: Record<string, string> = {
  email: 'por email',
  portal: 'no portal',
  whatsapp: 'por WhatsApp',
  sms: 'por SMS',
  'front-desk': 'pela receção',
};

/** "por email" / "pela receção" … ou null quando não se sabe */
export function confirmationSource(via: string | null | undefined): string | null {
  return via ? (SOURCE[via] ?? null) : null;
}

/** Confirmada pelo próprio paciente (email, portal, WhatsApp, SMS)? */
export function confirmedByPatient(via: string | null | undefined): boolean {
  return !!via && via !== 'front-desk' && via in SOURCE;
}

/**
 * Rótulo do estado com a origem da confirmação: "Confirmada" →
 * "Confirmada por email". Os outros estados ficam como estão.
 */
export function statusWithConfirmation(
  label: string,
  status: string,
  via: string | null | undefined,
): string {
  if (status !== 'confirmed') return label;
  const src = confirmationSource(via);
  return src ? `${label} ${src}` : label;
}
