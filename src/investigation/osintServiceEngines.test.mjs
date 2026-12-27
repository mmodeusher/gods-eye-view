import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BRAVE_SEARCH_API_URL,
  BRAVE_SEARCH_SOURCE_LABEL,
  MAX_BRAVE_QUERIES_PER_LOOKUP,
} from './osint/braveSearchAdapter.js';
import {
  SHODAN_API_BASE,
  SHODAN_SOURCE_LABEL,
} from './osint/shodanAdapter.js';
import {
  CENSYS_API_BASE,
  CENSYS_SOURCE_LABEL,
} from './osint/censysAdapter.js';
import {
  BRAVE_CONFIG_STORAGE_KEY,
  SHODAN_CONFIG_STORAGE_KEY,
  CENSYS_CONFIG_STORAGE_KEY,
  OSINTService,
} from './osintService.js';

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

/** A successful Brave Search response body (synthetic). */
function braveBody() {
  return {
    web: {
      results: [
        {
          title: 'Example profile',
          url: 'https://example.com/someone',
          description: 'A synthetic indexed page mentioning jane.doe@example.com.',
        },
      ],
    },
  };
}

/** A synthetic Shodan host record (synthetic). */
function shodanHostBody() {
  return {
    ip: '203.0.113.7',
    hostnames: ['www.example.com'],
    ports: [80, 443],
    org: 'Example Hosting',
    isp: 'Example ISP',
    asn: 'AS64496',
  };
}

/** A synthetic Censys host resource (synthetic). */
function censysHostBody() {
  return {
    result: {
      ip: '203.0.113.7',
      services: [{ port: 443, service_name: 'HTTPS' }],
    },
  };
}

// ── Configuration: OFF by construction, secrets never surfaced ───────────────

test('the engines are OFF by default and their secrets are never surfaced', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService();
  const status = service.getEnginesStatus();
  assert.equal(status.brave.enabled, false);
  assert.equal(status.brave.apiKeyConfigured, false);
  assert.equal(status.shodan.enabled, false);
  assert.equal(status.shodan.apiKeyConfigured, false);
  assert.equal(status.censys.enabled, false);
  assert.equal(status.censys.patConfigured, false);

  service.configureEngines({
    brave: { enabled: true, apiKey: 'fake-brave-key' },
    shodan: { enabled: true, apiKey: 'fake-shodan-key' },
    censys: { enabled: true, pat: 'fake-censys-pat' },
  });
  const after = service.getEnginesStatus();
  assert.equal(after.brave.enabled, true);
  assert.equal(after.brave.apiKeyConfigured, true);
  assert.equal(after.shodan.enabled, true);
  assert.equal(after.shodan.apiKeyConfigured, true);
  assert.equal(after.censys.enabled, true);
  assert.equal(after.censys.patConfigured, true);
  // The status never carries the secret values themselves.
  const rendered = JSON.stringify(after);
  assert.ok(!rendered.includes('fake-brave-key'));
  assert.ok(!rendered.includes('fake-shodan-key'));
  assert.ok(!rendered.includes('fake-censys-pat'));
  // An explicitly empty string clears each secret (the enabled toggle is
  // preserved, exactly like configureDorking).
  service.configureEngines({
    brave: { enabled: true, apiKey: '' },
    shodan: { enabled: true, apiKey: '' },
    censys: { enabled: true, pat: '' },
  });
  const cleared = service.getEnginesStatus();
  assert.equal(cleared.brave.apiKeyConfigured, false);
  assert.equal(cleared.shodan.apiKeyConfigured, false);
  assert.equal(cleared.censys.patConfigured, false);
  assert.equal(cleared.brave.enabled, true, 'the enabled toggle is preserved');
  assert.equal(cleared.shodan.enabled, true);
  assert.equal(cleared.censys.enabled, true);
  // An engine not mentioned in a call is preserved as-is.
  service.configureEngines({ censys: { enabled: false } });
  const preserved = service.getEnginesStatus();
  assert.equal(preserved.censys.enabled, false);
  assert.equal(preserved.brave.enabled, true, 'unmentioned engines persist');
  assert.equal(preserved.shodan.enabled, true);
});

// ── Opt-in gating through investigate() ──────────────────────────────────────

test('investigate with the engines OFF makes zero engine calls', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('no engine call while the switches are off');
  };
  const service = new OSINTService({ fetchImpl });
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.braveSearch, undefined);
  assert.equal(result.shodan, undefined);
  assert.equal(result.censys, undefined);
  assert.equal(fetchCalls, 0);
});

test('investigate with Brave ON queries the official API, capped and labelled', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const fetchImpl = recordingFetch(calls, (url) => {
    assert.ok(
      url.startsWith(BRAVE_SEARCH_API_URL),
      'the official endpoint only — never the search.brave.com HTML page',
    );
    assert.ok(!url.startsWith('https://search.brave.com/'));
    return jsonResponse(200, braveBody());
  });
  const service = new OSINTService({ fetchImpl });
  service.configureEngines({ brave: { enabled: true, apiKey: 'fake-brave-key' } });
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.braveSearch?.enabled, true);
  assert.ok(calls.length <= MAX_BRAVE_QUERIES_PER_LOOKUP);
  assert.equal(calls.length, result.braveSearch.calls.length);
  // The workbench renders findings as label/value rows; the engine rows are
  // source-labelled and kept apart from the deterministic facts.
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(
    labels.includes(BRAVE_SEARCH_SOURCE_LABEL),
    'the indexed-result row is source-labelled',
  );
  assert.ok(
    labels.includes('Brave Search limits'),
    'the honest limits row renders',
  );
  // The correlation graph rode along (deterministic, local).
  assert.ok(Array.isArray(result.braveSearch.correlation?.nodes));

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

