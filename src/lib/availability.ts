// 📄 src/lib/availability.ts
// =============================================================================
// CDC Clínicas — Motor de Disponibilidade
// -----------------------------------------------------------------------------
// O ÚNICO sítio do sistema onde "hora de parede de Lisboa" (regras de horário
// em HH:mm) se converte em instantes UTC (Appointment.startAt/endAt) — toda a
// lógica de timezone/DST vive aqui e em mais lado nenhum.
//
// Cálculo de slots livres de um médico numa clínica num dia:
//
//   1. Semana-tipo do médico NESSA clínica (Doctor.clinicSchedules)
//   2. ± exceções aplicáveis à data:
//        'unavailable' global (férias)        → dia vazio nas duas clínicas
//        'unavailable' da clínica             → dia vazio só nessa clínica
//        'custom' (da clínica > global)       → substitui a semana-tipo
//   3. ∩ horário de abertura da clínica (Clinic.openingHours — a pausa de
//      almoço da Buraca entra aqui naturalmente: dois intervalos)
//   4. Grelha de 15 min: candidato a slot = início onde duração+buffer cabe
//      inteiro dentro de um intervalo de trabalho
//   5. − marcações bloqueantes DO MÉDICO em QUALQUER clínica (uma pessoa não
//      está em Sete Rios e na Buraca ao mesmo tempo)
//   6. − slots onde a CAPACIDADE da clínica está cheia (maior nº de marcações
//      bloqueantes EM SIMULTÂNEO na janela ≥ maxConcurrentAppointments; conta
//      marcações de todos os médicos E as sem médico atribuído — também ocupam
//      gabinete). Consultas seguidas não se somam: ver peakConcurrent em
//      lib/appointment-overlap.ts.
//
// Duas superfícies:
//   computeFreeSlots(...)  → leitura em lote (UI de marcação, N dias)
//   isSlotAvailable(...)   → re-verificação pontual no MOMENTO da escrita
//                            (chamada dentro da transação da action)
// =============================================================================

import mongoose from 'mongoose';
import Appointment, { BLOCKING_STATUS } from '@/models/Appointment';
import Clinic, { type ClinicDoc } from '@/models/Clinic';
import Doctor, {
  getExceptionsForDate,
  getScheduleForClinic,
  type DoctorDoc,
} from '@/models/Doctor';
import TreatmentType from '@/models/TreatmentType';
import { peakConcurrent } from '@/lib/appointment-overlap';

export const SLOT_GRID_MIN = 15;
/**
 * Grelha de 5 min (disponível para quem a pedir com `gridMin`). Os horários
 * de início do balcão continuam de 15 em 15: a versão de 02/12 às 15:31 com
 * inícios de 5 em 5 e encaixes misturados na lista confundiu a receção.
 */
export const STAFF_SLOT_GRID_MIN = 5;
const TZ = 'Europe/Lisbon';

// -----------------------------------------------------------------------------
// Tempo: intervalos em MINUTOS do dia (puro, testável)
// -----------------------------------------------------------------------------
export interface MinRange {
  start: number; // minutos desde as 00:00 (ex.: 09:00 = 540)
  end: number;
}

export function hhmmToMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function minToHhmm(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Interseção de duas listas de intervalos (ambas assumidas ordenadas) */
export function intersectRanges(a: MinRange[], b: MinRange[]): MinRange[] {
  const out: MinRange[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (start < end) out.push({ start, end });
    }
  }
  return out.sort((p, q) => p.start - q.start);
}

/** Inícios de slot válidos: grelha (15 min por omissão) onde [start, start+total] cabe */
export function slotStartsInRanges(
  ranges: MinRange[],
  totalMin: number,
  gridMin: number = SLOT_GRID_MIN,
): number[] {
  const starts: number[] = [];
  for (const r of ranges) {
    // Primeiro início alinhado à grelha dentro do intervalo
    const first = Math.ceil(r.start / gridMin) * gridMin;
    for (let s = first; s + totalMin <= r.end; s += gridMin) {
      starts.push(s);
    }
  }
  return starts;
}

// -----------------------------------------------------------------------------
// Timezone: parede de Lisboa → UTC (com DST correto, sem libs externas)
// -----------------------------------------------------------------------------
function tzOffsetMs(utcDate: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(utcDate)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour % 24, // Intl pode devolver '24' à meia-noite
    p.minute,
    p.second,
  );
  return asUtc - utcDate.getTime();
}

