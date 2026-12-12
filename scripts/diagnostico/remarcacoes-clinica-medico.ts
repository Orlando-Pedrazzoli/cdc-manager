// 📄 scripts/diagnostico/remarcacoes-clinica-medico.ts
// =============================================================================
// Diagnóstico SÓ DE LEITURA (validação de 12/12/2026, defeito V3)
// -----------------------------------------------------------------------------
// De 15/09 a 12/12/2026 a agenda da receção não carregava a clínica de cada
// marcação. Ao carregar em "Remarcar", o formulário abria com a PRIMEIRA
// clínica da lista (Buraca) e o primeiro médico dela, em vez da clínica e do
// médico da marcação. Quem confirmasse sem reparar mudava a consulta de
// clínica e/ou de médico.
//
// Este script lista as remarcações (marcação nova com rescheduledFromId) em
// que a clínica OU o médico mudaram em relação à original, para a gestão
// confirmar uma a uma com o paciente/médico. Muitas serão legítimas (o
// paciente pediu outra clínica/médico): o script não decide nada.
//
// Garantias: só lê (find/aggregate de leitura, sem índices nem coleções
// novas — autoCreate/autoIndex desligados); não altera nenhum documento.
// Opcional: --csv <ficheiro> grava a lista num CSV no computador.
//
//   npx tsx --env-file=.env.local scripts/diagnostico/remarcacoes-clinica-medico.ts
//   npx tsx --env-file=.env.local scripts/diagnostico/remarcacoes-clinica-medico.ts --desde 2026-12-01 --csv remarcacoes.csv
// =============================================================================

import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';

type Id = mongoose.Types.ObjectId;

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

const fmt = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'Europe/Lisbon',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const when = (d: Date | null | undefined) => (d ? fmt.format(d) : '—');

