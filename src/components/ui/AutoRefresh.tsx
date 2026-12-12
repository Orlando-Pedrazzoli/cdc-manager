// 📄 src/components/ui/AutoRefresh.tsx
// =============================================================================
// CDC Clínicas — Auto-refresh de Server Components
// -----------------------------------------------------------------------------
// A receção deixa a dashboard aberta o dia inteiro; sem isto, o "Agora: X em
// curso" e o "A seguir hoje" ficam obsoletos em minutos. Este componente
// invisível chama router.refresh() periodicamente — re-renderiza o Server
// Component pai com dados frescos do MongoDB SEM recarregar a página nem
// perder scroll/estado (os formulários abertos mantêm o que foi escrito).
//
// Auditoria técnica 12/12/2026 (P1):
//   · só UM temporizador de cada vez, encadeado (setTimeout) — nunca dois
//     intervalos ativos, mesmo com re-renderizações ou StrictMode;
//   · nunca dois refreshes sobrepostos: enquanto o anterior não acabar
//     (servidor lento), o seguinte é adiado em vez de se acumular;
//   · pausa com o separador oculto (também se a página ABRIR já oculta) e
//     retoma ao voltar — com refresh imediato só se o último já for antigo
//     (alternar depressa entre separadores não dispara rajadas);
//   · sem rede (navigator.onLine = false) não tenta; volta quando a rede
//     voltar. Um refresh que falhe não pára o ciclo.
// =============================================================================

'use client';

import { useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';

export default function AutoRefresh({
  intervalMs = 90_000,
}: {
  /** Intervalo entre refreshes (default 90s — fresco sem martelar o Atlas) */
  intervalMs?: number;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refreshingRef = useRef(false);
  useEffect(() => {
    refreshingRef.current = refreshing;
  }, [refreshing]);

  useEffect(() => {
    const every = Math.max(5_000, intervalMs);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastRefreshAt = Date.now(); // a página acabou de ser renderizada
    let stopped = false;

    const visible = () => document.visibilityState === 'visible';
    const online = () =>
      typeof navigator === 'undefined' || navigator.onLine !== false;

    const refreshNow = () => {
      if (!visible() || !online()) return;
      // Ainda à espera do anterior: não empilhar outro pedido
      if (refreshingRef.current) return;
      lastRefreshAt = Date.now();
      try {
        startRefresh(() => {
          router.refresh();
        });
      } catch (err) {
        console.error('[AutoRefresh] refresh falhou', err);
      }
    };

    const clear = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      clear();
      if (stopped || !visible()) return;
      timer = setTimeout(() => {
        timer = null;
        refreshNow();
        schedule();
      }, every);
    };

    const onVisibility = () => {
      if (visible()) {
        // Ao voltar: dados frescos já, se o último refresh já não é recente
        if (Date.now() - lastRefreshAt >= Math.min(every, 15_000)) refreshNow();
        schedule();
      } else {
        clear(); // separador oculto → zero queries desperdiçadas
      }
    };
    const onOnline = () => {
      refreshNow();
      schedule();
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      stopped = true;
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [router, intervalMs]);

  return null;
}
