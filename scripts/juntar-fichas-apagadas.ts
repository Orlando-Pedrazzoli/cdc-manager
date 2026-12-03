// 📄 scripts/juntar-fichas-apagadas.ts
// =============================================================================
// As 6 fichas que existem no CDC mas foram apagadas no Dentoral depois de
// 03/11/2026 (passo 21 da migração): 16509, 34810, 60830, 65352, 88331, 90911.
// Victor, 03/12/2026: "pode juntar e deixar inativa".
//
// Para cada uma procura OUTRA ficha ativa da mesma pessoa:
//   · mesmo NIF; ou
//   · mesmo nome (sem acentos nem maiúsculas) e mesma data de nascimento; ou
//   · mesmo nome e mesmo telemóvel.
// · Com UMA ficha encontrada: passa para ela tudo o que estiver ligado à
//   ficha apagada (marcações, atos, faturas, orçamentos, documentos,
//   laboratório, raio-X, recalls, lista de espera, assinaturas, histórico do
//   Dentoral, notas, vendas, ajustes; anamnese/notas clínicas e odontograma
//   só se a outra ficha ainda não os tiver) e deixa a apagada INATIVA, com a
//   indicação da ficha onde foi juntada.
// · Sem nenhuma: só fica inativa.
// · Com várias: não mexe — indique a certa com --par 16509=12345.
// Nada se apaga. O registo de auditoria fica com cada junção.
//
// Correr (PowerShell, pasta do projeto):
//   npx tsx --env-file=.env.local scripts/juntar-fichas-apagadas.ts           (simulação)
//   npx tsx --env-file=.env.local scripts/juntar-fichas-apagadas.ts --apply   (grava)
//   … --apply --par 16509=12345 --par 34810=67890   (escolher a ficha certa)
// =============================================================================

import mongoose, { type Model } from 'mongoose';
import Patient from '../src/models/Patient';
import Appointment from '../src/models/Appointment';
import Procedure from '../src/models/Procedure';
import Invoice from '../src/models/Invoice';
import TreatmentPlan from '../src/models/TreatmentPlan';
import ClinicalDocument from '../src/models/Document';
import LabCase from '../src/models/LabCase';
import RxRequest from '../src/models/RxRequest';
import Recall from '../src/models/Recall';
import Waitlist from '../src/models/Waitlist';
import SignatureRequest from '../src/models/SignatureRequest';
import LegacyInvoice from '../src/models/LegacyInvoice';
import TreatmentNote from '../src/models/TreatmentNote';
import ProductSale from '../src/models/ProductSale';
import CommissionAdjustment from '../src/models/CommissionAdjustment';
import ClinicalRecord from '../src/models/ClinicalRecord';
import Odontogram from '../src/models/Odontogram';
import User from '../src/models/User';
import AuditLog from '../src/models/AuditLog';

const DELETED_IN_DENTORAL = [16509, 34810, 60830, 65352, 88331, 90911];

/** Coleções que só ligam ao paciente por `patientId` (movem-se todas) */
const MOVABLE: [string, Model<unknown>][] = [
  ['marcações', Appointment as unknown as Model<unknown>],
  ['atos', Procedure as unknown as Model<unknown>],
  ['faturas CDC', Invoice as unknown as Model<unknown>],
  ['orçamentos', TreatmentPlan as unknown as Model<unknown>],
  ['documentos', ClinicalDocument as unknown as Model<unknown>],
  ['laboratório', LabCase as unknown as Model<unknown>],
  ['raio-X', RxRequest as unknown as Model<unknown>],
  ['recalls', Recall as unknown as Model<unknown>],
  ['lista de espera', Waitlist as unknown as Model<unknown>],
  ['assinaturas', SignatureRequest as unknown as Model<unknown>],
  ['histórico Dentoral', LegacyInvoice as unknown as Model<unknown>],
  ['notas do tratamento', TreatmentNote as unknown as Model<unknown>],
  ['vendas', ProductSale as unknown as Model<unknown>],
  ['ajustes de comissão', CommissionAdjustment as unknown as Model<unknown>],
];

