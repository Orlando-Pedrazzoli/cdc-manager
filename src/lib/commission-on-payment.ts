// 📄 src/lib/commission-on-payment.ts
// =============================================================================
// CDC Clínicas — Comissão sobre o valor recebido (Victor, 03/12/2026)
// -----------------------------------------------------------------------------
// Pedido: "Vale para todos os tratamentos, independente das vezes que se paga
// (contanto que no CDC fique bem explícito o que ainda falta pagar).
// Começamos hoje já." Confirmado às 11:20 ("Perfeito").
//
// REGRA (atos executados a partir de 03/12/2026, dia de Lisboa):
//   · O médico ganha a comissão do ato à medida que o dinheiro entra, no mês
//     em que entra. Cada pagamento da fatura dá a cada linha a mesma fração:
//       comissão ganha até agora = comissão do ato × pago / total em dívida
//     (arredondada sobre o ACUMULADO, por isso, paga a fatura, a soma dá a
//     comissão inteira, ao cêntimo).
//   · A comissão do ato continua a ser a congelada no registo (percentual
//     sobre valor cobrado − custo, ou fixa): descontos e custo de laboratório
//     contam como antes.
//   · Ato feito e ainda não cobrado/pago: não conta. Fica em "por receber".
//   · Nota de crédito de VALOR (auditoria 5, 03/12): NÃO é dinheiro recebido.
//     Não aumenta o recebido nem a comissão ganha: baixa o que falta pagar e,
//     com isso, o teto da comissão (fatura de 500 €, 400 € pagos e 100 € de
//     nota de crédito → o médico ganha a comissão de 400 €, e nada fica por
//     receber). Antes, a nota de crédito completava a comissão como se fosse
//     um pagamento.
//   · Nota de crédito de LINHAS, nota de crédito total ou anulação: o que a
//     linha já tinha ganho é estornado no momento da nota (no mês da nota).
//     Se a linha volta à cobrança, ganha de novo com a fatura nova. Numa nota
//     de LINHAS, o dinheiro já pago passa a contar para as linhas que ficam.
//   · Atos executados ATÉ 02/12 ficam com a regra antiga (comissão no mês da
//     execução, lib/commission-accounting.ts): nenhum ato conta duas vezes.
//   · A dívida antiga do Dentoral não dá comissão (decisão de 02/12).
//
// Não há coleção nova: os movimentos calculam-se a partir dos pagamentos e das
// notas de crédito já guardados na fatura (Invoice.payments / creditNotes).
// Funções puras; o acesso à base está em commission-on-payment-data.ts.
// =============================================================================

import { lisbonToUtc } from '@/lib/availability';

/** Primeiro dia (Lisboa) com comissão sobre o valor recebido */
export const COMMISSION_ON_PAYMENT_FROM_DAY = '2026-12-03';
/** Mesmo instante em UTC (00:00 de Lisboa) */
export const COMMISSION_ON_PAYMENT_FROM: Date = lisbonToUtc(
  COMMISSION_ON_PAYMENT_FROM_DAY,
  0,
);

/** O ato segue a regra nova (comissão ao receber)? */
export function isCommissionOnPayment(
  executedAt: Date | null | undefined,
  fallback?: Date | null,
): boolean {
  const at = executedAt ?? fallback ?? null;
  if (!at) return false;
  return at.getTime() >= COMMISSION_ON_PAYMENT_FROM.getTime();
}

// --- Movimentos de uma fatura ------------------------------------------------

export interface CommissionInvoice {
  _id: unknown;
  totalCents: number;
  lines: { procedureId: unknown; priceCents: number }[];
  payments?: { amountCents: number; paidAt: Date }[] | null;
  /** Documentos sem `payments` (anteriores à Fase 5C) */
  paidCents?: number | null;
  paidAt?: Date | null;
  createdAt?: Date | null;
  status?: string | null;
  voidedAt?: Date | null;
  creditNotes?:
    | {
        kind: string;
        totalCents: number;
        lineIndexes?: number[] | null;
        createdAt: Date;
      }[]
    | null;
}

export interface CommissionProc {
  commissionCents: number;
  executedAt?: Date | null;
  createdAt?: Date | null;
}

export type CommissionEventKind = 'payment' | 'credit' | 'void';

export interface CommissionEvent {
  invoiceId: string;
  lineIndex: number;
  procedureId: string;
  at: Date;
  kind: CommissionEventKind;
  /** Comissão ganha (+) ou estornada (−) neste movimento */
  commissionCents: number;
  /** Parte dos PAGAMENTOS atribuída à linha (+) ou retirada (−) neste
   *  movimento. Nunca inclui notas de crédito: só dinheiro que entrou. */
  receivedCents: number;
}

