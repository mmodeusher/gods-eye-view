// src/ui/caseManagementPanelFlows.test.mjs — the CASES panel flows the
// audit's A-list fixes: a created case is active so the create→lookup flow
// works (G1), the hint line follows the case states, the list guides an
// empty state (UX-6), rows are keyboard-operable with Delete on every row
// (UX-4/UX-5), the AI section keys its hit by case (G3), deleting a case
// cleans up its annotations (G5), and the kit UiDialog replaces the browser
// prompt()/confirm() for case naming and delete confirmation (A10/UX-3).
// Plus the user-reported case-data bug: a case's saved phone hits are
// re-displayed when its case is selected (the number used to vanish and
// stay gone), and the AI section correlates only what the case's stored
// annotations contain — honestly saying so when there is nothing.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { t as translate } from '../i18n/index.js';
import { CaseManager } from '../investigation/caseManager.js';
import { AnnotationPersistence } from '../investigation/annotationPersistence.js';
import { CaseManagementPanel } from './caseManagementPanel.js';

/** A Map-backed localStorage is not needed here; happy-dom provides one. */

/**
 * Mounts the panel into a fresh host, as src/app/tools.js builds it: the
 * fixture's onCaseSelected activates the case, mirroring the app's wiring.
 */
function mountPanel(t, { caseManager, osintService } = {}) {
  localStorage.clear();
  const cm = caseManager ?? new CaseManager();
  const selected = [];
  const panel = new CaseManagementPanel({
    caseManager: cm,
    onCaseSelected: (c) => {
      selected.push(c);
      cm.setActiveCase(c.id);
    },
    osintService,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  panel.mount(host);
  t.after(() => {
    panel.destroy();
    host.remove();
  });
  return { panel, cm, selected };
}

/** A stub OSINT service recording what the panel asked it for. */
function stubService(t, { hit, saved } = {}) {
  const looked = [];
  const summarized = [];
  return {
    looked,
    summarized,
    lookupPhoneNumber: async (number, options) => {
      looked.push({ number, options });
      return hit
        ? { success: true, parsed: { national: number }, ...hit }
        : { success: true, parsed: { national: number } };
    },
    getPhoneOSINTForCase: async () => saved ?? [],
    summarizeHits: async (task) => {
      summarized.push(task);
      return { text: 'brief' };
    },
  };
}

test('New Case opens the kit dialog; confirming creates and activates it', async (t) => {
  const osint = stubService(t);
  const { panel, cm } = mountPanel(t, { osintService: osint });

  document.querySelector('.create-case-btn').click();
  const input = panel._dialogHost.querySelector('.case-name-input');
  assert.ok(input, 'the New Case dialog opened with its name input');
  assert.ok(
    panel._dialogHost.querySelector('.case-dialog-confirm'),
    'the dialog drew its Confirm action',
  );
  assert.ok(
    panel._dialogHost.querySelector('.case-dialog-cancel'),
    'the dialog drew its Cancel action',
  );

  input.value = 'Fresh case';
  panel._dialogHost.querySelector('.case-dialog-confirm').click();

  assert.equal(cm.listCases().length, 1, 'the case was created');
  const caseId = cm.getActiveCaseId();
  assert.ok(caseId, 'the created case is the active case');
  assert.equal(
    panel._dialogHost.querySelector('.case-name-input'),
    null,
    'the dialog closed after confirming',
  );

  panel._phoneInput.value = '214-555-1234';
  await panel._handlePhoneLookup(panel._phoneInput);

  assert.equal(osint.looked.length, 1, 'the lookup ran');
  assert.equal(osint.looked[0].options.caseId, caseId);
  assert.notEqual(
    panel._phoneStatus.textContent,
    translate('Please create or select a case first.'),
    'the gate no longer blocks the flow',
  );
});

test('cancelling the New Case dialog creates nothing', (t) => {
  const { panel, cm } = mountPanel(t);

  document.querySelector('.create-case-btn').click();
  assert.ok(
    panel._dialogHost.querySelector('.case-name-input'),
    'the dialog opened',
  );

  panel._dialogHost.querySelector('.case-dialog-cancel').click();

  assert.equal(cm.listCases().length, 0, 'cancelling created no case');
  assert.equal(
    panel._dialogHost.querySelector('.case-name-input'),
    null,
    'the dialog closed',
  );
});

test('the empty case list says what to do', (t) => {
  const { panel } = mountPanel(t);
  const empty = panel._listContainer.querySelector('.case-list-empty');
  assert.ok(empty, 'the list drew an empty-state hint');
  assert.equal(
    empty.textContent,
    translate('No cases yet — create one to start investigating'),
  );
});

test('the phone hint tracks the case states', (t) => {
  const { panel, cm } = mountPanel(t);
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Create a case first, then enter a phone number to lookup'),
    'no cases: the create-first hint',
  );

  cm.createCase('First');
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Enter a phone number to lookup'),
    'a case exists and is active: the lookup hint',
  );

  const second = cm.createCase('Second');
  cm.deleteCase(second.id);
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Select a case to run a lookup'),
    'cases remain but none is active: the select hint',
  );

  cm.setActiveCase(cm.listCases()[0].id);
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Enter a phone number to lookup'),
    'a case is active again: the lookup hint',
  );
});

