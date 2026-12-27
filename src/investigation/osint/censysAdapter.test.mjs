import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCensysAdapter,
  attachCensysFindings,
  CENSYS_API_BASE,
  CENSYS_HOST_PATH,
  CENSYS_WEBPROPERTY_PATH,
  CENSYS_WEBPROPERTY_PORT,
  CENSYS_SOURCE,
  CENSYS_SOURCE_LABEL,
  CENSYS_HOST_ACCEPT,
  CENSYS_WEBPROPERTY_ACCEPT,
  CENSYS_NOTE,
  CENSYS_FREE_CREDITS_PER_MONTH,
  CENSYS_FREE_DAILY_ACTIONS,
  CENSYS_FREE_CONCURRENT_REQUESTS,
  MAX_CENSYS_LOOKUPS_PER_LOOKUP,
} from './censysAdapter.js';
import { buildEntityGraph } from './entityGraph.js';

// The fixtures below are synthetic: no real network, no real queries against
// real hosts — invented placeholder values that pin the honest shape of the
// official Censys answers. Every test answers its own fetches (the repo's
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

/** A synthetic Censys host resource (infrastructure facts only). */
function hostBody() {
  return {
    result: {
      ip: '203.0.113.7',
      services: [
        { port: 443, service_name: 'HTTPS' },
        { port: 80, service_name: 'HTTP' },
      ],
    },
  };
}

/** A synthetic Censys web-property resource. */
function webPropertyBody() {
  return {
    result: {
      hostname: 'example.com',
      port: 443,
    },
  };
}

// ── Opt-in gating: OFF by construction ───────────────────────────────────────

test('attachCensysFindings leaves a result untouched while the switch is off', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const domain = { type: 'domain', input: 'example.com', success: true };
  const untouchedOff = await attachCensysFindings(domain, {
    enabled: false,
    fetchImpl,
  });
  assert.equal(untouchedOff.censys, undefined);
  // An absent config means OFF too.
  const untouchedAbsent = await attachCensysFindings(
    { type: 'domain', input: 'example.com', success: true },
    {},
  );
  assert.equal(untouchedAbsent.censys, undefined);
  assert.equal(fetchCalls, 0, 'zero network calls while off');
});

test('a URL input is honestly not queried — a URL is not a host/IP identifier', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('a URL must never be queried as a host/IP');
  };
  const result = await attachCensysFindings(
    {
      type: 'domain',
      input: 'https://example.com/path',
      success: true,
      inputWasUrl: true,
    },
    { enabled: true, pat: 'fake-pat', fetchImpl },
  );
  assert.equal(result.censys.enabled, true);
  assert.deepEqual(result.censys.calls, []);
  assert.equal(fetchCalls, 0);
});

// ── Key honesty: no token, no queries, nothing invented ──────────────────────

test('a missing PAT is an honest "not queried" — zero network calls', async () => {
  let fetchCalls = 0;
  const adapter = createCensysAdapter({
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('must not fetch without credentials');
    },
  });
  const noPat = await adapter.host('203.0.113.7', {});
  assert.equal(noPat.ok, false);
  assert.equal(noPat.keyRequired, true);
  assert.equal(noPat.url, null);
  assert.ok(noPat.error.includes('not queried'));
  const noPatWeb = await adapter.webProperty('example.com', {});
  assert.equal(noPatWeb.keyRequired, true);
  assert.equal(fetchCalls, 0, 'zero network calls without the token');
});

test('attach with the switch on but no token reports keyRequired honestly', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('must not fetch without credentials');
  };
  const result = await attachCensysFindings(
    { type: 'ip', input: '203.0.113.7', success: true },
    { enabled: true, fetchImpl },
  );
  assert.equal(result.censys.enabled, true);
  assert.equal(result.censys.calls.length, 1);
  assert.equal(result.censys.calls[0].ok, false);
  assert.equal(result.censys.calls[0].keyRequired, true);
  assert.equal(fetchCalls, 0);
});

// ── The official endpoints only: never censys.io HTML, never legacy v2 ───────

