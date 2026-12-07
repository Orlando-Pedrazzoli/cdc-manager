// 📄 scripts/diagnostico/observacoes-paciente.ts
// =============================================================================
// Pedidos de 04/12 (17): "as observações dos médicos não migraram".
// SÓ LEITURA. Mostra, para um paciente, as observações do Dentoral (obsger,
// na cópia MySQL) e as notas clínicas que estão no CDC (ClinicalRecord.notes),
// por data, para confirmar se migraram.
// Nota: no odontograma da RECEÇÃO as notas clínicas não aparecem de propósito
// (lib/odontogram-history: includeClinicalNotes só na área do médico).
//
// Correr (MySQL do Colombo na porta 3308):
//   npx tsx --env-file=.env.local scripts/diagnostico/observacoes-paciente.ts --processo 89148
// =============================================================================

import { runScript, q, log } from '../migracao/lib/common';

void runScript('observacoes-paciente', async args => {
  const processo = Number(args.flags['processo']);
  if (!Number.isInteger(processo) || processo <= 0) throw new Error('usar --processo <n.º>');
  const { Patient, ClinicalRecord } = await import('@/models');

  const dent = await q<{ Dia: string; Tipo: number; Obs: string | null }>(
    'SELECT Dia, Tipo, CONVERT(Obs USING latin1) AS Obs FROM obsger WHERE Pac = ? ORDER BY Dia',
    [processo],
  );
  const p = await Patient.findOne({ processNumber: processo }, { _id: 1 }).lean();
  const rec = p ? await ClinicalRecord.findOne({ patientId: p._id }, { notes: 1 }).lean() : null;
  const notes = ((rec as { notes?: { createdAt: Date; text: string; legacyId?: string | null }[] } | null)?.notes ?? []);
  const short = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 70);

  log(`Dentoral (obsger): ${dent.length} observações · CDC (notas clínicas): ${notes.length}${p ? '' : ' — ficha não encontrada no CDC'}`);
  console.log('\n— Dentoral —');
  for (const r of dent) console.log(`${String(r.Dia).slice(0, 10)}  tipo ${r.Tipo}  ${short(r.Obs)}`);
  console.log('\n— CDC —');
  for (const n of [...notes].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))) {
    console.log(`${new Date(n.createdAt).toISOString().slice(0, 10)}  ${n.legacyId ? 'migrada ' : 'nova    '}  ${short(n.text)}`);
  }
});
