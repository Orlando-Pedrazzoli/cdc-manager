// 📄 src/lib/domain.ts
// =============================================================================
// CDC Clínicas — Constantes de DOMÍNIO partilhadas client ↔ server
// -----------------------------------------------------------------------------
// CONVENÇÃO (obrigatória): qualquer enum/constante de domínio que um Client
// Component precise em RUNTIME vive AQUI — nunca num model. Os models importam
// mongoose, e importar um VALOR de um model num 'use client' arrasta o
// mongoose inteiro para o bundle do browser (rebenta com "Can't resolve
// 'async_hooks'", porque mongoose só corre em Node).
//
// Regras:
//   · Este ficheiro tem ZERO imports — importável de qualquer lado
//   · Os models importam daqui e RE-EXPORTAM (código server continua a poder
//     importar do model; nada quebra)
//   · `import type { X } from '@/models/...'` em client components é SEGURO
//     (tipos são apagados na compilação) — o problema são só os VALORES
//
// À medida que o Sprint 3 avança, TOOTH_STATUS / FACE_CONDITIONS / etc.
// migram para aqui quando o Odontograma (client) precisar deles.
// =============================================================================

/** Especialidades praticadas nas clínicas (valores canónicos do domínio) */
export const SPECIALTIES = [
  'dentisteria',
  'estetica-dentaria',
  'endodontia',
  'implantologia',
  'odontopediatria',
  'ortodontia',
  'periodontologia',
  'proteses-dentarias',
  'higiene-oral',
  'harmonizacao-orofacial',
  // Acrescentadas na importação da tabela real do Dentoral (ago/2026):
  // CIRURGIA ORAL tem 111 atos e IMAGIOLOGIA 36 — especialidades reais
  // sem correspondência no enum original.
  'cirurgia-oral',
  'imagiologia',
] as const;
export type Specialty = (typeof SPECIALTIES)[number];

/**
 * Condições sistémicas relevantes em medicina dentária (checklist da
 * anamnese). Valores canónicos guardados no ClinicalRecord; o detalhe
 * livre por condição vive ao lado no sub-schema.
 */
export const SYSTEMIC_CONDITIONS = [
  'diabetes',
  'hipertensao',
  'doenca-cardiaca',
  'protese-valvular',
  'problemas-coagulacao',
  'anticoagulantes',
  'bifosfonatos-osteoporose',
  'epilepsia',
  'asma',
  'hepatite',
  'hiv',
  'gravidez',
  'alergia-anestesicos',
  'refluxo-gastrico',
] as const;
export type SystemicCondition = (typeof SYSTEMIC_CONDITIONS)[number];

export const SYSTEMIC_CONDITION_LABEL: Record<SystemicCondition, string> = {
  diabetes: 'Diabetes',
  hipertensao: 'Hipertensão',
  'doenca-cardiaca': 'Doença cardíaca',
  'protese-valvular': 'Prótese valvular cardíaca',
  'problemas-coagulacao': 'Problemas de coagulação',
  anticoagulantes: 'Toma anticoagulantes',
  'bifosfonatos-osteoporose': 'Bifosfonatos / osteoporose',
  epilepsia: 'Epilepsia',
  asma: 'Asma',
  hepatite: 'Hepatite',
  hiv: 'HIV',
  gravidez: 'Gravidez',
  'alergia-anestesicos': 'Alergia a anestésicos',
  'refluxo-gastrico': 'Refluxo gástrico',
};

// =============================================================================
// ODONTOGRAMA — estados de dente, condições de face e faces (notação FDI)
// Canónicos aqui (o Odontograma é client); models/Odontogram re-exporta.
// =============================================================================

export const TOOTH_STATUS = [
  'present', // são/presente
  'missing', // ausente
  'implant',
  'crown',
  'bridge-pontic', // pôntico de ponte
  'root-only', // resto radicular
  'to-extract',
] as const;
export type ToothStatus = (typeof TOOTH_STATUS)[number];

export const TOOTH_STATUS_LABEL: Record<ToothStatus, string> = {
  present: 'Presente',
  missing: 'Ausente',
  implant: 'Implante',
  crown: 'Coroa',
  'bridge-pontic': 'Pôntico de ponte',
  'root-only': 'Resto radicular',
  'to-extract': 'A extrair',
};

