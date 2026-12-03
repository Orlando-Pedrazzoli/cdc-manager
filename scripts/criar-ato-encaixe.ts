// 📄 scripts/criar-ato-encaixe.ts
// =============================================================================
// Ato "Encaixe" para marcações curtas (Victor, 03/12/2026: "cria um
// tratamento chamado encaixe"). Ponto 04 da parte 2 do primeiro dia: marcar
// 15 minutos para o médico ver o paciente ou tirar um ponto, sem estar preso
// ao tempo de outro ato.
//   · 15 min, sem intervalo depois (a receção acerta de 5 em 5 na marcação)
//   · 0,00 €, categoria CONSULTAS, só marcável na receção
// A marcação não cria atos nem cobranças: se o médico fizer algum
// tratamento, lança-o na consulta, como sempre.
// Idempotente (slug "encaixe"): correr duas vezes não cria dois.
//
// Correr (PowerShell, pasta do projeto):
//   npx tsx --env-file=.env.local scripts/criar-ato-encaixe.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/criar-ato-encaixe.ts --apply   (grava)
// =============================================================================

import mongoose from 'mongoose';
import TreatmentType from '../src/models/TreatmentType';

const ENCAIXE = {
  slug: 'encaixe',
  name: 'Encaixe',
  specialty: 'dentisteria' as const,
  category: 'CONSULTAS',
  chartEffect: 'none' as const,
  controlsTooth: false,
  requiresRxConsent: false,
  durationMin: 15,
  bufferMin: 0,
  bookableOnline: false,
  requiresEvaluation: false,
  priceCents: 0,
  costCents: 0,
  source: 'clinic-confirmed' as const,
  notes:
    'Marcação curta (ver o paciente, tirar um ponto). Pedido do Victor a 03/12/2026. Não gera cobrança; a duração acerta-se na marcação.',
  active: true,
};

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(uri);

  // 03/12/2026: atos criados no CDC com `dentoralCode: null` gravado
  // bloqueavam o índice único (só podia haver um). Retira o null (o campo
  // fica ausente, que é o que o índice "sparse" ignora). Não toca nos atos
  // do Dentoral, que têm código.
  const withNull = await TreatmentType.collection.countDocuments({ dentoralCode: { $type: 'null' } });
  if (withNull) {
    if (apply) {
      const r = await TreatmentType.collection.updateMany(
        { dentoralCode: { $type: 'null' } },
        { $unset: { dentoralCode: '' } },
      );
      console.log(`Corrigido o código vazio em ${r.modifiedCount} ato(s) criados no CDC.`);
    } else {
      console.log(`SIMULAÇÃO: ${withNull} ato(s) criados no CDC com código vazio seriam corrigidos.`);
    }
  }

  const existing = await TreatmentType.findOne({ slug: ENCAIXE.slug }).lean();
  if (existing) {
    console.log(
      `Já existe: "${existing.name}" · ${existing.durationMin}+${existing.bufferMin} min · ${(existing.priceCents / 100).toFixed(2)} € · ${existing.active ? 'ativo' : 'INATIVO'}`,
    );
    if (!existing.active && apply) {
      await TreatmentType.updateOne({ _id: existing._id }, { $set: { active: true } });
      console.log('Reativado.');
    }
  } else if (!apply) {
    console.log('SIMULAÇÃO: seria criado o ato "Encaixe" (15 min, 0,00 €, CONSULTAS). Para gravar: --apply');
  } else {
    const created = await TreatmentType.create(ENCAIXE);
    console.log(`Criado: "${created.name}" (${String(created._id)}) · 15 min · 0,00 €`);
  }
  await mongoose.disconnect();
}

main().catch(async err => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
