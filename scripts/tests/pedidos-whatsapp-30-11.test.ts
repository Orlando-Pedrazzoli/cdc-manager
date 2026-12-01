// 📄 scripts/tests/pedidos-whatsapp-30-11.test.ts
// Pedidos do Victor por WhatsApp (30/11/2026) — regras puras
import assert from 'node:assert/strict';
import { splitTodayCharges } from '../../src/lib/cobranca-filters';
import {
  canInactivatePlan,
  canReactivatePlan,
  planStatusLabel,
} from '../../src/lib/budgets';
import { filterTemplatesByText } from '../../src/lib/template-search';
import { RECALL_OUTCOMES } from '../../src/lib/domain';
import {
  RECALL_OUTCOME_LABEL,
  RECALL_OUTCOME_TARGET,
} from '../../src/lib/validations/recalls';

// --- Cobranças: fatura anulada sai do dia ------------------------------------
{
  const paid = [
    { id: 'a', status: 'paid', totalCents: 5000 },
    { id: 'b', status: 'voided', totalCents: 3000 },
    { id: 'c', status: 'awaiting-emission', totalCents: 1000 },
  ];
  const voided = [
    { id: 'b', status: 'voided', totalCents: 3000 },
    { id: 'z', status: 'voided', totalCents: 700 }, // paga noutro dia
  ];
  const r = splitTodayCharges(paid, voided);
  assert.deepEqual(r.charged.map(i => i.id), ['a', 'c']);
  assert.deepEqual(r.voided.map(i => i.id), ['b', 'z']);
  assert.equal(r.charged.reduce((s, i) => s + i.totalCents, 0), 6000);
  assert.deepEqual(splitTodayCharges([], []), { charged: [], voided: [] });
}

// --- Orçamento inativo (só gestão) -------------------------------------------
{
  assert.equal(canInactivatePlan('proposed'), true);
  assert.equal(canInactivatePlan('approved'), true);
  assert.equal(canInactivatePlan('expired'), true);
  for (const s of ['draft', 'in-progress', 'completed', 'declined', null, undefined]) {
    assert.equal(canInactivatePlan(s), false, String(s));
  }
  const now = new Date();
  assert.equal(canReactivatePlan({ status: 'declined', inactivatedAt: now }), true);
  // recusado pelo médico: não é a gestão que reativa
  assert.equal(canReactivatePlan({ status: 'declined', inactivatedAt: null }), false);
  assert.equal(canReactivatePlan({ status: 'proposed', inactivatedAt: now }), false);
  const labels = { declined: 'Recusado', proposed: 'Apresentado' };
  assert.equal(planStatusLabel({ status: 'declined', inactivatedAt: now }, labels), 'Inativo');
  assert.equal(planStatusLabel({ status: 'declined' }, labels), 'Recusado');
  assert.equal(planStatusLabel({ status: 'proposed' }, labels), 'Apresentado');
}

// --- Procurar o documento pelo nome ------------------------------------------
{
  const t = [
    { title: 'Consentimento — Implantes', folder: 'Cirurgia' },
    { title: 'Orientações pós extração', folder: 'Cirurgia' },
    { title: 'Atestado de presença', folder: 'Geral' },
  ];
  const f = (x: (typeof t)[number]) => x.folder;
  assert.equal(filterTemplatesByText(t, '', f).length, 3);
  assert.equal(filterTemplatesByText(t, '   ', f).length, 3);
  assert.deepEqual(filterTemplatesByText(t, 'consent impl', f).map(x => x.title), [
    'Consentimento — Implantes',
  ]);
  // sem acentos nem maiúsculas
  assert.equal(filterTemplatesByText(t, 'ORIENTACOES EXTRACAO', f).length, 1);
  // o nome da pasta também conta
  assert.equal(filterTemplatesByText(t, 'cirurgia', f).length, 2);
  assert.equal(filterTemplatesByText(t, 'xyz', f).length, 0);
}

// --- Recall: "Não ligar mais" -------------------------------------------------
{
  assert.ok((RECALL_OUTCOMES as readonly string[]).includes('do-not-call'));
  assert.equal(RECALL_OUTCOME_LABEL['do-not-call'], 'Não ligar mais');
  assert.equal(RECALL_OUTCOME_TARGET['do-not-call'], 'dismissed');
  for (const o of RECALL_OUTCOMES) {
    assert.ok(RECALL_OUTCOME_LABEL[o], o);
    assert.ok(RECALL_OUTCOME_TARGET[o], o);
  }
}

console.log('✔ pedidos-whatsapp-30-11');