/** Estado de uma linha da regra nova numa fatura, num instante */
export interface CommissionLineState {
  procedureId: string;
  /** Linha fora (fatura anulada / nota de crédito de linhas) */
  off: boolean;
  /** Comissão máxima que a linha ainda pode ganhar (desce com notas de valor) */
  commissionCapCents: number;
  /** Valor que se espera receber pela linha (valor − notas de valor, pró-rata) */
  expectedCents: number;
  /** Já ganho e já recebido (acumulados) */
  earnedCents: number;
  receivedCents: number;
}

type Step =
  | { at: Date; order: number; type: 'pay'; amount: number }
  | { at: Date; order: number; type: 'value'; amount: number }
  | { at: Date; order: number; type: 'lines'; indexes: number[] }
  | { at: Date; order: number; type: 'void' };

function stepsOf(inv: CommissionInvoice): Step[] {
  const steps: Step[] = [];
  let order = 0;
  if (inv.payments && inv.payments.length > 0) {
    for (const p of inv.payments) {
      if (p.amountCents > 0 && p.paidAt) {
        steps.push({ at: new Date(p.paidAt), order: order++, type: 'pay', amount: p.amountCents });
      }
    }
  } else if (!inv.payments) {
    // Documento antigo sem lista de pagamentos: pago por inteiro (ou paidCents)
    const amount = inv.paidCents ?? inv.totalCents;
    const at = inv.paidAt ?? inv.createdAt ?? null;
    if (amount > 0 && at) {
      steps.push({ at: new Date(at), order: order++, type: 'pay', amount });
    }
  }
  let sawVoid = false;
  for (const cn of inv.creditNotes ?? []) {
    const at = new Date(cn.createdAt);
    if (cn.kind === 'void' || cn.kind === 'total') {
      steps.push({ at, order: order++, type: 'void' });
      sawVoid = true;
    } else if (cn.kind === 'lines') {
      steps.push({ at, order: order++, type: 'lines', indexes: cn.lineIndexes ?? [] });
    } else if (cn.kind === 'value') {
      steps.push({ at, order: order++, type: 'value', amount: cn.totalCents });
    }
  }
  if (inv.status === 'voided' && !sawVoid) {
    const at = inv.voidedAt ?? inv.createdAt ?? null;
    if (at) steps.push({ at: new Date(at), order: order++, type: 'void' });
  }
  // Por data; no mesmo instante, pela ordem em que foram registados
  steps.sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order);
  return steps;
}

/**
 * Movimentos de comissão de UMA fatura, só para as linhas cujo ato segue a
 * regra nova. `procById` indexa os atos por id (string). Os movimentos vêm por
 * ordem de data e cada um traz o que mudou (delta), nunca o acumulado.
 */
export function commissionEventsForInvoice(
  inv: CommissionInvoice,
  procById: Map<string, CommissionProc>,
): CommissionEvent[] {
  return walkInvoice(inv, procById).events;
}

/**
 * Estado de cada linha da regra nova depois dos movimentos até `at`
 * (por omissão, todos). Serve o "por receber": teto da comissão e o que
 * falta pagar, já com as notas de crédito de valor.
 */
export function commissionLineStates(
  inv: CommissionInvoice,
  procById: Map<string, CommissionProc>,
  at?: Date,
): CommissionLineState[] {
  return walkInvoice(inv, procById, at).states;
}

