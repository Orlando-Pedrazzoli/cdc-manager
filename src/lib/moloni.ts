// 📄 src/lib/moloni.ts
// =============================================================================
// CDC Clínicas — Cliente Moloni (faturação certificada AT) — Fase 7A
// -----------------------------------------------------------------------------
// API v1 (https://www.moloni.pt/dev): OAuth "password grant" com a app de
// developer da clínica; chamadas POST JSON a /v1/{modulo}/{acao}/.
// Tudo por variáveis de ambiente — sem elas, `isMoloniConfigured()` = false e
// o CDC Clínicas continua a funcionar como hoje ('awaiting-emission').
//
//   MOLONI_CLIENT_ID, MOLONI_CLIENT_SECRET, MOLONI_USERNAME, MOLONI_PASSWORD
//   MOLONI_COMPANY_ID          → empresa (Testar ligação lista as empresas)
//   MOLONI_DOCUMENT_SETS       → JSON clínica → série: {"colombo":123,"buraca":456}
//                                (25/11, Victor: UMA série por clínica, registada
//                                na AT para fatura, recibo, NC, ND e orçamento;
//                                em janeiro trocam-se pelos ids das séries do ano)
//   MOLONI_DOCUMENT_SET_ID     → (antigo) série única, usada se a clínica não
//                                estiver em MOLONI_DOCUMENT_SETS
//   MOLONI_CATEGORY_ID         → categoria de artigos onde os atos são criados
//   MOLONI_UNIT_ID             → unidade de medida (ex.: "Unidade")
//   MOLONI_EXEMPTION_REASON    → código de isenção de IVA (default M07 — art. 9.º CIVA)
//   MOLONI_PAYMENT_METHODS     → JSON {"cash":1,"card":2,"mbway":3,"transfer":4}
//   MOLONI_TAX_IDS             → JSON taxa → imposto Moloni: {"23":12345}
//                                (produtos do balcão; os atos são isentos)
//
// Documentos: FATURA + RECIBO em separado (nunca fatura-recibo) e notas de
// crédito totais ou parciais, sempre associadas à fatura.
//
// 28/11: campos conferidos com a documentação oficial (moloni.pt/dev) —
// ver faturacao/moloni-levantamento no projeto. Falta o ensaio real na
// Empresa Demonstração antes de 02/12.
// =============================================================================

import {
  creditNoteProducts,
  documentNumberLabel,
  invoiceProductsInOrder,
  pickMaturityDateId,
  type CreditRequest,
  type MoloniDoc,
  type MoloniMaturityDate,
} from '@/lib/moloni-payloads';

const BASE = 'https://api.moloni.pt/v1';

/** Credenciais da API (chega para "Testar ligação", que lista as empresas
 *  e assim dá o MOLONI_COMPANY_ID) */
export function hasMoloniCredentials(): boolean {
  return !!(
    process.env.MOLONI_CLIENT_ID &&
    process.env.MOLONI_CLIENT_SECRET &&
    process.env.MOLONI_USERNAME &&
    process.env.MOLONI_PASSWORD
  );
}
export function isMoloniConfigured(): boolean {
  return !!(
    process.env.MOLONI_CLIENT_ID &&
    process.env.MOLONI_CLIENT_SECRET &&
    process.env.MOLONI_USERNAME &&
    process.env.MOLONI_PASSWORD &&
    process.env.MOLONI_COMPANY_ID
  );
}
/**
 * A emissão só fica ativa com o interruptor MOLONI_EMISSION=on.
 * 30/11/2026 (decisão da clínica, pelo Orlando): o CDC Clínicas emite a
 * FATURA e as notas de crédito; os PAGAMENTOS continuam a ser registados à
 * mão no Moloni, pela gestão própria da clínica — por omissão não sai
 * recibo nenhum daqui. Até aqui a emissão ligava-se pela presença de
 * MOLONI_PAYMENT_METHODS, que deixou de ser precisa; um interruptor próprio
 * evita que a emissão comece sozinha por faltar (ou sobrar) uma variável.
 */
