// 📄 src/lib/budgets.ts
// =============================================================================
// CDC Clínicas — Orçamentos entregues e pendentes (8.ª ronda/12 e 13)
// -----------------------------------------------------------------------------
// Victor (17/11/2026):
//   12 — "Todos os orçamentos emitidos pelos médicos ficam rastreáveis, para
//        sabermos quem entrega e quem não entrega orçamento. […] Filtro no
//        recall para a receção ligar a todos os orçamentos pendentes há X
//        tempo (possivelmente 30 dias). […] Taxa de aceitação por médico:
//        orçamentos apresentados contra aceites, em valor e em número."
//   13 — "Pacientes com plano de tratamento em curso, sem marcação feita ou
//        sem voltar à clínica há mais de 30 dias […] identificados como 'Em
//        curso sem retorno', para a receção ligar."
// No sistema, "orçamento entregue" = plano de tratamento apresentado ao
// paciente (estado 'proposed', data `proposedAt`); "aceite" = `approvedAt`;
// "iniciado" = estado 'in-progress' (acontece quando o 1.º ato é executado).
// Contas puras, sem BD nem React, para serem testadas.
// =============================================================================

export const BUDGET_PENDING_DAYS = 30;
export const NO_RETURN_DAYS = 30;
export const BUDGET_PENDING_OPTIONS = [15, 30, 60, 90] as const;

const DAY_MS = 86_400_000;

export interface PlanForStats {
  doctorId: string;
  /** total − desconto, em cêntimos */
  valueCents: number;
  proposedMs: number | null;
  approvedMs: number | null;
}

export interface DoctorBudgetStats {
  doctorId: string;
  presentedN: number;
  presentedCents: number;
  acceptedN: number;
  acceptedCents: number;
  /** % em número e em valor; null quando não apresentou nenhum */
  rateN: number | null;
  rateCents: number | null;
}

/**
 * Por médico, no período [fromMs, toMs[: orçamentos APRESENTADOS no período e,
 * desses, quantos foram aceites (em qualquer data até hoje). Assim a taxa é
 * sempre "dos que entregou, quantos fecharam", e nunca passa de 100%.
 * Todos os médicos de `doctorIds` aparecem, mesmo com zero: é isso que mostra
 * quem não entrega orçamentos.
 */
export function budgetStatsByDoctor(
  plans: PlanForStats[],
  doctorIds: string[],
  fromMs: number,
  toMs: number,
): DoctorBudgetStats[] {
  const map = new Map<string, DoctorBudgetStats>();
  const get = (id: string) => {
    let s = map.get(id);
    if (!s) {
      s = {
        doctorId: id,
        presentedN: 0,
        presentedCents: 0,
        acceptedN: 0,
        acceptedCents: 0,
        rateN: null,
        rateCents: null,
      };
      map.set(id, s);
    }
    return s;
  };
  doctorIds.forEach(get);
  for (const p of plans) {
    if (p.proposedMs == null || p.proposedMs < fromMs || p.proposedMs >= toMs) continue;
    const s = get(p.doctorId);
    s.presentedN += 1;
    s.presentedCents += p.valueCents;
    if (p.approvedMs != null) {
      s.acceptedN += 1;
      s.acceptedCents += p.valueCents;
    }
  }
  for (const s of map.values()) {
    if (s.presentedN > 0) {
      s.rateN = Math.round((s.acceptedN / s.presentedN) * 100);
      s.rateCents =
        s.presentedCents > 0
          ? Math.round((s.acceptedCents / s.presentedCents) * 100)
          : null;
    }
  }
  return [...map.values()];
}

/** Dias inteiros passados desde `sinceMs` */
export function daysSince(sinceMs: number, nowMs: number): number {
  return Math.floor((nowMs - sinceMs) / DAY_MS);
}

/** Orçamento entregue há `minDays` ou mais e ainda sem resposta? */
export function isBudgetPending(
  plan: { status: string; proposedMs: number | null },
  nowMs: number,
  minDays: number = BUDGET_PENDING_DAYS,
): boolean {
  return (
    plan.status === 'proposed' &&
    plan.proposedMs != null &&
    daysSince(plan.proposedMs, nowMs) >= minDays
  );
}

