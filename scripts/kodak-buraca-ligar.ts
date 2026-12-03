// 📄 scripts/kodak-buraca-ligar.ts
// =============================================================================
// CDC Clínicas — Raio-X Buraca: ligar os pacientes do arquivo Kodak atual às
// fichas (03/12/2026). Contexto: src/lib/kodak-buraca-match.ts e projeto
// raio-x/lancador-buraca-2026-12-03.md.
//
// 1) PROPOSTA (só lê): a partir da lista do PATIENTS.DBF do gabinete
//    (ficheiro de texto, uma linha por paciente, como o PowerShell a mostra)
//    procura as fichas com o mesmo 1.º e último nome e escreve um CSV:
//
//    npx tsx --env-file=.env.local scripts/kodak-buraca-ligar.ts --lista C:\cdc\inventario\kodak-buraca-lista.txt
//
//    → C:\cdc\inventario\kodak-buraca-ligar.csv (ou --saida <ficheiro>)
//      Coluna "processo": proposta automática só quando é inequívoca; nas
//      linhas REVER escolhe-se o n.º entre os candidatos (Victor). Linha com
//      "processo" vazio = não se liga.
//
// 2) GRAVAR (depois de rever o CSV): sem --gravar só mostra o que faria.
//
//    npx tsx --env-file=.env.local scripts/kodak-buraca-ligar.ts --aplicar C:\cdc\inventario\kodak-buraca-ligar.csv
//    npx tsx --env-file=.env.local scripts/kodak-buraca-ligar.ts --aplicar C:\cdc\inventario\kodak-buraca-ligar.csv --gravar
//
//    Grava legacyData.buraca.kodakFolderAtual. Recusa: pasta inválida, a
//    mesma pasta em dois processos, processo inexistente, ficha que já tem
//    outra pasta (salvo --substituir).
// =============================================================================