export function isMoloniEmissionReady(): boolean {
  return (
    isMoloniConfigured() &&
    hasAnyDocumentSet() &&
    !!process.env.MOLONI_CATEGORY_ID &&
    !!process.env.MOLONI_UNIT_ID &&
    process.env.MOLONI_EMISSION === 'on'
  );
}
/**
 * Recibos automáticos: DESLIGADOS por omissão (ver acima). Só com
 * MOLONI_RECEIPTS=on e os meios de pagamento mapeados — para o caso de a
 * clínica um dia querer o recibo emitido a partir daqui.
 */
export function moloniEmitsReceipts(): boolean {
  return (
    isMoloniEmissionReady() &&
    process.env.MOLONI_RECEIPTS === 'on' &&
    Object.keys(jsonMap(process.env.MOLONI_PAYMENT_METHODS)).length > 0
  );
}
/**
 * 10/12/2026: os recibos automáticos foram ligados a 08/12/2026 às 17:00
 * (MOLONI_RECEIPTS=on). Os pagamentos ANTERIORES foram registados à mão no
 * Moloni — nunca recebem recibo daqui (seria um recibo duplicado). Pode
 * mudar-se com MOLONI_RECEIPTS_FROM (data ISO).
 */
export function automaticReceiptsFrom(): Date {
  const d = new Date(process.env.MOLONI_RECEIPTS_FROM || '2026-12-08T17:00:00Z');
  return Number.isNaN(d.getTime()) ? new Date('2026-12-08T17:00:00Z') : d;
}
/** Este pagamento recebe recibo automático? (só os registados depois da ligação) */
export function paymentGetsAutomaticReceipt(paidAt: Date | string | null | undefined): boolean {
  if (!paidAt) return false;
  const t = new Date(paidAt).getTime();
  return !Number.isNaN(t) && t >= automaticReceiptsFrom().getTime();
}
export const companyId = () => Number(process.env.MOLONI_COMPANY_ID) || 0;
const exemption = () => process.env.MOLONI_EXEMPTION_REASON || 'M07';
function jsonMap(raw: string | undefined): Record<string, number> {
  try {
    const m = JSON.parse(raw ?? '{}') as unknown;
    if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
      const n = typeof v === 'string' ? Number(v) : v;
      if (typeof n === 'number' && Number.isInteger(n) && n > 0) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}
export function paymentMethodId(method: string): number | null {
  return jsonMap(process.env.MOLONI_PAYMENT_METHODS)[method] ?? null;
}
/** Série (document_set_id) da clínica — uma por clínica, todos os tipos */
export function documentSetFor(clinicSlug: string): number | null {
  const bySlug = jsonMap(process.env.MOLONI_DOCUMENT_SETS)[clinicSlug];
  if (bySlug) return bySlug;
  const single = Number(process.env.MOLONI_DOCUMENT_SET_ID);
  return Number.isInteger(single) && single > 0 ? single : null;
}
function hasAnyDocumentSet(): boolean {
  return (
    Object.keys(jsonMap(process.env.MOLONI_DOCUMENT_SETS)).length > 0 ||
    Number(process.env.MOLONI_DOCUMENT_SET_ID) > 0
  );
}
/** Imposto Moloni (tax_id) para uma taxa de IVA em % */
export function taxIdFor(rate: number): number | null {
  return jsonMap(process.env.MOLONI_TAX_IDS)[String(rate)] ?? null;
}

// --- Token (cache em memória por instância; a Vercel reinicia, renova) ------
const MOLONI_TOKEN_TIMEOUT_MS = 15_000;
let cached: { token: string; expiresAt: number } | null = null;
async function token(): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const p = new URLSearchParams({
    grant_type: 'password',
    client_id: process.env.MOLONI_CLIENT_ID ?? '',
    client_secret: process.env.MOLONI_CLIENT_SECRET ?? '',
    username: process.env.MOLONI_USERNAME ?? '',
    password: process.env.MOLONI_PASSWORD ?? '',
  });
  // 10/12/2026 (riscos residuais): o token também tem tempo máximo. Uma
  // falha aqui acontece ANTES de qualquer documento ser enviado → NotSent.
  let res: Response;
  try {
    res = await fetch(`${BASE}/grant/?${p}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(MOLONI_TOKEN_TIMEOUT_MS),
    });
  } catch {
    throw new MoloniNotSentError('Moloni: autenticação sem resposta (nada foi enviado).');
  }
  const j = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !j.access_token) {
    throw new MoloniNotSentError(
      `Moloni: autenticação falhou (${j.error_description ?? j.error ?? res.status})`,
    );
  }
  cached = {
    token: j.access_token,
    expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
  };
  return cached.token;
}

/**
 * Auditoria de 10/12/2026 (P0): distinguir uma RECUSA do Moloni (o pedido
 * chegou e foi rejeitado — nada foi criado, pode repetir-se) de um resultado
 * DESCONHECIDO (rede, timeout, 5xx, resposta ilegível — o documento pode ter
 * sido criado). Num `.../insert`, o desconhecido nunca se repete às cegas: a
 * emissão fica "a reconciliar" (lib/moloni-emission).
 */
export class MoloniRejectedError extends Error {
  readonly kind = 'rejected' as const;
}
export class MoloniUnknownOutcomeError extends Error {
  readonly kind = 'unknown' as const;
}
/**
 * 10/12/2026 (riscos residuais): o pedido de CRIAÇÃO nunca chegou a sair
 * (token, preparação, ou o posto perdeu o direito de emitir antes do envio).
 * É a única falha que garante que o Moloni não criou nada.
 */
export class MoloniNotSentError extends Error {
  readonly kind = 'not-sent' as const;
}
/** Tempo máximo de um pedido ao Moloni (antes: sem limite) */
export const MOLONI_TIMEOUT_MS = 25_000;

/**
 * Chamado IMEDIATAMENTE antes do pedido que cria o documento (fencing):
 * confirma na base que este posto ainda tem o direito de emitir e que ainda
 * há tempo de o pedido terminar antes de o lock expirar. Se lançar, o pedido
 * de criação não sai.
 */
export type BeforeCreate = () => Promise<void>;

export async function moloni<T = unknown>(
  endpoint: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const t = await token();
  let res: Response;
  try {
    res = await fetch(`${BASE}/${endpoint}/?access_token=${t}&json=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(MOLONI_TIMEOUT_MS),
    });
  } catch (e) {
    // sem resposta (rede/timeout): não se sabe se o Moloni processou
    const why = e instanceof Error && e.name === 'TimeoutError' ? 'sem resposta em 25 s' : 'falha de rede';
    throw new MoloniUnknownOutcomeError(`Moloni ${endpoint}: ${why}.`);
  }
  const j = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const msg = `Moloni ${endpoint}: HTTP ${res.status} ${JSON.stringify(j).slice(0, 300)}`;
    // 4xx = recusado; 5xx = o servidor pode ter feito parte do trabalho
    throw res.status >= 500 ? new MoloniUnknownOutcomeError(msg) : new MoloniRejectedError(msg);
  }
  // Erros de validação vêm como array [{code, field, description}] ou {valid:0,...}
  if (
    Array.isArray(j) &&
    j.length > 0 &&
    typeof j[0] === 'object' &&
    j[0] &&
    'code' in (j[0] as object) &&
    'description' in (j[0] as object)
  ) {
    const e = j[0] as { description?: string; field?: string };
    throw new MoloniRejectedError(
      `Moloni ${endpoint}: ${e.description ?? 'erro'}${e.field ? ` (${e.field})` : ''}`,
    );
  }
  if (
    j &&
    typeof j === 'object' &&
    'valid' in (j as object) &&
    (j as { valid: number }).valid === 0
  ) {
    throw new MoloniRejectedError(
      `Moloni ${endpoint}: pedido inválido ${JSON.stringify(j).slice(0, 300)}`,
    );
  }
  if (j === null)
    throw new MoloniUnknownOutcomeError(`Moloni ${endpoint}: resposta ilegível (HTTP ${res.status}).`);
  return j as T;
}

