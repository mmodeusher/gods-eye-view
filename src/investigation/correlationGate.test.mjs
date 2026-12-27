// src/investigation/correlationGate.test.mjs — the case-save correlation
// gate: correlation is ALWAYS attempted against the case's existing stored
// data before a finding is saved; a finding with no evidence-backed
// correlation is NOT added to the case (the honest not-added note rides the
// result); the persisted threshold is the any-evidence default and can be
// raised; a saved finding's correlations can be manually re-checked against
// the case's other data (its own row excluded). Pins the user-reported flow
// (a NAME lookup inside a case that already stored a PHONE lookup) and the
// honesty rules: co-mention is a labelled lead, never identity; no invented
// percentage; the not-added reason is specific.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OSINTService,
} from './osintService.js';
import { CaseManager } from './caseManager.js';
import { AnnotationPersistence } from './annotationPersistence.js';
import {
  CORRELATION_GATE_STORAGE_KEY,
  DEFAULT_CORRELATION_GATE_LEVEL,
  evaluateCaseCorrelation,
  normalizeCorrelationGateLevel,
  readCorrelationGateLevel,
  writeCorrelationGateLevel,
} from './correlationGate.js';

/** A Map-backed localStorage for one test. */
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

/** A service over real offline verticals with the case backends injected. */
function gateService(t) {
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const service = new OSINTService({
    caseManager,
    annotationPersistence,
    fetchImpl: async () => {
      throw new Error('no local model in tests');
    },
  });
  return { service, caseManager, annotationPersistence };
}

// ── The persisted threshold setting ────────────────────────────────────────────

test('the gate level defaults to any-evidence and round-trips', (t) => {
  fakeStorage(t);
  assert.equal(readCorrelationGateLevel(), DEFAULT_CORRELATION_GATE_LEVEL);
  assert.equal(readCorrelationGateLevel(), 'any');

  const raised = writeCorrelationGateLevel('high');
  assert.equal(raised.ok, true);
  assert.equal(raised.level, 'high');
  assert.equal(readCorrelationGateLevel(), 'high');

  // The setting is persisted under its own key.
  assert.ok(
    JSON.parse(localStorage.getItem(CORRELATION_GATE_STORAGE_KEY)).level ===
      'high',
    'the bar is stored',
  );
});

test('an unknown gate level changes nothing and reports the bar in force', (t) => {
  fakeStorage(t);
  writeCorrelationGateLevel('high');
  const refused = writeCorrelationGateLevel('medium');
  assert.equal(refused.ok, false, 'a bad write is refused');
  assert.equal(refused.level, 'high', 'the bar in force is reported, not assumed');
  assert.equal(readCorrelationGateLevel(), 'high');
  assert.equal(normalizeCorrelationGateLevel('bogus'), null);
  assert.equal(normalizeCorrelationGateLevel('any'), 'any');
});

test('the service exposes the persisted gate honestly', (t) => {
  fakeStorage(t);
  const { service } = gateService(t);
  assert.deepEqual(service.getCorrelationGate(), { level: 'any' });
  const raised = service.setCorrelationGate({ level: 'high' });
  assert.equal(raised.ok, true);
  assert.deepEqual(service.getCorrelationGate(), { level: 'high' });
  const refused = service.setCorrelationGate({ level: 'nope' });
  assert.equal(refused.ok, false);
  assert.deepEqual(
    service.getCorrelationGate(),
    { level: 'high' },
    'a refused write keeps the bar in force',
  );
});

// ── evaluateCaseCorrelation branches ───────────────────────────────────────────

test('evaluateCaseCorrelation with no case is honest and saves nothing', (t) => {
  fakeStorage(t);
  const { caseManager, annotationPersistence } = gateService(t);
  const verdict = evaluateCaseCorrelation({
    lookup: { type: 'phone', parsed: { e164: '+13184697461' } },
    caseId: 'no-such-case',
    caseManager,
    annotationPersistence,
  });
  assert.equal(verdict.outcome, 'no-case');
  assert.equal(verdict.persisted, false);
  assert.equal(verdict.attempted, false);
});

test('evaluateCaseCorrelation on an empty case is the honest bootstrap', (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);
  const testCase = caseManager.createCase('Empty');
  const verdict = evaluateCaseCorrelation({
    lookup: { type: 'phone', parsed: { e164: '+13184697461' } },
    caseId: testCase.id,
    caseManager,
    annotationPersistence,
  });
  assert.equal(verdict.outcome, 'saved-first-finding');
  assert.equal(verdict.persisted, true);
  assert.equal(verdict.caseHasData, false);
  assert.deepEqual(verdict.matches, []);
  // The bootstrap says plainly there was nothing to correlate against —
  // it never claims a correlation it did not run.
  assert.match(verdict.reason, /no stored data to correlate against/i);
  void service;
});

// ── The user-reported flow: a NAME lookup inside a PHONE case ──────────────────

