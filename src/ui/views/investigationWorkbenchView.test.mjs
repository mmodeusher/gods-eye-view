// src/ui/views/investigationWorkbenchView.test.mjs — the workbench view
// renders its panel into the left stack from the investigation store: the
// status chip follows the presented AI presence, the opt-in network switch
// follows the published state, result cards render the facade's findings,
// platform templates and correlation graph as readable rows, chat turns
// render what the owner published, PanelChrome can find the panel's collapse
// button by its target, and the controls' clicks run the owner's actions
// (click → state → render). The per-vertical rendering is pinned against the
// real facade over a transport that never answers — the deterministic
// verticals run for real, and the AI layer falls back exactly as the panel
// degrades with no local model. The stylesheet contract — the panel taking
// its clicks back from the pointer-transparent stack, and its helper lines
// reading at the standard — is pinned here too.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';

import { useInvestigationStore } from '../stores/investigation.js';
import {
  InvestigationWorkbench,
  findingSectionsOf,
} from '../investigationWorkbench.js';
import {
  detectInputKind,
  handlerForKind,
} from '../../investigation/osint/osintInputKind.js';
import {
  createDefaultOSINTService,
  FREE_SOURCE_LIMITS_LABEL,
  SCRAPER_SCOPE_LABEL,
  SCRAPER_LIMITS_LABEL,
} from '../../investigation/osintService.js';
import {
  HIBP_SOURCE_LABEL,
  GRAVATAR_EXISTS_LABEL,
} from '../../investigation/osint/freeSourceAdapter.js';
import {
  PEOPLE_SEARCH_ROW_LABEL,
  SCRAPED_UNVERIFIED_LABEL,
} from '../../investigation/osint/scraperAdapter.js';
import { buildEntityGraph } from '../../investigation/osint/entityGraph.js';
import { buildExifJpeg } from '../../testSupport/exifFixture.mjs';
import { until } from '../../testSupport/until.mjs';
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

/** Silences the service's console tracing for one test. */
function silenceConsole(t) {
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  t.after(() => Object.assign(console, original));
}

/**
 * A real facade over a transport that never answers: the deterministic
 * verticals run for real, and the AI layer falls back exactly as the panel
 * degrades with no local model. A fresh workspace per test: no cached
 * lookups, no opted-in network, no stale AI configuration.
 */
function realService(t) {
  silenceConsole(t);
  localStorage.removeItem('gev_osint_cache');
  localStorage.removeItem('gev_osint_network');
  localStorage.removeItem('gev_osint_ai');
  return createDefaultOSINTService({
    fetchImpl: async () => {
      throw new Error('no local model in tests');
    },
  });
}