export const FACE_CONDITIONS = [
  'caries',
  'restoration', // restauração existente
  'fracture',
  'sealant',
  'wear', // desgaste/erosão
] as const;
export type FaceCondition = (typeof FACE_CONDITIONS)[number];

export const FACE_CONDITION_LABEL: Record<FaceCondition, string> = {
  caries: 'Cárie',
  restoration: 'Restauração',
  fracture: 'Fratura',
  sealant: 'Selante',
  wear: 'Desgaste',
};

export const TOOTH_FACES = ['O', 'M', 'D', 'V', 'L'] as const;
export type ToothFace = (typeof TOOTH_FACES)[number];

export const TOOTH_FACE_LABEL: Record<ToothFace, string> = {
  O: 'Oclusal',
  M: 'Mesial',
  D: 'Distal',
  V: 'Vestibular',
  L: 'Lingual/Palatina',
};

/** Dentição definitiva na ordem de exibição do odontograma (FDI) */
export const UPPER_TEETH = [
  '18',
  '17',
  '16',
  '15',
  '14',
  '13',
  '12',
  '11',
  '21',
  '22',
  '23',
  '24',
  '25',
  '26',
  '27',
  '28',
] as const;
export const LOWER_TEETH = [
  '48',
  '47',
  '46',
  '45',
  '44',
  '43',
  '42',
  '41',
  '31',
  '32',
  '33',
  '34',
  '35',
  '36',
  '37',
  '38',
] as const;

/**
 * 7.ª ronda/B6 (Victor, 13/11/2026): "dentição para crianças". Dentição
 * decídua (20 dentes, FDI 51–85) na mesma ordem de exibição: direita do
 * paciente à esquerda do ecrã.
 */
export const UPPER_PRIMARY_TEETH = [
  '55',
  '54',
  '53',
  '52',
  '51',
  '61',
  '62',
  '63',
  '64',
  '65',
] as const;
export const LOWER_PRIMARY_TEETH = [
  '85',
  '84',
  '83',
  '82',
  '81',
  '71',
  '72',
  '73',
  '74',
  '75',
] as const;

export type Dentition = 'permanent' | 'primary';

/** Dente decíduo? (quadrantes FDI 5 a 8) */
export function isPrimaryTooth(fdi: string): boolean {
  return /^[5-8][1-5]$/.test(fdi);
}

/**
 * Dentição mostrada por omissão ao abrir o odontograma, pela idade: até aos
 * 5 anos só há dentes de leite; dos 6 aos 12 a dentição é mista e o médico
 * alterna entre as duas; a partir dos 13 é a definitiva. Sem data de
 * nascimento assume-se adulto.
 */
export function defaultDentition(ageYears: number | null): Dentition {
  return ageYears != null && ageYears >= 0 && ageYears <= 5
    ? 'primary'
    : 'permanent';
}

/** A idade justifica oferecer a dentição decídua em destaque? (até aos 12) */
export function isChildAge(ageYears: number | null): boolean {
  return ageYears != null && ageYears >= 0 && ageYears <= 12;
}

// =============================================================================
// CATÁLOGO DE ATOS — constantes partilhadas (client: forms de Configurações)
// Canónicos aqui; models/TreatmentType re-exporta.
// =============================================================================

/** Granularidade da grelha de slots (minutos) — regra global do motor */
export const SLOT_GRANULARITY_MIN = 15;

export const DURATION_SOURCES = [
  'benchmark',
  'clinic-confirmed',
  // Atos vindos da tabela de preços real do Dentoral (import ago/2026).
  // Ficam com banner amarelo no catálogo até a clínica confirmar
  // duração/flags → passam a 'clinic-confirmed'.
  'imported',
] as const;
export type DurationSource = (typeof DURATION_SOURCES)[number];

export const DURATION_SOURCE_LABEL: Record<DurationSource, string> = {
  benchmark: 'Benchmark',
  'clinic-confirmed': 'Confirmado pela clínica',
  imported: 'Importado do Dentoral',
};

/**
 * Tipos de tratamento do Dentoral (22 categorias, verbatim do report da
 * tabela de preços). Guardados em TreatmentType.category como TEXTO (não
 * enum) — fidelidade total ao sistema antigo, familiares ao Victor, e a
 * clínica pode criar categorias novas sem deploy (datalist no form, como
 * as famílias do stock). Esta lista alimenta o datalist e os filtros.
 */
