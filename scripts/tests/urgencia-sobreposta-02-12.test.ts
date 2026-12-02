// 📄 scripts/tests/urgencia-sobreposta-02-12.test.ts
// 02/12/2026 (dia do arranque) — "Urgências podem ser lançadas a qualquer
// hora, mesmo que sobreposta": a urgência regista-se sempre, sem aviso nem
// confirmação, e o médico escolhido não se perde no envio.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { urgentOverlapNote } from '../../src/lib/appointment-overlap';

// --- Nota de auditoria: só informa, nunca bloqueia ---------------------------
assert.equal(urgentOverlapNote(0), '');
assert.equal(urgentOverlapNote(-1), '');
assert.equal(urgentOverlapNote(Number.NaN), '');
assert.equal(urgentOverlapNote(1), ' · sobreposta a 1 marcação do médico');
assert.equal(urgentOverlapNote(2), ' · sobreposta a 2 marcações do médico');
assert.equal(urgentOverlapNote(6), ' · sobreposta a 6 marcações do médico');

// --- Guardas sobre o código (a action precisa de BD, não corre aqui) ---------
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// Só a parte da urgência dentro do ficheiro das marcações
const actions = read('src/actions/appointments.ts');
const from = actions.indexOf('const walkInSchema');
const to = actions.indexOf('export async function findPatientsAction');
assert.ok(from > 0 && to > from, 'bloco da urgência não encontrado');
const walkIn = actions.slice(from, to);

// A urgência não passa pela verificação de disponibilidade nem devolve aviso
assert.ok(!walkIn.includes('isSlotAvailable'), 'a urgência não valida o horário');
assert.ok(!walkIn.includes('overlapOk'), 'já não há confirmação de sobreposição');
assert.ok(!walkIn.includes('overlapWarning'), 'já não há aviso de sobreposição');
// …e a contagem para a auditoria não pode impedir o registo
assert.ok(walkIn.includes('.catch(() => 0)'), 'a contagem da auditoria tem de ser tolerante a falhas');
assert.ok(walkIn.includes('isUrgent: true'));
assert.ok(walkIn.includes("status: 'checked-in'"));

// O modal envia pelo onSubmit, com os valores do estado: com <form action> o
// React repunha o formulário a cada resposta e o médico voltava a "Sem médico"
const modal = read('src/components/agenda/WalkInModal.tsx');
const form = modal.slice(modal.indexOf('<form'), modal.indexOf('</form>'));
assert.ok(form.length > 0, 'formulário não encontrado');
assert.ok(!/<form[^>]*\baction=/.test(form), 'o modal da urgência não pode usar <form action>');
assert.ok(form.includes('onSubmit='));
assert.ok(form.includes("fd.set('doctorId', doctorId)"));
assert.ok(form.includes("fd.set('note', note)"));
assert.ok(!modal.includes('Registar mesmo assim'));
assert.ok(!modal.includes('marcação sobreposta'));

console.log('✔ urgencia-sobreposta-02-12');
