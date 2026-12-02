// 📄 scripts/tests/odontograma-editar-nota.test.ts
// 02/12/2026 — "Poder de editar notas do odontograma": regras de quem pode
// corrigir as observações de um ato, limpeza do texto e resumo de auditoria.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PROCEDURE_NOTE_MAX,
  cleanProcedureNote,
  procedureNoteAuditSummary,
  legacyFacesFromNote,
  procedureNoteEditBlock,
} from '../../src/lib/procedure-note';

const DOC_A = 'a'.repeat(24);
const DOC_B = 'b'.repeat(24);
const act = (over: Partial<{ status: string; doctorId: string | null; legacyId: string | null }> = {}) => ({
  status: 'completed',
  doctorId: DOC_A,
  legacyId: null,
  ...over,
});

// --- Quem pode ---------------------------------------------------------------
// o médico do ato, em qualquer estado menos anulado
assert.equal(procedureNoteEditBlock(act(), { doctorId: DOC_A }), null);
assert.equal(procedureNoteEditBlock(act({ status: 'planned' }), { doctorId: DOC_A }), null);
assert.equal(procedureNoteEditBlock(act({ status: 'invoiced' }), { doctorId: DOC_A }), null);
// outro médico não
assert.equal(procedureNoteEditBlock(act(), { doctorId: DOC_B }), 'Este ato não lhe pertence.');
// a gestão em todos
assert.equal(procedureNoteEditBlock(act(), { isAdmin: true }), null);
assert.equal(procedureNoteEditBlock(act({ doctorId: null }), { isAdmin: true }), null);
// a receção (sem médico nem gestão) e quem não tem sessão: não
assert.equal(procedureNoteEditBlock(act(), {}), 'Sem permissões.');
assert.equal(procedureNoteEditBlock(act(), null), 'Sem permissões.');
assert.equal(procedureNoteEditBlock(act(), undefined), 'Sem permissões.');
assert.equal(procedureNoteEditBlock(act(), { doctorId: null, isAdmin: false }), 'Sem permissões.');
// ato sem médico não fica aberto a um médico qualquer
assert.equal(procedureNoteEditBlock(act({ doctorId: null }), { doctorId: DOC_A }), 'Este ato não lhe pertence.');
// anulado: ninguém, nem a gestão
assert.equal(procedureNoteEditBlock(act({ status: 'void' }), { doctorId: DOC_A }), 'O ato está anulado.');
assert.equal(procedureNoteEditBlock(act({ status: 'void' }), { isAdmin: true }), 'O ato está anulado.');
// Primeiro dia/12 (02/12/2026, noite): os atos do Dentoral também se corrigem
// (o dono e a gestão); as faces do texto passam para o ato ao gravar
assert.equal(procedureNoteEditBlock(act({ legacyId: 'D-123' }), { doctorId: DOC_A }), null);
assert.equal(procedureNoteEditBlock(act({ legacyId: 'D-123' }), { isAdmin: true }), null);
assert.equal(procedureNoteEditBlock(act({ legacyId: 'D-123', doctorId: DOC_B }), { doctorId: DOC_A }), 'Este ato não lhe pertence.');
assert.deepEqual(legacyFacesFromNote('Faces: O, M\nObs: dor'), ['O', 'M']);
assert.deepEqual(legacyFacesFromNote('face: v'), ['V']);
assert.deepEqual(legacyFacesFromNote('sem faces'), []);
assert.deepEqual(legacyFacesFromNote(null), []);

// --- Texto -------------------------------------------------------------------
assert.deepEqual(cleanProcedureNote('  dor no 36  '), { text: 'dor no 36' });
assert.deepEqual(cleanProcedureNote(''), { text: null });
assert.deepEqual(cleanProcedureNote('   \n  '), { text: null }); // apagar as observações
assert.deepEqual(cleanProcedureNote(null), { text: null });
assert.deepEqual(cleanProcedureNote('a\r\nb  \n\n\n\nc'), { text: 'a\nb\n\nc' });
assert.deepEqual(cleanProcedureNote('x'.repeat(PROCEDURE_NOTE_MAX)), { text: 'x'.repeat(PROCEDURE_NOTE_MAX) });
const tooLong = cleanProcedureNote('x'.repeat(PROCEDURE_NOTE_MAX + 1));
assert.ok('error' in tooLong && tooLong.error.includes(String(PROCEDURE_NOTE_MAX)));
assert.ok('error' in cleanProcedureNote(123));

// --- Auditoria: cabe sempre nos 500 caracteres do AuditLog --------------------
const s1 = procedureNoteAuditSummary({ actName: 'INTERPRETAÇÃO DE RADIOGRAFIA PANORAMICA', before: 'kkaka', after: 'Sem alterações de relevo.', byAdmin: false });
assert.equal(s1, 'Observações do ato alteradas: INTERPRETAÇÃO DE RADIOGRAFIA PANORAMICA — antes: "kkaka" → depois: "Sem alterações de relevo."');
assert.ok(procedureNoteAuditSummary({ actName: 'Ato', before: null, after: 'x', byAdmin: true }).startsWith('Observações do ato alteradas pela gestão: Ato — antes: "(vazio)"'));
const long = procedureNoteAuditSummary({ actName: 'N'.repeat(300), before: 'a'.repeat(1000), after: 'b\n'.repeat(500), byAdmin: true });
assert.ok(long.length <= 500);
assert.ok(long.includes('antes: "aaa') && long.includes('depois: "b b'));

// --- Guardas sobre o código (a action precisa de BD) ---------------------------
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const action = read('src/actions/procedure-notes.ts');
assert.ok(action.includes("getVerifiedSession(['doctor', 'admin'])"), 'a receção não entra');
assert.ok(action.includes('procedureNoteEditBlock('));
assert.ok(action.includes('notesHistory'), 'o texto anterior fica guardado');
assert.ok(action.includes('logAudit('));
// só mexe em notes (e, nos atos do Dentoral, copia as faces do texto para o
// ato — primeiro dia/12): nada de valores, estado ou fatura
const setBlock = action.slice(action.indexOf('$set:'), action.indexOf('$push:'));
assert.equal(
  setBlock.replace(/\s+/g, ''),
  '$set:{notes:after,...(keepFaces.length?{faces:keepFaces}:{}),},',
);

// as notas clínicas da ficha continuam permanentes
const loader = read('src/lib/odontogram-history.ts');
const noteBlock = loader.slice(loader.indexOf("kind: 'note'"), loader.indexOf('// mais recente primeiro'));
assert.ok(noteBlock.includes('canEditNote: false'));
// a receção não recebe o lápis na área administrativa
const adminPage = read('src/app/admin/pacientes/[id]/odontograma/page.tsx');
assert.ok(adminPage.includes('viewer: canCorrect ? { isAdmin: true } : null'));

console.log('✔ odontograma-editar-nota');
