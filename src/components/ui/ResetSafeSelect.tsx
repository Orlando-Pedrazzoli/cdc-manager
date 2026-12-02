// 📄 src/components/ui/ResetSafeSelect.tsx
// =============================================================================
// CDC Clínicas — UI: <select> que mantém o valor quando o formulário é reposto
// -----------------------------------------------------------------------------
// Num <form action={…}> o React repõe o formulário (form.reset()) depois de
// cada resposta do servidor — também quando a resposta é um ERRO. Um <input>
// controlado aguenta (o React mantém o atributo value igual ao estado), mas um
// <select> controlado NÃO: no ecrã volta à primeira opção, com o estado a
// dizer outra coisa, e o envio seguinte leva o que está no ecrã.
// Foi assim que, a 02/12/2026, a urgência de um médico ocupado ficou registada
// "Sem médico"; o mesmo trocava o médico e a hora na Nova marcação e o meio
// de pagamento na cobrança depois de qualquer erro devolvido pelo servidor.
//
// Solução: marcar como opção "por omissão" (atributo selected) a opção que
// corresponde ao valor do estado. A reposição do formulário passa a cair no
// valor certo, sem mexer na forma como cada formulário é enviado.
// Um <select> sem `value` (não controlado) fica exatamente como era.
// =============================================================================

'use client';

import {
  useLayoutEffect,
  useRef,
  type SelectHTMLAttributes,
} from 'react';

export function ResetSafeSelect({
  value,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement>) {
  const ref = useRef<HTMLSelectElement>(null);

  // Em cada render: as opções podem ter mudado (ex.: horários livres a chegar)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || value == null || Array.isArray(value) || el.multiple) return;
    const wanted = String(value);
    let found = false;
    for (const option of Array.from(el.options)) {
      const match = option.value === wanted;
      if (option.defaultSelected !== match) option.defaultSelected = match;
      if (match) found = true;
    }
    // Reposição no mesmo commit em que o estado mudou: acertar o ecrã
    if (found && el.value !== wanted) el.value = wanted;
  });

  return (
    <select {...rest} ref={ref} value={value}>
      {children}
    </select>
  );
}
