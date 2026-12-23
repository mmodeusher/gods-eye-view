// src/ui/views/investigationWorkbenchView.test.mjs — the workbench view
// renders its panel into the left stack from the investigation store: the
// status chip follows the presented AI presence, result cards and chat turns
// render what the owner published, and PanelChrome can find the panel's
// collapse button by its target.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';

import { useInvestigationStore } from '../stores/investigation.js';
import InvestigationWorkbenchView from './InvestigationWorkbenchView.vue';

function mount(t) {
  document.body.replaceChildren();
  const stack = document.createElement('div');
  stack.id = 'left-panel-stack';
  document.body.appendChild(stack);
  const pinia = createPinia();
  const store = useInvestigationStore(pinia);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp(InvestigationWorkbenchView).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  return { store, stack };
}

test('the panel teleports into the left stack with the unknown-status chip', async (t) => {
  const { stack } = mount(t);
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  assert.ok(panel, 'the panel lands in the left stack');
  assert.ok(panel.matches('[data-panel-id]'), 'PanelChrome can discover it');
  const toggle = panel.querySelector(
    '[data-collapse-target="investigation-workbench-panel"]',
  );
  assert.ok(toggle, 'the collapse button PanelChrome binds');
  const chip = panel.querySelector('.workbench-status .ui-badge');
  assert.equal(chip.textContent, 'Local model status unknown');
});

test('the status chip follows the presented AI presence', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    aiStatus: {
      status: 'present',
      models: ['qwen4:latest', 'devstral:24b'],
      model: 'qwen4:latest',
    },
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const chip = panel.querySelector('.workbench-status .ui-badge');
  assert.equal(chip.textContent, 'Local model ready');
  // The configured model shows by name, and the heretic-filtered listing's
  // size is a count chip — the raw list is never rendered as body text.
  assert.equal(
    panel.querySelector('.workbench-status__model').textContent,
    'qwen4:latest',
  );
  assert.equal(
    panel.querySelector('.workbench-status__count').textContent.trim(),
    '2 models',
  );

  store.publish({ aiStatus: { status: 'absent', models: [] } });
  await nextTick();
  const again = stack.querySelector('#investigation-workbench-panel');
  assert.equal(
    again.querySelector('.workbench-status .ui-badge').textContent,
    'No local model found',
  );
  assert.equal(again.querySelector('.workbench-status__model'), null);
  assert.equal(again.querySelector('.workbench-status__count'), null);
});

test('result cards render the summary plainly and the leads as chips', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: '+15125550123',
        kind: 'phone',
        lookup: { success: true },
        summary: { ai: false, text: 'A rule-based summary.', data: {} },
        leads: ['lead one', 'lead two'],
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');
  assert.ok(card);
  assert.equal(
    card.querySelector('.workbench-result__summary').textContent,
    'A rule-based summary.',
  );
  const chips = card.querySelectorAll('.workbench-result__leads .ui-chip');
  assert.equal(chips.length, 2);
  assert.equal(chips[0].textContent, 'lead one');
});

test('chat turns render as published, user and assistant alike', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    turns: [
      { id: 1, role: 'user', text: 'what do we know?' },
      { id: 2, role: 'assistant', text: 'Two leads so far.', ai: true },
    ],
    results: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const rows = panel.querySelectorAll('.workbench-chat__turn');
  assert.equal(rows.length, 2);
  assert.ok(rows[0].matches('.workbench-chat__turn--user'));
  assert.ok(rows[1].matches('.workbench-chat__turn--assistant'));
  assert.equal(rows[1].textContent, 'Two leads so far.');
});