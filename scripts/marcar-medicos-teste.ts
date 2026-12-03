// 📄 scripts/marcar-medicos-teste.ts
// =============================================================================
// Marca as contas de TESTE dos médicos para ficarem fora dos relatórios de
// produção e comissões (pedido do Victor, 03/12/2026: "Pode retirar o Dr.
// Testanto e os testes do relatório?").
//
// Só muda um campo: doctors.excludeFromReports = true. Não apaga nada, não
// mexe em atos, marcações, faturas nem estornos; a conta continua a existir.
// Encontra os nomes "Dr. Testanto", "Dr. Teste", "Dr. Teste 2"… (sem
// distinguir maiúsculas). Lista primeiro; só grava com --apply.
//
//   npx tsx --env-file=.env.local scripts/marcar-medicos-teste.ts            (simulação)
//   npx tsx --env-file=.env.local scripts/marcar-medicos-teste.ts --apply    (grava)
//   npx tsx --env-file=.env.local scripts/marcar-medicos-teste.ts --undo     (volta atrás)
// =============================================================================

import mongoose from 'mongoose';

const TEST_NAME = /^\s*dra?\.?\s+(testanto|teste(\s+\d+)?)\s*$/i;

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  const undo = process.argv.includes('--undo');
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  const doctors = await db
    .collection('doctors')
    .find({}, { projection: { name: 1, active: 1, excludeFromReports: 1 } })
    .toArray();
  const targets = doctors.filter(d => TEST_NAME.test(String(d.name ?? '')));

  console.log(
    undo ? '\n*** A DESMARCAR ***\n' : apply ? '\n*** A GRAVAR ***\n' : '\nSIMULAÇÃO (nada é gravado). Para gravar: --apply\n',
  );
  for (const d of targets) {
    const [procs, appts] = await Promise.all([
      db.collection('procedures').countDocuments({ doctorId: d._id }),
      db.collection('appointments').countDocuments({ doctorId: d._id }),
    ]);
    console.log(
      `${d.name} · ${d.active ? 'ativo' : 'inativo'} · ${procs} atos · ${appts} marcações · ${d.excludeFromReports ? 'já fora dos relatórios' : 'nos relatórios'}`,
    );
  }
  if (targets.length === 0) console.log('Nenhuma conta de teste encontrada.');

  if ((apply || undo) && targets.length > 0) {
    const r = await db.collection('doctors').updateMany(
      { _id: { $in: targets.map(d => d._id) } },
      { $set: { excludeFromReports: !undo } },
    );
    console.log(`\n✔ ${r.modifiedCount} conta(s) ${undo ? 'de volta aos' : 'fora dos'} relatórios.`);
  }
  await mongoose.disconnect();
}

main().catch(async err => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