export const TREATMENT_CATEGORIES = [
  'CIRURGIA ORAL',
  'CONSULTAS',
  'DENTISTERIA OPERATORIA',
  'DIVERSOS DE PROTESE',
  'ENDODONTIA - SESSAO MULTIPLA',
  'ENDODONTIA - SESSAO UNICA',
  'HARMONIZAÇÃO OROFACIAL',
  'IMAGIOLOGIA',
  'IMPLANTOLOGIA',
  'MEDICINA DENTARIA PREVENTIVA',
  'MICROCIRURGIA ENDODÔNTICA',
  'OCLUSAO',
  'ORTODONTIA',
  'PERIODONTOLOGIA',
  'PROTESE ACRILICA',
  'PROTESE CROMO COBALTO',
  'PROTESE EM NYLON',
  'PROTESE EM TITANIO',
  'PROTESE FIXA',
  'RETRATAMENTO - SESSAO MULTIPLA',
  'RETRATAMENTO - SESSAO UNICA',
  'TRATAMENTO FACIAL',
] as const;

// =============================================================================
// REMUNERAÇÃO — modos de comissão (Fase 1, E9): percentagem ou valor fixo
// Canónicos aqui (CommissionEditor é client); models/Doctor re-exporta.
// =============================================================================
export const COMMISSION_MODES = ['percent', 'fixed'] as const;
export type CommissionModeValue = (typeof COMMISSION_MODES)[number];

export const COMMISSION_MODE_LABEL: Record<CommissionModeValue, string> = {
  percent: 'Percentagem (%)',
  fixed: 'Valor fixo (€)',
};

/** Modos de desconto por linha (Fase 1, E5) */
export const DISCOUNT_MODES = ['percent', 'amount'] as const;
export type DiscountModeValue = (typeof DISCOUNT_MODES)[number];

// =============================================================================
// COBRANÇA — meios de pagamento no balcão (client: CheckoutModal)
// =============================================================================
export const PAYMENT_METHODS = [
  'cash', // numerário
  'card', // multibanco/cartão no TPA
  'mbway', // MB WAY
  'transfer', // transferência bancária
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Numerário',
  card: 'Multibanco / cartão',
  mbway: 'MB WAY',
  transfer: 'Transferência',
};

// =============================================================================
// STOCK — constantes partilhadas (client: forms do módulo Stock)
// Canónicas aqui; models Product/StockMovement re-exportam.
// =============================================================================

export const PRODUCT_UNITS = ['un', 'ml', 'g', 'caixa'] as const;
export type ProductUnit = (typeof PRODUCT_UNITS)[number];

export const PRODUCT_UNIT_LABEL: Record<ProductUnit, string> = {
  un: 'Unidade',
  ml: 'Mililitro (ml)',
  g: 'Grama (g)',
  caixa: 'Caixa',
};

export const STOCK_MOVEMENT_TYPES = [
  'purchase',
  'consumption',
  'adjustment-in',
  'adjustment-out',
  'transfer-in',
  'transfer-out',
  'waste',
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/** Tipos que somam ao saldo; os restantes subtraem */
export const STOCK_INBOUND_TYPES: readonly StockMovementType[] = [
  'purchase',
  'adjustment-in',
  'transfer-in',
] as const;

export const STOCK_MOVEMENT_LABEL: Record<StockMovementType, string> = {
  purchase: 'Compra',
  consumption: 'Consumo',
  'adjustment-in': 'Acerto (+)',
  'adjustment-out': 'Acerto (−)',
  'transfer-in': 'Transferência (entrada)',
  'transfer-out': 'Transferência (saída)',
  waste: 'Quebra / validade',
};

/** Tipos que a receção regista manualmente nos modais Entrada/Saída */
export const MANUAL_IN_TYPES = ['purchase', 'adjustment-in'] as const;
export const MANUAL_OUT_TYPES = [
  'consumption',
  'adjustment-out',
  'waste',
] as const;

// -----------------------------------------------------------------------------
// STOCK POR LOCAL (set/2026, pedido da Isabel) — um Warehouse é um LOCAL
// físico da clínica. O 'central' recebe tudo o que entra; os restantes
// recebem por REQUISIÇÃO (transferência interna) e o consumo apura-se por
// CONTAGEM periódica — nunca pela linha de tratamento.
// -----------------------------------------------------------------------------
export const WAREHOUSE_KINDS = [
  'central', // armazém central (isDefault) — única porta de entrada
  'operatory', // gabinete clínico
  'sterilization',
  'xray',
  'reception',
  'services', // casas de banho, sala de espera, copa
  'other',
] as const;
export type WarehouseKind = (typeof WAREHOUSE_KINDS)[number];

export const WAREHOUSE_KIND_LABEL: Record<WarehouseKind, string> = {
  central: 'Armazém central',
  operatory: 'Gabinete',
  sterilization: 'Esterilização',
  xray: 'Sala de RX',
  reception: 'Receção',
  services: 'Serviços (WC, sala de espera)',
  other: 'Outro',
};

/** Cadência de contagem por local (decisão set/2026: quinzenal) */
export const STOCK_COUNT_INTERVAL_DAYS = 15;
/** Validades a expirar em ≤ N dias entram no alerta FEFO */
export const STOCK_EXPIRY_ALERT_DAYS = 60;

export const STOCK_COUNT_STATUS = ['open', 'closed'] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUS)[number];