test('investigate with Shodan/Censys ON queries the official APIs for the domain/IP vertical', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const fetchImpl = recordingFetch(calls, (url) => {
    assert.ok(
      url.startsWith(SHODAN_API_BASE) || url.startsWith(CENSYS_API_BASE),
      'the official endpoints only — never HTML',
    );
    assert.ok(!url.includes('www.shodan.io'));
    assert.ok(!url.includes('www.censys.io'));
    if (url.startsWith(SHODAN_API_BASE)) return jsonResponse(200, shodanHostBody());
    return jsonResponse(200, censysHostBody());
  });
  const service = new OSINTService({ fetchImpl });
  service.configureEngines({
    shodan: { enabled: true, apiKey: 'fake-shodan-key' },
    censys: { enabled: true, pat: 'fake-censys-pat' },
  });
  const result = await service.investigate('203.0.113.7');
  assert.equal(result.success, true);
  assert.equal(result.shodan?.enabled, true);
  assert.equal(result.censys?.enabled, true);
  // One call each — the honest per-lookup cap.
  assert.equal(calls.length, 2);
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(
    labels.includes(SHODAN_SOURCE_LABEL),
    'the Shodan row is source-labelled',
  );
  assert.ok(
    labels.includes(CENSYS_SOURCE_LABEL),
    'the Censys row is source-labelled',
  );
  assert.ok(labels.includes('Shodan limits'));
  assert.ok(labels.includes('Censys limits'));
  // The recon rows state plainly that these are infrastructure facts.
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
    'owner of',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
  assert.ok(
    rendered.includes('never people data'),
    'the recon rows say they are never people data',
  );
  // The correlation graphs rode along (deterministic, local).
  assert.ok(Array.isArray(result.shodan.correlation?.nodes));
  assert.ok(Array.isArray(result.censys.correlation?.nodes));
  // Deliberately NO AI narration over infrastructure facts.
  assert.equal(result.shodan.narrative, undefined);
  assert.equal(result.censys.narrative, undefined);
});

test('Shodan/Censys stay silent for non-domain/IP verticals', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('recon is domain/IP-vertical only');
  };
  const service = new OSINTService({ fetchImpl });
  service.configureEngines({
    shodan: { enabled: true, apiKey: 'fake-shodan-key' },
    censys: { enabled: true, pat: 'fake-censys-pat' },
  });
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.shodan, undefined);
  assert.equal(result.censys, undefined);
  assert.equal(fetchCalls, 0);
});

// ── Cache behavior: the engine enrichment rides the cached result ───────────

test('a cached lookup re-renders the engine findings with zero further calls', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const fetchImpl = recordingFetch(calls, (url) => {
    if (url.startsWith(BRAVE_SEARCH_API_URL)) return jsonResponse(200, braveBody());
    if (url.startsWith(SHODAN_API_BASE)) return jsonResponse(200, shodanHostBody());
    return jsonResponse(200, censysHostBody());
  });
  const service = new OSINTService({ fetchImpl });
  service.configureEngines({
    brave: { enabled: true, apiKey: 'fake-brave-key' },
    shodan: { enabled: true, apiKey: 'fake-shodan-key' },
    censys: { enabled: true, pat: 'fake-censys-pat' },
  });

  const first = await service.investigate('203.0.113.7');
  assert.equal(first.source, 'live');
  const afterFirst = calls.length;

  const second = await service.investigate('203.0.113.7');
  assert.equal(second.source, 'cache');
  assert.equal(
    service.getStats().cacheHits > 0,
    true,
    'a cache hit is counted',
  );
  assert.equal(second.shodan?.enabled, true);
  assert.equal(second.censys?.enabled, true);
  assert.equal(
    calls.length,
    afterFirst,
    'a cache hit makes zero further network calls',
  );
});

// ── Persistence of the persisted choices ─────────────────────────────────────

test('the engine choices persist and are re-read on the next service', async (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService();
  service.configureEngines({
    brave: { enabled: true, apiKey: 'fake-brave-key' },
    shodan: { enabled: true, apiKey: 'fake-shodan-key' },
    censys: { enabled: true, pat: 'fake-censys-pat' },
  });
  const brave = JSON.parse(data.get(BRAVE_CONFIG_STORAGE_KEY));
  const shodan = JSON.parse(data.get(SHODAN_CONFIG_STORAGE_KEY));
  const censys = JSON.parse(data.get(CENSYS_CONFIG_STORAGE_KEY));
  assert.equal(brave.enabled, true);
  assert.equal(brave.apiKey, 'fake-brave-key');
  assert.equal(shodan.enabled, true);
  assert.equal(shodan.apiKey, 'fake-shodan-key');
  assert.equal(censys.enabled, true);
  assert.equal(censys.pat, 'fake-censys-pat');

  const reloaded = new OSINTService();
  const status = reloaded.getEnginesStatus();
  assert.equal(status.brave.enabled, true);
  assert.equal(status.brave.apiKeyConfigured, true);
  assert.equal(status.shodan.enabled, true);
  assert.equal(status.shodan.apiKeyConfigured, true);
  assert.equal(status.censys.enabled, true);
  assert.equal(status.censys.patConfigured, true);
});