function norm(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');

function parsePairs(): Map<number, number> {
  const out = new Map<number, number>();
  process.argv.forEach((a, i) => {
    if (a !== '--par') return;
    const m = /^(\d+)=(\d+)$/.exec(process.argv[i + 1] ?? '');
    if (!m) throw new Error(`--par inválido: "${process.argv[i + 1]}" (usar 16509=12345)`);
    out.set(Number(m[1]), Number(m[2]));
  });
  return out;
}

type P = {
  _id: mongoose.Types.ObjectId;
  name: string;
  processNumber?: number | null;
  status?: string | null;
  nif?: string | null;
  phone?: string | null;
  birthDate?: Date | null;
  legacyData?: Record<string, unknown> | null;
};

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const apply = process.argv.includes('--apply');
  const pairs = parsePairs();
  await mongoose.connect(uri);
  console.log(apply ? '\n*** A GRAVAR ***\n' : '\nSIMULAÇÃO (nada é gravado). Para gravar: --apply\n');

  const sources = (await Patient.find({ processNumber: { $in: DELETED_IN_DENTORAL } })
    .select('name processNumber status nif phone birthDate legacyData')
    .lean()) as P[];

  for (const n of DELETED_IN_DENTORAL) {
    const src = sources.find(s => s.processNumber === n);
    console.log(`── Ficha n.º ${n}`);
    if (!src) {
      console.log('   não encontrada no CDC — nada a fazer\n');
      continue;
    }
    console.log(`   ${src.name} · nasc. ${day(src.birthDate) || '—'} · NIF ${src.nif ?? '—'} · tlm ${src.phone ?? '—'} · ${src.status}`);

    // Candidatas: a indicada em --par, ou procura automática
    let target: P | null = null;
    const forced = pairs.get(n);
    if (forced != null) {
      target = (await Patient.findOne({ processNumber: forced, status: 'active' })
        .select('name processNumber status nif phone birthDate legacyData')
        .lean()) as P | null;
      if (!target) {
        console.log(`   --par ${n}=${forced}: a ficha ${forced} não existe ou não está ativa — não mexo\n`);
        continue;
      }
    } else {
      const or: Record<string, unknown>[] = [];
      if (src.nif) or.push({ nif: src.nif });
      if (src.birthDate) or.push({ birthDate: src.birthDate });
      if (src.phone) or.push({ phone: src.phone });
      const pool = or.length
        ? ((await Patient.find({ _id: { $ne: src._id }, status: 'active', $or: or })
            .select('name processNumber status nif phone birthDate legacyData')
            .limit(200)
            .lean()) as P[])
        : [];
      const sameName = (p: P) => norm(p.name) === norm(src.name);
      const candidates = pool.filter(
        p =>
          (src.nif && p.nif === src.nif) ||
          (sameName(p) && src.birthDate && day(p.birthDate) === day(src.birthDate)) ||
          (sameName(p) && src.phone && p.phone === src.phone),
      );
      for (const c of candidates)
        console.log(`   candidata: n.º ${c.processNumber} ${c.name} · nasc. ${day(c.birthDate) || '—'} · NIF ${c.nif ?? '—'} · tlm ${c.phone ?? '—'}`);
      if (candidates.length > 1) {
        console.log(`   ${candidates.length} candidatas — não mexo. Escolha com --par ${n}=<n.º certo>\n`);
        continue;
      }
      target = candidates[0] ?? null;
    }

    // O que está ligado à ficha apagada
    const counts: [string, number][] = [];
    for (const [label, model] of MOVABLE) {
      const c = await model.countDocuments({ patientId: src._id });
      if (c) counts.push([label, c]);
    }
    const [hasRecord, hasOdo, targetRecord, targetOdo, portalUsers] = await Promise.all([
      ClinicalRecord.exists({ patientId: src._id }),
      Odontogram.countDocuments({ patientId: src._id }),
      target ? ClinicalRecord.exists({ patientId: target._id }) : Promise.resolve(null),
      target ? Odontogram.countDocuments({ patientId: target._id }) : Promise.resolve(0),
      User.countDocuments({ patientId: src._id }),
    ]);
    console.log(
      `   ligado: ${counts.map(([l, c]) => `${l} ${c}`).join(', ') || 'nada nas listas'}` +
        `${hasRecord ? ' · anamnese/notas' : ''}${hasOdo ? ` · odontograma (${hasOdo} versões)` : ''}` +
        `${portalUsers ? ` · conta do portal ${portalUsers}` : ''}`,
    );
    console.log(
      target
        ? `   → juntar na ficha n.º ${target.processNumber} (${target.name}) e deixar a ${n} inativa`
        : '   → sem outra ficha da mesma pessoa: só fica inativa',
    );
    if (!apply) {
      console.log('');
      continue;
    }

    const moved: string[] = [];
    if (target) {
      for (const [label, model] of MOVABLE) {
        const r = await model.updateMany({ patientId: src._id }, { $set: { patientId: target._id } });
        if (r.modifiedCount) moved.push(`${label} ${r.modifiedCount}`);
      }
      if (hasRecord) {
        if (!targetRecord) {
          await ClinicalRecord.updateOne({ patientId: src._id }, { $set: { patientId: target._id } });
          moved.push('anamnese/notas');
        } else {
          const rec = await ClinicalRecord.findOne({ patientId: src._id }).select('notes').lean();
          const notes = (rec as { notes?: unknown[] } | null)?.notes ?? [];
          if (notes.length) {
            await ClinicalRecord.updateOne(
              { patientId: target._id },
              { $push: { notes: { $each: notes } } },
            );
            moved.push(`notas clínicas ${notes.length} (a anamnese da ficha ${target.processNumber} mantém-se)`);
          }
        }
      }
      if (hasOdo) {
        if (!targetOdo) {
          await Odontogram.updateMany({ patientId: src._id }, { $set: { patientId: target._id } });
          moved.push(`odontograma ${hasOdo} versões`);
        } else {
          moved.push(`odontograma NÃO movido (a ficha ${target.processNumber} já tem o seu)`);
        }
      }
      if (portalUsers) moved.push(`conta do portal NÃO movida (${portalUsers}) — ver à mão`);
    }
    await Patient.updateOne(
      { _id: src._id },
      {
        $set: {
          status: 'inactive',
          'legacyData.apagadaNoDentoral': {
            em: new Date(),
            juntadaNaFicha: target?.processNumber ?? null,
            decisao: 'Victor, 03/12/2026: juntar e deixar inativa',
          },
        },
      },
    );
    await AuditLog.create({
      userId: null,
      action: 'update',
      entityType: 'Patient',
      entityId: src._id,
      patientId: src._id,
      summary: target
        ? `Ficha ${n} (apagada no Dentoral) juntada na ficha ${target.processNumber} e inativada — ${moved.join(', ') || 'nada a mover'}`
        : `Ficha ${n} (apagada no Dentoral) inativada — sem outra ficha da mesma pessoa`,
    });
    console.log(`   ✔ feito${moved.length ? `: ${moved.join(', ')}` : ''}\n`);
  }

  await mongoose.disconnect();
  console.log(apply ? 'Concluído.' : 'Simulação concluída. Nada foi gravado.');
}

main().catch(async err => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
