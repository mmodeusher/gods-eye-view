import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CUSTOM_SEARCH_API_URL,
  CUSTOM_SEARCH_SOURCE_LABEL,
  MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP,
} from './osint/customSearchAdapter.js';
import { DORKING_CONFIG_STORAGE_KEY, OSINTService } from './osintService.js';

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

/** Silences the resolver/service console tracing for one test. */
function silenceConsole(t) {
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  t.after(() => Object.assign(console, original));
}

/** A recording fetch stub that answers by URL. */
function recordingFetch(calls, responder) {
  return async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return responder(url, calls);
  };
}

/** A JSON response stub. */
function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** A successful Custom Search response body (synthetic). */
function searchBody() {
  return {
    items: [
      {
        title: 'Example profile',
        link: 'https://example.com/someone',
        snippet: 'A synthetic indexed page mentioning jane.doe@example.com.',
      },
    ],
    searchInformation: { formattedTotal: 'About 1 result (0.1 seconds)' },
  };
}

// ── Configuration: OFF by construction, secrets never surfaced ───────────────

test('dorking is OFF by default and its secrets are never surfaced', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService();
  const status = service.getDorkingStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.apiKeyConfigured, false);
  assert.equal(status.cxConfigured, false);

  service.configureDorking({
    enabled: true,
    apiKey: 'fake-api-key',
    cx: 'fake-cx-id',
  });
  const after = service.getDorkingStatus();
  assert.equal(after.enabled, true);
  assert.equal(after.apiKeyConfigured, true);
  assert.equal(after.cxConfigured, true);
  // The status never carries the secret values themselves.
  assert.ok(!JSON.stringify(after).includes('fake-api-key'));
  assert.ok(!JSON.stringify(after).includes('fake-cx-id'));
  // An explicitly empty string clears each secret (the enabled toggle must
  // be re-stated, exactly like configureFreeSources).
  service.configureDorking({ enabled: true, apiKey: '', cx: '' });
  const cleared = service.getDorkingStatus();
  assert.equal(cleared.apiKeyConfigured, false);
  assert.equal(cleared.cxConfigured, false);
  assert.equal(cleared.enabled, true, 'the enabled toggle is preserved');
});

// ── Opt-in gating through investigate() ──────────────────────────────────────

test('investigate with dorking OFF makes zero Custom Search calls', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  let fetchCalls = 0;
  const fetchImpl = async (url) => {
    fetchCalls++;
    assert.ok(
      !url.startsWith(CUSTOM_SEARCH_API_URL),
      'no Custom Search call while the switch is off',
    );
    return jsonResponse(200, searchBody());
  };
  const service = new OSINTService({ fetchImpl });
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.customSearch, undefined);
  // The pure-local dork suggestions ride along regardless (zero network).
  assert.ok(Array.isArray(result.suggestedDorks));
  assert.ok(result.suggestedDorks.length > 0);
  assert.equal(fetchCalls, 0);
});

test('investigate with dorking ON but no credentials reports keyRequired honestly', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('must not fetch without credentials');
  };
  const service = new OSINTService({ fetchImpl });
  service.configureDorking({ enabled: true });
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.customSearch?.enabled, true);
  assert.ok(result.customSearch.calls.length > 0);
  for (const call of result.customSearch.calls) {
    assert.equal(call.ok, false);
    assert.equal(call.keyRequired, true);
  }
  assert.equal(fetchCalls, 0, 'zero network calls without both credentials');
});

test('investigate with dorking ON queries the official API, capped and labelled', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const fetchImpl = recordingFetch(calls, (url) => {
    assert.ok(
      url.startsWith(CUSTOM_SEARCH_API_URL),
      'the official endpoint only — never google.com/search',
    );
    assert.ok(!url.includes('google.com/search'));
    return jsonResponse(200, searchBody());
  });
  const service = new OSINTService({ fetchImpl });
  service.configureDorking({
    enabled: true,
    apiKey: 'fake-api-key',
    cx: 'fake-cx-id',
  });
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.customSearch?.enabled, true);
  assert.ok(calls.length <= MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP);
  assert.equal(calls.length, result.customSearch.calls.length);
  // The workbench renders findings as label/value rows; the dorking rows are
  // source-labelled and kept apart from the deterministic facts.
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(
    labels.includes(CUSTOM_SEARCH_SOURCE_LABEL),
    'the indexed-result row is source-labelled',
  );
  assert.ok(
    labels.includes('Custom Search limits'),
    'the honest limits row renders',
  );
  assert.ok(
    labels.includes('Suggested dork (manual — lead, not proof)'),
    'the suggested dorks render as labelled rows',
  );
  assert.ok(
    labels.includes('Dorking limits'),
    'the dorking honesty note renders',
  );
  // The correlation graph rode along (deterministic, local).
  assert.ok(Array.isArray(result.customSearch.correlation?.nodes));

  // Banned-claim honesty: nothing rendered claims identity or account
  // existence, and the source's own words are reported — not embellished.
  const rendered = result.findings
    .map((finding) => `${finding.label}: ${JSON.stringify(finding.value)}`)
    .join('\n')
    .toLowerCase();
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'account found',
    'verified owner',
    'proves the owner',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
  assert.ok(
    rendered.includes('example.com/someone'),
    'the indexed link the API returned is reported',
  );
});

// ── Cache behavior: the dorking enrichment rides the cached result ───────────

test('a cached lookup re-renders the dorking findings with zero further calls', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const fetchImpl = recordingFetch(calls, () => jsonResponse(200, searchBody()));
  const service = new OSINTService({ fetchImpl });
  service.configureDorking({
    enabled: true,
    apiKey: 'fake-api-key',
    cx: 'fake-cx-id',
  });

  const first = await service.investigate('test@example.com');
  assert.equal(first.source, 'live');
  const afterFirst = calls.length;

  const second = await service.investigate('test@example.com');
  assert.equal(second.source, 'cache');
  assert.equal(
    service.getStats().cacheHits > 0,
    true,
    'a cache hit is counted',
  );
  assert.equal(second.customSearch?.enabled, true);
  assert.equal(
    calls.length,
    afterFirst,
    'a cache hit makes zero further network calls',
  );
});

// ── Persistence of the persisted choice ──────────────────────────────────────

test('the dorking choice persists and is re-read on the next service', async (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService();
  service.configureDorking({
    enabled: true,
    apiKey: 'fake-api-key',
    cx: 'fake-cx-id',
  });
  const saved = JSON.parse(data.get(DORKING_CONFIG_STORAGE_KEY));
  assert.equal(saved.enabled, true);
  assert.equal(saved.apiKey, 'fake-api-key');
  assert.equal(saved.cx, 'fake-cx-id');

  const reloaded = new OSINTService();
  const status = reloaded.getDorkingStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.apiKeyConfigured, true);
  assert.equal(status.cxConfigured, true);
});