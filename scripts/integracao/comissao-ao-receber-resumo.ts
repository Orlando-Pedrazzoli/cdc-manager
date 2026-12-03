// 📄 scripts/integracao/comissao-ao-receber-resumo.ts
// =============================================================================
// SÓ LEITURA. Resumo da comissão por profissional num mês, com a regra de
// 03/12/2026 (comissão ao receber), para conferir antes e depois do merge.
//
//   npx tsx --env-file=.env.local scripts/integracao/comissao-ao-receber-resumo.ts [AAAA-MM]
//
// Por profissional: comissão da regra antiga (atos até 02/12), comissão dos
// pagamentos recebidos no mês (atos desde 03/12), estornos, e o que fica por
// receber hoje. Não escreve nada na base.
// =============================================================================

import mongoose from 'mongoose';
import Procedure from '../../src/models/Procedure';
import Doctor from '../../src/models/Doctor';
import CommissionAdjustment from '../../src/models/CommissionAdjustment';
import {
  adjustmentsMatch,
  lisbonMonthOf,
  monthBoundsUtc,
  producedProceduresMatch,
  OLD_RULE_COMMISSION_SUM,
} from '../../src/lib/commission-accounting';
import {
  loadPaidCommissionMovements,
  loadPendingCommission,
  sumByDoctor,
} from '../../src/lib/commission-on-payment-data';

const eur = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI não definida (usa --env-file=.env.local).');
  const mes = /^\d{4}-\d{2}$/.test(process.argv[2] ?? '')
    ? process.argv[2]
    : lisbonMonthOf(new Date());
  const [start, end] = monthBoundsUtc(mes);
  await mongoose.connect(uri);

  const [old, adj, paid, pending, doctors] = await Promise.all([
    Procedure.aggregate<{ _id: mongoose.Types.ObjectId; comm: number; n: number }>([
      { $match: producedProceduresMatch(start, end) },
      { $group: { _id: '$doctorId', comm: OLD_RULE_COMMISSION_SUM, n: { $sum: 1 } } },
    ]),
    CommissionAdjustment.aggregate<{ _id: mongoose.Types.ObjectId; comm: number }>([
      { $match: adjustmentsMatch(start, end) },
      { $group: { _id: '$doctorId', comm: { $sum: '$commissionCents' } } },
    ]),
    loadPaidCommissionMovements({ from: start, to: end }),
    loadPendingCommission({}),
    Doctor.find({ excludeFromReports: { $ne: true } }).select('name').lean(),
  ]);
  const name = new Map(doctors.map(d => [String(d._id), d.name as string]));
  const oldBy = new Map(old.map(r => [String(r._id), r.comm]));
  const adjBy = new Map(adj.map(r => [String(r._id), r.comm]));
  const paidBy = sumByDoctor(paid);
  const pendBy = new Map<string, { c: number; n: number }>();
  for (const p of pending) {
    const k = String(p.proc.doctorId);
    const e = pendBy.get(k) ?? { c: 0, n: 0 };
    e.c += p.pendingCents;
    e.n += 1;
    pendBy.set(k, e);
  }
  // Só profissionais reais (as contas de teste não estão em `name`)
  const ids = new Set(
    [...oldBy.keys(), ...adjBy.keys(), ...paidBy.keys(), ...pendBy.keys()].filter(id =>
      name.has(id),
    ),
  );
  console.log(`\nComissões de ${mes} (só leitura)\n`);
  console.log('Profissional | Regra antiga | Pagamentos do mês | Estornos | Total do mês | Por receber hoje');
  let tot = 0;
  let totPend = 0;
  for (const id of [...ids].sort((a, b) => (name.get(a) ?? '').localeCompare(name.get(b) ?? ''))) {
    const o = oldBy.get(id) ?? 0;
    const p = paidBy.get(id) ?? 0;
    const a = adjBy.get(id) ?? 0;
    const pe = pendBy.get(id);
    tot += o + p + a;
    totPend += pe?.c ?? 0;
    console.log(
      `${name.get(id) ?? id} | ${eur(o)} | ${eur(p)} | ${eur(a)} | ${eur(o + p + a)} | ${pe ? `${eur(pe.c)} (${pe.n} atos)` : '—'}`,
    );
  }
  console.log(`\nTotal do mês: ${eur(tot)} · Por receber hoje: ${eur(totPend)}`);

  console.log(`\nMovimentos de pagamento no mês: ${paid.length}`);
  for (const m of paid) {
    console.log(
      `  ${m.at.toISOString().slice(0, 16)} · ${name.get(String(m.proc.doctorId)) ?? String(m.proc.doctorId)} · ${m.proc.nameSnapshot} · ${m.kind} · recebido ${eur(m.receivedCents)} · comissão ${eur(m.commissionCents)}`,
    );
  }
  console.log(`\nAtos com comissão por receber hoje: ${pending.length}`);
  for (const p of pending) {
    console.log(
      `  ${(p.proc.executedAt ?? p.proc.createdAt)?.toISOString().slice(0, 16)} · médico ${name.get(String(p.proc.doctorId)) ?? String(p.proc.doctorId)} · ${p.proc.nameSnapshot} · estado ${p.proc.status} · valor ${eur(p.proc.priceCents)} · falta pagar ${eur(p.dueCents)} · por receber ${eur(p.pendingCents)}`,
    );
  }
  console.log('');
  await mongoose.disconnect();
}

main().catch(async err => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
