// 📄 scripts/diagnostico/fechar-atendimentos-cobrados.ts
// =============================================================================
// Pedidos de 04/12 (10) + Victor C4 (07/12): sem "Tudo OK", o atendimento
// fecha sozinho na cobrança — mas só a partir desta versão. As consultas de
// 02/12 em diante já cobradas e que ninguém fechou com "Tudo OK" ficariam
// cinzentas ("Por cobrar"). Este passo fecha-as com a hora da fatura (a mais
// recente dos atos da consulta) e quem cobrou.
// SIMULAÇÃO por omissão; --apply grava. Só consultas concluídas, sem closedAt,
// com TODOS os atos cobrados (status invoiced com fatura).
//
//   npx tsx --env-file=.env.local scripts/diagnostico/fechar-atendimentos-cobrados.ts
// =============================================================================

import mongoose from 'mongoose';

const FROM = new Date('2026-12-02T00:00:00Z'); // arranque do CDC

async function main() {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI em falta (.env.local)');
  await mongoose.connect(uri);
  const { Appointment, Procedure, Invoice } = await import('@/models');

  const appts = await Appointment.find(
    { status: 'completed', closedAt: null, startAt: { $gte: FROM } },
    { _id: 1 },
  ).lean();
  const ids = appts.map(a => a._id);
  const procs = await Procedure.find(
    { appointmentId: { $in: ids }, status: { $ne: 'void' } },
    { appointmentId: 1, status: 1, invoiceId: 1 },
  ).lean();
  const invIds = [...new Set(procs.map(p => String(p.invoiceId ?? '')).filter(Boolean))];
  const invs = await Invoice.find({ _id: { $in: invIds }, status: { $ne: 'voided' } }, { createdAt: 1, issuedByUserId: 1 }).lean();
  const invById = new Map(invs.map(i => [String(i._id), i]));

  const byAppt = new Map<string, typeof procs>();
  for (const p of procs) {
    const k = String(p.appointmentId);
    (byAppt.get(k) ?? byAppt.set(k, []).get(k)!).push(p);
  }
  let semAtos = 0, porCobrar = 0;
  const ops: { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }[] = [];
  for (const a of appts) {
    const list = byAppt.get(String(a._id)) ?? [];
    if (list.length === 0) { semAtos++; continue; }
    const docs = list.map(p => (p.invoiceId ? invById.get(String(p.invoiceId)) : undefined));
    if (docs.some(d => !d)) { porCobrar++; continue; }
    const last = docs.reduce((x, y) => (new Date(y!.createdAt as Date) > new Date(x!.createdAt as Date) ? y : x))!;
    ops.push({
      updateOne: {
        filter: { _id: a._id, status: 'completed', closedAt: null },
        update: { $set: { closedAt: last.createdAt, closedByUserId: last.issuedByUserId ?? null } },
      },
    });
  }
  console.log(`Concluídas sem fecho desde 02/12: ${appts.length} · todas cobradas (a fechar): ${ops.length} · ainda por cobrar: ${porCobrar} · sem atos: ${semAtos}`);
  if (!apply) console.log('SIMULAÇÃO — nada foi gravado. Para gravar: --apply');
  else if (ops.length) {
    const res = await Appointment.bulkWrite(ops, { ordered: false });
    console.log(`Fechadas: ${res.modifiedCount}`);
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