/** Erro que deixa o resultado de um insert por saber (→ reconciliar) */
export function isUnknownOutcome(e: unknown): boolean {
  return !(e instanceof MoloniRejectedError) && !(e instanceof MoloniNotSentError);
}
/** Token pronto antes do fencing (para o envio não esperar pela autenticação) */
export async function ensureMoloniToken(): Promise<void> {
  await token();
}

// --- Descoberta (para "Testar ligação") ---------------------------------------
export async function discover() {
  const cid = companyId();
  const [companies, sets, categories, units, methods, exemptions, taxes] =
    await Promise.all([
      moloni<{ company_id: number; name: string; vat: string }[]>(
        'companies/getAll',
      ),
      cid
        ? moloni<{ document_set_id: number; name: string }[]>(
            'documentSets/getAll',
            { company_id: cid },
          )
        : [],
      cid
        ? moloni<{ category_id: number; name: string }[]>(
            'productCategories/getAll',
            { company_id: cid, parent_id: 0 },
          )
        : [],
      cid
        ? moloni<{ unit_id: number; name: string }[]>(
            'measurementUnits/getAll',
            { company_id: cid },
          )
        : [],
      cid
        ? moloni<{ payment_method_id: number; name: string }[]>(
            'paymentMethods/getAll',
            { company_id: cid },
          )
        : [],
      cid
        ? moloni<{ code: string; name: string }[]>('taxExemptions/getAll', {
            company_id: cid,
          }).catch(() => [])
        : [],
      cid
        ? moloni<{ tax_id: number; name: string; value: number }[]>(
            'taxes/getAll',
            { company_id: cid },
          ).catch(() => [])
        : [],
    ]);
  return {
    companies,
    documentSets: sets,
    categories,
    units,
    paymentMethods: methods,
    exemptions,
    taxes,
  };
}

