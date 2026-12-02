// 📄 scripts/tests/select-reposicao-02-12.test.ts
// 02/12/2026 — num <form action> o React repõe o formulário depois de cada
// resposta do servidor, e um <select> controlado voltava à primeira opção
// (médico e hora na Nova marcação, meio de pagamento na cobrança…).
// O <Select> partilhado passa a usar o ResetSafeSelect, que marca a opção do
// estado como opção por omissão. O comportamento em browser foi verificado à
// parte (React 19.2.4 + jsdom); aqui ficam as guardas sobre o código.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const safe = read('src/components/ui/ResetSafeSelect.tsx');
assert.ok(safe.includes("'use client'"));
assert.ok(safe.includes('useLayoutEffect'));
assert.ok(safe.includes('option.defaultSelected = match'), 'a opção do estado fica como opção por omissão');
assert.ok(safe.includes('value == null'), 'um <select> não controlado não é tocado');

// O <Select> de toda a aplicação passa por ele…
const input = read('src/components/ui/Input.tsx');
const selectFn = input.slice(input.indexOf('export function Select('), input.indexOf('// Checkbox'));
assert.ok(selectFn.includes('<ResetSafeSelect'));
assert.ok(!/<select\b/.test(selectFn), 'o <Select> partilhado não pode voltar ao <select> simples');

// …e também o <select> controlado do pedido de raio-X (modalidade)
const rx = read('src/components/clinico/RxRequestPanel.tsx');
assert.ok(/<ResetSafeSelect\s+name='modality'/.test(rx));

console.log('✔ select-reposicao-02-12');