test('every host request targets the Platform API, never censys.io HTML', async () => {
  const calls = [];
  const adapter = createCensysAdapter({
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, hostBody())),
  });
  const result = await adapter.host('203.0.113.7', { pat: 'fake-pat' });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(
    calls[0].url.startsWith(`${CENSYS_API_BASE}${CENSYS_HOST_PATH}/`),
  );
  assert.ok(!calls[0].url.includes('www.censys.io'));
  assert.ok(!calls[0].url.includes('search.censys.io'));
  assert.ok(!calls[0].url.includes('/api/v2/'));
  assert.equal(calls[0].headers['Authorization'], 'Bearer fake-pat');
  assert.equal(calls[0].headers['Accept'], CENSYS_HOST_ACCEPT);
  assert.ok(calls[0].headers['User-Agent']);
});

test('a domain is looked up as the documented hostname:port web-property key', async () => {
  const calls = [];
  const adapter = createCensysAdapter({
    fetchImpl: recordingFetch(calls, () => jsonResponse(200, webPropertyBody())),
  });
  const result = await adapter.webProperty('example.com', { pat: 'fake-pat' });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(
    calls[0].url.startsWith(`${CENSYS_API_BASE}${CENSYS_WEBPROPERTY_PATH}/`),
  );
  assert.ok(calls[0].url.endsWith('example.com:443'));
  assert.equal(calls[0].headers['Accept'], CENSYS_WEBPROPERTY_ACCEPT);
  assert.equal(result.data.webProperty.hostname, 'example.com');
  assert.equal(result.data.webProperty.port, 443);
});

test('a host lookup is normalized and carries the recorded facts faithfully', async () => {
  const adapter = createCensysAdapter({
    fetchImpl: async () => jsonResponse(200, hostBody()),
  });
  const result = await adapter.host('203.0.113.7', { pat: 'fake-pat' });
  assert.equal(result.ok, true);
  assert.equal(result.source, CENSYS_SOURCE);
  assert.equal(result.status, 200);
  assert.equal(result.data.host.ip, '203.0.113.7');
  assert.equal(result.data.host.services.length, 2);
  assert.equal(result.data.host.services[0].port, 443);
  assert.ok(result.data.caveat.includes('never people data'));
  assert.ok(result.data.caveat.includes('never proof'));
});