/** An OSINT service stub recording what the owner drives through it. */
function stubService() {
  return {
    getAiStatus: async () => ({ status: 'absent', models: [] }),
    getAiConfig: () => ({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen4:latest',
    }),
    getNetworkStatus: () => ({ enabled: false }),
    configureNetwork: async (config) => ({
      enabled: config.enabled === true,
    }),
    investigate: async (input) => {
      const kind = detectInputKind(String(input ?? ''));
      return {
        kind,
        handler: handlerForKind(kind),
        input: String(input ?? ''),
        success: true,
        source: 'live',
        stub: false,
        findings: [],
        leads: ['lead one'],
        note: null,
        summary: { ai: false, text: 'A rule-based summary.' },
        timestamp: '2026-12-24T00:00:00.000Z',
      };
    },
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

/**
 * Type an input into the investigate field, run it, and hand back the panel
 * and the rendered result card.
 */
async function investigateThrough(stack, input) {
  const panel = stack.querySelector('#investigation-workbench-panel');
  const field = panel.querySelector('.workbench-investigate__field');
  field.value = input;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  panel.querySelector('.workbench-investigate__run').click();
  await settle();
  return {
    panel,
    card: panel.querySelector('.workbench-result'),
    facts: Object.fromEntries(
      [...panel.querySelectorAll('.workbench-result .workbench-finding')].map(
        (row) => [
          row.querySelector('.workbench-finding__label').textContent,
          row.querySelector('.workbench-finding__value').textContent,
        ],
      ),
    ),
  };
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

test('the network switch rests off and follows the published state', async (t) => {
  const { store, stack } = mount(t);
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const toggle = panel.querySelector('#workbench-network-switch');
  assert.ok(toggle, 'the status row carries the network switch');
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(
    panel.querySelector('.workbench-status__network label')?.textContent,
    'Network lookups',
  );

  // The owner publishes what the service reports; the switch follows it.
  store.publish({
    aiStatus: { status: 'unknown', models: [] },
    network: { enabled: true },
  });
  await nextTick();
  assert.equal(
    stack
      .querySelector('#investigation-workbench-panel')
      .querySelector('#workbench-network-switch')
      .getAttribute('aria-checked'),
    'true',
  );
});

test('result cards render the findings, the summary plainly and the leads as chips', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: '+15125550123',
        kind: 'phone',
        at: '2026-12-24T00:00:00.000Z',
        result: {
          kind: 'phone',
          handler: 'phone',
          input: '+15125550123',
          success: true,
          source: 'live',
          stub: false,
          findings: [{ label: 'Number', value: '+15125550123' }],
          leads: ['lead one', 'lead two'],
          note: null,
          summary: { ai: false, text: 'A rule-based summary.' },
          timestamp: '2026-12-24T00:00:00.000Z',
        },
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');
  assert.ok(card);
  // The deterministic facts render as label/value rows.
  assert.equal(
    card.querySelector('.workbench-finding__label').textContent,
    'Number',
  );
  assert.equal(
    card.querySelector('.workbench-finding__value').textContent,
    '+15125550123',
  );
  assert.equal(
    card.querySelector('.workbench-result__summary').textContent,
    'A rule-based summary.',
  );
  const chips = card.querySelectorAll('.workbench-result__leads .ui-chip');
  assert.equal(chips.length, 2);
  assert.equal(chips[0].textContent, 'lead one');
});

test('a failed lookup renders its honest error, never findings', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: 'IMG_1234.JPG',
        kind: 'media',
        at: '2026-12-24T00:00:00.000Z',
        result: {
          kind: 'media',
          handler: 'media',
          input: 'IMG_1234.JPG',
          success: false,
          source: 'live',
          stub: true,
          findings: [],
          leads: [],
          note: 'Media analysis needs the file bytes.',
          timestamp: '2026-12-24T00:00:00.000Z',
        },
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');
  assert.equal(
    card.querySelector('.workbench-result__error').textContent,
    'Media analysis needs the file bytes.',
  );
  assert.equal(card.querySelector('.workbench-findings'), null);
});

// ── The case-save gate's verdict on the result card ────────────────────────────

test('a gated run renders the honest not-added note and its specific reason', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: 'Casey Morgan',
        kind: 'text',
        at: '2026-12-24T00:00:00.000Z',
        saveTargetCaseId: 'case-1',
        savedToCase: null,
        caseCorrelation: {
          attempted: true,
          threshold: 'any',
          caseHasData: true,
          outcome: 'not-added-no-correlation',
          persisted: false,
          matches: [],
          reason:
            "The case's stored data shares no correlatable identifier with this finding — the hypothesis engine found no evidence-backed link, so the finding was not added to the case.",
        },
        result: {
          kind: 'text',
          handler: 'correlation',
          input: 'Casey Morgan',
          success: true,
          source: 'live',
          stub: false,
          findings: [],
          leads: [],
          note: null,
          timestamp: '2026-12-24T00:00:00.000Z',
        },
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');
  assert.equal(
    card.querySelector('.workbench-result__save').textContent.trim(),
    'Possible lead — no evidence-backed correlation with this case\'s data — not added to the case',
    'the honest not-added note stands in place of a claimed save',
  );
  assert.match(
    card.querySelector('.workbench-result__case-reason').textContent,
    /not added to the case/,
    'the specific reason rides with the note',
  );
  // No correlation section: there were no matches to surface.
  assert.equal(card.querySelector('.workbench-case-correlation'), null);
});