/** Classificação de uma remarcação (pura — testada) */
function classifyReschedule(
  original: { clinicId: unknown; doctorId: unknown },
  created: { clinicId: unknown; doctorId: unknown },
  firstDoctorOfNewClinic: string | null,
): { clinicChanged: boolean; doctorChanged: boolean; matchesBugDefault: boolean } {
  const clinicChanged = String(original.clinicId) !== String(created.clinicId);
  const doctorChanged = String(original.doctorId ?? '') !== String(created.doctorId ?? '');
  // O defeito pré-selecionava a 1.ª clínica e o 1.º médico dela: coincidir
  // com esse par é um indício (não uma prova) de engano
  const matchesBugDefault =
    clinicChanged && !!firstDoctorOfNewClinic && String(created.doctorId) === firstDoctorOfNewClinic;
  return { clinicChanged, doctorChanged, matchesBugDefault };
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  const since = new Date(`${arg('--desde') ?? '2026-09-15'}T00:00:00Z`);
  if (Number.isNaN(since.getTime())) throw new Error('--desde inválido (AAAA-MM-DD).');
  const csvPath = arg('--csv');

  await mongoose.connect(uri, { autoCreate: false, autoIndex: false });
  const db = mongoose.connection.db!;
  const appts = db.collection('appointments');

  const created = await appts
    .find(
      { rescheduledFromId: { $ne: null }, createdAt: { $gte: since } },
      { projection: { clinicId: 1, doctorId: 1, patientId: 1, startAt: 1, status: 1, createdAt: 1, createdByUserId: 1, rescheduledFromId: 1 } },
    )
    .sort({ createdAt: 1 })
    .toArray();
  const originals = new Map(
    (
      await appts
        .find(
          { _id: { $in: created.map(a => a.rescheduledFromId as Id) } },
          { projection: { clinicId: 1, doctorId: 1, startAt: 1 } },
        )
        .toArray()
    ).map(a => [String(a._id), a]),
  );

  const [clinics, doctors] = await Promise.all([
    db.collection('clinics').find({}, { projection: { name: 1, slug: 1, isActive: 1 } }).toArray(),
    db.collection('doctors').find({}, { projection: { name: 1, active: 1, clinicSchedules: 1 } }).toArray(),
  ]);
  const clinicName = new Map(clinics.map(c => [String(c._id), String(c.name)]));
  const doctorName = new Map(doctors.map(d => [String(d._id), String(d.name)]));
  // 1.º médico ativo (por nome) de cada clínica — o que o defeito pré-selecionava
  const firstDoctor = new Map<string, string>();
  for (const c of clinics) {
    const list = doctors
      .filter(d => d.active && (d.clinicSchedules ?? []).some((cs: { clinicId: unknown }) => String(cs.clinicId) === String(c._id)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (list[0]) firstDoctor.set(String(c._id), String(list[0]._id));
  }

  const rows: string[][] = [];
  for (const n of created) {
    const o = originals.get(String(n.rescheduledFromId));
    if (!o) continue;
    const cls = classifyReschedule(o as unknown as { clinicId: unknown; doctorId: unknown }, n as unknown as { clinicId: unknown; doctorId: unknown }, firstDoctor.get(String(n.clinicId)) ?? null);
    if (!cls.clinicChanged && !cls.doctorChanged) continue;
    rows.push([n._id, n.patientId, n.createdByUserId].map(String));
    rows[rows.length - 1].push(
      when(n.createdAt),
      when(o.startAt),
      clinicName.get(String(o.clinicId)) ?? String(o.clinicId),
      doctorName.get(String(o.doctorId)) ?? 'sem médico',
      when(n.startAt),
      clinicName.get(String(n.clinicId)) ?? String(n.clinicId),
      doctorName.get(String(n.doctorId)) ?? 'sem médico',
      String(n.status),
      [cls.clinicChanged ? 'clínica mudou' : '', cls.doctorChanged ? 'médico mudou' : '', cls.matchesBugDefault ? 'INDÍCIO: 1.º médico da 1.ª clínica (pré-seleção do defeito)' : '']
        .filter(Boolean)
        .join(' · '),
      n.startAt && (n.startAt as Date).getTime() > Date.now() ? 'futura' : 'passada',
    );
  }

  // Nomes de pacientes e de quem remarcou (só para a lista)
  const patients = new Map(
    (
      await db
        .collection('patients')
        .find({ _id: { $in: rows.map(r => new mongoose.Types.ObjectId(r[1])) } }, { projection: { name: 1, processNumber: 1 } })
        .toArray()
    ).map(p => [String(p._id), `${p.name}${p.processNumber != null ? ` (n.º ${p.processNumber})` : ''}`]),
  );
  const users = new Map(
    (
      await db
        .collection('users')
        .find({ _id: { $in: rows.filter(r => /^[0-9a-f]{24}$/.test(r[2])).map(r => new mongoose.Types.ObjectId(r[2])) } }, { projection: { name: 1 } })
        .toArray()
    ).map(u => [String(u._id), String(u.name)]),
  );

  console.log(`Remarcações desde ${since.toISOString().slice(0, 10)}: ${created.length}; com clínica e/ou médico diferentes da original: ${rows.length}\n`);
  for (const r of rows) {
    console.log(
      `${r[12] === 'futura' ? '▶' : ' '} ${patients.get(r[1]) ?? r[1]} — remarcada a ${r[3]} por ${users.get(r[2]) ?? 'desconhecido'}\n` +
        `    antes: ${r[4]} · ${r[5]} · ${r[6]}\n` +
        `    agora: ${r[7]} · ${r[8]} · ${r[9]} (${r[10]}, ${r[12]})\n` +
        `    ${r[11]} · marcação ${r[0]}\n`,
    );
  }
  console.log('▶ = consulta ainda por acontecer (confirmar primeiro estas).');

  if (csvPath) {
    const header = ['marcacao', 'paciente', 'remarcada_em', 'remarcada_por', 'antes_data', 'antes_clinica', 'antes_medico', 'agora_data', 'agora_clinica', 'agora_medico', 'estado', 'alteracoes', 'futura_ou_passada'];
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines = rows.map(r =>
      [r[0], patients.get(r[1]) ?? r[1], r[3], users.get(r[2]) ?? '', r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12]].map(esc).join(';'),
    );
    writeFileSync(csvPath, '﻿' + [header.join(';'), ...lines].join('\r\n'), 'utf8');
    console.log(`\nCSV gravado em ${csvPath} (abre no Excel).`);
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e instanceof Error ? e.message : e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