/** 'YYYY-MM-DD' + minutos do dia (parede Lisboa) → instante UTC */
export function lisbonToUtc(dateStr: string, minOfDay: number): Date {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, 0, minOfDay);
  // Dupla passagem: corrige transições de DST (mar/out)
  const off1 = tzOffsetMs(new Date(guess));
  const off2 = tzOffsetMs(new Date(guess - off1));
  return new Date(guess - off2);
}

/** Dia da semana (0=Dom…6=Sáb) de uma data civil 'YYYY-MM-DD' */
export function weekdayOf(dateStr: string): number {
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/**
 * 5.ª ronda/07: turno quinzenal. `anchor` é uma data em que o médico
 * trabalha; a partir dela conta semana sim, semana não (para trás também).
 * Sem âncora = todas as semanas.
 */
export function isBiweeklyOn(
  anchor: string | null | undefined,
  dateStr: string,
): boolean {
  if (!anchor) return true;
  const toDay = (s: string) => {
    const [y, mo, d] = s.split('-').map(Number);
    return Math.floor(Date.UTC(y, mo - 1, d) / 86_400_000);
  };
  const weeks = Math.floor((toDay(dateStr) - toDay(anchor)) / 7);
  return ((weeks % 2) + 2) % 2 === 0;
}

/** Data civil de HOJE em Lisboa ('YYYY-MM-DD') */
export function todayLisbon(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}

/** Lista de datas civis 'YYYY-MM-DD' de from a to (inclusive) */
export function dateRange(fromStr: string, toStr: string): string[] {
  const out: string[] = [];
  const [fy, fm, fd] = fromStr.split('-').map(Number);
  const [ty, tm, td] = toStr.split('-').map(Number);
  const cur = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ty, tm - 1, td));
  while (cur <= end) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

/**
 * Instante UTC → componentes de "parede" em Lisboa (inverso de lisbonToUtc).
 * Usado para verificar se marcações existentes cabem em novos horários de
 * funcionamento (Configurações) — leitura pura, nunca altera marcações.
 */
export function utcToLisbonParts(instant: Date): {
  dateStr: string; // 'YYYY-MM-DD' civil em Lisboa
  weekday: number; // 0=Dom…6=Sáb
  min: number; // minutos desde as 00:00 (parede Lisboa)
} {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const hour = p.hour % 24; // Intl pode devolver '24' à meia-noite
  const dateStr = `${p.year}-${String(p.month).padStart(2, '0')}-${String(
    p.day,
  ).padStart(2, '0')}`;
  return {
    dateStr,
    weekday: weekdayOf(dateStr),
    min: hour * 60 + p.minute,
  };
}

/** [startMin, endMin] cabe INTEIRAMENTE dentro de algum dos intervalos? */
export function fitsWithinRanges(
  startMin: number,
  endMin: number,
  ranges: MinRange[],
): boolean {
  return ranges.some(r => startMin >= r.start && endMin <= r.end);
}