test('a correlated run surfaces the possible correlations with the case', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: 'Casey Morgan 3184697461',
        kind: 'text',
        at: '2026-12-24T00:00:00.000Z',
        saveTargetCaseId: 'case-1',
        savedToCase: { caseId: 'case-1', name: 'Phone case' },
        caseCorrelation: {
          attempted: true,
          threshold: 'any',
          caseHasData: true,
          outcome: 'saved-correlated',
          persisted: true,
          matches: [
            {
              caseId: 'case-1',
              caseName: 'Phone case',
              annotationId: 'ann-1',
              kind: 'phone',
              label: '+13184697461',
              matchType: 'exact',
              score: 1,
              confidence: 'high',
              reason: 'Identical phone in the case annotation',
              evidence: [
                { source: 'input', field: 'parsed.e164', value: '+13184697461' },
                {
                  source: 'case-1:ann-1',
                  field: 'metadata.phoneNumber',
                  value: '3184697461',
                },
              ],
            },
          ],
          reason:
            "The engine found an evidence-backed correlation with the case's stored data — the finding saved with its evidence.",
        },
        result: {
          kind: 'text',
          handler: 'correlation',
          input: 'Casey Morgan 3184697461',
          success: true,
          source: 'live',
          stub: false,
          findings: [],
          leads: [],
          note: null,
          timestamp: '2026-12-24T00:00:00.000Z',
        },
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');
  // The read-back save line stands (the store really carries the finding)…
  assert.equal(
    card.querySelector('.workbench-result__save').textContent.trim(),
    'Saved to case: Phone case',
  );
  // …and the possible correlations surface with the engine's honest fields.
  const section = card.querySelector('.workbench-case-correlation');
  assert.ok(section, 'the possible-correlations section renders');
  assert.equal(
    section.querySelector('.workbench-section__heading').textContent.trim(),
    'Possible correlations with this case',
  );
  const match = section.querySelector('.workbench-edge');
  assert.ok(match, 'the match renders as a row');
  assert.ok(
    match.textContent.includes('phone'),
    'the match kind shows as data',
  );
  assert.ok(match.textContent.includes('high'), 'the confidence tier shows');
  assert.ok(
    match.textContent.includes('Identical phone in the case annotation'),
    'the match reason shows as data',
  );
  assert.ok(
    match.textContent.includes('3184697461'),
    'the evidence the match compared shows',
  );
});

