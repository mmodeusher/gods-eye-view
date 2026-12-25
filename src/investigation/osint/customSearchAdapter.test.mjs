import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCustomSearchAdapter,
  attachCustomSearchFindings,
  CUSTOM_SEARCH_API_URL,
  CUSTOM_SEARCH_SOURCE,
  CUSTOM_SEARCH_SOURCE_LABEL,
  CUSTOM_SEARCH_NOTE,
  CUSTOM_SEARCH_FREE_QUERIES_PER_DAY,
  CUSTOM_SEARCH_RESULTS_PER_QUERY,
  MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP,
} from './customSearchAdapter.js';
import { buildEntityGraph } from './entityGraph.js';
import { resolveEmailOSINT } from './email.js';
import { resolveUsernameOSINT } from './username.js';
import { resolveCorrelationOSINT } from './correlate.js';

// The fixtures below are synthetic: no real network, no real queries against
// real people — invented placeholder values that pin the honest shape of the
// official Custom Search answers. Every test answers its own fetches (the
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

/** A successful Custom Search response body (synthetic, 2 indexed pages). */
function searchBody() {
  return {
    items: [
      {
        title: 'Example profile',
        link: 'https://example.com/someone',
        snippet: 'A synthetic indexed page about someone.',
      },
      {
        title: 'Another page',
        link: 'https://other.example/path',
        snippet: 'jane.doe@other.example mentioned here.',
      },
    ],
    searchInformation: { formattedTotal: 'About 2 results (0.1 seconds)' },
  };
}

// ── Opt-in gating: OFF by construction ───────────────────────────────────────

test('attachCustomSearchFindings leaves a result untouched while the switch is off', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const email = resolveEmailOSINT('test@example.com');
  const untouchedOff = await attachCustomSearchFindings(email, {
    enabled: false,
    fetchImpl,
  });
  assert.equal(untouchedOff.customSearch, undefined);
  // An absent config means OFF too.
  const untouchedAbsent = await attachCustomSearchFindings(
    resolveEmailOSINT('test@example.com'),
    {},
  );
  assert.equal(untouchedAbsent.customSearch, undefined);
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
  const result = await attachCustomSearchFindings(media, {
    enabled: true,
    fetchImpl,
  });
  assert.equal(result.customSearch.enabled, true);
  assert.deepEqual(result.customSearch.dorks, []);
  assert.deepEqual(result.customSearch.calls, []);
  assert.equal(fetchCalls, 0);
});

// ── Key honesty: no key, no queries, nothing invented ────────────────────────

test('a missing API key or cx id is an honest "not queried" — zero network calls', async () => {
  let fetchCalls = 0;
  const adapter = createCustomSearchAdapter({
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
  const noCx = await adapter.search('"test"', { apiKey: 'k' });
  assert.equal(noCx.keyRequired, true);
  assert.equal(fetchCalls, 0, 'zero network calls without both credentials');
});

test('attach with the switch on but no credentials reports keyRequired per dork', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('must not fetch without credentials');
  };
  const email = resolveEmailOSINT('test@example.com');
  const result = await attachCustomSearchFindings(email, {
    enabled: true,
    fetchImpl,
  });
  assert.equal(result.customSearch.enabled, true);
  assert.ok(result.customSearch.dorks.length > 0);
  for (const call of result.customSearch.calls) {
    assert.equal(call.ok, false);
    assert.equal(call.keyRequired, true);
    assert.ok(typeof call.note === 'string' && call.note.length > 0);
  }
  assert.equal(fetchCalls, 0);
});

// ── The official endpoint only: never google.com/search ──────────────────────