// --- Cliente (paciente) ---------------------------------------------------------
const CONSUMIDOR_FINAL_VAT = '999999990';

/** 1.º meio de pagamento configurado — o cliente Moloni exige um por defeito */
let paymentMethodCache: number | null = null;
/**
 * Meio de pagamento por defeito do CLIENTE no Moloni (campo obrigatório ao
 * criar o cliente; não regista pagamento nenhum). O mapeado, se existir;
 * senão o primeiro que a empresa tem no Moloni.
 */
async function defaultPaymentMethodId(): Promise<number> {
  const mapped = Object.values(jsonMap(process.env.MOLONI_PAYMENT_METHODS))[0];
  if (mapped) return mapped;
  if (paymentMethodCache != null) return paymentMethodCache;
  try {
    const list = await moloni<{ payment_method_id: number }[]>(
      'paymentMethods/getAll',
      { company_id: companyId() },
    );
    paymentMethodCache = list?.[0]?.payment_method_id ?? 0;
  } catch {
    paymentMethodCache = 0;
  }
  return paymentMethodCache;
}
let maturityCache: number | null = null;
/** Prazo de vencimento por defeito do cliente (pronto pagamento) */
async function defaultMaturityDateId(): Promise<number> {
  if (maturityCache != null) return maturityCache;
  try {
    const list = await moloni<MoloniMaturityDate[]>('maturityDates/getAll', {
      company_id: companyId(),
    });
    maturityCache = pickMaturityDateId(list) ?? 0;
  } catch {
    maturityCache = 0;
  }
  return maturityCache;
}
export async function ensureCustomer(p: {
  name: string;
  nif: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  postalCode?: string | null;
  city?: string | null;
}): Promise<number> {
  const cid = companyId();
  const vat = p.nif ?? CONSUMIDOR_FINAL_VAT;
  const found = await moloni<{ customer_id: number; name: string }[]>(
    'customers/getByVat',
    { company_id: cid, vat },
  );
  const exact = found.find(
    c =>
      vat !== CONSUMIDOR_FINAL_VAT ||
      c.name.trim().toLowerCase() === p.name.trim().toLowerCase(),
  );
  if (exact) return exact.customer_id;
  const next = await moloni<{ number: string }>('customers/getNextNumber', {
    company_id: cid,
  });
  const ins = await moloni<{ valid: number; customer_id: number }>(
    'customers/insert',
    {
      company_id: cid,
      vat,
      number: next.number,
      name: p.name,
      language_id: 1, // 1 = Português
      address: p.address ?? 'Desconhecida',
      // opcional; em Portugal, quando vai, tem de ser 0000-000
      zip_code: /^\d{4}-\d{3}$/.test(p.postalCode ?? '') ? p.postalCode : '',
      city: p.city ?? 'Desconhecida',
      country_id: 1, // 1 = Portugal (documentação)
      email: p.email ?? '',
      phone: p.phone ?? '',
      // obrigatórios na documentação e só aceitam ids válidos
      maturity_date_id: await defaultMaturityDateId(),
      payment_method_id: await defaultPaymentMethodId(),
      payment_day: 0,
      discount: 0,
      credit_limit: 0,
      delivery_method_id: 0,
      salesman_id: 0,
    },
  );
  return ins.customer_id;
}