function walkInvoice(
  inv: CommissionInvoice,
  procById: Map<string, CommissionProc>,
  until?: Date,
): { events: CommissionEvent[]; states: CommissionLineState[] } {
  const eligible: { i: number; procedureId: string; proc: CommissionProc; lineCents: number }[] = [];
  inv.lines.forEach((l, i) => {
    const id = String(l.procedureId);
    const proc = procById.get(id);
    if (!proc) return;
    if (!isCommissionOnPayment(proc.executedAt, proc.createdAt)) return;
    eligible.push({ i, procedureId: id, proc, lineCents: l.priceCents });
  });
  if (eligible.length === 0) return { events: [], states: [] };

  const invoiceId = String(inv._id);
  const earned = new Map<number, number>();
  const received = new Map<number, number>();
  const credited = new Set<number>();
  let cumPaid = 0;
  let valueCredited = 0;
  let voided = false;
  const events: CommissionEvent[] = [];

  // Total que se espera receber pelas linhas que ficam (sem as creditadas)
  const linesBase = () =>
    inv.totalCents -
    inv.lines.reduce((s, l, i) => (credited.has(i) ? s + l.priceCents : s), 0);

  for (const step of stepsOf(inv)) {
    if (until && step.at.getTime() > until.getTime()) break;
    let kind: CommissionEventKind;
    if (step.type === 'pay') {
      cumPaid += step.amount;
      kind = 'payment';
    } else if (step.type === 'value') {
      // Não é dinheiro: só baixa o teto (ver commissionLineStates)
      valueCredited += step.amount;
      continue;
    } else if (step.type === 'lines') {
      for (const i of step.indexes) credited.add(i);
      kind = 'void';
    } else {
      voided = true;
      kind = 'void';
    }

    const base = linesBase();
    // Fração PAGA das linhas que ficam: só pagamentos, nunca notas de crédito
    const ratio = voided ? 0 : base <= 0 ? 0 : Math.min(1, cumPaid / base);

    for (const e of eligible) {
      const off = voided || credited.has(e.i);
      const targetComm = off ? 0 : Math.round(e.proc.commissionCents * ratio);
      const targetRecv = off ? 0 : Math.round(e.lineCents * ratio);
      const dComm = targetComm - (earned.get(e.i) ?? 0);
      const dRecv = targetRecv - (received.get(e.i) ?? 0);
      if (dComm === 0 && dRecv === 0) continue;
      earned.set(e.i, targetComm);
      received.set(e.i, targetRecv);
      events.push({
        invoiceId,
        lineIndex: e.i,
        procedureId: e.procedureId,
        at: step.at,
        kind: dComm < 0 || dRecv < 0 ? 'void' : kind === 'void' ? 'credit' : kind,
        commissionCents: dComm,
        receivedCents: dRecv,
      });
    }
  }

  const base = linesBase();
  // Parte do total que ainda se espera receber depois das notas de valor
  const capRatio = base <= 0 ? 0 : Math.max(0, Math.min(1, (base - valueCredited) / base));
  const states: CommissionLineState[] = eligible.map(e => {
    const off = voided || credited.has(e.i);
    return {
      procedureId: e.procedureId,
      off,
      commissionCapCents: off ? 0 : Math.round(e.proc.commissionCents * capRatio),
      expectedCents: off ? 0 : Math.round(e.lineCents * capRatio),
      earnedCents: earned.get(e.i) ?? 0,
      receivedCents: received.get(e.i) ?? 0,
    };
  });
  return { events, states };
}

/** Movimentos dentro de [from, to) */
export function eventsInRange(
  events: CommissionEvent[],
  from: Date,
  to: Date,
): CommissionEvent[] {
  return events.filter(
    e => e.at.getTime() >= from.getTime() && e.at.getTime() < to.getTime(),
  );
}

// --- Por receber -------------------------------------------------------------

export interface PendingCommission {
  /** Comissão do ato (congelada no registo) */
  commissionCents: number;
  /** Já ganha (pagamentos menos estornos) */
  earnedCents: number;
  /** Falta ganhar = comissão − ganha (nunca negativo) */
  pendingCents: number;
  /** Valor do ato já recebido (líquido) */
  receivedCents: number;
  /** Valor do ato que falta receber */
  dueCents: number;
}

/**
 * Estado de um ato da regra nova: soma os movimentos de todas as faturas em
 * que esteve (uma fatura anulada e uma nova, por exemplo).
 */
export function pendingForProcedure(
  proc: { commissionCents: number; priceCents: number },
  events: CommissionEvent[],
  /** Estado da linha na fatura em curso (com notas de crédito de valor).
   *  Sem fatura: o ato inteiro está por receber. */
  current?: CommissionLineState | null,
): PendingCommission {
  const earned = events.reduce((s, e) => s + e.commissionCents, 0);
  const received = events.reduce((s, e) => s + e.receivedCents, 0);
  const cap = current && !current.off ? current.commissionCapCents : proc.commissionCents;
  const expected = current && !current.off ? current.expectedCents : proc.priceCents;
  return {
    commissionCents: proc.commissionCents,
    earnedCents: earned,
    pendingCents: Math.max(0, cap - earned),
    receivedCents: received,
    dueCents: Math.max(0, expected - received),
  };
}

/** Parte proporcional de um valor do ato para um movimento (listagens) */
export function shareOf(valueCents: number, receivedCents: number, lineCents: number): number {
  if (lineCents <= 0) return 0;
  return Math.round((valueCents * receivedCents) / lineCents);
}