test('every request targets the Custom Search API, never google.com/search', async () => {
  const calls = [];
  const adapter = createCustomSearchAdapter({
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  const result = await adapter.search('"test" site:example.com', {
    apiKey: 'fake-key',
    cx: 'fake-cx',
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(CUSTOM_SEARCH_API_URL));
  assert.ok(!calls[0].url.includes('google.com/search'));
  // The free-tier result cap is pinned into the request, not left open.
  assert.ok(calls[0].url.includes(`num=${CUSTOM_SEARCH_RESULTS_PER_QUERY}`));
  assert.ok(calls[0].headers['User-Agent']);
});

test('a successful call is normalized and carries the indexed items faithfully', async () => {
  const adapter = createCustomSearchAdapter({
    fetchImpl: async () => jsonResponse(200, searchBody()),
  });
  const result = await adapter.search('"test"', {
    apiKey: 'fake-key',
    cx: 'fake-cx',
  });
  assert.equal(result.ok, true);
  assert.equal(result.source, CUSTOM_SEARCH_SOURCE);
  assert.equal(result.status, 200);
  assert.equal(result.data.items.length, 2);
  assert.equal(result.data.items[0].link, 'https://example.com/someone');
  assert.ok(result.data.caveat.includes('never proof'));
});

test('a 403 is reported as an invalid-key OR quota wall, never worked around', async () => {
  const adapter = createCustomSearchAdapter({
    fetchImpl: async () => jsonResponse(403, { error: { message: 'forbidden' } }),
  });
  const result = await adapter.search('"test"', {
    apiKey: 'fake-key',
    cx: 'fake-cx',
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.ok(result.error.includes('403'));
  assert.ok(/quota|invalid/i.test(result.error));
});

test('a 429 is reported as a rate limit with the free-tier cap stated', async () => {
  const adapter = createCustomSearchAdapter({
    fetchImpl: async () => jsonResponse(429, {}),
  });
  const result = await adapter.search('"test"', {
    apiKey: 'fake-key',
    cx: 'fake-cx',
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.ok(result.error.includes('100'));
});

test('a transport failure marks the call offline and never throws', async () => {
  const adapter = createCustomSearchAdapter({
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  const result = await adapter.search('"test"', {
    apiKey: 'fake-key',
    cx: 'fake-cx',
  });
  assert.equal(result.ok, false);
  assert.equal(result.offline, true);
  assert.ok(result.error.includes('network down'));
});

test('the adapter never throws even with a misbehaving transport', async () => {
  const adapter = createCustomSearchAdapter({
    fetchImpl: async () => {
      throw new Error('boom');
    },
  });
  const result = await adapter.search('', { apiKey: 'k', cx: 'c' });
  assert.equal(result.ok, false);
  assert.equal(result.url, null);
});

// ── Cap surfacing + sequential, capped fan-out ───────────────────────────────

test('the note states the ToS reality, the cap and the index caveat', () => {
  assert.equal(CUSTOM_SEARCH_FREE_QUERIES_PER_DAY, 100);
  assert.equal(CUSTOM_SEARCH_RESULTS_PER_QUERY, 10);
  assert.equal(MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP, 3);
  assert.ok(CUSTOM_SEARCH_NOTE.includes('Terms of Service'));
  assert.ok(CUSTOM_SEARCH_NOTE.includes('google.com/search'));
  assert.ok(CUSTOM_SEARCH_NOTE.includes('100'));
  assert.ok(CUSTOM_SEARCH_NOTE.includes('never proof'));
  assert.ok(CUSTOM_SEARCH_NOTE.includes('INDEXED') || CUSTOM_SEARCH_NOTE.includes('indexed'));
});

test('at most MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP dork queries run per lookup', async () => {
  const calls = [];
  const email = resolveEmailOSINT('test@example.com');
  const result = await attachCustomSearchFindings(email, {
    enabled: true,
    apiKey: 'fake-key',
    cx: 'fake-cx',
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  // The email dork set is exactly 3; a text input would carry 4 and still
  // only 3 queries run.
  assert.ok(result.customSearch.dorks.length <= 3);
  assert.equal(calls.length, Math.min(result.customSearch.dorks.length, 3));
  for (const call of result.customSearch.calls) {
    assert.equal(call.ok, true);
    assert.equal(call.note, null);
  }
});

test('a text input with 4 dorks still queries at most 3 (free-tier budget)', async () => {
  const calls = [];
  const text = resolveCorrelationOSINT('Jane Investigator from Austin Texas');
  const result = await attachCustomSearchFindings(text, {
    enabled: true,
    apiKey: 'fake-key',
    cx: 'fake-cx',
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  assert.ok(result.customSearch.dorks.length >= 4);
  assert.equal(calls.length, MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP);
});

// ── Correlation wiring: indexed links join the entity graph ──────────────────

test('custom-search results correlate through the entity graph (additive branch)', () => {
  const calls = [
    {
      source: CUSTOM_SEARCH_SOURCE,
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
  const customSearchResult = {
    type: 'custom-search',
    input: 'test@example.com',
    sourceId: 'custom-search',
    calls,
  };
  const email = resolveEmailOSINT('test@example.com');
  const graph = buildEntityGraph([email, customSearchResult]);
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
    domains.some((node) => node.field === 'customSearch.items.domain'),
  );
  // A failed or foreign call contributes nothing — never a guess.
  const emptyGraph = buildEntityGraph([
    email,
    {
      type: 'custom-search',
      input: 'x',
      sourceId: 'custom-search',
      calls: [{ source: CUSTOM_SEARCH_SOURCE, ok: false, error: 'offline' }],
    },
  ]);
  assert.ok(
    !emptyGraph.nodes.some(
      (node) => node.source === 'custom-search',
    ),
  );
});

test('username results ride the dorking branch too', async () => {
  const calls = [];
  const handle = resolveUsernameOSINT('someone');
  const result = await attachCustomSearchFindings(handle, {
    enabled: true,
    apiKey: 'fake-key',
    cx: 'fake-cx',
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  assert.ok(result.customSearch.dorks.length > 0);
  assert.ok(
    result.customSearch.dorks.some((dork) =>
      dork.query.includes('site:github.com'),
    ),
  );
  assert.equal(calls.length, Math.min(result.customSearch.dorks.length, 3));
});

// ── Honesty: no banned claims anywhere in the shipped strings ────────────────

test('no shipped string claims an account or identity is confirmed', () => {
  const strings = [
    CUSTOM_SEARCH_SOURCE_LABEL,
    CUSTOM_SEARCH_NOTE,
    ...Object.values(
      createCustomSearchAdapter({ fetchImpl: async () => jsonResponse(200, searchBody()) }),
    ).filter((value) => typeof value === 'string'),
  ].filter(Boolean);
  for (const value of strings) {
    assert.ok(
      !/account confirmed|identity confirmed|confirmed identity/i.test(value),
      `banned claim in: ${value}`,
    );
  }
  assert.equal(
    CUSTOM_SEARCH_SOURCE_LABEL,
    'Google Custom Search — indexed public result',
  );
});