// --- Artigo (ato) ---------------------------------------------------------------
export async function ensureProduct(p: {
  reference: string;
  name: string;
  priceCents: number;
  vatRate?: number;
  /** 1 = produto (vendas ao balcão), 2 = serviço (atos). Default 2. */
  type?: 1 | 2;
}): Promise<number> {
  const cid = companyId();
  const rate = p.vatRate ?? 0;
  const taxId = rate > 0 ? taxIdFor(rate) : null;
  const found = await moloni<{ product_id: number; reference: string }[]>(
    'products/getByReference',
    { company_id: cid, reference: p.reference, exact: 1 },
  );
  if (found[0]) return found[0].product_id;
  const ins = await moloni<{ valid: number; product_id: number }>(
    'products/insert',
    {
      company_id: cid,
      category_id: Number(process.env.MOLONI_CATEGORY_ID),
      type: p.type ?? 2, // 1 = produto, 2 = serviço (documentação)
      name: p.name.slice(0, 200),
      reference: p.reference.slice(0, 30),
      price: p.priceCents / 100,
      unit_id: Number(process.env.MOLONI_UNIT_ID),
      has_stock: 0,
      stock: 0,
      ...(taxId != null
        ? { taxes: [{ tax_id: taxId, value: rate, order: 0, cumulative: 0 }] }
        : { exemption_reason: exemption(), taxes: [] }),
    },
  );
  return ins.product_id;
}

// --- Linhas de produto (IVA) ---------------------------------------------------
// Atos clínicos: isentos (M07, art. 9.º CIVA). Produtos do balcão: taxa do
// catálogo (normalmente 23%) — o tax_id do Moloni vem de MOLONI_TAX_IDS.
export interface EmitLine {
  reference: string;
  name: string;
  /** preço unitário SEM IVA (os atos são isentos: sem IVA = com IVA) */
  priceCents: number;
  qty: number;
  /** taxa de IVA em % (0 = isento). Default 0. */
  vatRate?: number;
  /** Texto por baixo da linha no documento (ex.: médico e OMD, 02/12/2026) */
  summary?: string | null;
  /** 12/12/2026 (vendas ao balcão): preço unitário SEM IVA em euros, com mais
   *  casas decimais do que o cêntimo, para o total com IVA dar o PVP exato.
   *  Quando vem, substitui priceCents no documento. */
  unitPrice?: number;
  /** Tipo do artigo no Moloni: 1 = produto, 2 = serviço (default) */
  productType?: 1 | 2;
}