test('every case row carries a Delete button and the active row is marked', (t) => {
  const { panel, cm } = mountPanel(t);
  cm.createCase('First');
  const second = cm.createCase('Second');

  const rows = [...panel._listContainer.querySelectorAll('.case-item')];
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.ok(
      row.querySelector('.delete-case-btn'),
      'every row can be deleted, not just the active one',
    );
    const select = row.querySelector('.case-item-select');
    assert.ok(select, 'the row drew its select control');
    assert.equal(select.tagName, 'BUTTON', 'the select control is a button');
    assert.equal(select.getAttribute('type'), 'button');
  }

  const activeRow = rows.find((row) => row.classList.contains('active'));
  assert.ok(activeRow, 'the active row is drawn');
  assert.equal(
    activeRow.querySelector('.case-item-select').getAttribute('aria-current'),
    'true',
    'the active row is marked',
  );
  assert.equal(
    activeRow.querySelector('.case-item-select').textContent,
    second.name,
    'the marked row is the active case',
  );
  const otherRow = rows.find((row) => !row.classList.contains('active'));
  assert.equal(
    otherRow.querySelector('.case-item-select').hasAttribute('aria-current'),
    false,
    'an inactive row is not marked',
  );
});

test('a case row selects its case and announces it', (t) => {
  const { panel, cm, selected } = mountPanel(t);
  const pick = cm.createCase('Pick me');
  const other = cm.createCase('Other');

  const announced = [];
  const listener = (event) => announced.push(event);
  window.addEventListener('case:selected', listener);
  t.after(() => window.removeEventListener('case:selected', listener));

  const rowOf = (name) =>
    [...panel._listContainer.querySelectorAll('.case-item')].find(
      (row) => row.querySelector('.case-item-select')?.textContent === name,
    );

  rowOf('Pick me').querySelector('.case-item-select').click();
  assert.equal(cm.getActiveCaseId(), pick.id, 'the clicked case is active');
  assert.deepEqual(selected, [pick], 'the owner heard the selection');
  assert.equal(announced.length, 1, 'the selection was announced');
  assert.equal(announced[0].detail.id, pick.id);

  // A click anywhere on the row still selects, not just the control.
  rowOf('Other').click();
  assert.equal(cm.getActiveCaseId(), other.id, 'the row click selected too');
  assert.deepEqual(selected, [pick, other]);
  assert.equal(announced.length, 2);
});

test("summarize uses the active case's own hit, not another case's", async (t) => {
  const osint = stubService(t);
  const { panel, cm } = mountPanel(t, { osintService: osint });

  const caseA = cm.createCase('Case A');
  panel._phoneInput.value = '214-555-1234';
  await panel._handlePhoneLookup(panel._phoneInput);
  assert.ok(
    panel._lastPhoneResultByCase.get(caseA.id),
    'the hit is keyed by the case that ran it',
  );

  // Creating the next case activates it (activate-on-create), so the panel
  // is now on a case with no hits of its own.
  const caseB = cm.createCase('Case B');
  assert.equal(cm.getActiveCaseId(), caseB.id);
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Enter a phone number to lookup'),
    "case A's status does not carry over to case B",
  );

  await panel._handleSummarize();
  assert.equal(
    osint.summarized.length,
    0,
    "case B is not summarized with case A's hit",
  );
  assert.equal(
    panel._aiStatus.textContent,
    translate('No OSINT hits for this case yet.'),
  );

  cm.setActiveCase(caseA.id);
  await panel._handleSummarize();
  assert.equal(osint.summarized.length, 1, 'case A is summarized with its hit');
  assert.equal(
    osint.summarized[0].result.parsed.national,
    '214-555-1234',
    "the summarized hit is case A's own",
  );
});

