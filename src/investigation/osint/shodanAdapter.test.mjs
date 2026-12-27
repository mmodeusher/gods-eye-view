import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createShodanAdapter,
  attachShodanFindings,
  SHODAN_API_BASE,
  SHODAN_HOST_PATH,
  SHODAN_SEARCH_PATH,
  SHODAN_SOURCE,
  SHODAN_SOURCE_LABEL,
  SHODAN_NOTE,
  SHODAN_RATE_LIMIT_REQUESTS_PER_SECOND,
  SHODAN_QUERY_CREDIT_RESULTS,
  SHODAN_SEARCH_MATCHES_REPORTED,
  MAX_SHODAN_LOOKUPS_PER_LOOKUP,
} from './shodanAdapter.js';
import { buildEntityGraph } from './entityGraph.js';

// The fixtures below are synthetic: no real network, no real queries against
// real hosts — invented placeholder values that pin the honest shape of the
// official Shodan answers. Every test answers its own fetches (the repo's
// transport-stubbing idiom); `npm test` blocks the network anyway.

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

/** A synthetic Shodan host record (infrastructure facts only). */
function hostBody() {
  return {
    ip: '203.0.113.7',
    hostnames: ['www.example.com'],
    ports: [80, 443],
    org: 'Example Hosting',
    isp: 'Example ISP',
    asn: 'AS64496',
  };
}

/** A synthetic Shodan search response (two recorded banners). */
function searchBody() {
  return {
    matches: [
      {
        ip_str: '198.51.100.20',
        port: 443,
        product: 'nginx',
        org: 'Example Hosting',
        hostnames: ['www.example.com'],
      },
      {
        ip_str: '198.51.100.21',
        port: 80,
        product: 'Apache',
        org: null,
        hostnames: [],
      },
    ],
    total: 2,
  };
}

// ── Opt-in gating: OFF by construction ───────────────────────────────────────

test('attachShodanFindings leaves a result untouched while the switch is off', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const domain = { type: 'domain', input: 'example.com', success: true };
  const untouchedOff = await attachShodanFindings(domain, {
    enabled: false,
    fetchImpl,
  });
  assert.equal(untouchedOff.shodan, undefined);
  // An absent config means OFF too.
  const untouchedAbsent = await attachShodanFindings(
    { type: 'domain', input: 'example.com', success: true },
    {},
  );
  assert.equal(untouchedAbsent.shodan, undefined);
  assert.equal(fetchCalls, 0, 'zero network calls while off');
});

test('a URL input is honestly not queried — a URL is not a host/IP identifier', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('a URL must never be queried as a host/IP');
  };
  const result = await attachShodanFindings(
    {
      type: 'domain',
      input: 'https://example.com/path',
      success: true,
      inputWasUrl: true,
    },
    { enabled: true, apiKey: 'fake-key', fetchImpl },
  );
  assert.equal(result.shodan.enabled, true);
  assert.deepEqual(result.shodan.calls, []);
  assert.equal(fetchCalls, 0);
});

// ── Key honesty: no key, no queries, nothing invented ────────────────────────

test('a missing API key is an honest "not queried" — zero network calls', async () => {
  let fetchCalls = 0;
  const adapter = createShodanAdapter({
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('must not fetch without credentials');
    },
  });
  const noKey = await adapter.host('203.0.113.7', {});
  assert.equal(noKey.ok, false);
  assert.equal(noKey.keyRequired, true);
  assert.equal(noKey.url, null);
  assert.ok(noKey.error.includes('not queried'));
  const noKeySearch = await adapter.search('example.com', {});
  assert.equal(noKeySearch.keyRequired, true);
  assert.equal(fetchCalls, 0, 'zero network calls without the key');
});

test('attach with the switch on but no key reports keyRequired honestly', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('must not fetch without credentials');
  };
  const result = await attachShodanFindings(
    { type: 'ip', input: '203.0.113.7', success: true },
    { enabled: true, fetchImpl },
  );
  assert.equal(result.shodan.enabled, true);
  assert.equal(result.shodan.calls.length, 1);
  assert.equal(result.shodan.calls[0].ok, false);
  assert.equal(result.shodan.calls[0].keyRequired, true);
  assert.equal(fetchCalls, 0);
});

// ── The official endpoints only: never shodan.io HTML ────────────────────────