async function productLines(lines: EmitLine[]) {
  const products = [];
  let order = 0;
  for (const l of lines) {
    const rate = l.vatRate ?? 0;
    const product_id = await ensureProduct({
      reference: l.reference,
      name: l.name,
      priceCents: l.priceCents,
      vatRate: rate,
      type: l.productType ?? 2,
    });
    const taxId = rate > 0 ? taxIdFor(rate) : null;
    if (rate > 0 && taxId == null)
      throw new MoloniNotSentError(
        `Moloni: falta o imposto de ${rate}% em MOLONI_TAX_IDS (Testar ligação lista-os).`,
      );
    products.push({
      product_id,
      name: l.name.slice(0, 200),
      ...(l.summary ? { summary: l.summary.slice(0, 250) } : {}),
      qty: l.qty,
      price: l.unitPrice ?? l.priceCents / 100,
      discount: 0,
      order: order++,
      ...(taxId != null
        ? { taxes: [{ tax_id: taxId, value: rate, order: 0, cumulative: 0 }] }
        : { exemption_reason: exemption(), taxes: [] }),
    });
  }
  return products;
}

async function getDocument(documentId: number): Promise<MoloniDoc> {
  return moloni<MoloniDoc>('documents/getOne', {
    company_id: companyId(),
    document_id: documentId,
  });
}
/**
 * 02/12/2026: o Moloni pode responder sem `document_id` (visto com faturas de
 * 0,00 €). Sem esta verificação, `documents/getOne` com id vazio devolvia
 * outro documento e a fatura ficava com o número de outra (FT COL2026/1).
 */
export function requireDocumentId(ins: unknown, endpoint: string): number {
  const id = (ins as { document_id?: unknown } | null)?.document_id;
  if (typeof id === 'number' && Number.isInteger(id) && id > 0) return id;
  // 10/12/2026: sem id não se pode garantir que nada foi criado → reconciliar
  throw new MoloniUnknownOutcomeError(
    `Moloni ${endpoint}: resposta sem document_id (${JSON.stringify(ins).slice(0, 200)}).`,
  );
}

async function docLabel(documentId: number) {
  if (!(Number.isInteger(documentId) && documentId > 0))
    throw new Error('Moloni: documento sem id.');
  const doc = await getDocument(documentId);
  return {
    number: documentNumberLabel(doc) || String(documentId),
    atcud: doc.atcud ?? null,
  };
}

/**
 * 10/12/2026 (P0): depois de o Moloni criar o documento, a leitura do número
 * pode falhar (rede). O id NUNCA se perde por isso — o número fica a null e
 * lê-se depois (lib/moloni-emission.fillMissingLabel).
 */
async function labelOrNull(documentId: number): Promise<{ number: string | null; atcud: string | null }> {
  try {
    return await docLabel(documentId);
  } catch (e) {
    console.error('[moloni] número do documento por ler:', documentId, e instanceof Error ? e.message : e);
    return { number: null, atcud: null };
  }
}

/** Número e ATCUD de um documento já criado (para completar mais tarde) */
export async function documentLabel(documentId: number) {
  return docLabel(documentId);
}

/** Referência interna gravada na fatura Moloni (para reconciliar) */
export const invoiceOurReference = (invoiceId: string) => `CDC-${invoiceId}`;

/**
 * Faturas do Moloni com esta referência interna (our_reference). Só conta a
 * igualdade exata — se a API ignorar o filtro, não se encontra nada e a
 * decisão fica para a administração (nunca se reemite sozinho).
 */
export async function findInvoicesByOurReference(ref: string): Promise<{ documentId: number; number: string; atcud: string | null; setId: number | null }[]> {
  const list = await moloni<{ document_id?: number; our_reference?: string; document_set_id?: number }[]>('invoices/getAll', {
    company_id: companyId(),
    our_reference: ref,
    qty: 50,
  });
  const hits = (Array.isArray(list) ? list : []).filter(
    d => typeof d.document_id === 'number' && String(d.our_reference ?? '').trim() === ref,
  );
  const out = [];
  for (const h of hits) {
    const l = await docLabel(h.document_id as number);
    out.push({ documentId: h.document_id as number, number: l.number, atcud: l.atcud, setId: h.document_set_id ?? null });
  }
  return out;
}

