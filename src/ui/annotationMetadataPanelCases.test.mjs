// src/ui/annotationMetadataPanelCases.test.mjs — the DETAILS panel is wired
// to cases (audit G2/B8): it shows the active case by NAME with a kit case
// picker to switch, re-displays the case's saved phone hit and its saved
// OSINT investigation findings through the shared presentation helper, gives
// honest empty states, and the dead annotation-edit form is retired (no dead
// UI). Banned-claim honesty is pinned here too.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { t as translate } from '../i18n/index.js';
import { CaseManager } from '../investigation/caseManager.js';
import { AnnotationMetadataPanel } from './annotationMetadataPanel.js';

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