test('deleting a case drops its in-session lookup result', async (t) => {
  const osint = stubService(t);
  const { panel, cm } = mountPanel(t, { osintService: osint });

  const caseA = cm.createCase('Case A');
  panel._phoneInput.value = '214-555-1234';
  await panel._handlePhoneLookup(panel._phoneInput);
  assert.ok(panel._lastPhoneResultByCase.get(caseA.id));

  panel._listContainer.querySelector('.case-item .delete-case-btn').click();
  assert.ok(
    panel._dialogHost.querySelector('.case-dialog-confirm'),
    'the delete-confirm dialog opened',
  );
  panel._dialogHost.querySelector('.case-dialog-confirm').click();

  assert.equal(cm.getCase(caseA.id), undefined, 'the case is deleted');
  assert.equal(cm.getActiveCaseId(), null, 'the selection cleared with it');
  assert.equal(
    panel._lastPhoneResultByCase.has(caseA.id),
    false,
    "the deleted case's hit is dropped",
  );
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Create a case first, then enter a phone number to lookup'),
    'the line is back to the create-first hint',
  );
});

test('deleting a case through the panel cleans up its annotations', (t) => {
  const cm = new CaseManager();
  const ap = new AnnotationPersistence(cm);
  const osint = stubService(t);
  const { panel } = mountPanel(t, { caseManager: cm, osintService: osint });

  const c = cm.createCase('Annotated');
  ap.persist('ann-1', {
    caseId: c.id,
    source: 'osint',
    metadata: { type: 'phone_osint', phoneNumber: '214-555-1234' },
    isPersistent: true,
  });

  panel._listContainer.querySelector('.case-item .delete-case-btn').click();
  panel._dialogHost.querySelector('.case-dialog-confirm').click();

  assert.equal(cm.getCase(c.id), undefined);
  assert.equal(
    ap.get('ann-1'),
    undefined,
    "the case's annotation row went with it",
  );
});

// ── The user-reported case-data bug: saved hits vanish on case switch ────────

/** Let a panel's queued saved-hits read (and its render) settle. */
const flushPanel = () => new Promise((resolve) => setTimeout(resolve, 0));

test('selecting a case re-displays its saved phone hits', async (t) => {
  const saved = [
    {
      annotationId: 'ann-1',
      metadata: {
        type: 'phone_osint',
        phoneNumber: '3184697461',
        parsed: { national: '(318) 469-7461' },
        geolocation: { city: 'Shreveport', state: 'LA' },
      },
    },
  ];
  const osint = stubService(t, { saved });
  const { panel, cm } = mountPanel(t, { osintService: osint });

  // Creating the case activates it: the switch reads the case's stored hits
  // back and draws them, not the section hint.
  cm.createCase('Case A');
  await flushPanel();

  assert.equal(
    panel._phoneStatus.textContent,
    'Found: (318) 469-7461 — Shreveport, LA',
    'the saved hit is re-rendered, not the hint',
  );
  assert.equal(
    panel._phoneInput.value,
    '(318) 469-7461',
    'the case\'s phone number repopulates the input',
  );
});

test('switching away drops the hit and re-selecting the case restores it', async (t) => {
  const osint = stubService(t);
  const { panel, cm } = mountPanel(t, { osintService: osint });

  const caseA = cm.createCase('Case A');
  panel._phoneInput.value = '214-555-1234';
  await panel._handlePhoneLookup(panel._phoneInput);
  assert.ok(
    panel._phoneStatus.textContent.startsWith('Found:'),
    'the lookup drew its outcome line',
  );

  // Activate-on-create switches to a case with no hits of its own.
  cm.createCase('Case B');
  assert.equal(
    panel._phoneStatus.textContent,
    translate('Enter a phone number to lookup'),
    'the switch drops the previous case\'s outcome',
  );
  assert.equal(
    panel._phoneInput.value,
    '',
    'the input no longer holds the previous case\'s number',
  );

  // Re-select case A by clicking its row: this session's hit is restored.
  const rowA = [...panel._listContainer.querySelectorAll('.case-item')].find(
    (row) =>
      row.querySelector('.case-item-select')?.textContent === 'Case A',
  );
  rowA.querySelector('.case-item-select').click();

  assert.equal(
    panel._phoneStatus.textContent,
    'Found: 214-555-1234',
    'the case\'s own hit is re-rendered',
  );
  assert.equal(
    panel._phoneInput.value,
    '214-555-1234',
    'the case\'s number repopulates the input',
  );
  assert.equal(cm.getActiveCaseId(), caseA.id, 'the clicked case is active');
});