test('every host request targets the official API, never shodan.io HTML', async () => {
  const calls = [];
  const adapter = createShodanAdapter({
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, hostBody())),
  });
  const result = await adapter.host('203.0.113.7', { apiKey: 'fake-key' });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(SHODAN_API_BASE));
  assert.ok(calls[0].url.includes(SHODAN_HOST_PATH));
  assert.ok(!calls[0].url.includes(SHODAN_SEARCH_PATH));
  assert.ok(!calls[0].url.includes('www.shodan.io'));
  assert.ok(calls[0].headers['User-Agent']);
  assert.ok(calls[0].url.includes('key=fake-key'));
});

test('every search request targets the official search endpoint', async () => {
  const calls = [];
  const adapter = createShodanAdapter({
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, searchBody())),
  });
  const result = await adapter.search('example.com', { apiKey: 'fake-key' });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(`${SHODAN_API_BASE}${SHODAN_SEARCH_PATH}`));
  assert.ok(calls[0].url.includes('query=example.com'));
  assert.ok(!calls[0].url.includes('www.shodan.io'));
});

test('a host lookup is normalized and carries the recorded facts faithfully', async () => {
  const adapter = createShodanAdapter({
    fetchImpl: async () => jsonResponse(200, hostBody()),
  });
  const result = await adapter.host('203.0.113.7', { apiKey: 'fake-key' });
  assert.equal(result.ok, true);
  assert.equal(result.source, SHODAN_SOURCE);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.host.ports, [80, 443]);
  assert.deepEqual(result.data.host.hostnames, ['www.example.com']);
  assert.equal(result.data.host.org, 'Example Hosting');
  assert.ok(result.data.caveat.includes('never people data'));
  assert.ok(result.data.caveat.includes('never proof'));
});

test('a search is normalized, capped at the reported matches, total surfaced', async () => {
  const adapter = createShodanAdapter({
    fetchImpl: async () => jsonResponse(200, searchBody()),
  });
  const result = await adapter.search('example.com', { apiKey: 'fake-key' });
  assert.equal(result.ok, true);
  assert.equal(result.data.matches.length, 2);
  assert.equal(result.data.total, 2);
  assert.equal(result.data.reported, 2);
  assert.ok(result.data.matches[0].ip);
  assert.ok(result.data.caveat.includes('never people data'));
});

