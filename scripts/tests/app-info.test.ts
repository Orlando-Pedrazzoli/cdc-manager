// 📄 scripts/tests/app-info.test.ts
// =============================================================================
// CDC Clínicas — Testes da identidade do produto (nome, versão)
// =============================================================================

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APP_NAME,
  APP_VERSION,
  APP_VERSION_LABEL,
  normalizeAppName,
} from '../../src/lib/app-info';

const pkg = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'),
) as { version: string; name: string };

// a versão apresentada é a do package.json
assert.equal(APP_VERSION, pkg.version);
assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
assert.equal(APP_VERSION_LABEL, `v${pkg.version}`);
assert.equal(pkg.name, 'cdc-clinicas');

// nome antigo gravado na base → nome novo; nomes personalizados ficam
assert.equal(APP_NAME, 'CDC Clínicas');
assert.equal(normalizeAppName('CDC Manager'), 'CDC Clínicas');
assert.equal(normalizeAppName('  cdc manager '), 'CDC Clínicas');
assert.equal(normalizeAppName(''), 'CDC Clínicas');
assert.equal(normalizeAppName(null), 'CDC Clínicas');
assert.equal(normalizeAppName('Gestão da clínica'), 'Gestão da clínica');

console.log('✓ app-info: nome e versão');