// -----------------------------------------------------------------------------
// DOCUMENTOS CLÍNICOS (migrado de models/Document.ts — o client precisa das
// categorias em runtime no select de upload; o model importa daqui e
// RE-EXPORTA, código server continua a importar do model)
// -----------------------------------------------------------------------------
// -----------------------------------------------------------------------------
// ESTADO CIVIL do paciente (paridade Dentoral — ficha do paciente)
// -----------------------------------------------------------------------------
export const MARITAL_STATUSES = [
  'solteiro',
  'casado',
  'uniao-de-facto',
  'divorciado',
  'viuvo',
  'outro',
] as const;
export type MaritalStatus = (typeof MARITAL_STATUSES)[number];

export const MARITAL_STATUS_LABEL: Record<MaritalStatus, string> = {
  solteiro: 'Solteiro(a)',
  casado: 'Casado(a)',
  'uniao-de-facto': 'União de facto',
  divorciado: 'Divorciado(a)',
  viuvo: 'Viúvo(a)',
  outro: 'Outro',
};

export const DOCUMENT_CATEGORIES = [
  'xray', // radiografia (periapical, panorâmica)
  'cbct', // TAC / CBCT
  'photo', // fotografia clínica
  'consent', // consentimento informado assinado
  'report', // relatório/carta externa
  'prescription', // receita (PDF gerado)
  // Fase 3 (E10 Isabel + P12 Victor): documentos trazidos pelo paciente e
  // papéis do circuito clínico
  'external-exam', // RX / TAC feitos fora
  'specialist-report', // relatório de outra especialidade (cardio, endo…)
  'authorization', // autorizações
  'referral', // encaminhamentos
  'medical-request', // pedidos médicos (análises, exames)
  'certificate', // atestados / certificados
  // 9.ª ronda (c), Victor 27/11: contratos (aparelho, alinhadores) — só a
  // gestão, a receção e os médicos autorizados os veem
  'contract',
  'other',
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export const DOCUMENT_CATEGORY_LABEL: Record<DocumentCategory, string> = {
  xray: 'Radiografia',
  cbct: 'TAC / CBCT',
  photo: 'Fotografia clínica',
  consent: 'Consentimento assinado',
  report: 'Relatório externo',
  prescription: 'Receita',
  'external-exam': 'Exame externo (RX/TAC feito fora)',
  'specialist-report': 'Relatório de outra especialidade',
  authorization: 'Autorização',
  referral: 'Encaminhamento',
  'medical-request': 'Pedido médico',
  certificate: 'Atestado / certificado',
  contract: 'Contrato',
  other: 'Outro',
};

// -----------------------------------------------------------------------------
// FICHA DO PACIENTE — Fase 3 (E11, E12, E19/ficha de anamnese)
// -----------------------------------------------------------------------------
export const SEXES = ['F', 'M', 'other'] as const;
export type Sex = (typeof SEXES)[number];
export const SEX_LABEL: Record<Sex, string> = {
  F: 'Feminino',
  M: 'Masculino',
  other: 'Outro',
};

/** Graus de parentesco (E11) — os que a Isabel listou + companheiro/a e filho/a */
export const RELATIONSHIPS = [
  'mae',
  'pai',
  'irmao',
  'filho',
  'conjuge',
  'tio',
  'avo',
  'primo',
  'amigo',
  'outro',
] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];
export const RELATIONSHIP_LABEL: Record<Relationship, string> = {
  mae: 'Mãe',
  pai: 'Pai',
  irmao: 'Irmão / Irmã',
  filho: 'Filho / Filha',
  conjuge: 'Cônjuge / Companheiro(a)',
  tio: 'Tio / Tia',
  avo: 'Avô / Avó',
  primo: 'Primo / Prima',
  amigo: 'Amigo / Amiga',
  outro: 'Outro',
};

