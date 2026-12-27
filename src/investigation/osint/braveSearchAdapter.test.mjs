import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createBraveSearchAdapter,
  attachBraveSearchFindings,
  BRAVE_SEARCH_API_URL,
  BRAVE_SEARCH_SOURCE,
  BRAVE_SEARCH_SOURCE_LABEL,
  BRAVE_SEARCH_NOTE,
  BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH,
  BRAVE_RESULTS_PER_QUERY,
  MAX_BRAVE_QUERIES_PER_LOOKUP,
} from './braveSearchAdapter.js';
import { buildEntityGraph } from './entityGraph.js';
import { resolveEmailOSINT } from './email.js';
import { resolveUsernameOSINT } from './username.js';
import { resolveCorrelationOSINT } from './correlate.js';

// The fixtures below are synthetic: no real network, no real queries against
// real people — invented placeholder values that pin the honest shape of the
// official Brave Search answers. Every test answers its own fetches (the
// repo's transport-stubbing idiom); `npm test` blocks the network anyway.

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

/** A successful Brave Search response body (synthetic, 2 indexed pages). */
function searchBody() {
  return {
    web: {
      results: [
        {
          title: 'Example profile',
          url: 'https://example.com/someone',
          description: 'A synthetic indexed page about someone.',
        },
        {
          title: 'Another page',
          url: 'https://other.example/path',
          description: 'jane.doe@other.example mentioned here.',
        },
      ],
    },
  };
}

// ── Opt-in gating: OFF by construction ───────────────────────────────────────

test('attachBraveSearchFindings leaves a result untouched while the switch is off', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const email = resolveEmailOSINT('test@example.com');
  const untouchedOff = await attachBraveSearchFindings(email, {
    enabled: false,
    fetchImpl,
  });
  assert.equal(untouchedOff.braveSearch, undefined);
  // An absent config means OFF too.
  const untouchedAbsent = await attachBraveSearchFindings(
    resolveEmailOSINT('test@example.com'),
    {},
  );
  assert.equal(untouchedAbsent.braveSearch, undefined);
  assert.equal(fetchCalls, 0, 'zero network calls while off');
});

test('media carries no dorkable identifier — an honest empty set, zero calls', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('a filename must never be queried');
  };
  const media = {
    type: 'media',
    input: 'photo.jpg',
    success: true,
    hasExif: false,
  };
  const result = await attachBraveSearchFindings(media, {
    enabled: true,
    fetchImpl,
  });
  assert.equal(result.braveSearch.enabled, true);
  assert.deepEqual(result.braveSearch.dorks, []);
  assert.deepEqual(result.braveSearch.calls, []);
  assert.equal(fetchCalls, 0);
});

// ── Key honesty: no key, no queries, nothing invented ────────────────────────

test('a missing API key is an honest "not queried" — zero network calls', async () => {
  let fetchCalls = 0;
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('must not fetch without credentials');
    },
  });
  const noKey = await adapter.search('"test" site:example.com', {});
  assert.equal(noKey.ok, false);
  assert.equal(noKey.keyRequired, true);
  assert.equal(noKey.url, null);
  assert.ok(noKey.error.includes('not queried'));
  assert.equal(fetchCalls, 0, 'zero network calls without the key');
});

test('attach with the switch on but no key reports keyRequired per dork', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('must not fetch without credentials');
  };
  const email = resolveEmailOSINT('test@example.com');
  const result = await attachBraveSearchFindings(email, {
    enabled: true,
    fetchImpl,
  });
  assert.equal(result.braveSearch.enabled, true);
  assert.ok(result.braveSearch.dorks.length > 0);
  for (const call of result.braveSearch.calls) {
    assert.equal(call.ok, false);
    assert.equal(call.keyRequired, true);
    assert.ok(typeof call.note === 'string' && call.note.length > 0);
  }
  assert.equal(fetchCalls, 0);
});

// ── The official endpoint only: never the search.brave.com HTML site ─────────