/** Documento do Moloni que PODE corresponder a um registo do CDC */
export interface MoloniCandidate {
  documentId: number;
  number: string;
  date: string | null;
  valueCents: number;
}

/**
 * Recibos (ou notas de crédito) do Moloni que podem ser os de um pagamento
 * (ou de uma NC): mesmo cliente, série, data, valor e fatura associada.
 * 10/12/2026 (riscos residuais, P1): estes critérios NÃO identificam um
 * pagamento de forma inequívoca (dois pagamentos de 100 € no mesmo dia dão o
 * mesmo resultado) e a API não aceita referência nos recibos. Por isso a
 * lista só serve para a administração ESCOLHER — nunca se associa sozinha.
 */
export async function findAssociatedCandidates(input: {
  kind: 'receipts' | 'creditNotes';
  clinicSlug: string;
  customerId: number;
  date: string;
  invoiceDocumentId: number;
  valueCents: number;
}): Promise<MoloniCandidate[]> {
  const setId = documentSetFor(input.clinicSlug);
  const list = await moloni<{ document_id?: number; net_value?: number | string; date?: string }[]>(`${input.kind}/getAll`, {
    company_id: companyId(),
    customer_id: input.customerId,
    ...(setId != null ? { document_set_id: setId } : {}),
    date: input.date,
    qty: 50,
  });
  const out: MoloniCandidate[] = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (typeof r.document_id !== 'number') continue;
    const cents = Math.round(Number(r.net_value ?? NaN) * 100);
    if (cents !== input.valueCents) continue;
    const doc = (await getDocument(r.document_id)) as MoloniDoc & {
      date?: string;
      associated_documents?: { associated_id?: number; document_id?: number }[];
    };
    const linked = (doc.associated_documents ?? []).some(
      a => a.associated_id === input.invoiceDocumentId || a.document_id === input.invoiceDocumentId,
    );
    if (linked)
      out.push({
        documentId: r.document_id,
        number: documentNumberLabel(doc) || String(r.document_id),
        date: String(doc.date ?? r.date ?? input.date).slice(0, 10) || null,
        valueCents: cents,
      });
  }
  return out;
}

/** (compatibilidade) recibos candidatos — ver findAssociatedCandidates */
export async function findReceiptCandidates(input: {
  clinicSlug: string;
  customerId: number;
  date: string;
  invoiceDocumentId: number;
  valueCents: number;
}): Promise<MoloniCandidate[]> {
  return findAssociatedCandidates({ kind: 'receipts', ...input });
}

// --- Fatura (FT) ------------------------------------------------------------------
// 25/11 (Victor): sempre FATURA, com o RECIBO em separado — nunca fatura-recibo.
export async function insertInvoice(input: {
  clinicSlug: string;
  customerId: number;
  date: string; // YYYY-MM-DD
  lines: EmitLine[];
  notes?: string | null;
  /** 10/12/2026: referência interna (CDC-<id>) para reconciliar */
  ourReference?: string | null;
  beforeCreate?: BeforeCreate;
}): Promise<{
  documentId: number;
  number: string | null;
  atcud: string | null;
  setId: number;
}> {
  const setId = documentSetFor(input.clinicSlug);
  if (setId == null)
    throw new MoloniNotSentError(`Moloni: sem série para a clínica "${input.clinicSlug}".`);
  // tudo o que é preparação (artigos, token) acontece ANTES do fencing
  const products = await productLines(input.lines);
  await ensureMoloniToken();
  await input.beforeCreate?.();
  const ins = await moloni<{ valid: number; document_id: number }>(
    'invoices/insert',
    {
      company_id: companyId(),
      date: input.date,
      expiration_date: input.date, // obrigatório; vencimento a pronto
      document_set_id: setId,
      customer_id: input.customerId,
      products,
      notes: input.notes ?? '',
      ...(input.ourReference ? { our_reference: input.ourReference } : {}),
      status: 1, // fechado (emitido e comunicado)
    },
  );
  const documentId = requireDocumentId(ins, 'invoices/insert');
  const l = await labelOrNull(documentId);
  return { documentId, ...l, setId };
}

