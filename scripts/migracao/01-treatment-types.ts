// 📄 scripts/migracao/01-treatment-types.ts
// =============================================================================
// Passo 1 — reconcilia a tabela de atos do Dentoral (tabelat) com o catálogo
// do CDC (treatmenttypes, já importado em ago/2026 com dentoralCode).
//
// Fonte canónica: tabelat com Entidade = 12 (tabela de preços em uso em 2026).
// Códigos usados em tratexec/doclin/planotrat que NÃO estão na tabela 12
// vêm da tabela mais recente onde existam (11 → 10 → 0).
//
// Para cada CodT:
//   · existe TreatmentType com dentoralCode = CodT → nada a fazer (regista
//     no mapa; com --update actualiza category/recallIntervalMonths se vazios)
//   · não existe → cria INACTIVO (active:false, source:'imported') para que
//     procedures/planos antigos tenham referência. A clínica activa se quiser.
// =============================================================================

import { runScript, q, cents, str, yn, log, upsertByLegacyId, IS_BURACA, type UpsertStats } from './lib/common';
import { normName } from './lib/buraca';

/** tipot.DescTipoTT → SPECIALTIES (lib/domain) */
const CATEGORY_TO_SPECIALTY: Record<string, string> = {
  'CIRURGIA ORAL': 'cirurgia-oral',
  'CONSULTAS': 'dentisteria',
  'DENTISTERIA OPERATORIA': 'dentisteria',
  'DIVERSOS DE PROTESE': 'proteses-dentarias',
  'ENDODONTIA - SESSAO MULTIPLA': 'endodontia',
  'ENDODONTIA - SESSAO UNICA': 'endodontia',
  'HARMONIZAÇÃO OROFACIAL': 'harmonizacao-orofacial',
  'IMAGIOLOGIA': 'imagiologia',
  'IMPLANTOLOGIA': 'implantologia',
  'MEDICINA DENTARIA PREVENTIVA': 'higiene-oral',
  'MICROCIRURGIA ENDODÔNTICA': 'endodontia',
  'OCLUSAO': 'dentisteria',
  'ORTODONTIA': 'ortodontia',
  'PERIODONTOLOGIA': 'periodontologia',
  'PROTESE ACRILICA': 'proteses-dentarias',
  'PROTESE CROMO COBALTO': 'proteses-dentarias',
  'PROTESE EM NYLON': 'proteses-dentarias',
  'PROTESE EM TITANIO': 'proteses-dentarias',
  'PROTESE FIXA': 'proteses-dentarias',
  'RETRATAMENTO - SESSAO MULTIPLA': 'endodontia',
  'RETRATAMENTO - SESSAO UNICA': 'endodontia',
  'TRATAMENTO FACIAL': 'harmonizacao-orofacial',
};

export function slugFromCode(code: string): string {
  return (
    'dentoral-' +
    code
      .toLowerCase()
      .replace(/»/g, '-')
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
  );
}

type Row = {
  CodT: string;
  Entidade: number;
  Abrev: string | null;
  NomeT: string | null;
  Desactivar: string;
  TipoTrat: number;
  DescTipoTT: string | null;
  ValEntid: string;
  ValBenef: string;
  Meses: number;
  AutorizaRX: string;
  TiraDente: string;
  CodE: string | null;
  Factura: string;
};