import { readFileSync, writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import Patient from '../src/models/Patient';
import Appointment from '../src/models/Appointment';
import Clinic from '../src/models/Clinic';
import { normalizeKodakFolder } from '../src/lib/rx-launch';
import {
  firstLastKey,
  isTestEntry,
  parseKodakLine,
  proposeMatch,
  type KodakEntry,
  type MatchCandidate,
} from '../src/lib/kodak-buraca-match';

function flag(name: string): string | true | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const dmy = (d: Date | null | undefined) =>
  d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : '';

async function proposta(listPath: string, outPath: string) {
  const entries: KodakEntry[] = [];
  const ignored: string[] = [];
  for (const line of readFileSync(listPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const e = parseKodakLine(line);
    if (!e) {
      ignored.push(line.trim());
      continue;
    }
    entries.push(e);
  }
  console.log(`Lista: ${entries.length} pacientes do Kodak (${ignored.length} linhas ignoradas)`);

  const buraca = await Clinic.findOne({ slug: 'buraca' }).select('_id').lean();
  const keys = new Set(entries.map(e => firstLastKey(e.name)).filter(Boolean));
  const byKey = new Map<string, (MatchCandidate & { id: string; birth: Date | null; status: string })[]>();
  const cursor = Patient.find({ processNumber: { $ne: null } })
    .select('name processNumber birthDate status legacyData.buraca')
    .lean()
    .cursor({ batchSize: 5000 });
  for await (const p of cursor) {
    const k = firstLastKey(p.name as string);
    if (!k || !keys.has(k)) continue;
    const b = (p as { legacyData?: { buraca?: unknown } }).legacyData?.buraca;
    const list = byKey.get(k) ?? [];
    list.push({
      id: String(p._id),
      processNumber: p.processNumber as number,
      name: p.name as string,
      buraca: Boolean(b && typeof b === 'object'),
      birth: (p.birthDate as Date | null) ?? null,
      status: String(p.status ?? ''),
    });
    byKey.set(k, list);
  }

  const rows: string[][] = [
    ['pasta', 'nome_kodak', 'processo', 'estado', 'candidatos (n.º · nome · nascimento · consultas na Buraca · ficha)'],
  ];
  const tally = { PROPOSTO: 0, REVER: 0, 'SEM FICHA': 0, TESTE: 0 };
  for (const e of entries) {
    if (isTestEntry(e)) {
      rows.push([e.folder, e.name, '', 'TESTE', '']);
      tally.TESTE++;
      continue;
    }
    const cands = byKey.get(firstLastKey(e.name) ?? '') ?? [];
    const { status, processNumber } = proposeMatch(cands);
    tally[status]++;
    const described = await Promise.all(
      cands
        .sort((a, b) => Number(b.buraca) - Number(a.buraca) || a.processNumber - b.processNumber)
        .map(async c => {
          const n = buraca
            ? await Appointment.countDocuments({ patientId: c.id, clinicId: buraca._id })
            : 0;
          return `${c.processNumber} · ${c.name} · ${dmy(c.birth)} · ${n} · ${c.buraca ? 'Buraca' : 'Colombo'}${c.status === 'active' ? '' : ` (${c.status})`}`;
        }),
    );
    rows.push([e.folder, e.name, processNumber == null ? '' : String(processNumber), status, described.join(' | ')]);
  }
  writeFileSync(outPath, '\uFEFF' + rows.map(r => r.map(csvCell).join(';')).join('\r\n'), 'utf8');
  console.log(`Escrito ${outPath}`, tally);
  if (ignored.length) console.log('Linhas ignoradas:', ignored.slice(0, 10));
  console.log('Nada foi gravado na base.');
}

function parseCsv(text: string): string[][] {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(l => l.trim())
    .map(l => {
      const out: string[] = [];
      let cur = '';
      let q = false;
      for (let i = 0; i < l.length; i++) {
        const ch = l[i];
        if (q) {
          if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') q = false;
          else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === ';' || ch === ',') { out.push(cur); cur = ''; }
        else cur += ch;
      }
      out.push(cur);
      return out;
    });
}

async function aplicar(csvPath: string, gravar: boolean, substituir: boolean) {
  const rows = parseCsv(readFileSync(csvPath, 'utf8')).slice(1);
  const plan: { folder: string; processNumber: number; kodakName: string }[] = [];
  const errors: string[] = [];
  const seenFolder = new Map<string, number>();
  const seenProc = new Map<number, string>();
  for (const r of rows) {
    const [rawFolder, kodakName, rawProc] = r;
    if (!rawProc?.trim()) continue;
    const folder = normalizeKodakFolder(rawFolder);
    const processNumber = Number(rawProc.trim());
    if (!folder || /[\\/]/.test(rawFolder)) { errors.push(`pasta inválida: ${rawFolder}`); continue; }
    if (!Number.isInteger(processNumber) || processNumber < 1) { errors.push(`${folder}: processo inválido "${rawProc}"`); continue; }
    if (seenFolder.has(folder) && seenFolder.get(folder) !== processNumber) { errors.push(`${folder}: em dois processos (${seenFolder.get(folder)} e ${processNumber})`); continue; }
    if (seenProc.has(processNumber) && seenProc.get(processNumber) !== folder) { errors.push(`processo ${processNumber}: duas pastas (${seenProc.get(processNumber)} e ${folder})`); continue; }
    seenFolder.set(folder, processNumber);
    seenProc.set(processNumber, folder);
    plan.push({ folder, processNumber, kodakName });
  }

  let ok = 0;
  for (const p of plan) {
    const doc = await Patient.findOne({ processNumber: p.processNumber })
      .select('name legacyData')
      .lean();
    if (!doc) { errors.push(`processo ${p.processNumber} não existe (${p.folder})`); continue; }
    const legacy = (doc as { legacyData?: unknown }).legacyData;
    const b = legacy && typeof legacy === 'object' ? (legacy as { buraca?: unknown }).buraca : undefined;
    const current = b && typeof b === 'object' ? (b as { kodakFolderAtual?: unknown }).kodakFolderAtual : undefined;
    if (current === p.folder) { console.log(`  = ${p.processNumber} ${doc.name} já tem ${p.folder}`); continue; }
    if (current && !substituir) { errors.push(`processo ${p.processNumber} já tem ${String(current)} (usar --substituir)`); continue; }
    console.log(`  ${gravar ? '✓' : '→'} ${p.processNumber} ${doc.name}  ←  ${p.folder} (${p.kodakName})`);
    if (!gravar) { ok++; continue; }
    // legacyData pode ser null (ficha só do Colombo/CDC) ou não ter "buraca"
    const update =
      legacy && typeof legacy === 'object'
        ? b && typeof b === 'object'
          ? { $set: { 'legacyData.buraca.kodakFolderAtual': p.folder } }
          : { $set: { 'legacyData.buraca': { kodakFolderAtual: p.folder } } }
        : { $set: { legacyData: { buraca: { kodakFolderAtual: p.folder } } } };
    await Patient.collection.updateOne({ _id: doc._id }, update);
    ok++;
  }
  console.log(`\n${gravar ? 'Gravadas' : 'A gravar (simulação — usar --gravar)'}: ${ok}`);
  if (errors.length) {
    console.log(`Recusadas: ${errors.length}`);
    for (const e of errors) console.log('  ✖', e);
  }
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usar --env-file=.env.local).');
  await mongoose.connect(uri);
  try {
    const lista = flag('lista');
    const aplicarCsv = flag('aplicar');
    if (typeof lista === 'string') {
      const saida = flag('saida');
      await proposta(lista, typeof saida === 'string' ? saida : 'C:\\cdc\\inventario\\kodak-buraca-ligar.csv');
    } else if (typeof aplicarCsv === 'string') {
      await aplicar(aplicarCsv, flag('gravar') === true, flag('substituir') === true);
    } else {
      console.log('Usar --lista <ficheiro.txt> (proposta) ou --aplicar <ficheiro.csv> [--gravar].');
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error('✖', err);
  process.exitCode = 1;
});
