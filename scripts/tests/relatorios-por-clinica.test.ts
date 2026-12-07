// 📄 scripts/tests/relatorios-por-clinica.test.ts
// Pedidos de 04/12 (04.4, Victor A7): Colombo e Buraca em duas tabelas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/app/admin/relatorios/page.tsx', 'utf8');
// produção e estornos agrupados por médico E clínica
assert.equal((src.match(/_id: \{ d: '\$doctorId', c: '\$clinicId' \}/g) ?? []).length, 2);
// comissão ao receber, por receber e recebido com a chave médico|clínica
assert.ok(src.includes('dc(x.proc.doctorId, x.proc.clinicId)'));
assert.ok(src.includes('dc(p.proc.doctorId, p.proc.clinicId)'));
assert.ok(src.includes("monthInvoices.filter(i => String(i.clinicId) === c)"));
// uma tabela (com total) por clínica, e a clínica no CSV
assert.ok(src.includes('clinicTables.map(ct =>'));
assert.ok(src.includes('{doctorTable(ct.rows, ct.name)}'));
assert.ok(src.includes("'Clínica',"));
console.log('relatorios-por-clinica: ok');