/**
 * "Em curso sem retorno" (13): plano aceite ou em curso, o paciente não tem
 * nenhuma marcação futura e a última vez que veio foi há mais de 30 dias
 * (ou nunca veio desde que aceitou).
 */
export function isInProgressWithoutReturn(
  input: {
    status: string;
    hasFutureAppointment: boolean;
    /** Última consulta realizada; null = nenhuma */
    lastVisitMs: number | null;
    /** Quando aceitou o plano (serve de referência se nunca veio) */
    approvedMs: number | null;
  },
  nowMs: number,
  minDays: number = NO_RETURN_DAYS,
): boolean {
  if (input.status !== 'approved' && input.status !== 'in-progress') return false;
  if (input.hasFutureAppointment) return false;
  const ref = Math.max(input.lastVisitMs ?? 0, input.approvedMs ?? 0);
  if (ref === 0) return true;
  return daysSince(ref, nowMs) > minDays;
}

// -----------------------------------------------------------------------------
// 9.ª ronda (ponto 22, Victor, 17 e 18/11): "dentro de orçamentos, o cálculo
// do ticket médio do tratamento feito por orçamento" e "a taxa de conversão
// por orçamento".
//   · conversão de um orçamento = valor já realizado ÷ valor do orçamento
//   · ticket médio do tratamento feito = valor realizado ÷ n.º de orçamentos
//     com algum tratamento feito
// "Realizado" = atos do plano já executados (concluídos ou faturados).
// -----------------------------------------------------------------------------
export interface BudgetForTicket {
  /** total − desconto, em cêntimos */
  valueCents: number;
  accepted: boolean;
  /** valor dos atos do plano já executados */
  doneCents: number;
}

/** % do orçamento já realizada (0–100); null se o orçamento vale 0 */
export function budgetConversion(valueCents: number, doneCents: number): number | null {
  if (valueCents <= 0) return null;
  return Math.min(100, Math.round((doneCents / valueCents) * 100));
}

export interface BudgetTicketStats {
  presentedN: number;
  acceptedN: number;
  /** orçamentos com algum tratamento já feito */
  startedN: number;
  presentedCents: number;
  acceptedCents: number;
  doneCents: number;
  /** médias em cêntimos; null quando não há orçamentos nesse grupo */
  avgPresentedCents: number | null;
  avgAcceptedCents: number | null;
  avgDoneCents: number | null;
  /** % do valor apresentado que já foi realizado (conversão financeira) */
  conversionCents: number | null;
  /** % dos orçamentos apresentados com pelo menos um tratamento feito
   *  (taxa de conversão, em número) */
  conversionN: number | null;
}

export function budgetTicketStats(plans: BudgetForTicket[]): BudgetTicketStats {
  const accepted = plans.filter(p => p.accepted);
  const started = plans.filter(p => p.doneCents > 0);
  const sum = (list: BudgetForTicket[], k: 'valueCents' | 'doneCents') =>
    list.reduce((s, p) => s + p[k], 0);
  const avg = (total: number, n: number) => (n > 0 ? Math.round(total / n) : null);
  const presentedCents = sum(plans, 'valueCents');
  const acceptedCents = sum(accepted, 'valueCents');
  const doneCents = sum(plans, 'doneCents');
  return {
    presentedN: plans.length,
    acceptedN: accepted.length,
    startedN: started.length,
    presentedCents,
    acceptedCents,
    doneCents,
    avgPresentedCents: avg(presentedCents, plans.length),
    avgAcceptedCents: avg(acceptedCents, accepted.length),
    avgDoneCents: avg(doneCents, started.length),
    conversionCents:
      presentedCents > 0 ? Math.round((doneCents / presentedCents) * 100) : null,
    conversionN:
      plans.length > 0 ? Math.round((started.length / plans.length) * 100) : null,
  };
}

