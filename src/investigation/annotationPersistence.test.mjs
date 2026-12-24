// src/investigation/annotationPersistence.test.mjs — the annotation store
// round-trips through storage and keeps its case membership in sync with the
// case manager: deleting a case removes its rows instead of leaving them
// orphaned with a dangling caseId (the audit's G5), and a detached
// annotation loses its row.
import assert from 'node:assert/strict';
import test from 'node:test';

import { AnnotationPersistence } from './annotationPersistence.js';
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

/** Silences the store's console tracing for one test. */
function silenceConsole(t) {
  const original = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = original;
  });
}

test('annotations round-trip through storage', (t) => {
  const storage = fakeStorage(t);
  const cm = new CaseManager();
  const ap = new AnnotationPersistence(cm);
  const c = cm.createCase('Round');
  const extension = {
    caseId: c.id,
    source: 'osint',
    metadata: { type: 'phone_osint', phoneNumber: '214-555-1234' },
    isPersistent: true,
  };
  ap.persist('ann-1', extension);

  const reopened = new AnnotationPersistence(cm);
  assert.deepEqual(reopened.get('ann-1'), extension, 'the row came back whole');

  const payload = JSON.parse(storage.get('gev_osint_annotations'));
  assert.ok(Array.isArray(payload), 'the payload is the pair array');
  assert.deepEqual(
    payload.map(([id]) => id),
    ['ann-1'],
  );
});

test('deleting a case removes its annotation rows', (t) => {
  const storage = fakeStorage(t);
  const cm = new CaseManager();
  const ap = new AnnotationPersistence(cm);
  const keeper = cm.createCase('Keeper');
  const doomed = cm.createCase('Doomed');
  ap.persist('ann-keeper', {
    caseId: keeper.id,
    source: 'osint',
    isPersistent: true,
  });
  ap.persist('ann-doomed', {
    caseId: doomed.id,
    source: 'osint',
    isPersistent: true,
  });

  cm.deleteCase(doomed.id);

  assert.equal(ap.get('ann-doomed'), undefined, 'the orphan is gone');
  assert.deepEqual(
    ap.get('ann-keeper'),
    { caseId: keeper.id, source: 'osint', isPersistent: true },
    'the other case stands',
  );
  const payload = JSON.parse(storage.get('gev_osint_annotations'));
  assert.deepEqual(
    payload.map(([id]) => id),
    ['ann-keeper'],
    'storage carries no orphan',
  );
});

test('removing an annotation from a case removes its row', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const ap = new AnnotationPersistence(cm);
  const c = cm.createCase('Detach');
  cm.addAnnotationToCase(c.id, 'ann-1');
  ap.persist('ann-1', { caseId: c.id, source: 'osint', isPersistent: true });

  cm.removeAnnotationFromCase(c.id, 'ann-1');

  assert.equal(ap.get('ann-1'), undefined, 'the detached row is gone');
});

test('case-less annotations are never pruned by a case deletion', (t) => {
  fakeStorage(t);
  const cm = new CaseManager();
  const ap = new AnnotationPersistence(cm);
  const c = cm.createCase('Temporary');
  ap.persist('ann-free', { source: 'manual', isPersistent: true });

  cm.deleteCase(c.id);

  assert.ok(ap.get('ann-free'), 'the case-less row stands');
});

test('a case manager without membership hooks is tolerated', (t) => {
  fakeStorage(t);
  const ap = new AnnotationPersistence({});
  ap.persist('ann-1', { caseId: 'x', source: 'osint', isPersistent: true });
  assert.equal(ap.get('ann-1').caseId, 'x');

  const bare = new AnnotationPersistence();
  bare.persist('ann-2', { source: 'manual', isPersistent: true });
  assert.ok(bare.get('ann-2'));
});

test('a malformed storage payload loads empty', (t) => {
  fakeStorage(t, { gev_osint_annotations: '{"not":"an array"}' });
  silenceConsole(t);
  const ap = new AnnotationPersistence(new CaseManager());
  assert.equal(ap.getAll().size, 0);
});