test('a name lookup in a phone case attempts correlation and withholds the save', async (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);

  // The case already stores a PHONE lookup (the user's setup). It saved as
  // the case's first finding — the honest bootstrap, no correlation claimed.
  const testCase = caseManager.createCase('Phone case');
  const phone = await service.investigate('3184697461');
  assert.equal(phone.success, true);
  assert.equal(
    phone.caseCorrelation?.outcome,
    'saved-first-finding',
    'the phone saved as the first finding',
  );
  assert.equal(annotationPersistence.getAll().size, 1);

  // The NAME lookup: correlation IS attempted against the case's stored
  // phone data. A name-like token shares no identifier with a phone number,
  // so the honest answer is no evidence-backed link — and the finding is NOT
  // added to the case.
  const name = await service.investigate('Casey Morgan');
  assert.equal(name.success, true, 'the name finding still runs');
  assert.equal(name.caseCorrelation?.attempted, true, 'correlation was attempted');
  assert.equal(name.caseCorrelation?.caseHasData, true);
  assert.equal(
    name.caseCorrelation?.outcome,
    'not-added-no-correlation',
    'no evidence-backed link between a name and a stored phone',
  );
  assert.equal(name.caseCorrelation?.persisted, false);
  assert.deepEqual(name.caseCorrelation?.matches, []);
  assert.match(
    name.caseCorrelation?.reason,
    /not added to the case/i,
    'the not-added reason is specific and honest',
  );
  assert.equal(
    annotationPersistence.getAll().size,
    1,
    'the name was NOT added to the case',
  );

  // Banned-claim honesty: the withheld verdict claims nothing about identity.
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(
      !name.caseCorrelation.reason.includes(banned),
      `invented claim leaked: ${banned}`,
    );
  }
});

test('a name lookup carrying the stored number correlates and saves with evidence', async (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);

  const testCase = caseManager.createCase('Phone case');
  await service.investigate('3184697461');
  assert.equal(annotationPersistence.getAll().size, 1);

  // The same name, but the text ALSO carries the stored number: the engine
  // finds an evidence-backed (exact, high-confidence) correlation, and the
  // finding saves WITH its evidence.
  const name = await service.investigate('Casey Morgan 3184697461');
  assert.equal(name.success, true);
  assert.equal(name.caseCorrelation?.outcome, 'saved-correlated');
  assert.equal(name.caseCorrelation?.persisted, true);
  assert.ok(name.caseCorrelation.matches.length >= 1);
  const match = name.caseCorrelation.matches[0];
  assert.equal(match.kind, 'phone');
  assert.equal(match.confidence, 'high');
  assert.equal(match.matchType, 'exact');
  assert.ok(Array.isArray(match.evidence) && match.evidence.length === 2);

  // The finding saved into the case, carrying its correlation evidence.
  assert.equal(annotationPersistence.getAll().size, 2);
  const stored = await service.getInvestigationsForCase(testCase.id);
  const saved = stored.find((entry) => entry.metadata.input === name.input);
  assert.ok(saved, 'the correlated finding was persisted');
  assert.equal(saved.metadata.caseCorrelation.outcome, 'saved-correlated');
  assert.ok(
    Array.isArray(saved.metadata.caseCorrelation.matches) &&
      saved.metadata.caseCorrelation.matches.length >= 1,
    'the persisted annotation carries its case matches',
  );
});

// ── Correlation is attempted for every persisted vertical ──────────────────────

test('every persisted vertical attempts correlation against the case data', async (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);

  caseManager.createCase('Multi-vertical');
  // The first run (phone) saves as the case's first finding — the honest
  // bootstrap. Every run carries the gate verdict: correlation is attempted
  // for the kind, never skipped.
  const phone = await service.investigate('3184697461');
  assert.equal(phone.caseCorrelation?.outcome, 'saved-first-finding');
  assert.equal(phone.caseCorrelation?.attempted, true);

  // An email vertical into the now-populated case: correlation IS attempted
  // against the stored phone data; an unrelated email shares no identifier,
  // so the finding is withheld (honestly), not silently dropped.
  const email = await service.investigate('casey@example.com');
  assert.equal(email.caseCorrelation?.attempted, true, 'email correlated too');
  assert.equal(email.caseCorrelation?.outcome, 'not-added-no-correlation');
  assert.equal(email.caseCorrelation?.persisted, false);

  // A text vertical carrying the stored number: correlation finds the
  // evidence-backed link and the finding saves with its evidence.
  const text = await service.investigate('call 3184697461');
  assert.equal(text.caseCorrelation?.attempted, true);
  assert.equal(text.caseCorrelation?.outcome, 'saved-correlated');

  // Only the bootstrap phone and the correlated text saved; the unrelated
  // email did not.
  const inputs = [...annotationPersistence.getAll().values()].map(
    (extension) => extension.metadata?.input,
  );
  assert.deepEqual(inputs.sort(), ['3184697461', 'call 3184697461'].sort());
});