test('a 401 is reported as a rejected token, never worked around', async () => {
  const adapter = createCensysAdapter({
    fetchImpl: async () =>
      jsonResponse(401, { error: { code: 401, message: 'Access credentials are invalid' } }),
  });
  const result = await adapter.host('203.0.113.7', { pat: 'fake-pat' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.ok(result.error.includes('401'));
  assert.ok(/invalid|inactive/i.test(result.error));
});

test('a 403 is reported as a plan-permission wall, never worked around', async () => {
  const adapter = createCensysAdapter({
    fetchImpl: async () => jsonResponse(403, {}),
  });
  const result = await adapter.host('203.0.113.7', { pat: 'fake-pat' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.ok(result.error.includes('403'));
  assert.ok(/permission|plan/i.test(result.error));
});

test('a 404 is reported as a miss, never as proof of absence', async () => {
  const adapter = createCensysAdapter({
    fetchImpl: async () => jsonResponse(404, {}),
  });
  const result = await adapter.webProperty('example.com', { pat: 'fake-pat' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.ok(result.error.includes('NOT proof'));
  assert.ok(result.error.includes('443'));
});

test('a 429 is reported as the one-concurrent-request limit', async () => {
  const adapter = createCensysAdapter({
    fetchImpl: async () => jsonResponse(429, {}),
  });
  const result = await adapter.host('203.0.113.7', { pat: 'fake-pat' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.ok(result.error.includes('one concurrent request'));
});

test('a transport failure marks the call offline and never throws', async () => {
  const adapter = createCensysAdapter({
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  const result = await adapter.host('203.0.113.7', { pat: 'fake-pat' });
  assert.equal(result.ok, false);
  assert.equal(result.offline, true);
  assert.ok(result.error.includes('network down'));
});

// ── Cap surfacing + one lookup per lookup ────────────────────────────────────

test('the note states the official-API-only discipline, the caps and the scope', () => {
  assert.equal(CENSYS_FREE_CREDITS_PER_MONTH, 100);
  assert.equal(CENSYS_FREE_DAILY_ACTIONS, 5);
  assert.equal(CENSYS_FREE_CONCURRENT_REQUESTS, 1);
  assert.equal(CENSYS_WEBPROPERTY_PORT, 443);
  assert.equal(MAX_CENSYS_LOOKUPS_PER_LOOKUP, 1);
  assert.ok(CENSYS_NOTE.includes('censys.io'));
  assert.ok(CENSYS_NOTE.includes('NEVER'));
  assert.ok(CENSYS_NOTE.includes('people data'));
  assert.ok(CENSYS_NOTE.includes('100'));
  assert.ok(CENSYS_NOTE.includes('never proof'));
});

test('at most one Censys lookup runs per lookup (ip → host, domain → web property)', async () => {
  const ipCalls = [];
  const ipResult = await attachCensysFindings(
    { type: 'ip', input: '203.0.113.7', success: true },
    {
      enabled: true,
      pat: 'fake-pat',
      fetchImpl: recordingFetch(ipCalls, () => jsonResponse(200, hostBody())),
    },
  );
  assert.equal(ipCalls.length, 1);
  assert.ok(ipCalls[0].url.includes(CENSYS_HOST_PATH));
  assert.equal(ipResult.censys.calls.length, 1);

  const domainCalls = [];
  const domainResult = await attachCensysFindings(
    { type: 'domain', input: 'example.com', success: true },
    {
      enabled: true,
      pat: 'fake-pat',
      fetchImpl: recordingFetch(domainCalls, () =>
        jsonResponse(200, webPropertyBody()),
      ),
    },
  );
  assert.equal(domainCalls.length, 1);
  assert.ok(domainCalls[0].url.includes(CENSYS_WEBPROPERTY_PATH));
  assert.equal(domainResult.censys.calls.length, 1);
});

// ── Correlation wiring: looked-up assets join the entity graph ───────────────

test('censys results correlate through the entity graph (infrastructure branch)', () => {
  const calls = [
    {
      source: CENSYS_SOURCE,
      ok: true,
      data: {
        webProperty: { hostname: 'example.com', port: 443 },
      },
    },
  ];
  const censysResult = {
    type: 'censys',
    input: 'example.com',
    sourceId: 'censys',
    calls,
  };
  const domain = {
    type: 'domain',
    kind: 'domain',
    input: 'example.com',
    sourceId: 'vertical',
  };
  const graph = buildEntityGraph([domain, censysResult]);
  const domains = graph.nodes.filter((node) => node.kind === 'domain');
  assert.ok(
    domains.some((node) => node.key === 'example.com'),
    'the web-property domain joins the graph',
  );
  assert.ok(
    domains.some((node) => node.field === 'censys.webproperty.domain'),
  );
  // The cross-source exact match links the vertical's domain to the
  // looked-up one — infrastructure adjacency, never attribution.
  assert.ok(
    graph.edges.some((edge) => edge.kind === 'same-domain'),
    'the looked-up domain co-occurs with the vertical domain',
  );
  // A failed or foreign call contributes nothing — never a guess.
  const emptyGraph = buildEntityGraph([
    domain,
    {
      type: 'censys',
      input: 'x',
      sourceId: 'censys',
      calls: [{ source: CENSYS_SOURCE, ok: false, error: 'offline' }],
    },
  ]);
  assert.ok(
    !emptyGraph.nodes.some((node) => node.source === 'censys'),
  );
});

test('a host lookup joins the graph as an IP entity', () => {
  const graph = buildEntityGraph([
    {
      type: 'ip',
      kind: 'ipv4',
      input: '203.0.113.7',
      structural: { octets: [203, 0, 113, 7] },
      sourceId: 'vertical',
    },
    {
      type: 'censys',
      input: '203.0.113.7',
      sourceId: 'censys',
      calls: [
        {
          source: CENSYS_SOURCE,
          ok: true,
          data: { host: { ip: '203.0.113.7', services: [] } },
        },
      ],
    },
  ]);
  const ips = graph.nodes.filter((node) => node.kind === 'ip');
  assert.ok(ips.some((node) => node.source === 'censys'));
  assert.ok(
    graph.edges.some((edge) => edge.kind === 'same-ip'),
    'the looked-up IP co-occurs with the vertical IP',
  );
});

// ── Honesty: no banned claims anywhere in the shipped strings ────────────────

test('no shipped string claims an account or identity is confirmed', () => {
  const strings = [
    CENSYS_SOURCE_LABEL,
    CENSYS_NOTE,
    ...Object.values(
      createCensysAdapter({ fetchImpl: async () => jsonResponse(200, hostBody()) }),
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
    CENSYS_SOURCE_LABEL,
    'Censys — internet-wide scan data',
  );
});