/**
 * Texto do consentimento RGPD apresentado ao paciente (P10 — botão RGPD na
 * ficha). Snapshot congelado no Document 'consent' no momento da assinatura
 * — assinaturas antigas mantêm o texto que assinaram.
 *
 * Gerado a partir da Organização (nome, denominação social, NIPC). Se
 * Organization.gdprConsentText estiver preenchido, esse texto é usado
 * VERBATIM (cliente com redação própria do seu DPO/advogado).
 */
export function gdprConsentText(org: {
  name: string;
  legalName?: string | null;
  nipc?: string | null;
  gdprConsentText?: string | null;
}): string {
  if (org.gdprConsentText?.trim()) return org.gdprConsentText.trim();
  const nipc = org.nipc
    ? ` (NIPC ${org.nipc.replace(/(\d{3})(?=\d)/g, '$1 ')})`
    : '';
  const entity = org.legalName
    ? `${org.name} — ${org.legalName}${nipc}`
    : `${org.name}${nipc}`;
  return `CONSENTIMENTO PARA TRATAMENTO DE DADOS PESSOAIS E DE SAÚDE
${entity}

Nos termos do Regulamento (UE) 2016/679 (RGPD) e da Lei n.º 58/2019, declaro que fui informado(a) de que os meus dados pessoais e de saúde são recolhidos e tratados por ${org.name} com as seguintes finalidades:
1. Prestação de cuidados de saúde oral, incluindo registo clínico, anamnese, odontograma, imagiologia, planos de tratamento e prescrições;
2. Gestão administrativa e faturação, incluindo a comunicação de dados à Autoridade Tributária quando legalmente exigido;
3. Contactos relativos a consultas (confirmações, lembretes e alterações), pelos canais que autorizar.

Os dados são conservados pelo prazo legalmente exigido para processos clínicos e só são partilhados com terceiros quando necessário à prestação dos cuidados (laboratórios de prótese, entidades de imagiologia, médicos assistentes) ou por obrigação legal.

Tenho o direito de aceder, retificar, limitar ou opor-me ao tratamento dos meus dados, bem como o direito à portabilidade e a apresentar reclamação junto da CNPD, contactando a clínica pelos meios habituais.

Declaro que li e compreendi esta informação e que consinto no tratamento dos meus dados para as finalidades indicadas.`;
}

// -----------------------------------------------------------------------------
// Raio-X — pedidos do médico à sala de RX (módulo de imagiologia)
// -----------------------------------------------------------------------------
// 9.ª ronda (ponto 12, Victor, 17 e 18/11): a lista passa a ser a dos
// tipos de Raio-X que a clínica faz (13). `bitewing` saiu da lista do
// Victor: continua válido para os pedidos já registados, mas deixa de ser
// oferecido em pedidos novos (ver RX_MODALITIES_OFFERED).
export const RX_MODALITIES = [
  'periapical',
  'oclusal',
  'seriografia',
  'panoramica',
  'telerradiografia-lateral',
  'telerradiografia-frontal',
  'axial',
  'seios-maxilares',
  'atm',
  'transcraniana',
  'transfacial',
  'mao-punho',
  'cbct',
  'bitewing', // só histórico
] as const;
export type RxModality = (typeof RX_MODALITIES)[number];

export const RX_MODALITY_LABEL: Record<RxModality, string> = {
  periapical: 'Radiografia periapical (apical)',
  oclusal: 'Radiografia oclusal',
  seriografia: 'Seriografia',
  panoramica: 'Radiografia panorâmica',
  'telerradiografia-lateral': 'Telerradiografia lateral',
  'telerradiografia-frontal': 'Telerradiografia frontal',
  axial: 'Radiografia axial',
  'seios-maxilares': 'Radiografia dos seios maxilares',
  atm: 'Radiografia da ATM',
  transcraniana: 'Radiografia transcraniana',
  transfacial: 'Radiografia transfacial',
  'mao-punho': 'Radiografia de mão e punho',
  cbct: 'CBCT',
  bitewing: 'Bitewing (interproximal)',
};

