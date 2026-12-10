// 📄 scripts/migracao/22-kodak-pastas-calculadas.ts
// =============================================================================
// Passo 22 — fichas do Dentoral que ficaram com a pasta Kodak CALCULADA
// (pedidos de 04/12, ponto 16: "radiografias perdidas", ex.: paciente 89148)
//
// O que aconteceu: desde 02/12 (lib/rx-folder.ensureKodakFolder) uma ficha sem
// Patient.kodakFolder recebe, ao abrir, a pasta nova do CDC: inicial +
// (5 000 000 + n.º de processo), ex.: J5089148. Isso está certo para quem
// nunca fez radiografias no Kodak. Mas há pacientes do Dentoral COM pasta no
// Kodak que o passo 16 não copiou:
//   · pasta PARTILHADA (o mesmo código em mais de um paciente — fica de fora
//     para não mostrar radiografias de outra pessoa);
//   · código com formato inválido na rx_kodak;
// Nesses, o Kodak abre uma pasta nova e vazia e parece que as radiografias
// desapareceram. As imagens continuam no arquivo do Kodak, na pasta antiga.
//
// O que faz (SIMULAÇÃO por omissão — só lê e conta):
//   · lista as fichas migradas do Dentoral com pasta calculada ou sem pasta,
//     cruzadas com a rx_kodak da cópia do Dentoral;
//   · motivo de cada uma: "repor" (o Dentoral tem uma pasta só deste paciente),
//     "partilhada" (decide a clínica), "formato inválido", "sem pasta no Dentoral";
//   · grava um CSV sem nomes (n.º de processo) — --out <ficheiro>.
// Com --apply: nas fichas "repor" que AINDA têm a pasta calculada, troca pela
// pasta do Dentoral. Nunca toca em fichas com outra pasta.
// Auditoria de 10/12/2026 (P1):
//   · pastas PARTILHADAS nunca se repõem sozinhas — nem quando as fichas têm o
//     mesmo nome e data de nascimento (isso não prova que é a mesma pessoa).
//     Ficam no CSV como "partilhada (mesmo nome e data — rever)" ou
//     "partilhada"; repõem-se só ficha a ficha, depois de a clínica confirmar:
//       --processo N --incluir-partilhadas --aprovado-por "Nome" --apply
//   · --apply exige --aprovado-por e --registo <ficheiro.json>: o registo
//     (gravado ANTES de alterar) guarda ficha, processo, pasta anterior, pasta
//     nova, quem aprovou e quando.
//   · --reverter <registo.json> [--apply]: repõe a pasta anterior nas fichas
//     do registo que ainda têm a pasta nova (simulação sem --apply).
//
// Correr (MySQL do Colombo na porta 3308, cópia de 01/12):
//   npx tsx --env-file=.env.local scripts/migracao/22-kodak-pastas-calculadas.ts --out C:\cdc\kodak-pastas-calculadas.csv
//   npx tsx --env-file=.env.local scripts/migracao/22-kodak-pastas-calculadas.ts --processo 89148
//   (depois de aprovado) ... --apply --aprovado-por "Victor" --registo C:\cdc\kodak-22-registo.json
//   (reverter) ... --reverter C:\cdc\kodak-22-registo.json --apply
// =============================================================================

import { readFileSync, writeFileSync } from 'node:fs';
import { runScript, q, log, colomboOnly } from './lib/common';
import { kodakNewFolder, normalizeKodakFolder } from '../../src/lib/rx-launch';
import { classifyKodakFolder, kodakApplyDecision, type KodakFolderCase } from './lib/kodak-pastas';

type RegistoKodak = {
  _id: string;
  processo: number | null;
  anterior: string | null;
  nova: string;
  motivo: string;
  aprovadoPor: string;
  data: string;
};

type Row = { pac: number; folder: string | null };

