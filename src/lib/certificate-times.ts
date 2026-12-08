// 📄 src/lib/certificate-times.ts
// =============================================================================
// CDC Clínicas — Horas dos comprovativos de presença: regra pura
// -----------------------------------------------------------------------------
// Victor, 25/11/2026 (respostas A4 e A5 aos "Ajustes de 17 e 18/11"):
//   A4 — "entrada = hora em que a receção marca 'Chegou'; saída = hora em que
//        a faturação é fechada com 'Tudo OK'. Assim fica registado o tempo
//        real que o paciente esteve na clínica."
//   A5 — "se não houver entrada e saída registadas, o sistema não deixa
//        emitir. Nesses casos fazemos manualmente."
// Pedidos de 04/12 (10) + Victor C4 de 07/12: o "Tudo OK" deixou de existir.
// A saída passa a ser a hora da cobrança (closedAt, preenchido sozinho na
// fatura) ou, sem cobrança, o fim da consulta registado pelo médico
// (completedAt) — lib/attendance-close.
// Sem BD nem React, para ser testada (scripts/tests/ronda-9b.test.ts).
// =============================================================================

import { attendanceExit } from '@/lib/attendance-close';

export interface CertificateAppointment {
  startAt?: Date | null;
  endAt?: Date | null;
  /** Receção marcou "Chegou" */
  checkedInAt?: Date | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
  /** Atendimento fechado na cobrança (antes: "Tudo OK") */
  closedAt?: Date | null;
}

export interface CertificateTimes {
  /** Hora de entrada a imprimir (null = sem consulta) */
  entry: Date | null;
  /** Hora de saída a imprimir (null = sem consulta) */
  exit: Date | null;
  /** true = as duas horas vêm do registo ("Chegou" e cobrança/fim) */
  recorded: boolean;
  /** Porque não pode ser emitido um comprovativo (null = pode) */
  blockReason: string | null;
}

export const CERTIFICATE_MANUAL_HINT =
  'Nestes casos o comprovativo faz-se à mão.';

/**
 * Horas de um comprovativo de presença. `entry`/`exit` têm sempre um valor
 * quando há consulta (os modelos que não são comprovativos continuam a poder
 * usar {{consulta.inicio}} e {{consulta.fim}}); `recorded` e `blockReason`
 * dizem se um COMPROVATIVO pode sair.
 */
export function certificateTimes(
  appt: CertificateAppointment | null | undefined,
): CertificateTimes {
  if (!appt) {
    return {
      entry: null,
      exit: null,
      recorded: false,
      blockReason: 'Escolha a consulta a que o comprovativo se refere.',
    };
  }
  const entry = appt.checkedInAt ?? appt.startedAt ?? appt.startAt ?? null;
  const recordedExit = attendanceExit(appt);
  const exit = recordedExit ?? appt.endAt ?? null;

  let blockReason: string | null = null;
  if (!appt.checkedInAt && !recordedExit) {
    blockReason = `Esta consulta não tem a entrada ("Chegou") nem a saída (cobrança ou fim da consulta) registadas no sistema. ${CERTIFICATE_MANUAL_HINT}`;
  } else if (!appt.checkedInAt) {
    blockReason = `Esta consulta não tem a entrada registada: a receção não marcou "Chegou". ${CERTIFICATE_MANUAL_HINT}`;
  } else if (!recordedExit) {
    blockReason =
      'Esta consulta ainda não terminou: o comprovativo só pode ser emitido depois de o médico concluir a consulta (ou de a receção cobrar).';
  } else if (recordedExit.getTime() <= appt.checkedInAt.getTime()) {
    blockReason = `As horas registadas nesta consulta não são coerentes (saída antes da entrada). ${CERTIFICATE_MANUAL_HINT}`;
  }
  return { entry, exit, recorded: blockReason === null, blockReason };
}
