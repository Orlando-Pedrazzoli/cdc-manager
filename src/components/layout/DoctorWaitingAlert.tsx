// 📄 src/components/layout/DoctorWaitingAlert.tsx
// =============================================================================
// CDC Clínicas — Médico: aviso luminoso de paciente lançado
// -----------------------------------------------------------------------------
// 9.ª ronda (ponto 10, Victor, 17 e 18/11). Vive no layout da área do médico,
// por isso aparece em QUALQUER página (agenda, consulta, odontograma…).
// Pergunta ao servidor de 20 em 20 segundos (pausa com o separador oculto)
// se a receção já lançou algum paciente ("Chegou"). Havendo, mostra um botão
// fixo a pulsar; um paciente → abre a consulta dele; vários → "O meu dia".
// Quando chega alguém novo, refresca também a página aberta, para a agenda
// do médico deixar de mostrar o estado antigo.
//
// Pedidos de 04/12 (12, Victor): o botão fixo no canto de baixo tapava botões
// (ex.: "Criar plano de tratamento" no orçamento). Passa a viver num sítio
// que nunca está por cima do conteúdo:
//   · computador (≥ 1024px) → dentro da barra superior (placement 'topbar');
//   · telemóvel → faixa no topo do conteúdo, que empurra a página para baixo
//     (placement 'content'; a barra superior do médico não existe no telemóvel).
// O layout monta as duas; só a que corresponde ao ecrã pergunta ao servidor.
// =============================================================================

'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { BellRing, X } from 'lucide-react';
import {
  doctorWaitingAction,
  type WaitingPatient,
} from '@/actions/doctor-waiting';
import {
  DESKTOP_QUERY,
  hasUndismissed,
  placementActive,
  type DoctorAlertPlacement,
} from '@/lib/doctor-alert-placement';

const POLL_MS = 20_000;

function subscribeDesktop(onChange: () => void): () => void {
  const mq = window.matchMedia(DESKTOP_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

export function DoctorWaitingAlert({
  placement,
}: {
  placement: DoctorAlertPlacement;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [waiting, setWaiting] = useState<WaitingPatient[]>([]);
  // C7 (Victor, 07/12): "X" para fechar — fica fechado até chegar outro
  // paciente (um que ainda não estava na lista quando se fechou)
  const [dismissed, setDismissed] = useState<string[]>([]);
  const known = useRef<Set<string> | null>(null);
  // Só a instância do tamanho de ecrã atual trabalha (sem pedidos a dobrar).
  // No servidor e na 1.ª pintura nenhuma está ativa.
  const isDesktop = useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => null,
  );
  const active = isDesktop !== null && placementActive(placement, isDesktop);

  useEffect(() => {
    if (!active) return;
    known.current = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let alive = true;

    const check = async () => {
      const res = await doctorWaitingAction();
      if (!alive) return;
      const ids = res.waiting.map(w => w.appointmentId);
      const before = known.current;
      known.current = new Set(ids);
      setWaiting(res.waiting);
      // Estado mudou desde a última volta (chegou alguém, ou foi chamado) →
      // refrescar a página aberta. A primeira volta só toma nota: a página
      // acabou de ser servida com dados frescos.
      if (
        before &&
        (ids.length !== before.size || ids.some(id => !before.has(id)))
      ) {
        router.refresh();
      }
    };
    const start = () => {
      if (timer === null) timer = setInterval(check, POLL_MS);
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void check();
        start();
      } else {
        stop();
      }
    };

    void check();
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [router, active]);

  if (!active || waiting.length === 0) return null;
  if (!hasUndismissed(waiting.map(w => w.appointmentId), dismissed)) return null;

  const one = waiting.length === 1 ? waiting[0] : null;
  const href = one ? `/doutor/consulta/${one.appointmentId}` : '/doutor/dashboard';
  // Já está na consulta do único paciente à espera: o aviso só atrapalhava
  if (one && pathname === href) return null;

  const label = one
    ? `${one.name} chegou — chamar`
    : `${waiting.length} pacientes à espera — ver`;

  return (
    <div
      className={`cdc-doctor-alert cdc-doctor-alert--${placement}`}
      role='status'
      aria-live='polite'
      title={waiting.map(w => w.name).join(', ')}
    >
      <Link href={href} className='cdc-doctor-alert__link'>
        <BellRing size={20} aria-hidden='true' />
        <span>{label}</span>
      </Link>
      <button
        type='button'
        className='cdc-doctor-alert__close'
        aria-label='Fechar o aviso'
        title='Fechar (volta a aparecer quando chegar outro paciente)'
        onClick={() => setDismissed(waiting.map(w => w.appointmentId))}
      >
        <X size={16} aria-hidden='true' />
      </button>
    </div>
  );
}