// --- Recibo (RC) — um por pagamento, associado à fatura ------------------------------
export async function insertReceipt(input: {
  clinicSlug: string;
  customerId: number;
  date: string;
  invoiceDocumentId: number;
  method: string;
  valueCents: number;
  notes?: string | null;
  beforeCreate?: BeforeCreate;
}): Promise<{ documentId: number; number: string | null }> {
  const setId = documentSetFor(input.clinicSlug);
  if (setId == null)
    throw new MoloniNotSentError(`Moloni: sem série para a clínica "${input.clinicSlug}".`);
  const pm = paymentMethodId(input.method);
  if (pm == null)
    throw new MoloniNotSentError(
      `Moloni: meio de pagamento "${input.method}" sem correspondência em MOLONI_PAYMENT_METHODS.`,
    );
  const value = input.valueCents / 100;
  await ensureMoloniToken();
  await input.beforeCreate?.();
  const ins = await moloni<{ valid: number; document_id: number }>(
    'receipts/insert',
    {
      company_id: companyId(),
      date: input.date,
      document_set_id: setId,
      customer_id: input.customerId,
      net_value: value,
      associated_documents: [
        { associated_id: input.invoiceDocumentId, value },
      ],
      payments: [{ payment_method_id: pm, date: input.date, value }],
      notes: input.notes ?? '',
      status: 1,
    },
  );
  const documentId = requireDocumentId(ins, 'receipts/insert');
  const l = await labelOrNull(documentId);
  return { documentId, number: l.number };
}

// --- Nota de crédito (NC) — total ou parcial, associada à fatura ---------------------
export async function insertCreditNote(input: {
  clinicSlug: string;
  customerId: number;
  date: string;
  associatedDocumentId: number;
  totalCents: number;
  credit: CreditRequest;
  notes?: string | null;
  beforeCreate?: BeforeCreate;
}): Promise<{ documentId: number; number: string | null }> {
  const setId = documentSetFor(input.clinicSlug);
  if (setId == null)
    throw new MoloniNotSentError(`Moloni: sem série para a clínica "${input.clinicSlug}".`);
  // As linhas saem da própria fatura no Moloni: cada uma leva o related_id
  // (document_product_id) da linha que credita — obrigatório na API.
  // (leitura, antes do fencing: uma falha aqui não cria nada)
  let products: ReturnType<typeof creditNoteProducts>;
  try {
    const invoice = await getDocument(input.associatedDocumentId);
    products = creditNoteProducts(invoiceProductsInOrder(invoice), input.credit);
  } catch (e) {
    if (e instanceof MoloniRejectedError || e instanceof MoloniNotSentError) throw e;
    throw new MoloniNotSentError(
      `Moloni: não foi possível preparar a nota de crédito (${e instanceof Error ? e.message : 'erro'}) — nada foi enviado.`,
    );
  }
  await ensureMoloniToken();
  await input.beforeCreate?.();
  const ins = await moloni<{ valid: number; document_id: number }>(
    'creditNotes/insert',
    {
      company_id: companyId(),
      date: input.date,
      document_set_id: setId,
      customer_id: input.customerId,
      associated_documents: [
        {
          associated_id: input.associatedDocumentId,
          value: input.totalCents / 100,
        },
      ],
      products,
      notes: input.notes ?? '',
      status: 1,
    },
  );
  const documentId = requireDocumentId(ins, 'creditNotes/insert');
  const l = await labelOrNull(documentId);
  return { documentId, number: l.number };
}

export async function documentPdfLink(
  documentId: number,
): Promise<string | null> {
  const r = await moloni<{ url?: string }>('documents/getPDFLink', {
    company_id: companyId(),
    document_id: documentId,
  });
  return r.url ?? null;
}