test('a bootstrap run says plainly there was no case data to correlate against', async (t) => {
  const { store, stack } = mount(t);
  store.publish({
    results: [
      {
        id: 1,
        input: '3184697461',
        kind: 'phone',
        at: '2026-12-24T00:00:00.000Z',
        saveTargetCaseId: 'case-1',
        savedToCase: { caseId: 'case-1', name: 'New case' },
        caseCorrelation: {
          attempted: true,
          threshold: 'any',
          caseHasData: false,
          outcome: 'saved-first-finding',
          persisted: true,
          matches: [],
          reason:
            "The case had no stored data to correlate against — this finding saved as the case's first data.",
        },
        result: {
          kind: 'phone',
          handler: 'phone',
          input: '3184697461',
          success: true,
          source: 'live',
          stub: false,
          findings: [],
          leads: [],
          note: null,
          timestamp: '2026-12-24T00:00:00.000Z',
        },
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');
  assert.equal(
    card.querySelector('.workbench-result__save').textContent.trim(),
    "No stored case data to correlate against — saved as the case's first finding",
    'the bootstrap is honest about there being nothing to correlate against',
  );
});

test('investigating an email input renders the provider findings', async (t) => {
  const { store, stack } = mount(t);
  const workbench = new InvestigationWorkbench({
    osintService: realService(t),
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  const { card, facts } = await investigateThrough(
    stack,
    'casey.reads@gmail.com',
  );
  assert.ok(card, 'the click renders a result card');
  assert.equal(
    card.querySelector('.workbench-result__head .ui-badge').textContent,
    'email',
    'the card badges the kind the facade detected',
  );
  assert.equal(facts['Email'], 'casey.reads@gmail.com');
  assert.equal(facts['Provider'], 'Google (Gmail)');
  assert.equal(facts['Account type'], 'Public mailbox provider');
  // The scope note renders: what was NOT performed, plainly.
  assert.match(
    card.querySelector('.workbench-result__note')?.textContent ?? '',
    /never automatic|not performed/i,
  );
});

test('investigating a username input renders the platform list', async (t) => {
  const { store, stack } = mount(t);
  const workbench = new InvestigationWorkbench({
    osintService: realService(t),
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  const { card, facts } = await investigateThrough(stack, '@casey_dev');
  assert.ok(card);
  assert.equal(facts['Handle'], 'casey_dev');
  // The bundled platform templates render as one row per template: name,
  // display-only URL, and the state the data actually knows.
  const rows = card.querySelectorAll('.workbench-platform');
  assert.ok(rows.length > 0);
  assert.equal(
    rows.length,
    Number(facts['Bundled platform templates']),
    'one row per bundled template',
  );
  const names = [...rows].map(
    (row) => row.querySelector('.workbench-platform__name').textContent,
  );
  assert.ok(names.includes('GitHub'));
  const github = rows[names.indexOf('GitHub')];
  assert.equal(
    github.querySelector('.workbench-platform__url').textContent,
    'https://github.com/casey_dev',
  );
  const state = github.querySelector('.workbench-platform__state').textContent;
  assert.ok(
    ['Plausible', 'Ruled out'].includes(state),
    `the row states what the data knows (got "${state}")`,
  );
  // The scope note renders: the templates are unverified by construction.
  assert.match(
    card.querySelector('.workbench-result__note')?.textContent ?? '',
    /unverified/i,
  );
});

test('investigating free text runs the correlation vertical and shows its honest surface', async (t) => {
  const { store, stack } = mount(t);
  const workbench = new InvestigationWorkbench({
    osintService: realService(t),
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  const { card, facts } = await investigateThrough(
    stack,
    'call 512-555-0123 or email casey@example.com',
  );
  assert.ok(card);
  assert.ok(Number(facts['Correlatable entities']) > 0);
  // A single-source run has no cross-source edges or ranked pivots — the
  // empty graph groups stay out of the way rather than render empty. The
  // extracted entities themselves are real data and render as the honest
  // provenance rows they are (kind chip, label, source).
  assert.equal(facts['Correlation edges'], '0');
  assert.equal(facts['Ranked pivots'], '0');
  const entities = card.querySelectorAll('.workbench-entity');
  assert.ok(entities.length > 0, 'the extracted entities render');
  assert.equal(card.querySelectorAll('.workbench-pivot').length, 0);
  assert.equal(card.querySelectorAll('.workbench-edge-group').length, 0);
  // The hypothesis-engine note is visible with the results.
  assert.match(
    card.querySelector('.workbench-result__note')?.textContent ?? '',
    /hypothesis engine/i,
  );
});

test('the correlation graph renders pivots and grouped edges as a readable list', async (t) => {
  const { store, stack } = mount(t);
  // The engine's own output over two sources: the same email in the
  // investigator's text and in a stored annotation — an exact cross-source
  // match, the shape a case-integrated run produces.
  const graph = buildEntityGraph([
    {
      type: 'text',
      sourceId: 'input',
      input: 'email casey@example.com',
      success: true,
      timestamp: '2026-12-24T00:00:00.000Z',
    },
    {
      type: 'text',
      sourceId: 'case-1:ann-1',
      input: 'contact casey@example.com',
      success: true,
      timestamp: '2026-12-24T00:00:00.000Z',
    },
  ]);
  assert.ok(
    graph.pivots.length > 0 && graph.edges.length > 0,
    'the fixture graph has pivots and edges',
  );
  store.publish({
    results: [
      {
        id: 1,
        input: 'email casey@example.com',
        kind: 'text',
        at: '2026-12-24T00:00:00.000Z',
        result: {
          kind: 'text',
          handler: 'correlation',
          input: 'email casey@example.com',
          success: true,
          source: 'live',
          stub: false,
          findings: [],
          leads: [],
          note: 'Correlation is a hypothesis engine, not an identification engine.',
          timestamp: '2026-12-24T00:00:00.000Z',
          correlation: graph,
        },
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');

  // Pivots: ranked, each with its kind chip, label and reasons.
  const pivots = card.querySelectorAll('.workbench-pivot');
  assert.equal(pivots.length, graph.pivots.length);
  assert.equal(
    pivots[0].querySelector('.workbench-pivot__label').textContent,
    'casey@example.com',
  );
  assert.equal(pivots[0].querySelector('.ui-chip').textContent, 'email');
  const reasons = [...pivots[0].querySelectorAll('.workbench-pivot__reasons li')].map(
    (item) => item.textContent,
  );
  assert.ok(
    reasons.some((reason) => /2 distinct sources/.test(reason)),
    'the pivot carries its reasons',
  );

  // Edges: grouped by kind, each with its endpoints resolved from the
  // graph, confidence, score, reason and evidence.
  const groups = card.querySelectorAll('.workbench-edge-group');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].querySelector('.ui-chip').textContent, 'same-email');
  const edge = groups[0].querySelector('.workbench-edge');
  const ends = [...edge.querySelectorAll('.workbench-edge__end')].map(
    (end) => end.textContent,
  );
  assert.deepEqual(ends, ['casey@example.com', 'casey@example.com']);
  assert.equal(
    edge.querySelector('.workbench-edge__confidence').textContent,
    'high',
  );
  assert.equal(edge.querySelector('.workbench-edge__score').textContent, '0.9');
  assert.match(
    edge.querySelector('.workbench-edge__reason').textContent,
    /co-occurrence/,
  );
  const evidence = [...edge.querySelectorAll('.workbench-evidence')].map(
    (line) => line.textContent,
  );
  assert.ok(
    evidence.some((line) => line.includes('casey@example.com')),
    'the edge carries its evidence',
  );

  // The hypothesis-engine note is visible with the results.
  assert.match(
    card.querySelector('.workbench-result__note').textContent,
    /hypothesis engine/i,
  );
});

// ── The display/persistence polish pass: source-labelled findings and the
// free-source/scraper correlation graphs read well in the workbench ───────────

/** The fixture graph the pivot/edge tests use: two sources, one email. */
function twoSourceEmailGraph() {
  return buildEntityGraph([
    {
      type: 'text',
      sourceId: 'input',
      input: 'email casey@example.com',
      success: true,
      timestamp: '2026-12-24T00:00:00.000Z',
    },
    {
      type: 'text',
      sourceId: 'case-1:ann-1',
      input: 'contact casey@example.com',
      success: true,
      timestamp: '2026-12-24T00:00:00.000Z',
    },
  ]);
}

test('free-source findings render grouped, source-labelled, with the honest limits row', async (t) => {
  const { store, stack } = mount(t);
  const result = {
    kind: 'email',
    handler: 'email',
    input: 'casey@example.com',
    success: true,
    source: 'live',
    stub: false,
    findings: [
      { label: 'Email', value: 'casey@example.com' },
      {
        label: HIBP_SOURCE_LABEL,
        value: '1 breach(es): Adobe',
      },
      {
        label: GRAVATAR_EXISTS_LABEL,
        value:
          'A Gravatar profile exists — self-declared name "Casey Morgan", a signal, never proof of identity.',
      },
      {
        label: FREE_SOURCE_LIMITS_LABEL,
        value:
          'Phone-number-to-owner-name and social-account-existence are NOT reliably achievable from free sources.',
      },
    ],
    leads: [],
    note: null,
    timestamp: '2026-12-24T00:00:00.000Z',
    freeSources: {
      enabled: true,
      calls: [],
      note: 'Opt-in free-source lookups only.',
      correlation: twoSourceEmailGraph(),
    },
  };
  store.publish({
    results: [
      {
        id: 1,
        input: 'casey@example.com',
        kind: 'email',
        at: '2026-12-24T00:00:00.000Z',
        result,
        // The owner groups the findings by the layer that produced them;
        // the view renders the published groups.
        findingGroups: findingSectionsOf(result),
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');

  // The deterministic fact stays in the core rows; the source-labelled rows
  // render under the free-source heading, and the limits row stays visible.
  const groups = [...card.querySelectorAll('.workbench-finding-group')];
  const freeGroup = groups.find(
    (group) =>
      group.querySelector('.workbench-section__heading')?.textContent ===
      'Free-source findings',
  );
  assert.ok(freeGroup, 'the free-source group renders under its heading');
  const freeLabels = [...freeGroup.querySelectorAll('.workbench-finding__label')].map(
    (row) => row.textContent,
  );
  assert.ok(freeLabels.includes(HIBP_SOURCE_LABEL), 'the HIBP row is source-labelled');
  assert.ok(
    freeLabels.includes(GRAVATAR_EXISTS_LABEL),
    'the Gravatar row is source-labelled',
  );
  assert.ok(
    freeLabels.includes(FREE_SOURCE_LIMITS_LABEL),
    'the honest limits row stays visible inside the group',
  );
  const coreGroup = groups.find(
    (group) => !group.querySelector('.workbench-section__heading'),
  );
  assert.ok(coreGroup, 'the deterministic facts render as the core rows');
  assert.deepEqual(
    [...coreGroup.querySelectorAll('.workbench-finding__label')].map(
      (row) => row.textContent,
    ),
    ['Email'],
    'the deterministic fact is not dressed up as a free-source row',
  );

  // The free-source correlation graph renders tagged with its layer: the
  // entities by kind and source, the ranked pivots, the grouped edges.
  const correlation = card.querySelector('.workbench-correlation');
  assert.ok(correlation, 'the free-source correlation section renders');
  assert.equal(
    correlation.querySelector('.workbench-correlation__origin .ui-badge')
      ?.textContent,
    'free-source',
    'the section is tagged with the layer that built it',
  );
  assert.ok(
    correlation.querySelectorAll('.workbench-entity').length > 0,
    'the entity graph renders its nodes',
  );
  assert.ok(
    correlation.querySelectorAll('.workbench-pivot').length > 0,
    'the ranked pivots render',
  );
  assert.ok(
    correlation.querySelectorAll('.workbench-edge-group').length > 0,
    'the scored edges render',
  );

  // Banned-claim honesty: nothing rendered claims identity or account
  // existence beyond what the sources said.
  const text = card.textContent.toLowerCase();
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(!text.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('scraper findings render grouped with the scope and limits rows', async (t) => {
  const { store, stack } = mount(t);
  const result = {
    kind: 'username',
    handler: 'username',
    input: '@casey_dev',
    success: true,
    source: 'live',
    stub: false,
    findings: [
      { label: 'Handle', value: 'casey_dev' },
      {
        label: `GitHub — ${SCRAPED_UNVERIFIED_LABEL}`,
        value:
          'A page was served — NOT proof an account exists. Scraped, unverified.',
      },
      {
        label: PEOPLE_SEARCH_ROW_LABEL,
        value: 'Page-level facts only. Scraped, unverified.',
      },
      { label: SCRAPER_SCOPE_LABEL, value: '3 of 40 platforms checked.' },
      {
        label: SCRAPER_LIMITS_LABEL,
        value:
          'Requesting these pages can violate the platforms Terms of Service.',
      },
    ],
    leads: [],
    note: null,
    timestamp: '2026-12-24T00:00:00.000Z',
    scrapers: {
      enabled: true,
      handleChecks: [],
      note: 'Scoped, opt-in scrapers only.',
      correlation: twoSourceEmailGraph(),
    },
  };
  store.publish({
    results: [
      {
        id: 1,
        input: '@casey_dev',
        kind: 'username',
        at: '2026-12-24T00:00:00.000Z',
        result,
        findingGroups: findingSectionsOf(result),
      },
    ],
    turns: [],
  });
  await nextTick();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const card = panel.querySelector('.workbench-result');

  const groups = [...card.querySelectorAll('.workbench-finding-group')];
  const scraperGroup = groups.find(
    (group) =>
      group.querySelector('.workbench-section__heading')?.textContent ===
      'Scraper findings',
  );
  assert.ok(scraperGroup, 'the scraper group renders under its heading');
  const scraperLabels = [
    ...scraperGroup.querySelectorAll('.workbench-finding__label'),
  ].map((row) => row.textContent);
  assert.ok(
    scraperLabels.includes(`GitHub — ${SCRAPED_UNVERIFIED_LABEL}`),
    'the handle-existence row keeps its "scraped, unverified" label',
  );
  assert.ok(
    scraperLabels.includes(PEOPLE_SEARCH_ROW_LABEL),
    'the people-search row renders',
  );
  assert.ok(
    scraperLabels.includes(SCRAPER_SCOPE_LABEL),
    'the honest scope row stays visible',
  );
  assert.ok(
    scraperLabels.includes(SCRAPER_LIMITS_LABEL),
    'the honest limits row stays visible',
  );
  const coreGroup = groups.find(
    (group) => !group.querySelector('.workbench-section__heading'),
  );
  assert.deepEqual(
    [...coreGroup.querySelectorAll('.workbench-finding__label')].map(
      (row) => row.textContent,
    ),
    ['Handle'],
    'the deterministic fact is not dressed up as a scraper row',
  );

  // The scraper correlation section is tagged with its layer.
  const correlation = card.querySelector('.workbench-correlation');
  assert.ok(correlation);
  assert.equal(
    correlation.querySelector('.workbench-correlation__origin .ui-badge')
      ?.textContent,
    'scraper',
    'the section is tagged with the layer that built it',
  );

  // Banned-claim honesty.
  const text = card.textContent.toLowerCase();
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(!text.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('picking a file runs the EXIF pipeline and renders its findings', async (t) => {
  const { store, stack } = mount(t);
  const workbench = new InvestigationWorkbench({
    osintService: realService(t),
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  // The synthetic fixture: invented placeholder values, spec-shaped bytes.
  const bytes = buildExifJpeg({
    make: 'FixtureCam',
    model: 'FC-1000',
    software: 'FixtureSuite 1.0',
    dateTimeOriginal: '2026:12:24 09:30:00',
    bodySerialNumber: 'FIX-0001',
    lensModel: 'FG-50',
    gps: {
      latitudeRef: 'N',
      latitude: [
        [30, 1],
        [25, 1],
        [0, 1],
      ],
      longitudeRef: 'W',
      longitude: [
        [97, 1],
        [45, 1],
        [0, 1],
      ],
    },
  });
  const panel = stack.querySelector('#investigation-workbench-panel');
  const fileInput = panel.querySelector('.workbench-investigate__file');
  assert.ok(fileInput, 'the panel carries the media file picker');
  assert.equal(fileInput.type, 'file');
  const transfer = new DataTransfer();
  transfer.items.add(
    new File([bytes], 'IMG_1234.JPG', { type: 'image/jpeg' }),
  );
  fileInput.files = transfer.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  // The read runs inside the picker's own handler: wait on the card itself,
  // never on an amount of time.
  await until(() =>
    Boolean(panel.querySelector('.workbench-result')),
  );
  await nextTick();

  const card = panel.querySelector('.workbench-result');
  assert.ok(card, 'the picked file renders a result card');
  assert.equal(
    card.querySelector('.workbench-result__head .ui-badge').textContent,
    'media',
  );
  assert.equal(
    card.querySelector('.workbench-result__input').textContent,
    'IMG_1234.JPG',
    'the card shows the file it analyzed',
  );
  const facts = Object.fromEntries(
    [...card.querySelectorAll('.workbench-finding')].map((row) => [
      row.querySelector('.workbench-finding__label').textContent,
      row.querySelector('.workbench-finding__value').textContent,
    ]),
  );
  assert.equal(facts['File'], 'IMG_1234.JPG');
  assert.equal(facts['Format'], 'jpeg');
  assert.equal(facts['EXIF present'], 'true');
  assert.equal(facts['Camera make'], 'FixtureCam');
  assert.equal(facts['Camera model'], 'FC-1000');
  assert.equal(facts['Software'], 'FixtureSuite 1.0');
  assert.equal(facts['Captured'], '2026:12:24 09:30:00');
  assert.equal(facts['Camera serial'], 'FIX-0001');
  assert.equal(facts['Lens'], 'FG-50');
  assert.equal(facts['GPS'], '30.416667, -97.75');
  assert.match(facts['Map hint'] ?? '', /google\.com\/maps/);
  assert.equal(
    facts['Serial correlation'],
    'manual hint only — never performed',
  );
});

test('the kind badge follows each input kind', async (t) => {
  const { store, stack } = mount(t);
  const workbench = new InvestigationWorkbench({
    osintService: stubService(),
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const field = panel.querySelector('.workbench-investigate__field');
  const badge = () =>
    panel.querySelector('.workbench-investigate .ui-badge')?.textContent;
  for (const [input, kind] of [
    ['+15125550123', 'phone'],
    ['casey@example.com', 'email'],
    ['@casey_dev', 'username'],
    ['example.com', 'domain'],
    ['192.168.1.1', 'ip'],
    ['just some words', 'text'],
  ]) {
    field.value = input;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    assert.equal(badge(), kind, input);
  }
});

test('the network switch turns the opt-in adapter through the owner', async (t) => {
  const { store, stack } = mount(t);
  const service = realService(t);
  const workbench = new InvestigationWorkbench({
    osintService: service,
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const toggle = () => panel.querySelector('#workbench-network-switch');
  assert.equal(toggle().getAttribute('aria-checked'), 'false');

  toggle().click();
  await settle();
  assert.equal(toggle().getAttribute('aria-checked'), 'true');
  assert.deepEqual(service.getNetworkStatus(), { enabled: true });

  // And back off again: off is the honest resting state.
  toggle().click();
  await settle();
  assert.equal(toggle().getAttribute('aria-checked'), 'false');
  assert.deepEqual(service.getNetworkStatus(), { enabled: false });
});

test('the opt-in switch on renders the network-labelled rows with the domain vertical', async (t) => {
  const { store, stack } = mount(t);
  const service = realService(t);
  const workbench = new InvestigationWorkbench({
    osintService: service,
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  // Turn the opt-in switch on through the panel.
  const panel = stack.querySelector('#investigation-workbench-panel');
  panel.querySelector('#workbench-network-switch').click();
  await settle();
  assert.deepEqual(service.getNetworkStatus(), { enabled: true });

  const { card, facts } = await investigateThrough(stack, 'example.com');
  assert.ok(card);
  assert.equal(facts['Structure'], 'domain');
  // The network-sourced rows ride, labelled by source; the rejecting
  // transport degrades them honestly ("unavailable offline") and never
  // suppresses the local structural facts.
  assert.match(facts['Network lookups (opt-in)'] ?? '', /0\/2 succeeded/);
  assert.equal(facts['RDAP lookup'], 'unavailable offline');
  assert.equal(facts['DNS-over-HTTPS lookup'], 'unavailable offline');
});

test('a chat turn still carries the investigation context', async (t) => {
  const { store, stack } = mount(t);
  const seen = [];
  const service = stubService();
  const originalChat = service.chat;
  service.chat = async (request) => {
    seen.push(request.messages);
    return originalChat(request);
  };
  const workbench = new InvestigationWorkbench({
    osintService: service,
    publish: (view) => store.publish(view),
  });
  store.connect(workbench);
  await settle();

  workbench.setDraft('+13184697461');
  await workbench.investigate();
  const panel = stack.querySelector('#investigation-workbench-panel');
  const chatField = panel.querySelector('.workbench-chat__field');
  chatField.value = 'what do we know?';
  chatField.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  panel.querySelector('.workbench-chat__send').click();
  await settle();

  assert.ok(seen.length, 'the chat ran');
  const system = seen[0].find((message) => message.role === 'system').content;
  assert.ok(system.includes('+13184697461'), 'the chat carries the draft');
  assert.ok(system.includes('phone'), 'the chat carries the detected kind');
  assert.ok(system.includes('A rule-based summary.'), 'the chat carries the summary');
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