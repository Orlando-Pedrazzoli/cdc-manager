// 📄 src/lib/patient-links.ts
// =============================================================================
// Ligações para a ficha do paciente (área da gestão/receção).
// Pedidos de 04/12 (06): depois de criar a ficha abre-se a ficha nova; se o
// id não for válido (nunca devia acontecer) volta-se à lista, como antes.
// =============================================================================

const OBJECT_ID = /^[a-f0-9]{24}$/i;

export function newPatientPath(patientId: string | null | undefined): string {
  return patientId && OBJECT_ID.test(patientId)
    ? `/admin/pacientes/${patientId}`
    : '/admin/pacientes';
}