// -----------------------------------------------------------------------------
// Passos 1–3: intervalos de trabalho efetivos do médico numa clínica num dia
// -----------------------------------------------------------------------------
export function workingRangesForDate(
  doctor: DoctorDoc,
  clinic: ClinicDoc,
  dateStr: string, // 'YYYY-MM-DD'
): MinRange[] {
  const clinicId = String(clinic._id);
  const schedule = getScheduleForClinic(doctor, clinicId);
  if (!schedule) return []; // médico não trabalha nesta clínica

  const weekday = weekdayOf(dateStr);

  // Semana-tipo do médico nesta clínica para este dia da semana.
  // 11/12/2026: TODAS as linhas desse dia (ex.: manhã numa semana e tarde
  // na outra, cada uma quinzenal) — antes contava só a primeira.
  let doctorRanges: MinRange[] = schedule.weeklySchedule
    .filter(
      w => w.weekday === weekday && isBiweeklyOn(w.biweeklyAnchor, dateStr),
    )
    .flatMap(w =>
      w.ranges.map(r => ({
        start: hhmmToMin(r.start),
        end: hhmmToMin(r.end),
      })),
    );

  // Exceções aplicáveis (globais + desta clínica)
  const exceptions = getExceptionsForDate(doctor, dateStr, clinicId);
  if (exceptions.some(e => e.type === 'unavailable')) return [];
  const custom =
    exceptions.find(e => e.type === 'custom' && e.clinicId) ??
    exceptions.find(e => e.type === 'custom');
  if (custom) {
    doctorRanges = custom.ranges.map(r => ({
      start: hhmmToMin(r.start),
      end: hhmmToMin(r.end),
    }));
  }
  if (doctorRanges.length === 0) return [];

  // ∩ abertura da clínica (pausa de almoço da Buraca entra aqui)
  const clinicRanges: MinRange[] =
    clinic.openingHours
      .find(o => o.weekday === weekday)
      ?.ranges.map(r => ({
        start: hhmmToMin(r.start),
        end: hhmmToMin(r.end),
      })) ?? [];
  if (clinicRanges.length === 0) return [];

  // 11/12/2026 (receção: "tem horários livres na agenda mas não
  // conseguimos marcar"): turnos encostados contam como um só período.
  // O Colombo abre 09:00–16:00 + 16:00–23:00 e a interseção devolvia dois
  // intervalos separados às 16:00 — uma marcação das 15:45 às 16:15 "não
  // cabia" em nenhum deles e era recusada, com a grelha livre. Só se juntam
  // intervalos que se tocam; a pausa de almoço da Buraca (13–14) fica.
  return mergeRanges(intersectRanges(doctorRanges, clinicRanges));
}

// -----------------------------------------------------------------------------
// "Dia todo" (Victor, 02/12/2026): "quando o médico estiver os dois turnos,
// ficar registado de maneira simples que ele está o dia todo".
// -----------------------------------------------------------------------------
/** Horário de abertura da clínica nesse dia (minutos) */
export function clinicOpenRangesForDate(
  clinic: Pick<ClinicDoc, 'openingHours'>,
  dateStr: string,
): MinRange[] {
  const weekday = weekdayOf(dateStr);
  return (
    clinic.openingHours
      .find(o => o.weekday === weekday)
      ?.ranges.map(r => ({ start: hhmmToMin(r.start), end: hhmmToMin(r.end) })) ??
    []
  );
}

const rangesMinutes = (rs: MinRange[]) =>
  rs.reduce((t, r) => t + Math.max(0, r.end - r.start), 0);

/**
 * O médico cobre os dois turnos: está na clínica em pelo menos 85% do
 * horário de abertura desse dia (Colombo 09–16 + 16–23; Buraca 10–13 +
 * 14–20). Um só turno fica longe disso (Colombo 50%, Buraca 33–67%).
 * `doctorRanges` já vem intersetado com a abertura (workingRangesForDate).
 */
export function isFullDay(doctorRanges: MinRange[], clinicRanges: MinRange[]): boolean {
  const open = rangesMinutes(clinicRanges);
  if (open <= 0 || doctorRanges.length === 0) return false;
  const worked = rangesMinutes(intersectRanges(doctorRanges, clinicRanges));
  return worked >= open * 0.85;
}