test('every request targets the Brave Search API, never search.brave.com', async () => {
  const calls = [];
  const adapter = createBraveSearchAdapter({
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  const result = await adapter.search('"test" site:example.com', {
    apiKey: 'fake-key',
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(BRAVE_SEARCH_API_URL));
  // The official API host is api.search.brave.com; the pinned discipline is
  // that the HTML search page at the search.brave.com root is NEVER fetched.
  assert.ok(!calls[0].url.startsWith('https://search.brave.com/'));
  assert.ok(!calls[0].url.includes('bing.com'));
  // The honest result cap is pinned into the request, not left open.
  assert.ok(calls[0].url.includes(`count=${BRAVE_RESULTS_PER_QUERY}`));
  assert.ok(calls[0].headers['X-Subscription-Token']);
  assert.ok(calls[0].headers['User-Agent']);
});

test('a successful call is normalized and carries the indexed items faithfully', async () => {
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => jsonResponse(200, searchBody()),
  });
  const result = await adapter.search('"test"', { apiKey: 'fake-key' });
  assert.equal(result.ok, true);
  assert.equal(result.source, BRAVE_SEARCH_SOURCE);
  assert.equal(result.status, 200);
  assert.equal(result.data.items.length, 2);
  assert.equal(result.data.items[0].link, 'https://example.com/someone');
  assert.ok(result.data.caveat.includes('never proof'));
});

test('a 401 is reported as a rejected key, never worked around', async () => {
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => jsonResponse(401, { error: { code: 'UNAUTHORIZED' } }),
  });
  const result = await adapter.search('"test"', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.ok(result.error.includes('401'));
  assert.ok(/invalid|revoked/i.test(result.error));
});

test('a 429 is reported as a rate limit with the free-tier cap stated', async () => {
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => jsonResponse(429, { error: { code: 'RATE_LIMITED' } }),
  });
  const result = await adapter.search('"test"', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.ok(result.error.includes('1 query/second'));
  assert.ok(result.error.includes('2,000'));
});

test('a 422 is reported as an unparseable query, nothing invented', async () => {
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => jsonResponse(422, {}),
  });
  const result = await adapter.search('"test"', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 422);
  assert.ok(result.error.includes('422'));
});

test('a transport failure marks the call offline and never throws', async () => {
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  const result = await adapter.search('"test"', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.offline, true);
  assert.ok(result.error.includes('network down'));
});

test('the adapter never throws even with a misbehaving transport', async () => {
  const adapter = createBraveSearchAdapter({
    fetchImpl: async () => {
      throw new Error('boom');
    },
  });
  const result = await adapter.search('', { apiKey: 'k' });
  assert.equal(result.ok, false);
  assert.equal(result.url, null);
});

// ── Cap surfacing + sequential, capped fan-out ───────────────────────────────

test('the note states the official-API-only discipline, the cap and the caveat', () => {
  assert.equal(BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH, 2000);
  assert.equal(BRAVE_RESULTS_PER_QUERY, 10);
  assert.equal(MAX_BRAVE_QUERIES_PER_LOOKUP, 3);
  assert.ok(BRAVE_SEARCH_NOTE.includes('search.brave.com'));
  assert.ok(BRAVE_SEARCH_NOTE.includes('2,000'));
  assert.ok(BRAVE_SEARCH_NOTE.includes('1,000'));
  assert.ok(BRAVE_SEARCH_NOTE.includes('X-RateLimit'));
  assert.ok(BRAVE_SEARCH_NOTE.includes('never proof'));
  assert.ok(BRAVE_SEARCH_NOTE.includes('INDEXED') || BRAVE_SEARCH_NOTE.includes('indexed'));
});

