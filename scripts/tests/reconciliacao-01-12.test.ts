// 📄 scripts/tests/reconciliacao-01-12.test.ts
// Regra de comissão do Dentoral, conferida contra os relatórios reais de
// 01/12/2026 (valores líquidos de cada ato, em cêntimos, por médico).
import assert from 'node:assert/strict';
import { dentoralCommissionCents, dentoralCommissionTotalCents } from '../reconciliacao/regras-dentoral';

const ATOS_0112: Record<string, { atos: number[]; producao: number; comissao: number }> = {
  'Camila Lameira': { atos: [6000, 5400, 32000, 6000, 1500, 2500, 15000, 6000, 1500, 6000, 6000, 6000, 6000, 6000, 6000, 6000, 6000, 6000, 1500, 4000, 1500, 6000, 1500, 1000, 3000, 1500, 2500, 1500, 6000, 2500], producao: 162400, comissao: 64960 },
  'Ana Paula Borges': { atos: [6000, 6000, 6000, 6000, 6000, 6000, 15000, 6000, 6000, 15000, 6000, 5400, 6000, 6000, 2500, 15000, 21500, 21500, 6000, 6000], producao: 173900, comissao: 69560 },
  'Christina Hastenreiter': { atos: [10000, 6000, 15000, 6000, 6000, 6000, 6000, 1500, 6000, 6000, 6000, 3999, 7000, 6000], producao: 91499, comissao: 36600 },
  'Nataliia Galka': { atos: [1500, 1000, 6000, 9000, 9000, 7000, 6000, 10000, 1350, 6300, 6300], producao: 63450, comissao: 25380 },
  'Flávia Cardoso': { atos: [1500, 2500, 1500, 6000, 7000, 7000, 1500, 6000, 2500, 1500, 6000, 1500, 2500], producao: 47000, comissao: 18800 },
  'Éder Quedas Ferreira': { atos: [7000, 1500, 6000, 7000, 7000, 1500, 7000, 8000], producao: 45000, comissao: 18000 },
  'Orlando Cêpa': { atos: [1500, 1000, 6000, 1500, 1000, 6000, 1500, 1000, 6000, 1500, 1000, 6000], producao: 34000, comissao: 13600 },
  'Marcelo Marques': { atos: [6000, 1500, 7000, 7000, 1500, 2500], producao: 25500, comissao: 10200 },
};

// arredondamento por ato
assert.equal(dentoralCommissionCents(3999), 1600);
assert.equal(dentoralCommissionCents(1350), 540);
assert.equal(dentoralCommissionCents(0), 0);

let atos = 0, producao = 0, comissao = 0;
for (const [medico, d] of Object.entries(ATOS_0112)) {
  const soma = d.atos.reduce((a, b) => a + b, 0);
  assert.equal(soma, d.producao, `${medico}: produção`);
  assert.equal(dentoralCommissionTotalCents(d.atos), d.comissao, `${medico}: comissão`);
  atos += d.atos.length;
  producao += soma;
  comissao += dentoralCommissionTotalCents(d.atos);
}
// totais do relatório do Victor (slide 7)
assert.equal(atos, 114);
assert.equal(producao, 642749);
assert.equal(comissao, 257100);
// 39,99 € × 40 % = 15,996 € → o Dentoral grava 16,00 € no ato
assert.notEqual(3999 * 0.4, 1600);

console.log('reconciliacao-01-12: ok');

// --- ligação ato → linha da fatura e plano de correção ----------------------
import { matchActsToDocLines, plannedFix } from '../reconciliacao/regras-dentoral';

const acts = [
  { aux: 1, pac: 90869, code: '028', clinico: 10 }, // 2 restaurações iguais (Dra. Flávia)
  { aux: 2, pac: 90869, code: '028', clinico: 10 },
  { aux: 3, pac: 49878, code: '650', clinico: 9 }, // desconto 10 % (Dra. Camila)
  { aux: 4, pac: 49489, code: '002', clinico: 8 }, // sem fatura (Dr. Éder)
  { aux: 5, pac: 58143, code: '082', clinico: 9 }, // faturado acima do registo (250 → 320)
];
const docLines = [
  { terc: 90869, code: '028', clinico: 10, doc: 'FR 177669', netCents: 7000, discountPct: 0 },
  { terc: 90869, code: '028', clinico: 10, doc: 'FR 177669', netCents: 7000, discountPct: 0 },
  { terc: 49878, code: '650', clinico: 9, doc: 'FR 177699', netCents: 5400, discountPct: 10 },
  { terc: 58143, code: '082', clinico: 9, doc: 'FR 177681', netCents: 32000, discountPct: 0 },
];
const m = matchActsToDocLines(acts, docLines);
assert.equal(m.get(1)?.doc, 'FR 177669');
assert.equal(m.get(2)?.doc, 'FR 177669');
assert.equal(m.get(4), null);
// mesmo código noutro médico não liga
assert.equal(matchActsToDocLines([{ aux: 9, pac: 90869, code: '028', clinico: 99 }], docLines).get(9), null);

const flavia = plannedFix(7500, m.get(1)!, 'anular');
assert.deepEqual([flavia.priceCents, flavia.commissionCents, flavia.status, flavia.discountCents], [7000, 2800, 'invoiced', 0]);
const camila = plannedFix(6000, m.get(3)!, 'anular');
assert.deepEqual([camila.priceCents, camila.discountMode, camila.discountPct, camila.discountCents, camila.commissionCents], [5400, 'percent', 10, 600, 2160]);
const branq = plannedFix(25000, m.get(5)!, 'anular');
assert.deepEqual([branq.priceCents, branq.commissionCents, branq.discountCents], [32000, 12800, 0]);
assert.equal(branq.commissionRate, 0.4);
// sem fatura: as três decisões possíveis do Victor
assert.deepEqual([plannedFix(1500, null, 'anular').status, plannedFix(1500, null, 'anular').commissionCents], ['void', 0]);
assert.deepEqual([plannedFix(1500, null, 'cobrar').status, plannedFix(1500, null, 'cobrar').commissionCents], ['completed', 600]);
assert.deepEqual([plannedFix(1500, null, 'manter').status, plannedFix(1500, null, 'manter').priceCents], ['invoiced', 1500]);

console.log('reconciliacao-01-12 (ligação e correção): ok');
