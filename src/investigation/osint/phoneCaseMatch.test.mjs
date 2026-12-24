import assert from 'node:assert/strict';
import test from 'node:test';

import { CaseManager } from '../caseManager.js';
import { AnnotationPersistence } from '../annotationPersistence.js';
import {
  comparePhoneMatchKeys,
  findPhoneMatchesAcrossCases,
  findPhoneMatchesInCase,
  normalizePhoneNumberForMatch,
} from './phone.js';

/** A Map-backed localStorage for one test. */
function fakeStorage(t) {
  const data = new Map();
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

/** Silences the matching console tracing for one test. */
function silenceConsole(t) {
  const original = { log: console.log, warn: console.warn };
  console.log = () => {};
  console.warn = () => {};
  t.after(() => Object.assign(console, original));
}

/** A case + persistence pair, plus a helper to store a phone annotation. */
function caseBackend(t) {
  fakeStorage(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const addPhoneAnnotation = (caseId, annotationId, metadata) => {
    annotationPersistence.persist(annotationId, {
      caseId,
      source: 'manual',
      metadata,
      isPersistent: true,
    });
    caseManager.addAnnotationToCase(caseId, annotationId);
  };
  return {
    caseManager,
    annotationPersistence,
    addPhoneAnnotation,
    backend: { caseManager, annotationPersistence },
  };
}

// ── Normalization ─────────────────────────────────────────────────────────────

test('normalization collapses every spelling of one number to one key', () => {
  const keys = new Set(
    [
      '+15125550123',
      '+1 (512) 555-0123',
      '15125550123',
      '1 512 555 0123',
      '(512) 555-0123',
      '512-555-0123',
      '512.555.0123',
      '5125550123',
    ].map(normalizePhoneNumberForMatch),
  );
  assert.equal(keys.size, 1);
  assert.equal([...keys][0], '5125550123');
});

test('normalization keeps international numbers distinct per country', () => {
  assert.equal(
    normalizePhoneNumberForMatch('+442071838750'),
    normalizePhoneNumberForMatch('+44 20 7183 8750'),
  );
  assert.notEqual(
    normalizePhoneNumberForMatch('+442071838750'),
    normalizePhoneNumberForMatch('+15125550123'),
  );
  assert.equal(normalizePhoneNumberForMatch('555-012'), null); // < 7 digits
  assert.equal(normalizePhoneNumberForMatch(''), null);
  assert.equal(normalizePhoneNumberForMatch(null), null);
});

test('key comparison: identity is exact, suffix overlap is partial, else null', () => {
  assert.equal(comparePhoneMatchKeys('5125550123', '5125550123').matchType, 'exact');
  const partial = comparePhoneMatchKeys('5550123', '5125550123');
  assert.equal(partial.matchType, 'partial');
  assert.equal(partial.score, 0.5);
  assert.equal(comparePhoneMatchKeys('5125550123', '5125559999'), null);
  assert.equal(comparePhoneMatchKeys(null, '5125550123'), null);
});

// ── findPhoneMatchesInCase ────────────────────────────────────────────────────

test('the same number in a different format matches the stored annotation', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const investigationCase = backend.caseManager.createCase('Warehouse');
  addPhoneAnnotation(investigationCase.id, 'ann-1', {
    type: 'phone_osint',
    phoneNumber: '(512) 555-0123',
  });

  const matches = await findPhoneMatchesInCase(
    '+15125550123',
    investigationCase.id,
    backend,
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].annotationId, 'ann-1');
  assert.equal(matches[0].caseId, investigationCase.id);
  assert.equal(matches[0].matchField, 'metadata.phoneNumber');
  assert.equal(matches[0].matchedValue, '(512) 555-0123'); // verbatim, not invented
  assert.equal(matches[0].matchType, 'exact');
  assert.equal(matches[0].score, 1);
  assert.equal(matches[0].confidence, 'high');
});

test('a different number does not match', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const investigationCase = backend.caseManager.createCase('Warehouse');
  addPhoneAnnotation(investigationCase.id, 'ann-1', {
    type: 'phone_osint',
    phoneNumber: '(512) 555-0123',
  });

  const matches = await findPhoneMatchesInCase(
    '+15125559999',
    investigationCase.id,
    backend,
  );
  assert.deepEqual(matches, []);
});

