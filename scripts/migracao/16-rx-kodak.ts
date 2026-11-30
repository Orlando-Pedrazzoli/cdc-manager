// 📄 scripts/migracao/16-rx-kodak.ts
// =============================================================================
// Passo 16 — rx_kodak → Patient.kodakFolder (pasta do paciente no Kodak)
//
// O Kodak / CS Imaging identifica o paciente pela PASTA de imagens
// (<raiz>\<inicial>.RVG\<código>), não pelo n.º de processo. A ligação
// paciente → pasta só existe na tabela rx_kodak do Dentoral:
//
//   rx_kodak(refclinica, pac, folder)   pac = paciente.PMecano
//
// Este passo copia o código para Patient.kodakFolder — é o que faz aparecer
// o botão "Abrir no Kodak" na ficha e na consulta (src/lib/rx-launch.ts).
//
// · SIMULAÇÃO por omissão: só lê e conta. `--apply` grava.
// · Só preenche fichas SEM pasta; com `--update` corrige as que diferem.
//   Nunca apaga uma pasta já atribuída.
// · Pastas PARTILHADAS (o mesmo código em mais de um paciente no Dentoral)
//   ficam DE FORA por omissão: abrir o Kodak nessas fichas mostraria as
//   radiografias de outra pessoa. O relatório lista-as (código × n.º de
//   pacientes) para a clínica decidir; `--partilhadas` inclui-as.
// · `--clinica N` escolhe o refclinica (por omissão 1 = Colombo). O arquivo
//   Kodak da Buraca é outro (\\192.30.20.1\nntburaca\raiox) e não entra aqui.
// · `--pastas <rx-pastas.csv>` (opcional): cruza com o inventário tirado no
//   PC RAIOX (colunas Inicial,Pasta,…) e diz quantos códigos não têm pasta
//   no disco. Informativo — não impede a migração (o Dentoral atribui o
//   código antes de a pasta existir).
// · No fim, relatório do PRXLink (código do iRYS): confirma que é sempre
//   "P" + n.º de processo com 7 dígitos, que é o que o botão do iRYS envia.
//
// Correr (MySQL local do Dentoral a correr, .env.local com as duas ligações):
//   npx tsx --env-file=.env.local scripts/migracao/16-rx-kodak.ts
//   npx tsx --env-file=.env.local scripts/migracao/16-rx-kodak.ts --apply
//
// A cópia do Dentoral é de 03/11/2026 e a clínica continua a criar pastas:
// voltar a correr (é idempotente) com a extração final, no dia da passagem.
//
// --origem buraca (30/11/2026): o Kodak e o iRYS da Buraca têm arquivos e
// códigos PRÓPRIOS (o mesmo código pode ser outra pessoa no Colombo). Por
// isso NÃO se toca em Patient.kodakFolder (que os botões usam no Colombo):
// a pasta e o PRXLink da Buraca ficam em legacyData.buraca.kodakFolder /
// legacyData.buraca.prxLink, à espera do lançador por clínica (02/12/2026).
// =============================================================================

import { readFileSync } from 'node:fs';
import { runScript, q, log, loadLegacyMap, loadPatientMap, dk, IS_BURACA } from './lib/common';
import { normalizeKodakFolder } from '../../src/lib/rx-launch';

type Row = { pac: number; folder: string | null };