// -----------------------------------------------------------------------------
// Victor, 25/11/2026 (resposta A11): os três indicadores dos orçamentos.
//   · taxa de conversão      = n.º de orçamentos com pelo menos um tratamento
//                              feito ÷ n.º de orçamentos apresentados
//   · conversão financeira   = valor dos tratamentos feitos ÷ valor apresentado
//   · ticket médio           = valor dos tratamentos feitos ÷ n.º de orçamentos
//                              convertidos
// "Cada orçamento conta uma só vez; execução parcial conta só o valor dos
// tratamentos feitos." São os campos conversionN, conversionCents e
// avgDoneCents de budgetTicketStats. Aqui, o mesmo por médico.
// -----------------------------------------------------------------------------
export interface DoctorBudgetIndicators extends BudgetTicketStats {
  doctorId: string;
}

/** Os três indicadores por médico; só médicos com orçamentos apresentados */
export function budgetIndicatorsByDoctor(
  plans: (BudgetForTicket & { doctorId: string })[],
): DoctorBudgetIndicators[] {
  const groups = new Map<string, BudgetForTicket[]>();
  for (const p of plans) {
    const list = groups.get(p.doctorId);
    if (list) list.push(p);
    else groups.set(p.doctorId, [p]);
  }
  return [...groups.entries()]
    .map(([doctorId, list]) => ({ doctorId, ...budgetTicketStats(list) }))
    .sort((a, b) => b.presentedCents - a.presentedCents);
}

/** "n.º 123" ou "s/ n.º" (rascunhos e orçamentos anteriores à numeração) */
export function budgetNumberLabel(n: number | null | undefined): string {
  return typeof n === 'number' && n > 0 ? `n.º ${n}` : 's/ n.º';
}

// -----------------------------------------------------------------------------
// Pedido do Victor (30/11/2026): orçamento inativo, só para a gestão.
// Regras puras (testadas em scripts/tests/pedidos-whatsapp-30-11.test.ts):
//   · inativa-se um orçamento apresentado, aprovado ou expirado — ainda sem
//     tratamentos feitos; em curso ou concluído já tem atos executados;
//   · só se reativa o que a gestão inativou (um "Recusado" pelo médico não).
// -----------------------------------------------------------------------------
export function canInactivatePlan(status: string | null | undefined): boolean {
  return status === 'proposed' || status === 'approved' || status === 'expired';
}

export function canReactivatePlan(plan: {
  status?: string | null;
  inactivatedAt?: Date | null;
}): boolean {
  return plan.status === 'declined' && plan.inactivatedAt != null;
}

/** "Inativo" quando foi a gestão a tirar o orçamento; senão o estado normal */
export function planStatusLabel(
  plan: { status?: string | null; inactivatedAt?: Date | null },
  labels: Record<string, string>,
): string {
  if (canReactivatePlan(plan)) return 'Inativo';
  return labels[plan.status ?? ''] ?? plan.status ?? '—';
}

// -----------------------------------------------------------------------------
// Auditoria 3 (03/12/2026, primeiro dia/20): "corrigir o orçamento no próprio
// dia". O médico (ou a gestão) altera ou apaga:
//   · um rascunho, a qualquer altura;
//   · um orçamento APRESENTADO no próprio dia (data de Lisboa), enquanto o
//     paciente ainda não respondeu — sem aprovação, sem atos gerados.
// Depois desse dia, ou depois de aprovado/recusado, fica como está (o que o
// paciente levou para casa não muda); para tirar, a gestão inativa-o.
// -----------------------------------------------------------------------------
export function canEditPlanSameDay(
  plan: {
    status?: string | null;
    proposedAt?: Date | null;
    approvedAt?: Date | null;
    items?: { procedureId?: unknown }[] | null;
  },
  todayLisbonStr: string,
): boolean {
  if ((plan.items ?? []).some(i => i.procedureId != null)) return false;
  if (plan.status === 'draft') return true;
  if (plan.status !== 'proposed' || plan.approvedAt) return false;
  if (!plan.proposedAt) return false;
  const proposedDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
  }).format(plan.proposedAt);
  return proposedDay === todayLisbonStr;
}

/**
 * Portal do paciente (auditoria 3, 03/12/2026): orçamentos que o paciente
 * pode ver — já apresentados (não rascunho) e não postos inativos pela gestão
 * ("orçamento inativo só para a gestão", 30/11/2026).
 */
export function isPlanVisibleToPatient(plan: {
  status?: string | null;
  inactivatedAt?: Date | null;
}): boolean {
  return plan.status !== 'draft' && plan.inactivatedAt == null;
}
