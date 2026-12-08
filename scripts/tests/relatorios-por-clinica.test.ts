// 📄 scripts/tests/relatorios-por-clinica.test.ts
// Pedidos de 04/12 (04.4, Victor A7): Colombo e Buraca em duas tabelas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/app/admin/relatorios/page.tsx', 'utf8');
// 08/12: o cálculo por médico × clínica passou para lib/doctor-month-totals
// (o mesmo da Faturação do médico)
const lib = readFileSync('src/lib/doctor-month-totals.ts', 'utf8');
assert.ok(src.includes('loadDoctorClinicTotals({ start, end })'));
// produção e estornos agrupados por médico E clínica
assert.equal((lib.match(/_id: \{ d: '\$doctorId', c: '\$clinicId' \}/g) ?? []).length, 2);
// comissão ao receber, por receber e recebido com a chave médico|clínica
assert.ok(lib.includes('dcKey(x.proc.doctorId, x.proc.clinicId)'));
assert.ok(lib.includes('dcKey(p.proc.doctorId, p.proc.clinicId)'));
assert.ok(lib.includes("monthInvoices.filter(i => String(i.clinicId) === c)"));
// uma tabela (com total) por clínica, e a clínica no CSV
assert.ok(src.includes('clinicTables.map(ct =>'));
assert.ok(src.includes('{doctorTable(ct.rows, ct.name)}'));
assert.ok(src.includes("'Clínica',"));
console.log('relatorios-por-clinica: ok');
