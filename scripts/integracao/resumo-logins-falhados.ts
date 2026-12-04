// 📄 scripts/integracao/resumo-logins-falhados.ts
// =============================================================================
// Auditoria 04/12/2026, passo 6 — erros CredentialsSignin nos logs da Vercel.
// Resume os "login-failed" da auditoria (o authorize regista sempre o motivo:
// utilizador desconhecido, senha errada, conta bloqueada, conta inativa).
// SÓ LEITURA (autoIndex/autoCreate desligados). Mostra os utilizadores só
// pelas duas primeiras letras e o fim do _id — nunca senhas.
//
//   npx tsx --env-file=.env.local scripts/integracao/resumo-logins-falhados.ts
//   npx tsx --env-file=.env.local scripts/integracao/resumo-logins-falhados.ts 30   (dias)
// =============================================================================

import mongoose from 'mongoose';

const mask = (s: string) => (s.length <= 2 ? '**' : `${s.slice(0, 2)}***`);

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Defina MONGODB_URI (--env-file=.env.local).');
  const days = Number(process.argv[2] ?? 7) || 7;
  // autoIndex/autoCreate desligados: ligar-se NUNCA cria índices nem coleções
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  const since = new Date(Date.now() - days * 86_400_000);

  const fails = await db
    .collection('auditlogs')
    .find({ action: 'login-failed', createdAt: { $gte: since } })
    .project({ userId: 1, summary: 1, createdAt: 1 })
    .sort({ createdAt: -1 })
    .toArray();
  const ok = await db.collection('auditlogs').countDocuments({ action: 'login', createdAt: { $gte: since } });
  console.log(`Últimos ${days} dias: ${fails.length} logins falhados · ${ok} logins com sucesso registados\n`);

  // Motivo (o texto do summary sem o identificador escrito)
  const byReason = new Map<string, number>();
  const byWho = new Map<string, { n: number; last: Date; reasons: Set<string> }>();
  for (const f of fails) {
    const summary = String(f.summary ?? '');
    const reason = summary.replace(/\(.*\)$/, '').trim() || '(sem motivo)';
    byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
    const typed = summary.match(/\((.*)\)$/)?.[1];
    const who = f.userId ? `utilizador …${String(f.userId).slice(-6)}` : `escrito "${mask(typed ?? '?')}"`;
    const w = byWho.get(who) ?? { n: 0, last: f.createdAt as Date, reasons: new Set<string>() };
    w.n++;
    w.reasons.add(reason);
    byWho.set(who, w);
  }
  console.log('Por motivo:');
  for (const [r, n] of [...byReason].sort((a, b) => b[1] - a[1])) console.log(`   ${n} × ${r}`);
  console.log('\nPor conta:');
  for (const [who, w] of [...byWho].sort((a, b) => b[1].n - a[1].n)) {
    console.log(`   ${who}: ${w.n} · último ${w.last.toISOString().slice(0, 16).replace('T', ' ')} UTC · ${[...w.reasons].join(' / ')}`);
  }
  await mongoose.disconnect();
}

main().catch(async e => {
  console.error('✖', e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