/** Tipos oferecidos ao médico num pedido novo, pela ordem do Victor. */
export const RX_MODALITIES_OFFERED: readonly RxModality[] =
  RX_MODALITIES.filter(m => m !== 'bitewing');

/** Só os exames intraorais dirigidos a dentes levam dentes-alvo (FDI). */
export function rxModalityUsesTeeth(modality: RxModality): boolean {
  return modality === 'periapical' || modality === 'bitewing';
}

// Máquina de estados do pedido: o médico pede na consulta; o operador da
// sala de RX inicia e conclui; o médico pode cancelar enquanto não iniciado.
export const RX_STATUS = [
  'requested', // pedido pelo médico; na fila da sala de RX
  'in-progress', // operador iniciou a captação
  'done', // captado; imagens ficarão associadas (ponte iRYS/CS Imaging)
  'cancelled', // cancelado pelo médico antes de iniciado (nunca apagamos)
] as const;
export type RxStatus = (typeof RX_STATUS)[number];

export const RX_STATUS_LABEL: Record<RxStatus, string> = {
  requested: 'Pedido',
  'in-progress': 'Em captação',
  done: 'Concluído',
  cancelled: 'Cancelado',
};

export const RX_TRANSITIONS: Record<RxStatus, RxStatus[]> = {
  requested: ['in-progress', 'done', 'cancelled'], // done direto: captação rápida
  'in-progress': ['done'],
  done: [],
  cancelled: [],
};

export function canTransitionRx(from: RxStatus, to: RxStatus): boolean {
  return RX_TRANSITIONS[from]?.includes(to) ?? false;
}

// Texto legal do consentimento RX (art. 101º DL 108/2018) — o MESMO que o
// Dentoral embutia no nome dos 31 atos de imagiologia (desdobrado na
// importação para TreatmentType.notes). Snapshot guardado no Document de
// cada consentimento assinado — prova imutável do texto apresentado.
export const RX_CONSENT_LEGAL_TEXT =
  'Paciente consente o exame consoante as orientações de benefícios e ' +
  'riscos (cfr. artigo 101º do DL 108/2018).';

// =============================================================================
// PRÓTESES — casos enviados a laboratório externo (client-safe)
// -----------------------------------------------------------------------------
// A clínica envia trabalhos protéticos a um laboratório terceiro e precisa
// de os perseguir: data de envio, data prevista de chegada, atraso = alerta
// no dashboard para a receção cobrar o laboratório (best practice dos
// sistemas de case tracking: checkpoints envio → chegada → colocação, com
// fila de "atrasadas" à cabeça).
// =============================================================================

export const LAB_WORK_TYPES = [
  'coroa',
  'ponte',
  'faceta',
  'inlay-onlay',
  'protese-parcial-acrilica',
  'protese-total-acrilica',
  'protese-esqueletica',
  'protese-sobre-implante',
  'goteira',
  // E3 (Isabel): "protésico, solicitação de alinhadores ortodônticos, ou
  // Biópsias, etc." — trabalhos a terceiros que não são prótese
  'alinhadores',
  'biopsia',
  'exame-externo',
  'outro',
] as const;
export type LabWorkType = (typeof LAB_WORK_TYPES)[number];

export const LAB_WORK_TYPE_LABEL: Record<LabWorkType, string> = {
  coroa: 'Coroa',
  ponte: 'Ponte',
  faceta: 'Faceta',
  'inlay-onlay': 'Inlay / Onlay',
  'protese-parcial-acrilica': 'Prótese parcial acrílica',
  'protese-total-acrilica': 'Prótese total acrílica',
  'protese-esqueletica': 'Prótese esquelética',
  'protese-sobre-implante': 'Prótese sobre implante',
  goteira: 'Goteira',
  alinhadores: 'Alinhadores ortodônticos',
  biopsia: 'Biópsia / anatomia patológica',
  'exame-externo': 'Exame externo',
  outro: 'Outro trabalho',
};

// 6.ª ronda/09 (Victor, nov. 2026): resultado de cada contacto de recall
export const RECALL_OUTCOMES = [
  'booked', // Agendado
  'no-answer', // Não atendeu
  'call-back', // Retornar mais tarde
  'asked-later', // Pediu para ligar depois
  'message-left', // Deixou mensagem (WhatsApp / voicemail)
  'not-interested', // Não tem interesse
  'wrong-number', // Número errado
  // Pedido do Victor (30/11/2026): o paciente pediu para não voltar a ser
  // contactado — fecha os recalls em aberto e não se criam mais (ver
  // Patient.noRecallContact)
  'do-not-call', // Não ligar mais
] as const;
export type RecallOutcome = (typeof RECALL_OUTCOMES)[number];

