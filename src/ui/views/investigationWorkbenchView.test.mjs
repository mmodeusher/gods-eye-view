// src/ui/views/investigationWorkbenchView.test.mjs — the workbench view
// renders its panel into the left stack from the investigation store: the
// status chip follows the presented AI presence, result cards and chat turns
// render what the owner published, PanelChrome can find the panel's collapse
// button by its target, and the controls' clicks run the owner's actions
// (click → state → render). The stylesheet contract — the panel taking its
// clicks back from the pointer-transparent stack, and its helper lines
// reading at the standard — is pinned here too.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';

import { useInvestigationStore } from '../stores/investigation.js';
import { InvestigationWorkbench } from '../investigationWorkbench.js';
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

test('a non-phone result renders the accurate offline note', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: 'someone@example.com',
        kind: 'email',
        lookup: null,
        summary: null,
        leads: [],
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const note = panel.querySelector('.workbench-result__note');
  assert.ok(note, 'the non-phone result renders its note');
  assert.equal(
    note.textContent,
    'The workbench runs phone lookups today; email, username, domain/IP and media analyses also run offline.',
  );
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

/** An OSINT service stub recording what the owner drives through it. */
function stubService() {
  return {
    getAiStatus: async () => ({ status: 'absent', models: [] }),
    getAiConfig: () => ({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen4:latest',
    }),
    lookupPhoneNumber: async (value) => ({
      success: true,
      parsed: { e164: value },
    }),
    summarizeHits: async () => ({
      ai: false,
      text: 'A rule-based summary.',
      data: {},
    }),
    suggestLeads: async () => ({
      ai: false,
      text: '',
      data: { leads: ['lead one'] },
    }),
    chat: async () => ({ ok: true, text: 'model answer', error: null }),
  };
}

/** Let the owner's promise chain settle and Vue render what it published. */
async function settle() {
  for (let round = 0; round < 4; round++) {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test('typing, clicking Investigate and clicking Ask run the chain: click → state → render', async (t) => {
  const { store, stack } = mount(t);
  await nextTick();
  const workbench = new InvestigationWorkbench({
    osintService: stubService(),
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  const panel = stack.querySelector('#investigation-workbench-panel');
  const field = panel.querySelector('.workbench-investigate__field');
  const run = panel.querySelector('.workbench-investigate__run');

  // Typing updates the owner's state: the kind badge follows, and the
  // action enables.
  field.value = '+15125550123';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  assert.equal(
    panel.querySelector('.workbench-investigate .ui-badge')?.textContent,
    'phone',
    'the kind badge follows the draft',
  );
  assert.equal(run.disabled, false, 'the action enables with a draft');

  // Clicking Investigate runs the investigation and renders the result:
  // the summary and the leads, and the empty line gives way.
  run.click();
  await settle();
  const card = panel.querySelector('.workbench-result');
  assert.ok(card, 'the click renders a result card');
  assert.equal(
    card.querySelector('.workbench-result__summary')?.textContent,
    'A rule-based summary.',
  );
  assert.equal(
    card.querySelectorAll('.workbench-result__leads .ui-chip').length,
    1,
  );
  assert.equal(
    panel.querySelector('.workbench-results .ui-empty'),
    null,
    'the empty line gives way to the result',
  );

  // Clicking Ask runs a chat turn: the user's message and the model's
  // answer both render.
  const chatField = panel.querySelector('.workbench-chat__field');
  const ask = panel.querySelector('.workbench-chat__send');
  chatField.value = 'what do we know?';
  chatField.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  assert.equal(ask.disabled, false, 'the chat action enables with a draft');
  ask.click();
  await settle();
  const turns = panel.querySelectorAll('.workbench-chat__turn');
  assert.equal(turns.length, 2);
  assert.ok(turns[0].matches('.workbench-chat__turn--user'));
  assert.equal(turns[0].textContent, 'what do we know?');
  assert.ok(turns[1].matches('.workbench-chat__turn--assistant'));
  assert.equal(turns[1].textContent, 'model answer');
  assert.equal(
    panel.querySelector('.workbench-chat .ui-empty'),
    null,
    'the chat empty line gives way to the turns',
  );
});

test('the panel takes its clicks back and its helper lines read at the standard', () => {
  const css = readFileSync(
    new URL('../styles/investigation-workbench.css', import.meta.url),
    'utf8',
  );
  // The left stack is pointer-transparent over the globe (layers.css); the
  // panel takes its own clicks back, as the other left-stack panels do
  // (scenes.css, left-tools.css) — without it every control inherits none.
  assert.match(
    css,
    /#left-panel-stack > #investigation-workbench-panel \{\s*pointer-events: auto;\s*\}/,
  );
  // The helper lines ride the readable standard text token (the same one
  // the panel's fields and body text wear) at the readable size, not the
  // kit's dimmest 10px.
  const empty = css.match(
    /#investigation-workbench-panel \.ui-empty \{([^}]*)\}/,
  );
  assert.ok(empty, 'the panel restyles the kit empty line');
  assert.match(empty[1], /color: var\(--text-primary\)/);
  assert.match(empty[1], /font-size: 11px/);
});

test('the workbench lead chips read at the standard and wrap, never clip', () => {
  const css = readFileSync(
    new URL('../styles/investigation-workbench.css', import.meta.url),
    'utf8',
  );
  // The model's next-step leads render as the kit chip; on glass the kit's
  // dimmest 8px secondary chip hid them, so the panel raises them to the
  // readable standard and lets them wrap to their content.
  const chip = css.match(
    /#investigation-workbench-panel \.workbench-result__leads \.ui-chip \{([^}]*)\}/,
  );
  assert.ok(chip, 'the panel restyles the lead chips');
  // Readable: the same text token and size as the helper lines.
  assert.match(chip[1], /color: var\(--text-primary\)/);
  assert.match(chip[1], /font-size: 11px/);
  // Wrap to content: a lead chip is never clipped to a mid-value ellipsis.
  assert.match(chip[1], /white-space: normal/);
  assert.doesNotMatch(chip[1], /text-overflow: ellipsis/);
  assert.doesNotMatch(chip[1], /white-space: nowrap/);
});

test('the inner glass rule targets the class UiPanel renders, not a dead id', async (t) => {
  const { stack } = mount(t);
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  // UiPanel renders the panel's inner with the class `${id}-inner` and no id
  // (src/ui/kit/UiPanel.vue); the panel-header's parent is that inner.
  const inner = panel.querySelector('.panel-header')?.parentElement;
  assert.ok(inner, 'the panel has an inner');
  assert.equal(inner.id, '', 'the inner carries no id — only its class');
  assert.ok(
    inner.classList.contains('investigation-workbench-panel-inner'),
    'the inner wears the class the glass rule targets',
  );
  // The stylesheet's glass/scroll rule targets that class. The id form of the
  // selector never matched the class-based inner, leaving the glass surface,
  // the bounded height and the scroll as dead code.
  const css = readFileSync(
    new URL('../styles/investigation-workbench.css', import.meta.url),
    'utf8',
  );
  assert.match(css, /\.investigation-workbench-panel-inner \{/);
  assert.doesNotMatch(css, /#investigation-workbench-panel-inner/);
});