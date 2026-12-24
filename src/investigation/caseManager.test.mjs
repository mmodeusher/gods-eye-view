// src/investigation/caseManager.test.mjs — the case lifecycle the CASES
// panel depends on (the audit's G1/G4/G5): a created case is the active
// case, so the create→lookup flow works without a second click; the
// selection survives a reload; and deleting a case tells its collaborators
// (AnnotationPersistence) so no annotation row is orphaned.
import assert from 'node:assert/strict';
import test from 'node:test';

import { CaseManager } from './caseManager.js';

/** A Map-backed localStorage for one test, as the cache tests use. */
function fakeStorage(t, seed = {}) {
  const data = new Map(Object.entries(seed));
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  });
  return data;
}

/** Silences the manager's console tracing for one test. */
function silenceConsole(t) {
  const original = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = original;
  });
}

test('a created case becomes the active case', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const first = cm.createCase('First');
  assert.equal(cm.getActiveCaseId(), first.id, 'the new case is active');
  const second = cm.createCase('Second');
  assert.equal(
    cm.getActiveCaseId(),
    second.id,
    'the newest case is the active one',
  );
});

test('a created case is stored together with its selection', (t) => {
  const storage = fakeStorage(t);
  const cm = new CaseManager();
  const c = cm.createCase('Persisted');
  const stored = JSON.parse(storage.get('gev_osint_cases'));
  assert.equal(stored.activeCaseId, c.id, 'the selection rode along');
  assert.equal(stored.cases.length, 1);
});

test('the active case survives a reload', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const chosen = cm.createCase('Chosen');
  cm.createCase('Other');
  cm.setActiveCase(chosen.id);
  const reopened = new CaseManager();
  assert.equal(
    reopened.getActiveCaseId(),
    chosen.id,
    'the selection came back',
  );
  assert.equal(reopened.listCases().length, 2);
});

test('clearing the active case persists the clearing', (t) => {
  const storage = fakeStorage(t);
  const cm = new CaseManager();
  cm.createCase('Temporary');
  cm.setActiveCase(null);
  const stored = JSON.parse(storage.get('gev_osint_cases'));
  assert.equal(stored.activeCaseId, null);
  const reopened = new CaseManager();
  assert.equal(reopened.getActiveCaseId(), null);
});

test('a stored selection whose case is gone is dropped on load', (t) => {
  fakeStorage(t, {
    gev_osint_cases: JSON.stringify({
      cases: [
        [
          'real',
          {
            id: 'real',
            name: 'Real',
            createdAt: 1,
            updatedAt: 1,
            annotationIds: [],
          },
        ],
      ],
      activeCaseId: 'ghost',
    }),
  });
  const cm = new CaseManager();
  assert.equal(cm.getActiveCaseId(), null, 'the phantom selection is gone');
  assert.equal(cm.getCase('real')?.name, 'Real', 'the cases still load');
});

test('deleting a case clears the active selection', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const c = cm.createCase('Doomed');
  cm.deleteCase(c.id);
  assert.equal(cm.getActiveCaseId(), null);
  assert.equal(cm.getCase(c.id), undefined);
});

test('a deleted case is reported to membership listeners', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const events = [];
  cm.onMembershipChange((event) => events.push(event));
  const c = cm.createCase('Doomed');
  cm.deleteCase(c.id);
  assert.deepEqual(events, [{ type: 'caseDeleted', caseId: c.id }]);
});

test('removing an annotation from a case is reported, adding is not', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const events = [];
  cm.onMembershipChange((event) => events.push(event));
  const c = cm.createCase('Member');
  cm.addAnnotationToCase(c.id, 'ann-1');
  assert.deepEqual(events, [], 'adding a member needs no cleanup report');
  cm.removeAnnotationFromCase(c.id, 'ann-1');
  assert.deepEqual(events, [
    { type: 'annotationDetached', caseId: c.id, annotationId: 'ann-1' },
  ]);
});

test('unsubscribing a membership listener stops delivery', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  let count = 0;
  const unsubscribe = cm.onMembershipChange(() => {
    count++;
  });
  const c = cm.createCase('Temporary');
  unsubscribe();
  cm.deleteCase(c.id);
  assert.equal(count, 0);
});

test('a membership listener that throws does not break deletion', (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const cm = new CaseManager();
  cm.onMembershipChange(() => {
    throw new Error('listener');
  });
  const c = cm.createCase('Sturdy');
  cm.deleteCase(c.id);
  assert.equal(cm.getCase(c.id), undefined, 'the case is still deleted');
});

test('a malformed storage payload loads empty', (t) => {
  fakeStorage(t, { gev_osint_cases: 'not json{' });
  silenceConsole(t);
  const cm = new CaseManager();
  assert.equal(cm.listCases().length, 0);
  assert.equal(cm.getActiveCaseId(), null);
});
