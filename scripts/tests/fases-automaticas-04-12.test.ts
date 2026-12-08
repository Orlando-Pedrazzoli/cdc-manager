// 📄 scripts/tests/fases-automaticas-04-12.test.ts
// Pedidos de 04/12 (15, Giulia): as fases do orçamento avançam sozinhas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickPlanItemForAct } from '../../src/lib/plan-auto-advance';

const c = (id: string, tt: string, teeth: number[], phase: number) => ({ procedureId: id, planId: 'p', treatmentTypeId: tt, toothNumbers: teeth, phase });
const items = [c('a', 'rest', [16], 2), c('b', 'rest', [26], 1), c('c', 'dest', [], 1), c('d', 'rest', [], 3)];
// mesmo dente ganha à fase
assert.equal(pickPlanItemForAct(items, { treatmentTypeId: 'rest', toothNumbers: [16] })?.procedureId, 'a');
// dente que não está no orçamento: o item sem dente
assert.equal(pickPlanItemForAct(items, { treatmentTypeId: 'rest', toothNumbers: [11] })?.procedureId, 'd');
// ato sem dente: o item sem dente
assert.equal(pickPlanItemForAct(items, { treatmentTypeId: 'dest', toothNumbers: [] })?.procedureId, 'c');
// ato sem dente num tratamento só com itens com dente: a fase mais baixa
assert.equal(pickPlanItemForAct([c('x', 'rest', [16], 2), c('y', 'rest', [26], 1)], { treatmentTypeId: 'rest', toothNumbers: [] })?.procedureId, 'y');
// dente diferente e nenhum item sem dente: não liga
assert.equal(pickPlanItemForAct([c('x', 'rest', [16], 1)], { treatmentTypeId: 'rest', toothNumbers: [36] }), null);
// tratamento que não está no orçamento
assert.equal(pickPlanItemForAct(items, { treatmentTypeId: 'exo', toothNumbers: [] }), null);

const src = readFileSync('src/actions/procedures.ts', 'utf8');
assert.ok(src.includes('await advancePlanForAct({'));
assert.ok(src.includes("{ _id: pick.procedureId, status: 'planned' }"));
console.log('fases-automaticas-04-12: ok');