test('a 401 is reported as a rejected key or credit wall, never worked around', async () => {
  const adapter = createShodanAdapter({
    fetchImpl: async () => jsonResponse(401, { error: 'Invalid API key' }),
  });
  const result = await adapter.host('203.0.113.7', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.ok(result.error.includes('401'));
  assert.ok(/invalid|credits/i.test(result.error));
});

test('a 404 host miss is reported as a miss, never as proof of absence', async () => {
  const adapter = createShodanAdapter({
    fetchImpl: async () => jsonResponse(404, { error: 'No information found' }),
  });
  const result = await adapter.host('203.0.113.7', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.ok(result.error.includes('NOT proof'));
});

test('a 429 is reported as the 1-request/second rate limit', async () => {
  const adapter = createShodanAdapter({
    fetchImpl: async () => jsonResponse(429, {}),
  });
  const result = await adapter.search('example.com', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.ok(result.error.includes('1 request per second'));
});

test('a transport failure marks the call offline and never throws', async () => {
  const adapter = createShodanAdapter({
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  const result = await adapter.host('203.0.113.7', { apiKey: 'fake-key' });
  assert.equal(result.ok, false);
  assert.equal(result.offline, true);
  assert.ok(result.error.includes('network down'));
});

// ── Cap surfacing + one call per lookup ──────────────────────────────────────

test('the note states the official-API-only discipline, the caps and the scope', () => {
  assert.equal(SHODAN_RATE_LIMIT_REQUESTS_PER_SECOND, 1);
  assert.equal(SHODAN_QUERY_CREDIT_RESULTS, 100);
  assert.equal(SHODAN_SEARCH_MATCHES_REPORTED, 10);
  assert.equal(MAX_SHODAN_LOOKUPS_PER_LOOKUP, 1);
  assert.ok(SHODAN_NOTE.includes('shodan.io'));
  assert.ok(SHODAN_NOTE.includes('NEVER'));
  assert.ok(SHODAN_NOTE.includes('people data'));
  assert.ok(SHODAN_NOTE.includes('Membership'));
  assert.ok(SHODAN_NOTE.includes('never proof'));
});

test('at most one Shodan call runs per lookup (ip → host, domain → search)', async () => {
  const ipCalls = [];
  const ipResult = await attachShodanFindings(
    { type: 'ip', input: '203.0.113.7', success: true },
    {
      enabled: true,
      apiKey: 'fake-key',
      fetchImpl: recordingFetch(ipCalls, () => jsonResponse(200, hostBody())),
    },
  );
  assert.equal(ipCalls.length, 1);
  assert.ok(ipCalls[0].url.includes(SHODAN_HOST_PATH));
  assert.equal(ipResult.shodan.calls.length, 1);

  const domainCalls = [];
  const domainResult = await attachShodanFindings(
    { type: 'domain', input: 'example.com', success: true },
    {
      enabled: true,
      apiKey: 'fake-key',
      fetchImpl: recordingFetch(domainCalls, () => jsonResponse(200, searchBody())),
    },
  );
  assert.equal(domainCalls.length, 1);
  assert.ok(domainCalls[0].url.includes(SHODAN_SEARCH_PATH));
  assert.equal(domainResult.shodan.calls.length, 1);
});

// ── Correlation wiring: recorded hosts join the entity graph ─────────────────

test('shodan results correlate through the entity graph (infrastructure branch)', () => {
  const calls = [
    {
      source: SHODAN_SOURCE,
      ok: true,
      data: {
        host: {
          ip: '203.0.113.7',
          hostnames: ['www.example.com'],
          ports: [80, 443],
        },
      },
    },
  ];
  const shodanResult = {
    type: 'shodan',
    input: '203.0.113.7',
    sourceId: 'shodan',
    calls,
  };
  const ip = { type: 'ip', input: '203.0.113.7', success: true };
  const graph = buildEntityGraph([ip, shodanResult]);
  const domains = graph.nodes.filter((node) => node.kind === 'domain');
  const ips = graph.nodes.filter((node) => node.kind === 'ip');
  assert.ok(
    domains.some((node) => node.key === 'example.com'),
    'the recorded hostname joins the graph as a domain',
  );
  assert.ok(
    ips.some((node) => node.key === '203.0.113.7' && node.source === 'shodan'),
    'the looked-up IP joins the graph from the shodan source',
  );
  assert.ok(
    domains.some((node) => node.field === 'shodan.host.hostnames'),
  );
  // A failed or foreign call contributes nothing — never a guess.
  const emptyGraph = buildEntityGraph([
    ip,
    {
      type: 'shodan',
      input: 'x',
      sourceId: 'shodan',
      calls: [{ source: SHODAN_SOURCE, ok: false, error: 'offline' }],
    },
  ]);
  assert.ok(
    !emptyGraph.nodes.some((node) => node.source === 'shodan'),
  );
});

test('search matches join the graph as IPs and domains', () => {
  const calls = [
    {
      source: SHODAN_SOURCE,
      ok: true,
      data: {
        matches: [
          {
            ip: '198.51.100.20',
            port: 443,
            product: 'nginx',
            org: 'Example Hosting',
            hostnames: ['www.example.com'],
          },
        ],
        total: 1,
        reported: 1,
      },
    },
  ];
  const graph = buildEntityGraph([
    {
      type: 'domain',
      kind: 'domain',
      input: 'example.com',
      sourceId: 'vertical',
    },
    { type: 'shodan', input: 'example.com', sourceId: 'shodan', calls },
  ]);
  const ips = graph.nodes.filter((node) => node.kind === 'ip');
  const domains = graph.nodes.filter((node) => node.kind === 'domain');
  assert.ok(ips.some((node) => node.key === '198.51.100.20'));
  assert.ok(domains.some((node) => node.key === 'example.com'));
  // The cross-source exact match links the vertical's domain to the
  // recorded one — infrastructure adjacency, never attribution.
  assert.ok(
    graph.edges.some((edge) => edge.kind === 'same-domain'),
    'the recorded hostname co-occurs with the vertical domain',
  );
});

// ── Honesty: no banned claims anywhere in the shipped strings ────────────────

test('no shipped string claims an account or identity is confirmed', () => {
  const strings = [
    SHODAN_SOURCE_LABEL,
    SHODAN_NOTE,
    ...Object.values(
      createShodanAdapter({ fetchImpl: async () => jsonResponse(200, hostBody()) }),
    ).filter((value) => typeof value === 'string'),
  ].filter(Boolean);
  for (const value of strings) {
    assert.ok(
      !/account confirmed|identity confirmed|confirmed identity/i.test(value),
      `banned claim in: ${value}`,
    );
    assert.ok(
      !/owner of/i.test(value),
      `ownership claim in: ${value}`,
    );
  }
  assert.equal(
    SHODAN_SOURCE_LABEL,
    'Shodan — internet-connected device data',
  );
});