void runScript('22-kodak-pastas-calculadas', async args => {
  colomboOnly('22-kodak-pastas-calculadas');
  const { Patient } = await import('@/models');
  const apply = args.flags['apply'] === true && !args.dryRun;
  const onlyProcess = typeof args.flags['processo'] === 'string' ? Number(args.flags['processo']) : null;
  const out = typeof args.flags['out'] === 'string' ? args.flags['out'] : null;
  // 08/12 (ponto 16): pastas partilhadas por pessoas diferentes repõem-se só
  // a pedido, ficha a ficha (--processo N --incluir-partilhadas): fica como
  // no Dentoral, que abria essa pasta para as duas fichas.
  const includeShared = args.flags['incluir-partilhadas'] === true;
  if (includeShared && !onlyProcess) throw new Error('--incluir-partilhadas só com --processo <n.º> (uma ficha de cada vez)');
  const approvedBy = typeof args.flags['aprovado-por'] === 'string' ? String(args.flags['aprovado-por']).trim() : null;
  const registo = typeof args.flags['registo'] === 'string' ? String(args.flags['registo']) : null;
  if (apply && (!approvedBy || !registo))
    throw new Error('--apply exige --aprovado-por "<nome>" e --registo <ficheiro.json> (para auditoria e reversão)');

  // --- reverter a partir de um registo -------------------------------------
  const revertFile = typeof args.flags['reverter'] === 'string' ? String(args.flags['reverter']) : null;
  if (revertFile) {
    const entries = JSON.parse(readFileSync(revertFile, 'utf8')) as RegistoKodak[];
    const revertOps = entries.map(e => ({
      updateOne: {
        // só se a ficha ainda tiver a pasta que o passo 22 lá pôs
        filter: { _id: e._id, kodakFolder: e.nova },
        update: e.anterior === null ? { $unset: { kodakFolder: 1 } } : { $set: { kodakFolder: e.anterior } },
      },
    }));
    log(apply ? 'A reverter' : 'SIMULAÇÃO da reversão (nada foi gravado — usar --apply)', { fichas: revertOps.length });
    if (apply && revertOps.length) {
      const res = await Patient.bulkWrite(revertOps, { ordered: false, timestamps: false });
      log('pastas revertidas', { alteradas: res.modifiedCount, jaDiferentes: revertOps.length - res.modifiedCount });
    }
    return;
  }

  // --- rx_kodak do Colombo (refclinica 1) ---------------------------------
  const rows = await q<Row>('SELECT pac, folder FROM rx_kodak WHERE refclinica = 1 ORDER BY pac');
  const rawByPac = new Map<number, string[]>();
  for (const r of rows) {
    const pac = Number(r.pac);
    (rawByPac.get(pac) ?? rawByPac.set(pac, []).get(pac)!).push(String(r.folder ?? ''));
  }
  const patientsPerFolder = new Map<string, number>();
  const pacsPerFolder = new Map<string, number[]>();
  for (const [pac, raws] of rawByPac) {
    const code = normalizeKodakFolder(raws[raws.length - 1]); // a última linha prevalece (como no passo 16)
    if (!code) continue;
    patientsPerFolder.set(code, (patientsPerFolder.get(code) ?? 0) + 1);
    (pacsPerFolder.get(code) ?? pacsPerFolder.set(code, []).get(code)!).push(pac);
  }
  // 08/12 (ponto 16, n.º 89148): uma pasta "partilhada" pode ser a MESMA
  // pessoa com duas fichas no Dentoral (ex.: ficha antiga e ficha nova).
  // 10/12 (auditoria): mesmo nome + mesma data é só um INDÍCIO — marca-se no
  // CSV para a clínica rever, mas não se repõe sozinho.
  const personKey = (name: unknown, birth: unknown) =>
    `${String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toUpperCase()}|${birth ? new Date(birth as Date).toISOString().slice(0, 10) : ''}`;
  const sharedPacs = [...new Set([...pacsPerFolder.values()].filter(v => v.length > 1).flat())];
  const sharedPeople = new Map<number, string>();
  for (let i = 0; i < sharedPacs.length; i += 1000) {
    const chunk = sharedPacs.slice(i, i + 1000).map(n => `dentoral:${n}`);
    for (const sp of await Patient.find({ legacyId: { $in: chunk } }, { legacyId: 1, name: 1, birthDate: 1 }).lean()) {
      sharedPeople.set(Number(String(sp.legacyId).slice('dentoral:'.length)), personKey(sp.name, sp.birthDate));
    }
  }
  const samePersonFolder = (code: string) => {
    const keys = (pacsPerFolder.get(code) ?? []).map(n => sharedPeople.get(n));
    return keys.length > 1 && keys.every(k => k && k === keys[0] && !k.startsWith('|'));
  };
  let partilhadaMesmaPessoa = 0;

  // --- fichas migradas do Dentoral ------------------------------------------
  const filter: Record<string, unknown> = { legacyId: /^dentoral:\d+$/ };
  if (onlyProcess) filter.processNumber = onlyProcess;
  const cursor = Patient.find(filter, { legacyId: 1, processNumber: 1, name: 1, kodakFolder: 1 }).lean().cursor({ batchSize: 5000 });

  const counts: Record<KodakFolderCase['motivo'], number> = { repor: 0, partilhada: 0, 'formato inválido': 0, 'sem pasta no Dentoral': 0, ok: 0 };
  const csvRows: string[] = ['processo;pasta_cdc;pasta_calculada;pasta_dentoral;pacientes_na_pasta;motivo'];
  const ops: { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }[] = [];
  const registoRows: RegistoKodak[] = [];
  let paraRever = 0;
  for await (const p of cursor) {
    const pac = Number(String(p.legacyId).slice('dentoral:'.length));
    const current = (p.kodakFolder as string | null | undefined) ?? null;
    const calculated = kodakNewFolder(p.processNumber as number | null, p.name as string | null);
    const raws = rawByPac.get(pac) ?? [];
    const c = classifyKodakFolder({ current, calculated, dentoralRaw: raws.length ? raws[raws.length - 1] : null, patientsPerFolder });
    counts[c.motivo]++;
    if (c.motivo === 'ok') continue;
    const sameOne = c.motivo === 'partilhada' && c.dentoralFolder ? samePersonFolder(c.dentoralFolder) : false;
    if (sameOne) partilhadaMesmaPessoa++;
    const decision = kodakApplyDecision({ motivo: c.motivo, includeShared, onlyProcess, approvedBy });
    if (decision === 'review') paraRever++;
    csvRows.push([p.processNumber ?? pac, current ?? '', calculated ?? '', c.dentoralFolder ?? (raws.at(-1) ?? ''), c.sharedWith || '', sameOne ? 'partilhada (mesmo nome e data — rever)' : c.motivo].join(';'));
    if (onlyProcess) log(`n.º ${p.processNumber}`, { pastaNoCdc: current, pastaCalculada: calculated, rxKodak: raws, motivo: c.motivo, pacientesNaPasta: c.sharedWith, mesmoNomeEData: sameOne, decisao: decision });
    if (decision === 'apply' && c.dentoralFolder && current === calculated) {
      registoRows.push({
        _id: String(p._id),
        processo: (p.processNumber as number | null) ?? null,
        anterior: current,
        nova: c.dentoralFolder,
        motivo: c.motivo,
        aprovadoPor: approvedBy ?? '',
        data: new Date().toISOString(),
      });
      ops.push({
        updateOne: {
          // só se a ficha ainda tiver a pasta calculada (nunca sobrepõe outra)
          filter: { _id: p._id, kodakFolder: calculated },
          update: { $set: { kodakFolder: c.dentoralFolder } },
        },
      });
    }
  }

  log(apply ? 'A gravar' : 'SIMULAÇÃO (nada foi gravado — usar --apply)', {
    ...counts,
    partilhadaMesmoNomeEData: partilhadaMesmaPessoa,
    partilhadasParaRever: paraRever,
    aRepor: ops.length,
  });
  if (out) {
    writeFileSync(out, '\uFEFF' + csvRows.join('\n'), 'utf8');
    log(`CSV: ${out} (${csvRows.length - 1} linhas, sem nomes)`);
  }
  if (apply && ops.length) {
    // o registo grava-se ANTES de alterar (auditoria e reversão)
    writeFileSync(registo!, JSON.stringify(registoRows, null, 2), 'utf8');
    log(`Registo: ${registo} (${registoRows.length} fichas, aprovado por ${approvedBy})`);
    const res = await Patient.bulkWrite(ops, { ordered: false, timestamps: false });
    log('pastas repostas', { alteradas: res.modifiedCount });
  }
});
