// 📄 src/app/admin/faturacao/page.tsx
// =============================================================================
// CDC Clínicas — Admin/Receção: Faturação
// -----------------------------------------------------------------------------
// LISTAGEM dos documentos internos (espelhos Invoice): navegação mensal
// (?mes=YYYY-MM, padrão dos Relatórios), clínica (?clinic=) e estado
// (?estado=). Cada linha abre o detalhe com as linhas do documento.
//
// O CDC Clínicas NÃO é o emissor fiscal — o Moloni é (Sprint 4, pós-
// aprovação). Enquanto a conta não ativa, os checkouts ficam
// 'awaiting-emission': pagamento registado, documento certificado por
// emitir — o botão "emitir pendentes" pluga aqui quando o Moloni ligar.
//
// Filtro mensal por createdAt: o checkout cria o documento no momento do
// pagamento (createdAt ≈ paidAt no fluxo normal) e cobre uniformemente
// 'pending' (paidAt null) e anuladas.
// =============================================================================

import {
  LAST_DENTORAL_DAY,
  periodIncludesDay,
  transitionDocsToShow,
  transitionTotals,
} from '@/lib/transition-day';
import { billingSummary, type StatusAggRow } from '@/lib/billing-summary';
import { invoiceDueCents } from '@/lib/credit-notes';
import { defaultClinicForPost } from '@/lib/post-clinic';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Link from 'next/link';
import Invoice, { INVOICE_STATUS, type InvoiceStatus } from '@/models/Invoice';
import Patient from '@/models/Patient';
import User from '@/models/User';
import AuditLog from '@/models/AuditLog';
import Doctor from '@/models/Doctor';
import Procedure from '@/models/Procedure';
import LegacyInvoice from '@/models/LegacyInvoice';
import { patientSearchOr } from '@/lib/patient-search';
import mongoose from 'mongoose';
import {
  BILLING_PAGE_SIZE,
  LEGACY_PAGE_SIZE,
  billingPeriodDays,
  invoiceCandidatesFilter,
  invoiceDoctorCents,
  legacyDoctorCents,
  legacyOperatorKeys,
  pageWindow,
  parseBillingPeriod,
  parseLegacyDocQuery,
} from '@/lib/invoice-doctor';
import { getActiveClinics } from '@/models/Clinic';
import { lisbonToUtc } from '@/lib/availability';
import { formatCents } from '@/lib/commissions';
import { INVOICE_STATUS_LABEL } from '@/lib/labels';
import { paymentMethodsLabel } from '@/lib/checkout-payments';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Faturação' };

const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const STATUS_VARIANT: Record<InvoiceStatus, BadgeVariant> = {
  'awaiting-emission': 'warning',
  issued: 'success',
  pending: 'info',
  voided: 'danger',
};

function currentMesLisbon(): string {
  const p: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date())) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return `${p.year}-${p.month}`;
}

function shiftMonth(mes: string, delta: number): string {
  const [y, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function lisbonDateTime(d: Date): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Lisbon',
  }).format(d);
}