test('a second, unrelated lookup into a populated case is withheld', async (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);

  const testCase = caseManager.createCase('Populated');
  await service.investigate('3184697461');
  assert.equal(annotationPersistence.getAll().size, 1);

  // An unrelated email shares no identifier with the stored phone: the
  // engine attempts correlation, finds no evidence-backed link, and the
  // finding is NOT added to the case.
  const email = await service.investigate('stranger@other.test');
  assert.equal(email.caseCorrelation?.outcome, 'not-added-no-correlation');
  assert.equal(email.caseCorrelation?.persisted, false);
  assert.equal(
    annotationPersistence.getAll().size,
    1,
    'the unrelated email was not added',
  );

  const carried = await service.getInvestigationsForCase(testCase.id);
  assert.equal(carried.length, 1, 'the case still carries one finding');
  assert.equal(carried[0].metadata.input, '3184697461');
});

// ── The raised bar ─────────────────────────────────────────────────────────────

test('a name-like co-mention saves under any-evidence but is withheld under the exact bar', async (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);

  // A case whose stored data is a name investigation.
  const testCase = caseManager.createCase('Name case');
  await service.investigate('Casey Morgan');
  assert.equal(annotationPersistence.getAll().size, 1);

  // Under the any-evidence default, a second identical name is a labelled
  // low-confidence co-mention — a lead, saved WITH its honest tier.
  const anyRun = await service.investigate('Casey Morgan');
  assert.equal(anyRun.caseCorrelation?.outcome, 'saved-correlated');
  assert.equal(anyRun.caseCorrelation?.persisted, true);
  const coMention = anyRun.caseCorrelation.matches[0];
  assert.equal(coMention.kind, 'person');
  assert.equal(coMention.confidence, 'low', 'co-mention stays a low-confidence lead');
  assert.match(coMention.reason, /co-mention is not identity/i);

  // Raise the bar to exact identifier matches: the same co-mention no longer
  // admits the finding, and the honest reason names the bar.
  service.setCorrelationGate({ level: 'high' });
  const highRun = await service.investigate('Casey Morgan');
  assert.equal(highRun.caseCorrelation?.outcome, 'not-added-below-threshold');
  assert.equal(highRun.caseCorrelation?.persisted, false);
  assert.match(highRun.caseCorrelation?.reason, /exact identifier/i);
  assert.match(highRun.caseCorrelation?.reason, /not added to the case/i);
  // The raised bar added nothing: the case still carries the bootstrap and
  // the any-evidence co-mention, and not the high-bar run's.
  const nameRuns = [...annotationPersistence.getAll().values()].filter(
    (extension) => extension.metadata?.input === 'Casey Morgan',
  );
  assert.equal(
    nameRuns.length,
    2,
    'the any-evidence co-mention saved; the raised bar withheld its run',
  );
  void testCase;
});

// ── Manual re-check of a saved finding's correlations ──────────────────────────

test('a saved finding re-checks against the case\'s other data, excluding itself', async (t) => {
  fakeStorage(t);
  const { service, caseManager, annotationPersistence } = gateService(t);

  const testCase = caseManager.createCase('Recheck');
  // Two findings that genuinely correlate: the phone, then text carrying it.
  await service.investigate('3184697461');
  const text = await service.investigate('call 3184697461');
  assert.equal(text.caseCorrelation?.outcome, 'saved-correlated');
  const stored = await service.getInvestigationsForCase(testCase.id);
  const phoneEntry = stored.find((e) => e.metadata.input === '3184697461');
  const textEntry = stored.find((e) => e.metadata.input === 'call 3184697461');
  assert.ok(phoneEntry && textEntry);

  // Re-check the phone finding: its own row is excluded, so the only match
  // is the OTHER stored finding that carries the same number.
  const answer = await service.checkSavedFindingCorrelations(
    testCase.id,
    phoneEntry.annotationId,
  );
  assert.equal(answer.success, true);
  assert.ok(answer.matches.length >= 1, 'the other finding correlates');
  assert.ok(
    answer.matches.every(
      (match) => match.annotationId !== phoneEntry.annotationId,
    ),
    'the finding never matches itself',
  );
  assert.ok(
    answer.matches.some(
      (match) =>
        match.annotationId === textEntry.annotationId && match.kind === 'phone',
    ),
    'the match names the other stored finding',
  );

  // A finding that is not stored in the case reports honestly.
  const missing = await service.checkSavedFindingCorrelations(
    testCase.id,
    'not-a-real-annotation',
  );
  assert.equal(missing.success, false);
  assert.match(missing.error, /not found/i);
  void annotationPersistence;
});

test('re-check without backends or with no entities is honest', async (t) => {
  fakeStorage(t);
  const { service, caseManager } = gateService(t);
  const testCase = caseManager.createCase('No entities');
  // Persist an annotation that stores no correlatable entity.
  caseManager.addAnnotationToCase(testCase.id, 'ann-plain');
  service.annotationPersistence.persist('ann-plain', {
    caseId: testCase.id,
    source: 'osint',
    metadata: { type: 'osint_investigation', kind: 'text', input: '' },
    isPersistent: true,
  });
  const answer = await service.checkSavedFindingCorrelations(
    testCase.id,
    'ann-plain',
  );
  assert.equal(answer.success, true);
  assert.deepEqual(answer.matches, []);
  assert.match(answer.error, /no correlatable entities/i);
});