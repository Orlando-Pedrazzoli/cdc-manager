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
