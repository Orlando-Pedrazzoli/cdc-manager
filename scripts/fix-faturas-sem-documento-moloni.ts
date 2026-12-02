// 📄 scripts/fix-faturas-sem-documento-moloni.ts
// =============================================================================
// 02/12/2026 — faturas com número Moloni mas SEM documento Moloni.
// -----------------------------------------------------------------------------
// As cobranças de 0,00 € de 02/12 ficaram "Emitida · FT COL2026/1" sem nunca
// terem sido criadas no Moloni (o Moloni respondeu sem document_id e o CDC foi
// buscar o número de outro documento). Este script tira-lhes o número e o
// ATCUD emprestados; o resto da cobrança fica igual.
//
//   npx tsx --env-file=.env.local scripts/fix-faturas-sem-documento-moloni.ts           (só mostra)
//   npx tsx --env-file=.env.local scripts/fix-faturas-sem-documento-moloni.ts --apply   (corrige)
// =============================================================================

import mongoose from 'mongoose';
import Invoice from '../src/models/Invoice';
import Patient from '../src/models/Patient';
import AuditLog from '../src/models/AuditLog';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file).');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(uri);
  console.log(apply ? '⚠ MODO GRAVAÇÃO (--apply)\n' : 'SIMULAÇÃO — nada é gravado (usar --apply para corrigir)\n');

  const bad = await Invoice.find({
    moloniDocumentNumber: { $ne: null },
    $or: [{ moloniDocumentId: null }, { moloniDocumentId: { $exists: false } }, { moloniDocumentId: { $lte: 0 } }],
  })
    .select('createdAt totalCents status moloniDocumentNumber atcud patientId clinicId')
    .lean();
  const pats = await Patient.find({ _id: { $in: bad.map(b => b.patientId) } }).select('name processNumber').lean();
  const pat = new Map(pats.map(p => [String(p._id), p]));
  console.log(`Faturas com número mas sem documento no Moloni: ${bad.length}`);
  for (const b of bad) {
    const p = pat.get(String(b.patientId));
    console.log(`  ${b.createdAt.toISOString().slice(0, 16)}  ${b.moloniDocumentNumber}  ${(b.totalCents / 100).toFixed(2)} €  ${b.status}  ${p?.processNumber ?? '?'} ${p?.name ?? ''}`);
  }

  if (apply && bad.length) {
    for (const b of bad) {
      await Invoice.updateOne(
        { _id: b._id },
        { $set: { moloniDocumentNumber: null, atcud: null, moloniDocumentSetId: null, moloniDocumentId: null } },
      );
      await AuditLog.create({
        userId: null,
        action: 'update',
        entityType: 'Invoice',
        entityId: String(b._id),
        patientId: b.patientId,
        clinicId: b.clinicId,
        summary: `Correção 02/12/2026: retirado o número ${b.moloniDocumentNumber} (e ATCUD) — o documento nunca foi criado no Moloni${b.totalCents === 0 ? ' (cobrança de 0,00 €, sem fatura)' : ''}.`,
      });
    }
    console.log(`\n✓ ${bad.length} corrigida(s).`);
  } else if (bad.length) {
    console.log('\nNada gravado. Correr com --apply para corrigir.');
  }
  await mongoose.disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
