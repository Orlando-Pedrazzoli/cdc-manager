// 📄 scripts/tests/ranking-medicos-04-12.test.ts
// Pedidos de 04/12 (20) + Victor B3: Ranking dos médicos.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { averageVisitMinutes, distinctLisbonDays, sortRanking, type RankingRow } from '../../src/lib/doctor-ranking';

const t = (s: string) => new Date(s);
// chegada → cobrança; sem saída ou com mais de 12 h não conta
assert.equal(
  averageVisitMinutes([
    { checkedInAt: t('2026-12-07T10:00:00Z'), exitAt: t('2026-12-07T10:40:00Z') },
    { checkedInAt: t('2026-12-07T11:00:00Z'), exitAt: t('2026-12-07T11:20:00Z') },
    { checkedInAt: t('2026-12-07T12:00:00Z'), exitAt: null },
    { checkedInAt: t('2026-12-04T21:34:00Z'), exitAt: t('2026-12-07T11:46:00Z') },
  ]),
  30,
);
assert.equal(averageVisitMinutes([]), null);
// dias em Lisboa (verão: 23:30Z de 31/07 já é 01/08)
assert.equal(distinctLisbonDays([t('2026-07-31T23:30:00Z'), t('2026-08-01T10:00:00Z'), t('2026-08-02T09:00:00Z')]), 2);

const row = (id: string, produced: number, acts: number): RankingRow => ({ doctorId: id, producedCents: produced, acts, patients: 0, plansPresented: 0, plansPresentedCents: 0, plansAccepted: 0, avgMinutes: null, days: 0, payableCents: 0, clinicShareCents: 0 });
assert.deepEqual(sortRanking([row('a', 100, 1), row('b', 300, 1), row('c', 100, 5)]).map(r => r.doctorId), ['b', 'c', 'a']);

const page = readFileSync('src/app/admin/relatorios/ranking/page.tsx', 'utf8');
assert.ok(page.includes("session.user.role !== 'admin'"));
assert.ok(page.includes('/admin/faturacao-medico?'));
assert.ok(page.includes('Date.UTC(ty, tm - 1, tday - 1)'));
const lib = readFileSync('src/lib/doctor-ranking.ts', 'utf8');
assert.ok(lib.includes('proposedAt: { $gte: start, $lt: end }'));
assert.ok(lib.includes('exitAt: (v.closedAt ?? v.completedAt)'));
console.log('ranking-medicos-04-12: ok');
