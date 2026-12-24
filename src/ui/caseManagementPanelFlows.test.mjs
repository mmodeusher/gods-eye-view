// src/ui/caseManagementPanelFlows.test.mjs — the CASES panel flows the
// audit's A-list fixes: a created case is active so the create→lookup flow
// works (G1), the hint line follows the case states, the list guides an
// empty state (UX-6), rows are keyboard-operable with Delete on every row
// (UX-4/UX-5), the AI section keys its hit by case (G3), deleting a case
// cleans up its annotations (G5), and the kit UiDialog replaces the browser
// prompt()/confirm() for case naming and delete confirmation (A10/UX-3).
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
function stubService(t, { hit } = {}) {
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
    getPhoneOSINTForCase: async () => [],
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
