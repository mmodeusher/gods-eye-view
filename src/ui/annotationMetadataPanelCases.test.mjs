// src/ui/annotationMetadataPanelCases.test.mjs — the DETAILS panel is wired
// to cases (audit G2/B8): it shows the active case by NAME with a kit case
// picker to switch, re-displays the case's saved phone hit and its saved
// OSINT investigation findings through the shared presentation helper, gives
// honest empty states, and the dead annotation-edit form is retired (no dead
// UI). Banned-claim honesty is pinned here too.
import '../testSupport/registerDom.mjs';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { t as translate } from '../i18n/index.js';
import { CaseManager } from '../investigation/caseManager.js';
import { AnnotationMetadataPanel } from './annotationMetadataPanel.js';
import {
  clearSavedFindings,
  renderSavedFindings,
} from './caseManagementPresentation.js';

/** A stub OSINT service recording what the panel asked it for. */
function stubService({ phoneHits = [], findings = [] } = {}) {
  return {
    getPhoneOSINTForCase: async () => phoneHits,
    getInvestigationsForCase: async () => findings,
  };
}

/** Mounts the DETAILS panel into a fresh host, as src/app/tools.js builds it. */
function mountPanel(t, { caseManager, osintService } = {}) {
  localStorage.clear();
  const cm = caseManager ?? new CaseManager();
  const panel = new AnnotationMetadataPanel({
    caseManager: cm,
    osintService,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  panel.mount(host);
  t.after(() => {
    panel.destroy();
    host.remove();
  });
  return { panel, cm };
}

/** Let the panel's queued saved-data reads (and their render) settle. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A saved investigation annotation shaped as the service stores it. */
function savedInvestigation(caseId, overrides = {}) {
  return {
    annotationId: 'ann-inv-1',
    caseId,
    source: 'osint',
    isPersistent: true,
    metadata: {
      type: 'osint_investigation',
      kind: 'email',
      handler: 'email',
      input: 'casey@example.com',
      timestamp: '2026-12-26T00:00:00.000Z',
      findings: [
        { label: 'Email', value: 'casey@example.com' },
        {
          label: 'HaveIBeenPwned — breach exposure',
          value: '1 breach(es): Adobe',
        },
      ],
      correlation: {
        nodes: [{ id: 'n1', kind: 'email', label: 'casey@example.com' }],
        edges: [],
        pivots: [],
        caseMatches: [],
      },
      ...overrides,
    },
  };
}

test('the DETAILS panel shows the active case by name with a picker', async (t) => {
  const { panel, cm } = mountPanel(t, { osintService: stubService() });

  const caseA = cm.createCase('Case A');
  await flush();

  // The "Active case" label and the kit picker are drawn.
  assert.ok(
    panel._panel.querySelector('.details-case-label'),
    'the case section drew its label',
  );
  assert.equal(
    panel._panel.querySelector('.details-case-label').textContent,
    translate('Active case'),
  );
  const select = panel._casePickerHost.querySelector('select');
  assert.ok(select, 'the kit case picker rendered');
  const options = [...select.querySelectorAll('option')].map((o) => ({
    value: o.value,
    label: o.textContent,
  }));
  assert.ok(
    options.some((o) => o.value === caseA.id && o.label === 'Case A'),
    'the picker offers the case by name, not a UUID',
  );
  assert.equal(
    select.value,
    caseA.id,
    'the active case is the picker\'s selection',
  );
});

test('the picker switches the active case and announces it', async (t) => {
  const { panel, cm } = mountPanel(t, { osintService: stubService() });

  const caseA = cm.createCase('Case A');
  const caseB = cm.createCase('Case B');
  // Activate-on-create leaves B active; switch to A through the picker.
  assert.equal(cm.getActiveCaseId(), caseB.id);

  const announced = [];
  const listener = (event) => announced.push(event);
  window.addEventListener('case:selected', listener);
  t.after(() => window.removeEventListener('case:selected', listener));

  panel._chooseCase(caseA.id);
  await flush();

  assert.equal(cm.getActiveCaseId(), caseA.id, 'the picked case is active');
  assert.equal(announced.length, 1, 'the selection was announced');
  assert.equal(announced[0].detail.id, caseA.id);

  // A placeholder pick ('') changes nothing.
  panel._chooseCase('');
  assert.equal(cm.getActiveCaseId(), caseA.id, "a placeholder pick is inert");
});

test('the DETAILS panel re-displays the case\'s saved findings', async (t) => {
  const caseHolder = new CaseManager();
  const caseA = caseHolder.createCase('Case A');
  const osint = stubService({
    findings: [savedInvestigation(caseA.id)],
    phoneHits: [
      {
        annotationId: 'ann-phone-1',
        metadata: {
          type: 'phone_osint',
          phoneNumber: '214-555-1234',
          parsed: { national: '(214) 555-1234' },
          geolocation: { city: 'Dallas', state: 'TX' },
        },
      },
    ],
  });
  const { panel } = mountPanel(t, {
    caseManager: caseHolder,
    osintService: osint,
  });
  await flush();

  // The saved investigation findings re-display, source-labelled.
  const findingsText = panel._findingsHost.textContent;
  assert.ok(
    findingsText.includes(translate('Saved findings')),
    'the saved-findings heading renders',
  );
  assert.ok(
    findingsText.includes('casey@example.com'),
    'the input re-displays',
  );
  assert.ok(
    findingsText.includes('HaveIBeenPwned — breach exposure'),
    'the free-source row re-displays, source-labelled',
  );
  assert.ok(
    findingsText.includes(translate('Entities')),
    'the correlation counts re-display',
  );

  // The case's newest saved phone hit re-displays through the existing
  // renderer (in its parsed national spelling).
  assert.match(
    panel._osintResultsContainer.innerHTML,
    /555-1234/,
    'the saved phone hit re-displays',
  );

  // Banned-claim honesty: the re-display claims nothing beyond the stored
  // rows — no identity, no account existence.
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(!findingsText.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('no cases: the picker is replaced by an honest empty note', (t) => {
  const { panel } = mountPanel(t, { osintService: stubService() });

  assert.equal(
    panel._casePickerHost.querySelector('select'),
    null,
    'no picker with no cases to offer',
  );
  assert.equal(
    panel._caseEmptyNote.textContent,
    translate('No cases yet — create one to start investigating'),
    'the empty case is told plainly there are none yet',
  );
  assert.equal(
    panel._caseEmptyNote.style.display,
    'block',
    'the empty note is shown',
  );
});

test('cases but none active: the picker offers a placeholder and says nothing saved', async (t) => {
  const cm = new CaseManager();
  cm.createCase('Case A');
  cm.setActiveCase(null);
  const { panel } = mountPanel(t, { caseManager: cm, osintService: stubService() });
  await flush();

  const select = panel._casePickerHost.querySelector('select');
  assert.ok(select, 'the picker still renders with cases to offer');
  const options = [...select.querySelectorAll('option')].map((o) => o.value);
  assert.ok(
    options.includes(''),
    'a placeholder stands in rather than implying a non-active case',
  );
  assert.equal(
    panel._findingsEmpty.textContent,
    translate('No active case — nothing saved'),
    'the honest nothing-saved line stands',
  );
});

test('a case with no saved findings says so plainly', async (t) => {
  const { panel, cm } = mountPanel(t, { osintService: stubService() });
  cm.createCase('Empty case');
  await flush();

  assert.equal(
    panel._findingsEmpty.textContent,
    translate('No saved findings yet'),
    'the empty case is told plainly there are no findings yet',
  );
  assert.equal(
    panel._findingsEmpty.style.display,
    'block',
    'the empty note is shown',
  );
});

test('the dead annotation-edit form is retired — no dead UI', (t) => {
  const { panel } = mountPanel(t, { osintService: stubService() });

  // The former form (Label / Source / free-text Case ID / key-value rows)
  // and its populate path are gone: nothing on screen edits an annotation
  // that has no source.
  assert.equal(
    panel._panel.querySelector('.metadata-form'),
    null,
    'the dead metadata form is retired',
  );
  assert.equal(
    panel._panel.querySelector('#metadata-kv-container'),
    null,
    'the dead key-value editor is retired',
  );
  assert.equal(
    typeof panel.setAnnotation,
    'undefined',
    'the uncalled populate path is retired',
  );
  assert.equal(
    panel.onMetadataChanged,
    undefined,
    'the console-only callback is retired',
  );
});

// ── Readability + scroll: the reported bug ─────────────────────────────────
// The DETAILS panel drew the shared saved-findings rendering with none of
// its CSS (the rules were scoped to the CASES panel alone), so labels ran
// into values as one paragraph, and the panel body had no scroll container
// that resolved — long content overflowed and was cut off. Both are pinned
// here: the rendering separates label from value with long notes as their
// own blocks, and the panel's scroll rules are in place.

test('the DETAILS saved-findings rows separate label from value, long notes as blocks', async (t) => {
  const longNote =
    'Phone-number-to-owner-name and social-account-existence are NOT ' +
    'reliably achievable from free sources (they need paid CNAM, or the ' +
    'separate opt-in scraper layer below — which is labelled "scraped, ' +
    'unverified" and is never proof). Every finding above is labelled by ' +
    'source and is lead material, never proof.';
  const caseHolder = new CaseManager();
  const caseA = caseHolder.createCase('Case A');
  const entry = savedInvestigation(caseA.id);
  entry.metadata.findings = [
    { label: 'Correlatable entities', value: 1 },
    { label: 'Person name', value: 'Monica Davenport' },
    { label: 'Free-source limits', value: longNote },
  ];
  const { panel } = mountPanel(t, {
    caseManager: caseHolder,
    osintService: stubService({ findings: [entry] }),
  });
  await flush();

  const rows = [
    ...panel._findingsHost.querySelectorAll('.case-saved-finding__row'),
  ];
  assert.equal(
    rows.length,
    3,
    'every stored row renders — the honest limits row included',
  );

  for (const row of rows) {
    const labels = row.querySelectorAll('.case-saved-finding__label');
    const values = row.querySelectorAll('.case-saved-finding__value');
    assert.equal(labels.length, 1, 'the row carries exactly one label node');
    assert.equal(values.length, 1, 'the row carries exactly one value node');
    assert.notEqual(labels[0], values[0], 'label and value are distinct nodes');
    assert.equal(
      row.children.length,
      2,
      'the row holds only the label and the value',
    );
    assert.equal(
      [...row.childNodes].filter(
        (node) => node.nodeType === 3 && node.textContent.trim(),
      ).length,
      0,
      'no stray text node runs the label and value together',
    );
  }

  // Short facts keep the label-column row; the long note is its own block.
  const [entitiesRow, nameRow, limitsRow] = rows;
  assert.ok(
    !entitiesRow.classList.contains('case-saved-finding__row--note'),
    'a short fact stays a label-column row',
  );
  assert.ok(
    !nameRow.classList.contains('case-saved-finding__row--note'),
    'a short value stays a label-column row',
  );
  assert.ok(
    limitsRow.classList.contains('case-saved-finding__row--note'),
    'the long-note row is marked as a block',
  );
  const noteValue = limitsRow.querySelector('.case-saved-finding__value');
  assert.ok(
    noteValue.classList.contains('case-saved-finding__value--note'),
    'the long value is marked as a block',
  );
  assert.equal(
    limitsRow.querySelector('.case-saved-finding__label').textContent,
    'Free-source limits',
    'the label shows exactly the stored label, never label+value run together',
  );
  assert.equal(
    noteValue.textContent,
    longNote,
    'the exact stored note shows, in full — nothing dropped or truncated',
  );

  // Banned-claim honesty: the re-display claims nothing beyond the stored
  // rows — no identity, no account existence.
  const text = panel._findingsHost.textContent;
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(!text.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('the saved-findings styling and the panel scroll are pinned in CSS', () => {
  const scenesCss = readFileSync(
    new URL('./styles/scenes.css', import.meta.url),
    'utf8',
  );
  const layersCss = readFileSync(
    new URL('./styles/layers.css', import.meta.url),
    'utf8',
  );

  // The shared saved-findings rendering is styled in BOTH panels: the
  // rules cover the DETAILS panel alongside CASES, and the CASES
  // label-column layout for short facts is unchanged.
  assert.match(
    scenesCss,
    /:is\(\s*#case-management-panel,\s*#annotation-metadata-panel\s*\)\s+\.case-saved-finding__row\s*\{[^}]*display:\s*flex/,
    'both panels keep the label-column row for short facts',
  );
  assert.match(
    scenesCss,
    /:is\(\s*#case-management-panel,\s*#annotation-metadata-panel\s*\)\s+\.case-saved-finding__row--note\s*\{[^}]*display:\s*block/,
    'a long-note row stacks — never inline-concatenated with its label',
  );
  assert.match(
    scenesCss,
    /\.case-saved-finding__row--note\s+\.case-saved-finding__label\s*\{[^}]*display:\s*block/,
    'the note label stands on its own line',
  );
  assert.match(
    scenesCss,
    /\.case-saved-finding__row--note\s+\.case-saved-finding__value\s*\{[^}]*display:\s*block/,
    'the long note value renders as its own readable paragraph block',
  );

  // The panel body scrolls instead of overflowing: the rail scheduler's
  // allocated height reaches the panel root (so the inner's
  // max-height: 100% resolves), the inner is the scroll container, and the
  // header stays put while the case's data scrolls under it. jsdom has no
  // layout, so the rules themselves are pinned here.
  assert.match(
    layersCss,
    /#annotation-metadata-panel:not\(\.collapsed\)\s*\{[^}]*--right-panel-allocated-height/,
    'the expanded DETAILS panel takes its allocated height',
  );
  assert.match(
    layersCss,
    /#annotation-metadata-panel:not\(\.collapsed\)\s+\.annotation-metadata-panel-inner\s*\{[^}]*max-height:\s*100%[^}]*overflow-y:\s*auto/,
    'the panel body is the scroll container',
  );
  assert.match(
    layersCss,
    /#annotation-metadata-panel:not\(\.collapsed\)\s+\.panel-header\s*\{[^}]*position:\s*sticky/,
    'the header stays at the top while the body scrolls',
  );
});
test('clearSavedFindings unmounts the mounted section and is idempotent', () => {
  const container = document.createElement('div');
  renderSavedFindings(container, [savedInvestigation('c1')]);
  assert.ok(container.querySelector('.case-saved-findings'));
  assert.equal(clearSavedFindings(container), true);
  assert.equal(container.querySelector('.case-saved-findings'), null);
  assert.equal(clearSavedFindings(container), false);
  // Two renders can never pile two sections into one container.
  renderSavedFindings(container, [savedInvestigation('c1')]);
  renderSavedFindings(container, [savedInvestigation('c1')]);
  assert.equal(container.querySelectorAll('.case-saved-findings').length, 1);
  clearSavedFindings(container);
});

test('the clear paths remove the previous findings section for real', async (t) => {
  const cm = new CaseManager();
  const caseA = cm.createCase('Case A');
  const { panel } = mountPanel(t, {
    caseManager: cm,
    osintService: stubService({ findings: [savedInvestigation(caseA.id)] }),
  });
  await flush();
  assert.ok(
    panel._panel.querySelector('.case-saved-findings'),
    "the case's findings drew",
  );
  // The no-active-case clear path: the previous section is gone and the
  // honest empty note stands in its place — not both at once.
  panel._renderCaseFindings(null, panel._caseRenderToken + 1);
  await flush();
  assert.equal(
    panel._panel.querySelector('.case-saved-findings'),
    null,
    'the previous section is gone, not left beside the empty note',
  );
  assert.equal(panel._findingsEmpty.style.display, 'block');
  assert.equal(
    panel._findingsEmpty.textContent,
    translate('No active case — nothing saved'),
  );
});