void runScript('01-treatment-types', async args => {
  const { TreatmentType } = await import('@/models');
  // Buraca: o catálogo do CDC é partilhado e já está afinado — só se criam os códigos em falta (inativos)
  if (IS_BURACA && args.update) throw new Error('01-treatment-types: --update não é permitido com --origem buraca (reescreveria o catálogo do Colombo)');

  // 1. tabela canónica (12) + códigos de outras tabelas que foram usados
  // (MySQL 5.5 re-avalia subqueries IN(...) linha a linha → fazemos o filtro em JS)
  const used = new Set<string>();
  for (const [tbl, col] of [['tratexec', 'Trat'], ['doclin', 'CodTT'], ['planotrat', 'Trat']] as const) {
    for (const r of await q<{ c: string }>(`SELECT ${col} AS c FROM ${tbl} GROUP BY ${col}`)) used.add(String(r.c).trim());
    log(`códigos usados até ${tbl}: ${used.size}`);
  }
  const all = await q<Row>(`
    SELECT t.CodT, t.Entidade, t.Abrev, t.NomeT, t.Desactivar, t.TipoTrat, tt.DescTipoTT,
           t.ValEntid, t.ValBenef, t.Meses, t.AutorizaRX, t.TiraDente, t.CodE, t.Factura
    FROM tabelat t LEFT JOIN tipot tt ON tt.TipoTrat = t.TipoTrat
    ORDER BY t.CodT, t.Entidade DESC`);
  const canonical = new Set(all.filter(r => Number(r.Entidade) === 12).map(r => String(r.CodT).trim()));
  const rows = all.filter(r => Number(r.Entidade) === 12 || (!canonical.has(String(r.CodT).trim()) && used.has(String(r.CodT).trim())));

  // dedupe por CodT (prioridade: 12, depois a entidade mais alta)
  const byCode = new Map<string, Row>();
  for (const r of rows) {
    const code = String(r.CodT).trim();
    if (!code) continue;
    if (!byCode.has(code) || Number(r.Entidade) === 12) byCode.set(code, r);
  }
  log(`tabelat: ${rows.length} linhas → ${byCode.size} códigos distintos`);

  // 2. catálogo CDC actual
  const existing = await TreatmentType.find({ dentoralCode: { $type: 'string' } }, { dentoralCode: 1, name: 1, category: 1, recallIntervalMonths: 1, slug: 1 }).lean();
  const existingByCode = new Map(existing.map(e => [String(e.dentoralCode), e]));
  const existingSlugs = new Set((await TreatmentType.find({}, { slug: 1 }).lean()).map(e => e.slug));
  log(`CDC: ${existing.length} atos com dentoralCode`);

  const stats: UpsertStats = { inserted: 0, updated: 0, skipped: 0 };
  let matched = 0;
  const toCreate: Record<string, any>[] = [];
  const unmatchedSample: string[] = [];

  const differentName: string[] = [];
  for (const [code, r] of byCode) {
    if (existingByCode.has(code)) {
      matched++;
      // Buraca: o mesmo código com outro nome pode ser outro ato — listar para confirmar
      const cdcName = (existingByCode.get(code) as { name?: string }).name;
      const dentoralName = str(r.NomeT, 160) ?? str(r.Abrev, 160);
      if (IS_BURACA && dentoralName && cdcName && normName(dentoralName) !== normName(cdcName)) differentName.push(`${code}: Buraca "${dentoralName}" × CDC "${cdcName}"`);
      continue;
    }
    const category = str(r.DescTipoTT, 60);
    const specialty = (category && CATEGORY_TO_SPECIALTY[category]) || 'dentisteria';
    const name = str(r.NomeT, 160) ?? str(r.Abrev, 160) ?? `Ato Dentoral ${code}`;
    let slug = slugFromCode(code);
    let n = 2;
    while (existingSlugs.has(slug)) slug = `${slugFromCode(code)}-${n++}`;
    existingSlugs.add(slug);
    const price = cents(r.ValBenef) > 0 ? cents(r.ValBenef) : cents(r.ValEntid);
    if (unmatchedSample.length < 15) unmatchedSample.push(`${code} · ${name}`);
    toCreate.push({
      legacyId: code, // keyField = dentoralCode (ver abaixo)
      slug,
      name,
      specialty,
      entityCode: str(r.CodE, 20),
      category,
      controlsTooth: yn(r.TiraDente),
      requiresRxConsent: yn(r.AutorizaRX),
      durationMin: 30,
      bufferMin: 10,
      bookableOnline: false,
      requiresEvaluation: true,
      priceCents: price,
      costCents: 0,
      bom: [],
      recallIntervalMonths: Number(r.Meses) >= 1 && Number(r.Meses) <= 60 ? Number(r.Meses) : null,
      priceHistory: [],
      source: 'imported',
      notes: `Importado do Dentoral (tabela ${r.Entidade}${yn(r.Desactivar) ? ', desactivado no Dentoral' : ''}) — não constava do catálogo CDC.`,
      active: false,
      createdAt: new Date(),
    });
  }

  log(`match por dentoralCode: ${matched}; a criar (inactivos): ${toCreate.length}`);
  if (IS_BURACA) log(`Buraca: códigos com nome diferente do catálogo CDC: ${differentName.length}`, { exemplos: differentName.slice(0, 40) });
  if (unmatchedSample.length) log('amostra dos não encontrados:', { codes: unmatchedSample });

  // keyField = dentoralCode (único/sparse no schema) — a função usa o nome
  // do campo chave que lhe passarmos; aqui o "legacyId" É o dentoralCode
  const docs = toCreate.map(({ legacyId, ...rest }) => ({ dentoralCode: legacyId, ...rest }));
  for (let i = 0; i < docs.length; i += args.batch) {
    await upsertByLegacyId(TreatmentType, docs.slice(i, i + args.batch), args, stats, 'dentoralCode');
  }
  log('treatmenttypes', stats);
});