test('at most MAX_BRAVE_QUERIES_PER_LOOKUP dork queries run per lookup', async () => {
  const calls = [];
  const email = resolveEmailOSINT('test@example.com');
  const result = await attachBraveSearchFindings(email, {
    enabled: true,
    apiKey: 'fake-key',
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  // The email dork set is exactly 3; a text input would carry 4 and still
  // only 3 queries run.
  assert.ok(result.braveSearch.dorks.length <= 3);
  assert.equal(calls.length, Math.min(result.braveSearch.dorks.length, 3));
  for (const call of result.braveSearch.calls) {
    assert.equal(call.ok, true);
    assert.equal(call.note, null);
  }
});

test('a text input with 4 dorks still queries at most 3 (free-tier budget)', async () => {
  const calls = [];
  const text = resolveCorrelationOSINT('Jane Investigator from Austin Texas');
  const result = await attachBraveSearchFindings(text, {
    enabled: true,
    apiKey: 'fake-key',
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  assert.ok(result.braveSearch.dorks.length >= 4);
  assert.equal(calls.length, MAX_BRAVE_QUERIES_PER_LOOKUP);
});

// ── Correlation wiring: indexed links join the entity graph ──────────────────

test('brave-search results correlate through the entity graph (additive branch)', () => {
  const calls = [
    {
      source: BRAVE_SEARCH_SOURCE,
      ok: true,
      data: {
        items: [
          {
            title: 'Example profile',
            link: 'https://example.com/someone',
            snippet: 'Mentions jane.doe@example.com and @someone.',
          },
        ],
      },
    },
  ];
  const braveSearchResult = {
    type: 'brave-search',
    input: 'test@example.com',
    sourceId: 'brave-search',
    calls,
  };
  const email = resolveEmailOSINT('test@example.com');
  const graph = buildEntityGraph([email, braveSearchResult]);
  const domains = graph.nodes.filter((node) => node.kind === 'domain');
  const handles = graph.nodes.filter((node) => node.kind === 'handle');
  assert.ok(
    domains.some((node) => node.key === 'example.com'),
    'the indexed link\'s domain joins the graph',
  );
  assert.ok(
    handles.some((node) => node.key === 'someone'),
    'the indexed link\'s first path segment joins as a handle',
  );
  assert.ok(
    domains.some((node) => node.field === 'braveSearch.items.domain'),
  );
  // A failed or foreign call contributes nothing — never a guess.
  const emptyGraph = buildEntityGraph([
    email,
    {
      type: 'brave-search',
      input: 'x',
      sourceId: 'brave-search',
      calls: [{ source: BRAVE_SEARCH_SOURCE, ok: false, error: 'offline' }],
    },
  ]);
  assert.ok(
    !emptyGraph.nodes.some((node) => node.source === 'brave-search'),
  );
});

test('username results ride the dorking branch too', async () => {
  const calls = [];
  const handle = resolveUsernameOSINT('someone');
  const result = await attachBraveSearchFindings(handle, {
    enabled: true,
    apiKey: 'fake-key',
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  assert.ok(result.braveSearch.dorks.length > 0);
  assert.ok(
    result.braveSearch.dorks.some((dork) =>
      dork.query.includes('site:github.com'),
    ),
  );
  assert.equal(calls.length, Math.min(result.braveSearch.dorks.length, 3));
});

// ── Honesty: no banned claims anywhere in the shipped strings ────────────────

test('no shipped string claims an account or identity is confirmed', () => {
  const strings = [
    BRAVE_SEARCH_SOURCE_LABEL,
    BRAVE_SEARCH_NOTE,
    ...Object.values(
      createBraveSearchAdapter({ fetchImpl: async () => jsonResponse(200, searchBody()) }),
    ).filter((value) => typeof value === 'string'),
  ].filter(Boolean);
  for (const value of strings) {
    assert.ok(
      !/account confirmed|identity confirmed|confirmed identity/i.test(value),
      `banned claim in: ${value}`,
    );
  }
  assert.equal(
    BRAVE_SEARCH_SOURCE_LABEL,
    'Brave Search — indexed public result',
  );
});