/** 6.ª ronda/01: as pré-marcações não têm nº de processo */
export function processLabel(n: number | null | undefined): string {
  return n != null ? String(n) : 'pré-marcação';
}

/** 8.ª ronda/04 (Victor, 17/11/2026): "mostrar sempre o número do paciente
 *  junto com o nome" — um só formato em todo o lado: "NOME · n.º 75099".
 *  Sem número (pré-marcação ou ficha removida) fica só o nome. Nunca usar em
 *  textos enviados ao paciente (mensagens, documentos). */
export function patientNameWithProcess(
  name: string,
  processNumber: number | null | undefined,
): string {
  return processNumber != null ? `${name} · n.º ${processNumber}` : name;
}

/** 6.ª ronda/08: em "Outro trabalho" mostra-se o que a clínica escreveu
 *  ("Outro: placa de contenção"); nos restantes, o nome do tipo. */
export function labWorkLabel(
  workType: string,
  workDescription?: string | null,
): string {
  const base = LAB_WORK_TYPE_LABEL[workType as LabWorkType] ?? workType;
  const desc = (workDescription ?? '').trim();
  return workType === 'outro' && desc ? `Outro: ${desc}` : base;
}

export const LAB_CASE_STATUSES = [
  'sent', // enviada ao laboratório (em curso)
  'received', // chegou à clínica
  'delivered', // colocada / entregue ao paciente
  'cancelled',
] as const;
export type LabCaseStatus = (typeof LAB_CASE_STATUSES)[number];

export const LAB_CASE_STATUS_LABEL: Record<LabCaseStatus, string> = {
  sent: 'No laboratório',
  received: 'Recebida na clínica',
  delivered: 'Colocada no paciente',
  cancelled: 'Cancelada',
};

// =============================================================================
// RH — vínculos contratuais (Fase 6A, E16). Canónicos aqui porque o
// EmployeeForm é client: importar do model arrastaria o mongoose para o browser.
// =============================================================================
export const EMPLOYEE_CONTRACT_TYPES = [
  'sem-termo',
  'termo-certo',
  'termo-incerto',
  'prestacao-servicos',
  'estagio',
  'outro',
] as const;
export type EmployeeContractType = (typeof EMPLOYEE_CONTRACT_TYPES)[number];
export const EMPLOYEE_CONTRACT_LABEL: Record<EmployeeContractType, string> = {
  'sem-termo': 'Sem termo',
  'termo-certo': 'Termo certo',
  'termo-incerto': 'Termo incerto',
  'prestacao-servicos': 'Prestação de serviços (recibos verdes)',
  estagio: 'Estágio',
  outro: 'Outro',
};

// =============================================================================
// COMO NOS CONHECEU (5.ª ronda/09, Victor, nov. 2026)
// -----------------------------------------------------------------------------
// Diferente do CANAL do pedido (balcão/telefone/WhatsApp): aqui regista-se
// como o paciente chegou à clínica. 'promocao' leva o nome da promoção do
// mês em vigor (Organization.monthlyPromo) em `referralDetail`.
// =============================================================================
export const REFERRAL_SOURCES = [
  'instagram',
  'google',
  'indicacao',
  'promocao',
  'outro',
] as const;
export type ReferralSource = (typeof REFERRAL_SOURCES)[number];

export const REFERRAL_SOURCE_LABEL: Record<ReferralSource, string> = {
  instagram: 'Instagram',
  google: 'Google',
  indicacao: 'Indicação',
  promocao: 'Promoção do mês',
  outro: 'Outro',
};

// -----------------------------------------------------------------------------
// N.º de processo — faixa reservada aos pacientes da Buraca (migração 30/11/2026)
// -----------------------------------------------------------------------------
// As fichas vindas do Dentoral da Buraca têm PROCESS_NUMBER_RESERVED_FROM +
// n.º antigo (Buraca 1234 → 501234). Os pacientes novos continuam a numeração
// normal, abaixo desta faixa (actions/patients.ts → nextProcessNumber), e a
// pesquisa por "1234" encontra também o 501234 (lib/patient-search.ts).
export const PROCESS_NUMBER_RESERVED_FROM = 500000;