void runScript('16-rx-kodak', async args => {
  const { Patient } = await import('@/models');
  const apply = args.flags['apply'] === true && !args.dryRun;
  // Buraca: base própria → todas as linhas (refclinica é o da base da Buraca)
  const clinica = IS_BURACA && args.flags['clinica'] === undefined ? null : Number(args.flags['clinica'] ?? 1);

  // --- 1. Ler e limpar a rx_kodak ------------------------------------------
  const rows = clinica === null
    ? await q<Row>('SELECT pac, folder FROM rx_kodak ORDER BY pac')
    : await q<Row>('SELECT pac, folder FROM rx_kodak WHERE refclinica = ? ORDER BY pac', [clinica]);
  const byPac = new Map<number, string>();
  const invalid: string[] = [];
  let repeatedPac = 0;
  for (const r of rows) {
    const code = normalizeKodakFolder(r.folder);
    if (!code) {
      invalid.push(String(r.folder ?? ''));
      continue;
    }
    const pac = Number(r.pac);
    if (byPac.has(pac) && byPac.get(pac) !== code) repeatedPac++;
    byPac.set(pac, code); // a última linha do paciente prevalece
  }
  const perFolder = new Map<string, number>();
  for (const code of byPac.values()) perFolder.set(code, (perFolder.get(code) ?? 0) + 1);
  const sharedList = [...perFolder.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  const sharedCodes = new Set(sharedList.map(([code]) => code));
  const includeShared = args.flags['partilhadas'] === true;
  log(`rx_kodak (${clinica === null ? 'todas as linhas' : `refclinica ${clinica}`}): ${rows.length} linhas → ${byPac.size} pacientes, ${perFolder.size} pastas distintas`, {
    formatoInvalido: invalid.length,
    exemplosInvalidos: [...new Set(invalid)].slice(0, 8),
    pacientesComMaisDeUmaPasta: repeatedPac,
    pastasPartilhadas: sharedList.length,
    soNumericas: [...perFolder.keys()].filter(c => /^\d+$/.test(c)).length,
  });
  if (sharedList.length) {
    log(`pastas partilhadas (${includeShared ? 'INCLUÍDAS' : 'ficam de fora'}): código × pacientes`, {
      pacientesAbrangidos: sharedList.reduce((a, [, n]) => a + n, 0),
      lista: sharedList.slice(0, 40).map(([code, n]) => `${code}×${n}`),
    });
  }

  // --- 2. Cruzar com o inventário do disco (opcional) ----------------------
  const csv = args.flags['pastas'];
  if (typeof csv === 'string') {
    const onDisk = new Set<string>();
    for (const line of readFileSync(csv, 'utf8').replace(/^﻿/, '').split(/\r?\n/).slice(1)) {
      const cols = line.split(',').map(c => c.replace(/^"|"$/g, ''));
      if (cols[1]) onDisk.add(cols[1].toLocaleUpperCase('pt-PT'));
    }
    const missing = [...perFolder.keys()].filter(c => !onDisk.has(c));
    log(`inventário ${csv}: ${onDisk.size} pastas no disco`, {
      codigosSemPastaNoDisco: missing.length,
      exemplos: missing.slice(0, 8),
      pastasNoDiscoSemPaciente: [...onDisk].filter(c => !perFolder.has(c)).length,
    });
  }

  // --- 3. Aplicar às fichas -------------------------------------------------
  if (IS_BURACA) {
    await applyBuraca(byPac, sharedCodes, includeShared, apply, args.update);
    return;
  }
  const legacy = await loadLegacyMap(Patient);
  const current = new Map<string, string | null>();
  const cursor = Patient.find({ legacyId: /^dentoral:/ }, { kodakFolder: 1 }).lean().cursor({ batchSize: 5000 });
  for await (const p of cursor) current.set(String(p._id), (p as { kodakFolder?: string | null }).kodakFolder ?? null);

  const ops: { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }[] = [];
  let noPatient = 0, same = 0, differ = 0, fill = 0, sharedSkipped = 0;
  for (const [pac, code] of byPac) {
    if (sharedCodes.has(code) && !includeShared) { sharedSkipped++; continue; }
    const id = legacy.get(`dentoral:${pac}`);
    if (!id) { noPatient++; continue; }
    const now = current.get(String(id)) ?? null;
    if (now === code) { same++; continue; }
    if (now && !args.update) { differ++; continue; }
    if (now) differ++; else fill++;
    ops.push({ updateOne: { filter: { _id: id }, update: { $set: { kodakFolder: code } } } });
    if (ops.length >= args.limit) break;
  }
  log(apply ? 'A gravar' : 'SIMULAÇÃO (nada foi gravado — usar --apply)', {
    aPreencher: fill,
    jaIguais: same,
    diferentes: differ,
    diferentesACorrigir: args.update ? differ : 0,
    semFichaNoCdc: noPatient,
    emPastaPartilhada: sharedSkipped,
    operacoes: ops.length,
  });
  if (apply) {
    for (let i = 0; i < ops.length; i += 1000) await Patient.bulkWrite(ops.slice(i, i + 1000), { ordered: false, timestamps: false });
    const total = await Patient.countDocuments({ kodakFolder: { $type: 'string' } });
    log(`fichas com pasta Kodak no CDC: ${total}`);
  }

  // --- 4. PRXLink (iRYS): é sempre P + processo com 7 dígitos? -------------
  const [prx] = await q<{ total: number; iguais: number }>(
    "SELECT COUNT(*) AS total, SUM(PRXLink = CONCAT('P', LPAD(PMecano, 7, '0'))) AS iguais FROM paciente WHERE PRXLink IS NOT NULL AND PRXLink <> ''",
  );
  const odd = await q<{ PMecano: number; PRXLink: string }>(
    "SELECT PMecano, PRXLink FROM paciente WHERE PRXLink IS NOT NULL AND PRXLink <> '' AND PRXLink <> CONCAT('P', LPAD(PMecano, 7, '0')) ORDER BY PMecano DESC LIMIT 10",
  );
  log('PRXLink (código do paciente no iRYS)', {
    preenchidos: Number(prx?.total ?? 0),
    iguaisAPMaisProcesso: Number(prx?.iguais ?? 0),
    diferentes: odd.map(r => `${r.PMecano}:${r.PRXLink}`),
  });
});

// -----------------------------------------------------------------------------
// Buraca: pasta Kodak e PRXLink vão para legacyData.buraca (nunca kodakFolder)
// -----------------------------------------------------------------------------
async function applyBuraca(byPac: Map<number, string>, sharedCodes: Set<string>, includeShared: boolean, apply: boolean, update: boolean): Promise<void> {
  const { Patient } = await import('@/models');
  const map = await loadPatientMap();
  const current = new Map<string, { kodak: string | null; prx: string | null }>();
  for (const p of await Patient.find({ _id: { $in: [...map.values()] } }, { 'legacyData.buraca.kodakFolder': 1, 'legacyData.buraca.prxLink': 1 }).lean()) {
    const b = (p as any).legacyData?.buraca ?? {};
    current.set(String(p._id), { kodak: b.kodakFolder ?? null, prx: b.prxLink ?? null });
  }
  const prxRows = await q<{ PMecano: number; PRXLink: string }>("SELECT PMecano, PRXLink FROM paciente WHERE PRXLink IS NOT NULL AND PRXLink <> ''");
  const prxByPac = new Map(prxRows.map(r => [Number(r.PMecano), String(r.PRXLink).trim()]));

  const ops: any[] = [];
  const st = { pastas: 0, prx: 0, jaIguais: 0, semFicha: 0, emPastaPartilhada: 0 };
  const pacs = new Set<number>([...byPac.keys(), ...prxByPac.keys()]);
  for (const pac of pacs) {
    const id = map.get(dk(pac));
    if (!id) { st.semFicha++; continue; }
    const cur = current.get(String(id)) ?? { kodak: null, prx: null };
    const set: Record<string, string> = {};
    const code = byPac.get(pac);
    if (code && sharedCodes.has(code) && !includeShared) st.emPastaPartilhada++;
    else if (code && (cur.kodak === null || (update && cur.kodak !== code))) { set['legacyData.buraca.kodakFolder'] = code; st.pastas++; }
    const prx = prxByPac.get(pac);
    if (prx && (cur.prx === null || (update && cur.prx !== prx))) { set['legacyData.buraca.prxLink'] = prx; st.prx++; }
    if (!Object.keys(set).length) { st.jaIguais++; continue; }
    // filtro: legacyData.buraca tem de ser um objeto (fichas criadas/juntadas pelo 03 em modo Buraca)
    ops.push({ updateOne: { filter: { _id: id, 'legacyData.buraca': { $type: 'object' } }, update: { $set: set } } });
  }
  log(apply ? 'Buraca — a gravar em legacyData.buraca' : 'Buraca — SIMULAÇÃO (nada foi gravado — usar --apply)', { ...st, operacoes: ops.length });
  if (apply) for (let i = 0; i < ops.length; i += 1000) await Patient.collection.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
}