/** Junta intervalos seguidos (09–16 + 16–23 → 09–23) — para mostrar */
export function mergeRanges(rs: MinRange[]): MinRange[] {
  const sorted = [...rs].sort((a, b) => a.start - b.start);
  const out: MinRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** "Dia todo · 09:00–23:00" ou "09:00–16:00" — horário do médico num dia */
export function doctorDayLabel(
  doctorRanges: MinRange[],
  clinicRanges: MinRange[],
): string {
  const hours = mergeRanges(doctorRanges)
    .map(r => `${minToHhmm(r.start)}–${minToHhmm(r.end)}`)
    .join(' · ');
  if (!hours) return '';
  return isFullDay(doctorRanges, clinicRanges) ? `Dia todo · ${hours}` : hours;
}

// -----------------------------------------------------------------------------
// Passos 4–6: slots livres num intervalo de datas
// -----------------------------------------------------------------------------
export interface FreeSlot {
  date: string; // 'YYYY-MM-DD' (Lisboa)
  start: string; // 'HH:mm' (Lisboa) — para a UI
  startAt: Date; // instante UTC — para criar a Appointment
  endAt: Date; // startAt + duração + buffer
  /** O médico já tem marcação neste horário (só com allowDoctorOverlap) */
  encaixe?: boolean;
  /**
   * 11/12/2026: horário em que o médico está livre mas a clínica já tem a
   * capacidade cheia (só com includeClinicFull — para a receção perceber o
   * motivo; NÃO é um horário que se possa marcar).
   */
  clinicFull?: boolean;
}

export interface ComputeFreeSlotsParams {
  clinicId: string;
  doctorId: string;
  treatmentTypeId: string;
  dateFrom: string; // 'YYYY-MM-DD'
  dateTo: string; // 'YYYY-MM-DD' (inclusive)
  /** true = aplicar políticas de marcação online (antecedência mín/máx) */
  onlineRules?: boolean;
  /** Ignorar esta marcação (remarcação: o próprio horário fica livre) */
  excludeAppointmentId?: string;
  /**
   * Balcão (02/12/2026): mostrar também os horários em que o médico já está
   * ocupado, como "encaixe". O encaixe usa o gabinete do próprio médico, por
   * isso não conta para a capacidade da clínica.
   */
  allowDoctorOverlap?: boolean;
  /** Grelha dos inícios em minutos (15 por omissão; balcão: 5) */
  gridMin?: number;
  /** Devolver também os horários recusados só pela capacidade (clinicFull) */
  includeClinicFull?: boolean;
  /**
   * Remarcação (Victor, 02/12/2026 · ponto 01): duração real da marcação
   * que se está a mover (pode ter sido estendida), em vez da do ato.
   */
  durationMin?: number;
}

export async function computeFreeSlots(
  params: ComputeFreeSlotsParams,
): Promise<FreeSlot[]> {
  // 7.ª ronda/A4: na remarcação, o horário da própria marcação não conta
  const notSelf = params.excludeAppointmentId
    ? { _id: { $ne: new mongoose.Types.ObjectId(params.excludeAppointmentId) } }
    : {};
  const [clinic, doctor, treatment] = await Promise.all([
    Clinic.findById(params.clinicId),
    Doctor.findById(params.doctorId),
    TreatmentType.findById(params.treatmentTypeId).select(
      'durationMin bufferMin',
    ),
  ]);
  if (!clinic || !clinic.isActive) return [];
  if (!doctor || !doctor.active) return [];
  if (!treatment) return [];

  const totalMin =
    params.durationMin && params.durationMin > 0
      ? params.durationMin
      : treatment.durationMin + (treatment.bufferMin ?? 0);
  const dates = dateRange(params.dateFrom, params.dateTo);
  if (dates.length === 0) return [];

  // Janela UTC completa do pedido (folga de 1 dia para DST/limites)
  const windowStart = lisbonToUtc(dates[0], 0);
  const windowEnd = lisbonToUtc(dates[dates.length - 1], 24 * 60);

  // UMA query por dimensão para todo o intervalo (contagem em memória):
  const [doctorAppts, clinicAppts] = await Promise.all([
    // Conflito de médico — TODAS as clínicas, de propósito
    Appointment.find({
      ...notSelf,
      doctorId: doctor._id,
      status: { $in: BLOCKING_STATUS },
      startAt: { $lt: windowEnd },
      endAt: { $gt: windowStart },
    })
      .select('startAt endAt')
      .lean(),
    // Capacidade — SÓ esta clínica, todos os médicos + sem médico
    Appointment.find({
      ...notSelf,
      clinicId: clinic._id,
      status: { $in: BLOCKING_STATUS },
      startAt: { $lt: windowEnd },
      endAt: { $gt: windowStart },
    })
      .select('startAt endAt')
      .lean(),
  ]);

  const cap = clinic.maxConcurrentAppointments;
  const clinicIntervals = clinicAppts.map(a => ({
    startMs: a.startAt.getTime(),
    endMs: a.endAt.getTime(),
  }));
  const now = Date.now();
  const minNoticeMs = params.onlineRules
    ? clinic.onlineMinNoticeHours * 3600_000
    : 0;
  const maxAdvanceMs = params.onlineRules
    ? clinic.onlineMaxAdvanceDays * 86_400_000
    : Number.POSITIVE_INFINITY;

  const out: FreeSlot[] = [];

  for (const dateStr of dates) {
    const ranges = workingRangesForDate(doctor, clinic, dateStr);
    if (ranges.length === 0) continue;

    for (const startMin of slotStartsInRanges(
      ranges,
      totalMin,
      params.gridMin ?? SLOT_GRID_MIN,
    )) {
      const startAt = lisbonToUtc(dateStr, startMin);
      const endAt = new Date(startAt.getTime() + totalMin * 60_000);
      const s = startAt.getTime();
      const e = endAt.getTime();

      // Políticas temporais (passado nunca; online: antecedência mín/máx)
      if (s <= now + minNoticeMs) continue;
      if (s > now + maxAdvanceMs) continue;

      // 5. Médico ocupado (qualquer clínica)? No balcão é um encaixe.
      const doctorBusy = doctorAppts.some(
        a => a.startAt.getTime() < e && a.endAt.getTime() > s,
      );
      if (doctorBusy && !params.allowDoctorOverlap) continue;

      // 6. Capacidade da clínica cheia neste intervalo? (marcações em
      //    simultâneo, não o total das que tocam a janela). O encaixe fica
      //    no gabinete do médico — não ocupa outro.
      const clinicFull =
        !doctorBusy && peakConcurrent(clinicIntervals, s, e) >= cap;
      if (clinicFull && !params.includeClinicFull) continue;

      out.push({
        date: dateStr,
        start: minToHhmm(startMin),
        startAt,
        endAt,
        ...(doctorBusy ? { encaixe: true } : {}),
        ...(clinicFull ? { clinicFull: true } : {}),
      });
    }
  }
  return out;
}

// -----------------------------------------------------------------------------
// Fecho de marcação por médico e por clínica (auditoria 2, 02/12/2026)
// -----------------------------------------------------------------------------
// Duas receções a marcar o mesmo médico à mesma hora: cada transação conta as
// marcações (nenhuma vê a da outra, ainda por gravar) e insere a sua. As duas
// inserções são documentos diferentes, por isso o MongoDB não as vê em
// conflito e as duas gravavam ("write skew").
//
// Correção: antes de verificar, cada transação ESCREVE no mesmo documento de
// fecho do médico (e da clínica, por causa da capacidade). Duas transações a
// escrever no mesmo documento entram em conflito: a segunda recebe um
// WriteConflict (TransientTransactionError), o withTransaction repete-a e,
// nessa repetição, ela já vê a marcação da primeira — e recusa. Uma reserva
// de cada vez por médico/clínica; o volume da clínica não sente a espera.
// Coleção própria (`bookinglocks`), um documento por médico e por clínica.
const LOCK_COLLECTION = 'bookinglocks';
let lockCollectionReady: Promise<void> | null = null;

function ensureLockCollection(): Promise<void> {
  if (!lockCollectionReady) {
    const db = mongoose.connection.db;
    lockCollectionReady = db
      ? db
          .createCollection(LOCK_COLLECTION)
          .then(() => undefined)
          .catch(() => undefined) // já existe (NamespaceExists) ou sem permissão: o upsert cria
      : Promise.resolve();
  }
  return lockCollectionReady;
}

export function bookingLockKeys(params: {
  doctorId: string | null;
  clinicId: string;
}): string[] {
  // Ordem fixa (médico, depois clínica) em todas as escritas: evita que duas
  // transações fiquem à espera uma da outra por ordens diferentes
  return [
    ...(params.doctorId ? [`doctor:${params.doctorId}`] : []),
    `clinic:${params.clinicId}`,
  ];
}

// Auditoria 3 (03/12/2026): a PRIMEIRA reserva de um médico/clínica. Se o
// documento de fecho ainda não existe, duas transações em simultâneo podem
// tentar criá-lo ao mesmo tempo. Conforme o momento, o MongoDB responde com
// WriteConflict (repetido pelo withTransaction) ou com chave duplicada E11000
// — e este NÃO é repetido sozinho: a receção veria um erro inesperado.
// Duas defesas:
//   1. o documento é criado FORA da transação, antes do fecho, de forma
//      idempotente ($setOnInsert; uma E11000 aqui só quer dizer que outra
//      receção o criou primeiro). Assim o fecho dentro da transação é quase
//      sempre uma atualização simples a um documento que já existe;
//   2. se mesmo assim aparecer uma E11000 dentro da transação (snapshot
//      anterior à criação), é marcada como TransientTransactionError para o
//      withTransaction repetir — na repetição o documento já existe.
const createdLockKeys = new Set<string>();

export function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

/** Marca o erro como transitório para o withTransaction repetir a transação */
export function markTransient(err: unknown): unknown {
  const e = err as {
    addErrorLabel?: (label: string) => void;
    errorLabels?: string[];
  };
  if (typeof e.addErrorLabel === 'function') {
    e.addErrorLabel('TransientTransactionError');
  } else if (typeof err === 'object' && err !== null) {
    e.errorLabels = [...(e.errorLabels ?? []), 'TransientTransactionError'];
  }
  return err;
}

export async function lockBookingResources(params: {
  doctorId: string | null;
  clinicId: string;
  session: mongoose.ClientSession;
}): Promise<void> {
  await ensureLockCollection();
  const db = mongoose.connection.db;
  if (!db) throw new Error('Base de dados indisponível.');
  const col = db.collection<{ _id: string; seq: number; at: Date }>(
    LOCK_COLLECTION,
  );
  const keys = bookingLockKeys(params);
  // 1. Garantir que os documentos existem (fora da transação, sem sessão)
  for (const key of keys) {
    if (createdLockKeys.has(key)) continue;
    try {
      await col.updateOne(
        { _id: key },
        { $setOnInsert: { seq: 0, at: new Date() } },
        { upsert: true },
      );
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err; // outra receção criou-o
    }
    createdLockKeys.add(key);
  }
  // 2. O fecho propriamente dito, dentro da transação
  for (const key of keys) {
    try {
      await col.updateOne(
        { _id: key },
        { $inc: { seq: 1 }, $set: { at: new Date() } },
        { upsert: true, session: params.session },
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) throw markTransient(err);
      throw err;
    }
  }
}

// -----------------------------------------------------------------------------
// Re-verificação ATÓMICA no momento da escrita (dentro da transação)
// -----------------------------------------------------------------------------
export async function isSlotAvailable(params: {
  clinicId: string;
  doctorId: string | null;
  startAt: Date;
  endAt: Date;
  session?: mongoose.ClientSession;
  /** Ignorar esta marcação (caso: remarcação da própria) */
  excludeAppointmentId?: string;
  /**
   * Balcão (02/12/2026): encaixe — o médico ocupado não bloqueia; devolve
   * ok com `doctorOverlap` (n.º de marcações dele nesse horário). Com
   * sobreposição, a capacidade da clínica não é verificada (mesmo gabinete).
   */
  allowDoctorOverlap?: boolean;
}): Promise<
  | { ok: true; doctorOverlap?: number }
  | { ok: false; reason: 'doctor-busy' | 'clinic-full' }
> {
  // Auditoria 2: dentro de uma transação, primeiro o fecho do médico e da
  // clínica — só depois se conta (ver lockBookingResources)
  if (params.session) {
    await lockBookingResources({
      doctorId: params.doctorId,
      clinicId: params.clinicId,
      session: params.session,
    });
  }
  const overlap = {
    status: { $in: BLOCKING_STATUS },
    startAt: { $lt: params.endAt },
    endAt: { $gt: params.startAt },
    ...(params.excludeAppointmentId
      ? {
          _id: {
            $ne: new mongoose.Types.ObjectId(params.excludeAppointmentId),
          },
        }
      : {}),
  };

  // Conflito de médico (todas as clínicas)
  if (params.doctorId) {
    const busy = await Appointment.countDocuments(
      { ...overlap, doctorId: new mongoose.Types.ObjectId(params.doctorId) },
      { session: params.session },
    );
    if (busy > 0) {
      if (!params.allowDoctorOverlap) return { ok: false, reason: 'doctor-busy' };
      return { ok: true, doctorOverlap: busy };
    }
  }

  // Capacidade da clínica
  const clinic = await Clinic.findById(params.clinicId)
    .select('maxConcurrentAppointments')
    .session(params.session ?? null);
  if (!clinic) return { ok: false, reason: 'clinic-full' };

  // Marcações em SIMULTÂNEO na janela (consultas seguidas não se somam)
  const overlapping = await Appointment.find({
    ...overlap,
    clinicId: new mongoose.Types.ObjectId(params.clinicId),
  })
    .select('startAt endAt')
    .session(params.session ?? null)
    .lean();
  const concurrent = peakConcurrent(
    overlapping.map(a => ({
      startMs: a.startAt.getTime(),
      endMs: a.endAt.getTime(),
    })),
    params.startAt.getTime(),
    params.endAt.getTime(),
  );
  if (concurrent >= clinic.maxConcurrentAppointments) {
    return { ok: false, reason: 'clinic-full' };
  }
  return { ok: true };
}