test('a stale saved-hits read never overwrites a newer case selection', async (t) => {
  // Case A's saved-hits read is held open; the user selects case B (no hits)
  // before it lands. When the read finally resolves, its case is gone: the
  // result is dropped, never drawn over case B's section.
  const cm = new CaseManager();
  const caseA = cm.createCase('Case A');
  cm.createCase('Case B');
  cm.setActiveCase(caseA.id);

  let releaseSlowRead;
  const osint = {
    getPhoneOSINTForCase: async (caseId) => {
      if (caseId === caseA.id) {
        await new Promise((resolve) => {
          releaseSlowRead = resolve;
        });
        return [
          {
            annotationId: 'ann-1',
            metadata: {
              type: 'phone_osint',
              phoneNumber: '3184697461',
              parsed: { national: '(318) 469-7461' },
            },
          },
        ];
      }
      return [];
    },
  };
  const { panel } = mountPanel(t, { caseManager: cm, osintService: osint });
  // Mounting switched to case A and started its (slow) read.

  // Select case B: its own read lands empty, so the hint stands.
  const rowB = [...panel._listContainer.querySelectorAll('.case-item')].find(
    (row) =>
      row.querySelector('.case-item-select')?.textContent === 'Case B',
  );
  rowB.querySelector('.case-item-select').click();

  // Now the stale read for case A resolves.
  releaseSlowRead();
  await flushPanel();

  assert.equal(
    panel._phoneStatus.textContent,
    translate('Enter a phone number to lookup'),
    "the late read for a case the user left is not drawn",
  );
  assert.equal(
    panel._phoneInput.value,
    '',
    "the input does not take the late read's number",
  );
});

// ── AI correlation: real saved data only, honest when there is nothing ───────

test('correlate surfaces the case\'s real saved correlations', async (t) => {
  // The same number stored twice, in two spellings: a real correlation.
  const saved = [
    {
      annotationId: 'ann-1',
      metadata: { type: 'phone_osint', phoneNumber: '3184697461' },
    },
    {
      annotationId: 'ann-2',
      metadata: { type: 'phone_osint', phoneNumber: '(318) 469-7461' },
    },
  ];
  const osint = stubService(t, { saved });
  const { panel, cm } = mountPanel(t, { osintService: osint });
  cm.createCase('Case A');

  panel._panel.querySelector('.case-ai-correlate-btn').click();
  await flushPanel();

  assert.ok(
    panel._aiStatus.textContent.includes('(318) 469-7461'),
    'the correlation names the stored number',
  );
  assert.ok(
    panel._aiStatus.textContent.includes('2 lookups'),
    'the correlation counts the stored lookups',
  );
});

test('correlate honestly says so when the case has one hit and nothing to correlate', async (t) => {
  const osint = stubService(t, {
    saved: [
      {
        annotationId: 'ann-1',
        metadata: { type: 'phone_osint', phoneNumber: '3184697461' },
      },
    ],
  });
  const { panel, cm } = mountPanel(t, { osintService: osint });
  cm.createCase('Case A');

  panel._panel.querySelector('.case-ai-correlate-btn').click();
  await flushPanel();

  assert.equal(
    panel._aiStatus.textContent,
    translate('No correlated entities in this case yet.'),
    'one stored hit is not dressed up as a correlation',
  );
});

test('correlate honestly says so when the case has no hits', async (t) => {
  const osint = stubService(t);
  const { panel, cm } = mountPanel(t, { osintService: osint });
  cm.createCase('Case A');

  panel._panel.querySelector('.case-ai-correlate-btn').click();
  await flushPanel();

  assert.equal(
    panel._aiStatus.textContent,
    translate('No OSINT hits for this case yet.'),
    'the same honest empty the summarize action gives',
  );
});

test('correlation never invents data beyond the saved results', async (t) => {
  const storedNumbers = ['3184697461', '(318) 469-7461'];
  const osint = stubService(t, {
    saved: storedNumbers.map((phoneNumber, i) => ({
      annotationId: `ann-${i + 1}`,
      metadata: { type: 'phone_osint', phoneNumber },
    })),
  });
  const { panel, cm } = mountPanel(t, { osintService: osint });
  cm.createCase('Case A');

  panel._panel.querySelector('.case-ai-correlate-btn').click();
  await flushPanel();

  const text = panel._aiStatus.textContent;
  assert.ok(
    text.includes('(318) 469-7461'),
    'the stored number is named in its stored spelling',
  );
  // Banned claims: nothing about people, owners or accounts that the stored
  // results do not contain may appear.
  for (const banned of [
    'John',
    'Smith',
    'Jane',
    'Doe',
    'owner',
    'name:',
    '@',
    'facebook',
    'instagram',
    'twitter',
    'linkedin',
    'Verizon',
    'AT&T',
    'T-Mobile',
  ]) {
    assert.ok(!text.includes(banned), `invented field leaked: ${banned}`);
  }
  // Every digit run in the output is the stored count, or a group of the
  // stored number's digits — never an invented one.
  const storedDigits = storedNumbers.map((n) => n.replace(/\D/g, ''));
  for (const digits of text.match(/\d+/g) ?? []) {
    const known =
      digits === '2' || storedDigits.some((stored) => stored.includes(digits));
    assert.ok(known, `invented number leaked: ${digits}`);
  }
});