export default async function FaturacaoPage({
  searchParams,
}: {
  searchParams: Promise<{
    mes?: string;
    clinic?: string;
    estado?: string;
    // Parte 2 do primeiro dia (Victor, 02/12/2026, pontos 01 e 02)
    medico?: string;
    emitiu?: string;
    dia?: string;
    // Victor (04/12/2026): vários dias seguidos — "de dia 10 até dia 15"
    ate?: string;
    ano?: string;
    q?: string;
    // Auditoria 4 (03/12): páginas das faturas do CDC e do Dentoral
    pagina?: string;
    lpagina?: string;
  }>;
}) {
  const sp = await searchParams;
  const { mes: mesParam, clinic: clinicParam, estado } = sp;
  const session = await auth();
  if (!session?.user) return null;

  const mes = /^\d{4}-(0[1-9]|1[0-2])$/.test(mesParam ?? '')
    ? (mesParam as string)
    : (sp.dia || sp.ate || '').slice(0, 7).match(/^\d{4}-\d{2}$/)
      ? (sp.dia || sp.ate || '').slice(0, 7)
      : currentMesLisbon();
  // Parte 2/02: período por dia, mês ou ano
  const period = parseBillingPeriod({ dia: sp.dia, ate: sp.ate, mes, ano: sp.ano }, mes);
  const [periodFrom, periodTo] = billingPeriodDays(period);
  const start = lisbonToUtc(periodFrom, 0);
  const end = lisbonToUtc(periodTo, 0);
  const [y, m] = mes.split('-').map(Number);
  const monthText = `${MONTH_NAMES[m - 1].charAt(0).toUpperCase()}${MONTH_NAMES[m - 1].slice(1)} de ${y}`;
  const ptDay = (d: string) => d.split('-').reverse().join('/');
  // "De 10/12 a 15/12/2026" (o ano só uma vez quando é o mesmo)
  const rangeText = (from: string, to: string) =>
    from.slice(0, 4) === to.slice(0, 4)
      ? `De ${ptDay(from).slice(0, 5)} a ${ptDay(to)}`
      : `De ${ptDay(from)} a ${ptDay(to)}`;
  const mesLabel =
    period.kind === 'day'
      ? `Dia ${ptDay(period.day)}`
      : period.kind === 'range'
        ? rangeText(period.from, period.to)
        : period.kind === 'year'
          ? `Ano de ${period.year}`
          : monthText;
  // Dia / intervalo / ano escolhidos, para as ligações que mudam de clínica
  // ou de estado não voltarem à vista do mês
  const periodParams =
    period.kind === 'day'
      ? `&dia=${period.day}`
      : period.kind === 'range'
        ? `&dia=${period.from}&ate=${period.to}`
        : period.kind === 'year'
          ? `&ano=${period.year}`
          : '';
  // Parte 2/02: pesquisa de um documento (n.º ou paciente), em qualquer data
  const searchTerm = (sp.q ?? '').trim().slice(0, 60);

  const statusFilter = (INVOICE_STATUS as readonly string[]).includes(
    estado ?? '',
  )
    ? (estado as InvoiceStatus)
    : null;

  await dbConnect();
  const clinics = await getActiveClinics();
  const clinic =
    clinics.find(c => c.slug === clinicParam) ?? (await defaultClinicForPost(clinics));
  if (!clinic) return null;

  // Documentos do mês na clínica (índice {clinicId, status, paidAt} cobre
  // parcialmente; volume mensal por clínica é pequeno — createdAt chega)
  // Primeiro dia (Victor, 02/12/2026, ponto 17): "anulei faturas e não
  // aparecem em Anuladas". Em "Anulada" passa a contar o mês da ANULAÇÃO
  // (voidedAt) além do da emissão, e entram também as faturas com nota de
  // crédito parcial nesse mês (continuam emitidas, mas foram anuladas em
  // parte). Por baixo, avisa quando há documentos do filtro na outra clínica.
  const monthRange = { $gte: start, $lt: end };
  type InvoiceFilter = Parameters<typeof Invoice.countDocuments>[0];
  const invoiceFilter: Record<string, unknown> =
    statusFilter === 'voided'
      ? {
          $or: [
            { status: 'voided' as const, createdAt: monthRange },
            { status: 'voided' as const, voidedAt: monthRange },
            { 'creditNotes.createdAt': monthRange },
          ],
        }
      : {
          createdAt: monthRange,
          ...(statusFilter ? { status: statusFilter } : {}),
        };
  // Filtros de médico e de quem faturou (parte 2, 02/12) — auditoria 4
  // (03/12): passam a ir na PRÓPRIA consulta à base, antes da paginação.
  // Antes eram aplicados em memória depois de um corte de 500/2000 faturas e
  // podiam esconder documentos.
  const [allDoctors, staffUsers] = await Promise.all([
    Doctor.find({ active: true }).select('name').sort({ name: 1 }).lean(),
    User.find({ role: { $in: ['admin', 'receptionist'] }, status: 'active' })
      .select('name')
      .sort({ name: 1 })
      .lean(),
  ]);
  const doctorFilter = allDoctors.some(d => String(d._id) === sp.medico)
    ? (sp.medico as string)
    : null;
  const issuerFilter = /^[0-9a-fA-F]{24}$/.test(sp.emitiu ?? '') ? (sp.emitiu as string) : null;
  // Parte 2/02: com pesquisa, procura em qualquer data (n.º do documento ou
  // paciente), também nos documentos do Dentoral
  const searchPatientIds = searchTerm
    ? (
        await Patient.find({ $or: patientSearchOr(searchTerm) })
          .select('_id')
          .limit(200)
          .lean()
      ).map(p => p._id)
    : [];
  const searchEsc = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Faturas do CDC: coleção pequena (desde 02/12); o n.º do Moloni procura-se
  // pelo início ("COL2026/1…") ou por qualquer parte, com índice de clínica
  const searchFilter: Record<string, unknown> | null = searchTerm
    ? {
        $or: [
          { moloniDocumentNumber: { $regex: searchEsc, $options: 'i' } },
          ...(searchPatientIds.length ? [{ patientId: { $in: searchPatientIds } }] : []),
        ],
        ...(statusFilter ? { status: statusFilter } : {}),
      }
    : null;
  const issuerPart: Record<string, unknown> = issuerFilter
    ? { issuedByUserId: new mongoose.Types.ObjectId(issuerFilter) }
    : {};
  // Atos do médico nas faturas do filtro (auditoria de desempenho, 04/12).
  // Antes: todos os atos do médico com invoiceId ≠ null — lia o histórico
  // inteiro do médico em procedures (explain em produção: 44 211 documentos
  // lidos para 0 devolvidos, 2,2 s) e perdia as faturas anuladas cujos atos
  // voltaram à cobrança (invoiceId passa a null). Agora parte das faturas do
  // período/pesquisa (todas as clínicas, por causa do aviso da outra clínica)
  // e confirma o médico de cada ato pelo _id. Mesma regra: a fatura entra se
  // tiver pelo menos uma linha de um ato desse médico.
  const doctorProcIds = doctorFilter
    ? await (async () => {
        const candidateIds = await Invoice.distinct(
          'lines.procedureId',
          invoiceCandidatesFilter(
            clinics.map(c => c._id),
            searchFilter ?? invoiceFilter,
            issuerPart,
          ) as unknown as InvoiceFilter,
        );
        if (!candidateIds.length) return [];
        return (
          await Procedure.find({ _id: { $in: candidateIds }, doctorId: doctorFilter })
            .select('_id')
            .lean()
        ).map(p => p._id);
      })()
    : [];
  const extraFilter: Record<string, unknown> = {
    ...issuerPart,
    ...(doctorFilter ? { 'lines.procedureId': { $in: doctorProcIds } } : {}),
  };
  const fullFilter = (clinicId: unknown): Record<string, unknown> => {
    const base = searchFilter ?? invoiceFilter;
    // `base` pode ter o seu próprio $or (anuladas, pesquisa): junta-se com $and
    return Object.keys(extraFilter).length
      ? { clinicId, $and: [base, extraFilter] }
      : { clinicId, ...base };
  };

  // Documentos do Dentoral (só com pesquisa): número → { clinicId, number }
  // (+ série/tipo), paciente → { patientId }; nunca regex em displayNumber
  const legacyQuery = searchTerm ? parseLegacyDocQuery(searchTerm) : null;
  const legacyOr: Record<string, unknown>[] = [
    ...(legacyQuery
      ? [
          {
            number: legacyQuery.number,
            ...(legacyQuery.series ? { series: legacyQuery.series } : {}),
          },
        ]
      : []),
    ...(searchPatientIds.length ? [{ patientId: { $in: searchPatientIds } }] : []),
  ];
  const legacyFilter: Record<string, unknown> | null =
    searchTerm && legacyOr.length
      ? {
          clinicId: clinic._id,
          $or: legacyOr,
          ...(doctorFilter
            ? { 'lines.doctorId': new mongoose.Types.ObjectId(doctorFilter) }
            : {}),
        }
      : null;

  // 19a (Victor A5): faturas do Dentoral de 01/12 (último dia no Dentoral)
  // entram na Faturação de dezembro e nos totais — lib/transition-day
  const showTransition =
    !searchTerm && !statusFilter && !issuerFilter && periodIncludesDay(periodFrom, periodTo);
  const transitionDocs = showTransition
    ? transitionDocsToShow(
        await LegacyInvoice.find({
          clinicId: clinic._id,
          issuedAt: {
            $gte: lisbonToUtc(LAST_DENTORAL_DAY, 0),
            $lt: lisbonToUtc(LAST_DENTORAL_DAY, 24 * 60),
          },
          voided: false,
          ...(doctorFilter ? { 'lines.doctorId': new mongoose.Types.ObjectId(doctorFilter) } : {}),
        })
          .select('patientId legacyId displayNumber docTypeName kind series number issuedAt totalCents paidCents voided lines issuedByLegacyOperator relatedLegacyIds cdcPayments cdcResolved')
          .sort({ issuedAt: 1 })
          .lean(),
      )
    : [];
  const transition = transitionTotals(transitionDocs);

  const [totalCount, statusAgg, doctorAgg, otherClinicCounts, legacyTotalSearch] = await Promise.all([
    Invoice.countDocuments(fullFilter(clinic._id) as unknown as InvoiceFilter),
    // Totais por estado de TODO o conjunto filtrado (não só da página)
    Invoice.aggregate<StatusAggRow>([
      { $match: fullFilter(clinic._id) },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          cents: { $sum: '$totalCents' },
          // Victor, 07/12: o que já foi pago (paidCents null ⇒ pago na totalidade)
          paid: { $sum: { $ifNull: ['$paidCents', '$totalCents'] } },
        },
      },
    ]),
    // Só as linhas do médico escolhido, tal como foram faturadas
    doctorFilter
      ? Invoice.aggregate<{ _id: null; cents: number }>([
          // faturado = todos os documentos não anulados (também os pagos em parte)
          { $match: { ...fullFilter(clinic._id), status: { $ne: 'voided' } } },
          { $unwind: '$lines' },
          { $match: { 'lines.procedureId': { $in: doctorProcIds } } },
          { $group: { _id: null, cents: { $sum: '$lines.priceCents' } } },
        ])
      : Promise.resolve([] as { _id: null; cents: number }[]),
    Promise.all(
      clinics
        .filter(c => String(c._id) !== String(clinic._id))
        .map(async c => ({
          slug: c.slug,
          name: c.name,
          count: await Invoice.countDocuments(fullFilter(c._id) as unknown as InvoiceFilter),
        })),
    ),
    legacyFilter ? LegacyInvoice.countDocuments(legacyFilter) : Promise.resolve(0),
  ]);
  const pg = pageWindow(totalCount, sp.pagina, BILLING_PAGE_SIZE);
  const legacyTotal = showTransition ? transitionDocs.length : legacyTotalSearch;
  const lpg = pageWindow(legacyTotal, sp.lpagina, LEGACY_PAGE_SIZE);
  const [invoices, legacyFoundSearch] = await Promise.all([
    Invoice.find(fullFilter(clinic._id) as unknown as InvoiceFilter)
      .sort({ createdAt: -1 })
      .skip(pg.skip)
      .limit(BILLING_PAGE_SIZE)
      .lean(),
    legacyFilter
      ? LegacyInvoice.find(legacyFilter)
          .select('patientId displayNumber docTypeName kind series number issuedAt totalCents paidCents voided lines issuedByLegacyOperator')
          .sort({ issuedAt: -1 })
          .skip(lpg.skip)
          .limit(LEGACY_PAGE_SIZE)
          .lean()
      : Promise.resolve([]),
  ]);
  const legacyFoundRaw = showTransition ? transitionDocs : legacyFoundSearch;
  // O tipo escrito ("FT 156") afina por cima do número
  const legacyFound = legacyQuery?.kind
    ? legacyFoundRaw.filter(
        l =>
          l.number !== legacyQuery.number ||
          l.displayNumber.toUpperCase().startsWith(`${legacyQuery.kind} `),
      )
    : legacyFoundRaw;

  // Parte 2/01 e 02: médico de cada ato faturado — a fatura aparece no
  // filtro de um médico se tiver pelo menos uma linha dele, e o "valor do
  // médico" é a soma só dessas linhas
  const procIdsAll = invoices.flatMap(i => (i.lines ?? []).map(l => l.procedureId));
  const procDocs = procIdsAll.length
    ? await Procedure.find({ _id: { $in: procIdsAll } }).select('doctorId createdByUserId').lean()
    : [];
  const doctorOfProcedure = new Map(
    procDocs.map(pr => [String(pr._id), pr.doctorId ? String(pr.doctorId) : null]),
  );
  const doctorCentsByInvoice = new Map(
    invoices.map(i => [String(i._id), invoiceDoctorCents(i.lines ?? [], doctorOfProcedure)]),
  );
  // Auditoria 4: quem REGISTOU cada ato (utilizador), quando não foi a conta
  // do próprio médico do ato. Atos antigos não têm este dado: não se mostra.
  const creatorIds = [
    ...new Set(procDocs.map(p => (p.createdByUserId ? String(p.createdByUserId) : '')).filter(Boolean)),
  ];
  const creators = creatorIds.length
    ? await User.find({ _id: { $in: creatorIds } }).select('name doctorId').lean()
    : [];
  const creatorById = new Map(creators.map(u => [String(u._id), u]));
  const procById = new Map(procDocs.map(p => [String(p._id), p]));
  const otherRegistrarsOf = (inv: { lines?: { procedureId: unknown }[] | null }) => [
    ...new Set(
      (inv.lines ?? [])
        .map(l => procById.get(String(l.procedureId)))
        .filter(p => p?.createdByUserId)
        .map(p => {
          const u = creatorById.get(String(p!.createdByUserId));
          if (!u) return '';
          return u.doctorId && String(u.doctorId) === String(p!.doctorId) ? '' : (u.name as string);
        })
        .filter(Boolean),
    ),
  ];
  const doctorNameById = new Map(allDoctors.map(d => [String(d._id), d.name]));
  // Médicos fora da lista dos ativos (ex.: inativos) nas faturas do CDC e
  // nas linhas dos documentos do Dentoral; operadores do Dentoral
  const legacyLineDoctorIds = legacyFound.flatMap(l =>
    (l.lines ?? []).map(x => (x.doctorId ? String(x.doctorId) : '')).filter(Boolean),
  );
  const missingDoctorIds = [
    ...new Set(
      [...doctorOfProcedure.values(), ...legacyLineDoctorIds].filter(
        (id): id is string => !!id && !doctorNameById.has(id),
      ),
    ),
  ];
  if (missingDoctorIds.length) {
    for (const d of await Doctor.find({ _id: { $in: missingDoctorIds } }).select('name').lean())
      doctorNameById.set(String(d._id), d.name);
  }
  const operatorKeys = legacyFound
    .map(l => legacyOperatorKeys(clinic.slug, l.issuedByLegacyOperator))
    .filter((k): k is NonNullable<typeof k> => k != null);
  const operatorDoctors = operatorKeys.length
    ? await Doctor.find({
        $or: [
          { legacyId: { $in: operatorKeys.map(k => k.legacyId) } },
          ...(clinic.slug === 'buraca'
            ? [{ 'legacyData.buraca.codigo': { $in: operatorKeys.map(k => k.buracaCode) } }]
            : []),
        ],
      })
        .select('name legacyId legacyData')
        .lean()
    : [];
  const operatorLabel = (op: unknown): string | null => {
    const k = legacyOperatorKeys(clinic.slug, op as string | null);
    if (!k) return null;
    const d = operatorDoctors.find(
      x =>
        x.legacyId === k.legacyId ||
        (k.buracaCode != null &&
          Number((x.legacyData as { buraca?: { codigo?: unknown } } | null)?.buraca?.codigo) === k.buracaCode),
    );
    // Sem correspondência: fica o código do Dentoral, sem inventar nome
    return d ? d.name : `operador n.º ${String(op)} do Dentoral`;
  };
  const legacyDoctorsOf = (l: (typeof legacyFound)[number]) =>
    [...new Set((l.lines ?? []).map(x => (x.doctorId ? String(x.doctorId) : '')))]
      .map(id => (id ? (doctorNameById.get(id) ?? '—') : 'Sem médico'))
      .join(' + ') || '—';
  const doctorsOf = (invId: string) =>
    [...(doctorCentsByInvoice.get(invId)?.keys() ?? [])]
      .map(id => (id ? (doctorNameById.get(id) ?? '—') : 'Sem médico'))
      .join(' + ') || '—';
  const doctorCentsOf = (invId: string) =>
    doctorFilter ? (doctorCentsByInvoice.get(invId)?.get(doctorFilter) ?? 0) : 0;
  const otherClinicsWithDocs = otherClinicCounts.filter(c => c.count > 0);

  const patientIds = [
    ...new Set([
      ...invoices.map(i => String(i.patientId)),
      ...legacyFound.map(l => String(l.patientId)),
    ]),
  ];
  const patients = patientIds.length
    ? await Patient.find({ _id: { $in: patientIds } })
        .select('name processNumber')
        .lean()
    : [];
  const patientById = new Map(patients.map(p => [String(p._id), p]));

  // 6.ª ronda/11: utilizador de cada ação. Emissão = issuedByUserId;
  // anulação = voidedByUserId (documentos anulados antes desta ronda não o
  // têm — vai-se buscar ao registo de auditoria).
  const voidedWithoutUser = invoices
    .filter(i => i.status === 'voided' && !i.voidedByUserId)
    .map(i => i._id);
  const voidLogs = voidedWithoutUser.length
    ? await AuditLog.find({
        entityType: 'Invoice',
        action: 'invoice-void',
        entityId: { $in: voidedWithoutUser },
      })
        .select('entityId userId')
        .lean()
    : [];
  const voidUserByInvoice = new Map(
    voidLogs.map(l => [String(l.entityId), l.userId ? String(l.userId) : '']),
  );
  const voiderOf = (i: (typeof invoices)[number]): string | null =>
    i.voidedByUserId
      ? String(i.voidedByUserId)
      : voidUserByInvoice.get(String(i._id)) || null;
  const userIds = [
    ...new Set(
      invoices.flatMap(i => [
        String(i.issuedByUserId),
        voiderOf(i) ?? '',
        ...(i.payments ?? []).map(pm => String(pm.receivedByUserId ?? '')),
      ]),
    ),
  ].filter(Boolean);
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } })
        .select('name')
        .lean()
    : [];
  const userName = new Map(users.map(u => [String(u._id), u.name]));

  // Totais do conjunto filtrado + repartição por estado (anuladas fora do
  // total cobrado — dinheiro devolvido não é receita)
  // Victor, 07/12: faturado, recebido e por receber (lib/billing-summary)
  const summary = billingSummary(statusAgg);
  const { byStatus } = summary;
  // + faturas do Dentoral de 01/12 quando o período o inclui (19a)
  const collectedCents = summary.billedCents + transition.billedCents;
  const receivedCents = summary.receivedCents + transition.receivedCents;
  const dueCents = summary.dueCents + transition.dueCents;
  // Parte 2/01: só as linhas do médico escolhido (todo o conjunto filtrado)
  const doctorCollectedCents =
    (doctorAgg[0]?.cents ?? 0) +
    (doctorFilter
      ? transitionDocs
          .filter(d => d.kind !== 'NC')
          .reduce((a, d) => a + legacyDoctorCents(d.lines ?? [], doctorFilter), 0)
      : 0);

  const qs = (over: Partial<{ mes: string; estado: string | null }>) => {
    const params = new URLSearchParams();
    params.set('clinic', clinic.slug);
    params.set('mes', over.mes ?? mes);
    const e = over.estado === undefined ? statusFilter : over.estado;
    if (e) params.set('estado', e);
    // os filtros de médico e de quem faturou acompanham a navegação; o dia,
    // o ano e a pesquisa não (mudar de mês volta à vista do mês)
    if (doctorFilter) params.set('medico', doctorFilter);
    if (issuerFilter) params.set('emitiu', issuerFilter);
    if (over.mes === undefined && period.kind === 'day') params.set('dia', period.day);
    if (over.mes === undefined && period.kind === 'range') {
      params.set('dia', period.from);
      params.set('ate', period.to);
    }
    if (over.mes === undefined && period.kind === 'year') params.set('ano', period.year);
    if (over.mes === undefined && searchTerm) params.set('q', searchTerm);
    return `/admin/faturacao?${params.toString()}`;
  };
  // Auditoria 4: ligações de página mantêm todos os filtros atuais
  const pageHref = (key: 'pagina' | 'lpagina', n: number) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === 'string' && v) params.set(k, v);
    params.set('clinic', clinic.slug);
    params.set(key, String(n));
    return `/admin/faturacao?${params.toString()}`;
  };
  const pagerStyle: React.CSSProperties = {
    display: 'flex',
    gap: 12,
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: '10px 14px',
    fontSize: '13px',
    color: '#6A7186',
  };
  const yearOptions = Array.from(
    { length: Number(currentMesLisbon().slice(0, 4)) - 2025 },
    (_, i) => String(2026 + i),
  );
  const filterField: React.CSSProperties = {
    border: '1px solid #D8DEEF',
    borderRadius: 8,
    padding: '6px 8px',
    fontSize: '13px',
    color: '#1B2A6B',
    backgroundColor: '#FFFFFF',
  };

  const pillStyle = (active: boolean) =>
    ({
      padding: '6px 12px',
      borderRadius: '999px',
      fontSize: '13px',
      fontWeight: 600,
      textDecoration: 'none',
      backgroundColor: active ? '#2743A6' : '#FFFFFF',
      color: active ? '#FFFFFF' : '#454C63',
      border: active ? '1px solid #2743A6' : '1px solid #E4E8F2',
    }) as const;

  return (
    <div
      style={{
        padding: '24px',
        display: 'flex',
        flexDirection: 'column',
        gap: '18px',
      }}
    >
      {/* Cabeçalho + clínica */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: '20px',
              fontWeight: 700,
              color: '#1C2233',
            }}
          >
            Faturação
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6A7186' }}>
            Documentos do balcão. A emissão fiscal certificada ativa com o
            Moloni — pendentes ficam «Aguarda emissão».
          </p>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '8px' }}>
          {clinics.map(c => (
            <Link
              key={c.slug}
              href={`/admin/faturacao?clinic=${c.slug}&mes=${mes}${statusFilter ? `&estado=${statusFilter}` : ''}${periodParams}`}
              style={pillStyle(c.slug === clinic.slug)}
            >
              {c.name}
            </Link>
          ))}
        </div>
      </div>

      {/* Navegação mensal (padrão dos Relatórios) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <Link href={qs({ mes: shiftMonth(mes, -1) })} style={pillStyle(false)}>
          ‹
        </Link>
        <span style={{ fontSize: '15px', fontWeight: 700, color: '#1B2A6B', whiteSpace: 'nowrap' }}>
          {mesLabel}
        </span>
        <Link href={qs({ mes: shiftMonth(mes, 1) })} style={pillStyle(false)}>
          ›
        </Link>
        {mes !== currentMesLisbon() && (
          <Link href={qs({ mes: currentMesLisbon() })} style={pillStyle(false)}>
            Mês atual
          </Link>
        )}

        {/* Filtro de estado */}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
          <Link href={qs({ estado: null })} style={pillStyle(!statusFilter)}>
            Todos
          </Link>
          {INVOICE_STATUS.map(s => (
            <Link
              key={s}
              href={qs({ estado: s })}
              style={pillStyle(statusFilter === s)}
            >
              {INVOICE_STATUS_LABEL[s]}
            </Link>
          ))}
        </div>
      </div>

      {/* Parte 2 (Victor, 02/12/2026, pontos 01 e 02): filtros por médico,
          dia, ano, quem faturou, e pesquisa de um documento em qualquer data
          (CDC e Dentoral) para a 2.ª via */}
      <form
        method='get'
        action='/admin/faturacao'
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          padding: '12px 16px',
          display: 'flex',
          gap: 12,
          flexWrap: 'wrap',
          alignItems: 'flex-end',
        }}
      >
        <input type='hidden' name='clinic' value={clinic.slug} />
        <input type='hidden' name='mes' value={mes} />
        {statusFilter && <input type='hidden' name='estado' value={statusFilter} />}
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Médico do ato
          <br />
          <select name='medico' defaultValue={doctorFilter ?? ''} style={{ ...filterField, minWidth: 200 }}>
            <option value=''>Todos</option>
            {allDoctors.map(d => (
              <option key={String(d._id)} value={String(d._id)}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Faturou
          <br />
          <select name='emitiu' defaultValue={issuerFilter ?? ''} style={{ ...filterField, minWidth: 160 }}>
            <option value=''>Todos</option>
            {staffUsers.map(u => (
              <option key={String(u._id)} value={String(u._id)}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        {/* Victor (04/12/2026): um dia ou vários dias seguidos. Só «Dia» →
            esse dia (como antes); «Dia» + «Até» → do primeiro ao último,
            os dois incluídos */}
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Dia (ou de)
          <br />
          <input
            type='date'
            name='dia'
            defaultValue={period.kind === 'day' ? period.day : period.kind === 'range' ? period.from : ''}
            style={filterField}
          />
        </label>
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Até (opcional)
          <br />
          <input
            type='date'
            name='ate'
            defaultValue={period.kind === 'range' ? period.to : ''}
            style={filterField}
          />
        </label>
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Ano inteiro
          <br />
          <select name='ano' defaultValue={period.kind === 'year' ? period.year : ''} style={filterField}>
            <option value=''>—</option>
            {yearOptions.map(yy => (
              <option key={yy} value={yy}>
                {yy}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Procurar documento (n.º ou paciente, qualquer data)
          <br />
          <input
            type='search'
            name='q'
            defaultValue={searchTerm}
            placeholder='Ex.: COL2026/15 ou nome / n.º do paciente'
            style={{ ...filterField, minWidth: 260 }}
          />
        </label>
        <button
          type='submit'
          style={{ ...filterField, padding: '8px 18px', backgroundColor: '#2743A6', color: '#FFFFFF', fontWeight: 700, border: 'none', cursor: 'pointer', boxShadow: '0 1px 2px rgba(16, 24, 40, 0.1)' }}
        >
          Filtrar
        </button>
        {(doctorFilter || issuerFilter || period.kind !== 'month' || searchTerm) && (
          <Link
            href={`/admin/faturacao?clinic=${clinic.slug}&mes=${mes}`}
            style={{ fontSize: '13px', color: '#2743A6', fontWeight: 600, alignSelf: 'center' }}
          >
            Limpar
          </Link>
        )}
      </form>
      {searchTerm && (
        <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>
          Pesquisa «{searchTerm}» em todas as datas desta clínica. Para a 2.ª via
          de um documento do CDC, abra o documento e use «Imprimir» (é o mesmo PDF
          certificado do Moloni, não se emite nada de novo).
        </p>
      )}

      {otherClinicsWithDocs.length > 0 && (
        <p
          style={{
            margin: 0,
            padding: '8px 12px',
            borderRadius: 10,
            backgroundColor: '#FFF8E6',
            border: '1px solid #F2D48A',
            fontSize: '13px',
            color: '#7A5A00',
          }}
        >
          Também há documentos deste filtro neste período noutra clínica:{' '}
          {otherClinicsWithDocs.map((c, i) => (
            <span key={c.slug}>
              {i > 0 ? ' · ' : ''}
              <Link
                href={`/admin/faturacao?clinic=${c.slug}&mes=${mes}${statusFilter ? `&estado=${statusFilter}` : ''}${periodParams}`}
                style={{ color: '#2743A6', fontWeight: 700 }}
              >
                {c.name} ({c.count})
              </Link>
            </span>
          ))}
        </p>
      )}

      {/* Resumo do conjunto filtrado */}
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            padding: '14px 18px',
            minWidth: 180,
          }}
        >
          {/* Pedidos de 04/12 (19c): nomes que não deixam dúvida — é o total
              faturado, não a comissão */}
          <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
            Faturado
          </p>
          <p
            style={{
              margin: '2px 0 0',
              fontSize: '20px',
              fontWeight: 700,
              color: '#1B2A6B',
            }}
          >
            {formatCents(collectedCents)}
          </p>
          <p style={{ margin: '2px 0 0', fontSize: '11px', color: '#6A7186' }}>
            {doctorFilter
              ? 'Total das faturas onde o médico tem atos (sem anuladas)'
              : 'Total dos documentos emitidos (sem anulados)'}
          </p>
        </div>
        {[
          {
            label: 'Recebido',
            cents: receivedCents,
            hint: 'O que já foi pago nestes documentos',
            color: '#1E7A46',
          },
          {
            label: 'Por receber',
            cents: dueCents,
            hint: 'O que falta pagar (pagamentos por regularizar)',
            color: dueCents > 0 ? '#B42318' : '#1B2A6B',
          },
        ].map(c => (
          <div
            key={c.label}
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #EEF1F8',
              borderRadius: '14px',
              padding: '14px 18px',
              minWidth: 180,
            }}
          >
            <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
              {c.label}
            </p>
            <p
              style={{
                margin: '2px 0 0',
                fontSize: '20px',
                fontWeight: 700,
                color: c.color,
              }}
            >
              {formatCents(c.cents)}
            </p>
            <p style={{ margin: '2px 0 0', fontSize: '11px', color: '#6A7186' }}>
              {c.hint}
            </p>
          </div>
        ))}
        {doctorFilter && (
          <div
            style={{
              backgroundColor: '#F5F8FF',
              border: '1px solid #C9D4FF',
              borderRadius: '14px',
              padding: '14px 18px',
              minWidth: 200,
            }}
          >
            <p style={{ margin: 0, fontSize: '12px', color: '#2743A6' }}>
              Faturado pelo médico ({doctorNameById.get(doctorFilter)})
            </p>
            <p style={{ margin: '2px 0 0', fontSize: '20px', fontWeight: 700, color: '#1B2A6B' }}>
              {formatCents(doctorCollectedCents)}
            </p>
            <p style={{ margin: '2px 0 0', fontSize: '11px', color: '#6A7186' }}>
              Só os atos dele, tal como foram faturados — não é a comissão
            </p>
          </div>
        )}
        {[...byStatus.entries()].map(([s, v]) => (
          <div
            key={s}
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #EEF1F8',
              borderRadius: '14px',
              padding: '14px 18px',
              minWidth: 160,
            }}
          >
            <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
              {INVOICE_STATUS_LABEL[s]}
            </p>
            <p
              style={{
                margin: '2px 0 0',
                fontSize: '16px',
                fontWeight: 700,
                color: '#1C2233',
              }}
            >
              {v.count} · {formatCents(v.cents)}
              {v.dueOnly && (
                <span style={{ fontSize: '12px', fontWeight: 600, color: '#B42318' }}>
                  {' '}
                  em dívida
                </span>
              )}
            </p>
          </div>
        ))}
      </div>

      {/* Tabela */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #EEF1F8',
          borderRadius: '14px',
          overflow: 'hidden',
        }}
      >
        <div className='cdc-table-scroll'>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ backgroundColor: '#F8F9FD' }}>
                {[
                  'Data',
                  'Documento',
                  'Paciente',
                  'Médico do ato',
                  'Faturou',
                  'Meio',
                  'Total',
                  'Estado',
                ].map((h, i) => (
                  <th
                    key={i}
                    style={{
                      textAlign: i >= 6 ? 'right' : 'left',
                      padding: '10px 14px',
                      fontSize: '12px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.4px',
                      color: '#6A7186',
                      borderBottom: '1px solid #EEF1F8',
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 && (
                <tr>
                  <td
                    colSpan={8}
                    style={{
                      padding: '28px 14px',
                      textAlign: 'center',
                      fontSize: '14px',
                      color: '#6A7186',
                    }}
                  >
                    Sem documentos neste período.
                  </td>
                </tr>
              )}
              {invoices.map(inv => {
                const p = patientById.get(String(inv.patientId));
                const when = (inv.paidAt ?? inv.createdAt) as Date;
                return (
                  <tr
                    key={String(inv._id)}
                    style={{ borderBottom: '1px solid #F4F6FB' }}
                  >
                    <td
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        color: '#454C63',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {lisbonDateTime(when)}
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <Link
                        href={`/admin/faturacao/${String(inv._id)}`}
                        style={{
                          fontSize: '14px',
                          fontWeight: 600,
                          color: '#2743A6',
                          textDecoration: 'none',
                        }}
                      >
                        {inv.moloniDocumentNumber ??
                          `Interno #${String(inv._id).slice(-6).toUpperCase()}`}
                      </Link>
                    </td>
                    <td
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        color: '#454C63',
                      }}
                    >
                      {p?.name ?? 'Paciente removido'}
                    </td>
                    <td
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        color: '#454C63',
                      }}
                    >
                      {doctorsOf(String(inv._id))}
                      {otherRegistrarsOf(inv).length > 0 && (
                        <span style={{ display: 'block', fontSize: '11px', color: '#6A7186' }}>
                          Registado por: {otherRegistrarsOf(inv).join(', ')}
                        </span>
                      )}
                    </td>
                    <td
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        color: '#454C63',
                      }}
                    >
                      {userName.get(String(inv.issuedByUserId)) ?? '—'}
                      {(() => {
                        // Quem recebeu cada pagamento, quando não foi quem faturou
                        const issuer = String(inv.issuedByUserId);
                        const others = [
                          ...new Set(
                            (inv.payments ?? [])
                              .map(pm => String(pm.receivedByUserId ?? ''))
                              .filter(id => id && id !== issuer),
                          ),
                        ];
                        return others.length ? (
                          <span style={{ display: 'block', fontSize: '11px', color: '#6A7186' }}>
                            Recebeu: {others.map(id => userName.get(id) ?? '—').join(', ')}
                          </span>
                        ) : null;
                      })()}
                      {inv.status === 'voided' && (
                        <span
                          style={{
                            display: 'block',
                            fontSize: '11px',
                            fontWeight: 600,
                            color: '#B3261E',
                          }}
                        >
                          Anulou: {userName.get(voiderOf(inv) ?? '') ?? '—'}
                          {inv.voidedAt
                            ? ` · ${lisbonDateTime(inv.voidedAt as Date)}`
                            : ''}
                        </span>
                      )}
                      {inv.status !== 'voided' &&
                        (inv.creditNotes ?? []).length > 0 && (
                          <span
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              fontWeight: 600,
                              color: '#B54708',
                            }}
                          >
                            Nota de crédito parcial
                          </span>
                        )}
                    </td>
                    <td
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        color: '#454C63',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {paymentMethodsLabel(inv)}
                    </td>
                    <td
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        fontWeight: 700,
                        color: '#1C2233',
                        textAlign: 'right',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {formatCents(inv.totalCents)}
                      {doctorFilter &&
                        doctorCentsOf(String(inv._id)) !== inv.totalCents && (
                          <span
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              fontWeight: 600,
                              color: '#2743A6',
                            }}
                          >
                            do médico {formatCents(doctorCentsOf(String(inv._id)))}
                          </span>
                        )}
                      {/* Fase 5C: saldo em dívida (pagamento parcial) */}
                      {invoiceDueCents(inv) > 0 &&
                        inv.paidCents != null && (
                          <span
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              fontWeight: 600,
                              color: '#B3261E',
                            }}
                          >
                            em dívida{' '}
                            {formatCents(invoiceDueCents(inv))}
                          </span>
                        )}
                    </td>
                    <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                      <Badge variant={STATUS_VARIANT[inv.status]}>
                        {INVOICE_STATUS_LABEL[inv.status]}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Auditoria 4: paginação (antes cortava em 500/2000 sem avisar) */}
      {totalCount > 0 && (
        <div style={pagerStyle}>
          <span>
            {pg.from}–{pg.to} de {totalCount} {totalCount === 1 ? 'documento' : 'documentos'}
          </span>
          {pg.page > 1 && (
            <Link href={pageHref('pagina', pg.page - 1)} style={{ color: '#2743A6', fontWeight: 600 }}>
              ← Anteriores
            </Link>
          )}
          {pg.page < pg.pages && (
            <Link href={pageHref('pagina', pg.page + 1)} style={{ color: '#2743A6', fontWeight: 600 }}>
              Seguintes →
            </Link>
          )}
        </div>
      )}

      {/* Parte 2/02: documentos do Dentoral encontrados pela pesquisa;
          19a: e as faturas do Dentoral de 01/12 quando o período o inclui */}
      {(searchTerm || showTransition) && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #EEF1F8',
            borderRadius: '14px',
            padding: '14px 18px',
          }}
        >
          <p style={{ margin: '0 0 6px', fontSize: '14px', fontWeight: 700, color: '#1B2A6B' }}>
            {showTransition
              ? `Faturas do Dentoral de 01/12/2026 (último dia no Dentoral) — ${transitionDocs.length} documentos, incluídas nos totais acima`
              : 'Documentos do Dentoral (até 01/12/2026)'}
          </p>
          <p style={{ margin: '0 0 10px', fontSize: '12px', color: '#6A7186' }}>
            Foram emitidos pelo Dentoral, por isso a 2.ª via certificada imprime-se no
            Dentoral. Aqui fica o número, a data e o valor para o encontrar lá; o
            detalhe está na ficha do paciente → Conta-corrente → Histórico Dentoral.
            {doctorFilter
              ? ` Só os documentos com linhas de ${doctorNameById.get(doctorFilter) ?? 'este médico'}.`
              : ''}
          </p>
          {showTransition && (
            <p style={{ margin: '0 0 10px', fontSize: '12px', color: '#6A7186' }}>
              Os recibos de dívidas antigas do Dentoral não entram aqui (controlo manual).
              Faturado {formatCents(transition.billedCents)} · recebido{' '}
              {formatCents(transition.receivedCents)} · por receber {formatCents(transition.dueCents)}.
            </p>
          )}
          {legacyFound.length === 0 ? (
            <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>Nenhum documento do Dentoral encontrado.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {['Data', 'Documento', 'Paciente', 'Médico do ato', 'Emitido por (Dentoral)', 'Total'].map((h, i) => (
                    <th
                      key={h}
                      style={{
                        textAlign: i === 5 ? 'right' : 'left',
                        padding: '6px 10px',
                        fontSize: '12px',
                        color: '#6A7186',
                        borderBottom: '1px solid #EEF1F8',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {legacyFound.map(l => {
                  const lp = patientById.get(String(l.patientId));
                  return (
                    <tr key={String(l._id)} style={{ borderBottom: '1px solid #F4F6FB' }}>
                      <td style={{ padding: '6px 10px', fontSize: '13px', whiteSpace: 'nowrap' }}>
                        {lisbonDateTime(l.issuedAt as Date)}
                      </td>
                      <td style={{ padding: '6px 10px', fontSize: '13px' }}>
                        {l.docTypeName} {l.displayNumber}
                        {l.voided ? ' · anulado' : ''}
                      </td>
                      <td style={{ padding: '6px 10px', fontSize: '13px' }}>
                        <Link
                          href={`/admin/pacientes/${String(l.patientId)}?tab=conta`}
                          style={{ color: '#2743A6', textDecoration: 'none' }}
                        >
                          {lp?.name ?? '—'}
                        </Link>
                      </td>
                      <td style={{ padding: '6px 10px', fontSize: '13px' }}>
                        {legacyDoctorsOf(l)}
                      </td>
                      <td style={{ padding: '6px 10px', fontSize: '13px', color: '#454C63' }}>
                        {/* Só o que o Dentoral guardou; sem dado fica "—" */}
                        {operatorLabel(l.issuedByLegacyOperator) ?? '—'}
                      </td>
                      <td style={{ padding: '6px 10px', fontSize: '13px', textAlign: 'right' }}>
                        {formatCents(l.totalCents)}
                        {doctorFilter && (
                          <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#2743A6' }}>
                            do médico {formatCents(legacyDoctorCents(l.lines ?? [], doctorFilter))}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {legacyTotal > LEGACY_PAGE_SIZE && (
            <div style={pagerStyle}>
              <span>
                {lpg.from}–{lpg.to} de {legacyTotal} documentos do Dentoral
              </span>
              {lpg.page > 1 && (
                <Link href={pageHref('lpagina', lpg.page - 1)} style={{ color: '#2743A6', fontWeight: 600 }}>
                  ← Anteriores
                </Link>
              )}
              {lpg.page < lpg.pages && (
                <Link href={pageHref('lpagina', lpg.page + 1)} style={{ color: '#2743A6', fontWeight: 600 }}>
                  Seguintes →
                </Link>
              )}
            </div>
          )}
          {searchTerm && !legacyQuery && searchPatientIds.length === 0 && (
            <p style={{ margin: '8px 0 0', fontSize: '12px', color: '#6A7186' }}>
              Para os documentos do Dentoral, escreva o número (ex.: «FT CL/156» ou «156») ou o nome / n.º do paciente.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