test('a 7-digit local number is an honest partial match, not an exact one', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const investigationCase = backend.caseManager.createCase('Warehouse');
  addPhoneAnnotation(investigationCase.id, 'ann-1', {
    type: 'phone_osint',
    phoneNumber: '(512) 555-0123',
  });

  const matches = await findPhoneMatchesInCase(
    '555-0123',
    investigationCase.id,
    backend,
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchType, 'partial');
  assert.equal(matches[0].score, 0.5);
  assert.equal(matches[0].confidence, 'medium');
});

test('phone-shaped tokens inside free text are found and reported verbatim', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const investigationCase = backend.caseManager.createCase('Notes');
  addPhoneAnnotation(investigationCase.id, 'ann-1', {
    text: 'Witness called 512-555-0123 yesterday and hung up.',
  });

  const matches = await findPhoneMatchesInCase(
    '+1 (512) 555-0123',
    investigationCase.id,
    backend,
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchField, 'metadata.text');
  assert.equal(matches[0].matchedValue, '512-555-0123');
  assert.equal(matches[0].matchType, 'exact');
});

test('international formats match through libphonenumber normalization', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const investigationCase = backend.caseManager.createCase('London');
  addPhoneAnnotation(investigationCase.id, 'ann-1', {
    type: 'phone_osint',
    phoneNumber: '+44 20 7183 8750',
  });

  const matches = await findPhoneMatchesInCase(
    '+442071838750',
    investigationCase.id,
    backend,
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchType, 'exact');
});

test('without a case backend the answer is honestly empty', async (t) => {
  silenceConsole(t);
  fakeStorage(t);
  const caseManager = new CaseManager();
  const investigationCase = caseManager.createCase('Warehouse');
  // No annotationPersistence at all: no matches can be reported.
  const matches = await findPhoneMatchesInCase('+15125550123', investigationCase.id, {
    caseManager,
  });
  assert.deepEqual(matches, []);
  // Nor can one be reported without any backend at all.
  const bare = await findPhoneMatchesInCase('+15125550123', investigationCase.id);
  assert.deepEqual(bare, []);
});

test('an unknown case ID yields no matches', async (t) => {
  silenceConsole(t);
  const { backend } = caseBackend(t);
  const matches = await findPhoneMatchesInCase('+15125550123', 'no-such-case', backend);
  assert.deepEqual(matches, []);
});

// ── findPhoneMatchesAcrossCases ───────────────────────────────────────────────

test('across-case matching ranks cases by best score and omits non-matches', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const exact = backend.caseManager.createCase('Exact case');
  const partial = backend.caseManager.createCase('Partial case');
  const none = backend.caseManager.createCase('Unrelated case');
  addPhoneAnnotation(exact.id, 'ann-exact', {
    phoneNumber: '512-555-0123',
  });
  addPhoneAnnotation(partial.id, 'ann-partial', {
    phoneNumber: '555-0123', // 7-digit local number: partial overlap only
  });
  addPhoneAnnotation(none.id, 'ann-none', { phoneNumber: '(212) 555-0100' });

  const ranked = await findPhoneMatchesAcrossCases('+1 (512) 555-0123', backend);
  assert.equal(ranked.length, 2); // the unrelated case is omitted
  assert.equal(ranked[0].caseId, exact.id);
  assert.equal(ranked[0].bestScore, 1);
  assert.equal(ranked[0].matches[0].matchType, 'exact');
  assert.equal(ranked[1].caseId, partial.id);
  assert.equal(ranked[1].bestScore, 0.5);
  assert.equal(ranked[1].matches[0].matchType, 'partial');
});

test('across-case matching with nothing matching anywhere is honestly empty', async (t) => {
  silenceConsole(t);
  const { addPhoneAnnotation, backend } = caseBackend(t);
  const investigationCase = backend.caseManager.createCase('Warehouse');
  addPhoneAnnotation(investigationCase.id, 'ann-1', {
    phoneNumber: '(212) 555-0100',
  });
  const ranked = await findPhoneMatchesAcrossCases('+15125550123', backend);
  assert.deepEqual(ranked, []);
});