// ── The case-save gate setting + the false-positive remove control ─────────────

/** A service stub carrying the persisted save-gate setting. */
function gateStubService(t, { level = 'any' } = {}) {
  const set = [];
  let current = level;
  return {
    set,
    getCorrelationGate: () => ({ level: current }),
    setCorrelationGate: (config) => {
      set.push(config);
      if (config?.level === 'any' || config?.level === 'high') {
        current = config.level;
        return { ok: true, level: current };
      }
      return { ok: false, level: current };
    },
    lookupPhoneNumber: async (number) => ({
      success: true,
      parsed: { national: number },
    }),
    getPhoneOSINTForCase: async () => [],
  };
}

test('the save-gate section offers the honest bars and persists the pick', async (t) => {
  const osint = gateStubService(t);
  const { panel } = mountPanel(t, { osintService: osint });

  const section = panel._panel.querySelector('.case-gate-section');
  assert.ok(section, 'the save-gate section renders');
  assert.notEqual(section.style.display, 'none', 'it is shown with the service');
  const select = section.querySelector('#case-gate-select');
  assert.ok(select, 'the gate select renders');
  const options = [...select.options].map((option) => option.value);
  assert.deepEqual(options, ['any', 'high'], 'the two honest bars');
  assert.equal(select.value, 'any', 'the any-evidence default is shown');
  assert.equal(
    section.querySelector('.case-gate-title').textContent,
    translate('Case save gate'),
    'the section is labelled',
  );

  // Raising the bar persists through the service, and the control reflects
  // the level the service reports (never a stale pick).
  select.value = 'high';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPanel();
  assert.deepEqual(osint.set, [{ level: 'high' }], 'the pick went to the service');
  assert.equal(
    section.querySelector('#case-gate-select').value,
    'high',
    'the control shows the bar the service now reports',
  );
});

test('the save-gate section stays out of the way without the service', (t) => {
  const { panel } = mountPanel(t);
  const section = panel._panel.querySelector('.case-gate-section');
  assert.ok(section, 'the section node exists');
  assert.equal(
    section.style.display,
    'none',
    'without the service that persists it, there is no bar to show',
  );
});

test('removing a saved finding from the panel unlinks it and deletes its row', async (t) => {
  const cm = new CaseManager();
  const ap = new AnnotationPersistence(cm);
  const removed = [];
  const osint = stubService(t);
  const { panel } = mountPanel(t, {
    caseManager: cm,
    osintService: osint,
  });
  // The presentation's re-display hook: the panel calls it after a removal.
  panel._onFindingRemoved = () => removed.push('removed');

  const c = cm.createCase('Annotated');
  ap.persist('ann-1', {
    caseId: c.id,
    source: 'osint',
    metadata: {
      type: 'osint_investigation',
      kind: 'phone',
      input: '3184697461',
      findings: [],
    },
    isPersistent: true,
  });
  cm.addAnnotationToCase(c.id, 'ann-1');

  panel._openRemoveFindingDialog({
    caseId: c.id,
    annotationId: 'ann-1',
    input: '3184697461',
  });
  const dialog = panel._dialogHost;
  assert.ok(
    dialog.textContent.includes(
      translate(
        'This unlinks the finding from the case and deletes its stored annotation. The workbench result stays on screen until you reload, and other cases are untouched.',
      ),
    ),
    'the dialog states the removal semantics truthfully',
  );

  dialog.querySelector('.case-dialog-confirm').click();

  assert.equal(
    cm.getCase(c.id).annotationIds.includes('ann-1'),
    false,
    'the membership is unlinked',
  );
  assert.equal(ap.get('ann-1'), undefined, 'the stored row is deleted');
  assert.deepEqual(removed, ['removed'], 'the owner re-display hook fired');
  assert.equal(
    panel._dialogHost.querySelector('.case-dialog-confirm'),
    null,
    'the dialog closed',
  );
});
