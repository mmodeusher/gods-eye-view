import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFreeSourceAdapter,
  attachFreeSources,
  HIBP_API_BASE_URL,
  GRAVATAR_PROFILES_URL,
  FREE_SOURCE_USER_AGENT,
  FREE_SOURCE_SOURCES,
  FREE_SOURCE_NOTE,
  HIBP_SOURCE_LABEL,
  GRAVATAR_EXISTS_LABEL,
  GRAVATAR_MISS_LABEL,
  RDAP_SOURCE_LABEL,
} from './freeSourceAdapter.js';
import { createNetworkAdapter, RDAP_BASE_URL } from './networkAdapter.js';
import { extractEntities, buildEntityGraph } from './entityGraph.js';
import { resolveEmailOSINT } from './email.js';
import { resolveDomainOrIpOSINT } from './network.js';
import { OSINTResolver } from '../osintResolver.js';
import { OSINTService } from '../osintService.js';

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

// The fixtures below are synthetic: no real network, no real breaches, no
// real identities — invented placeholder values that pin the honest shape of
// each source's answers. Every test answers its own fetches (the repo's
// transport-stubbing idiom); `npm test` blocks the network anyway.

/** The SHA-256 of `test@example.com` (the Gravatar identifier convention). */
const TEST_EMAIL_SHA256 =
  '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b';

/** A recording fetch stub that answers by URL prefix. */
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

// ── Opt-in gating: OFF by construction ───────────────────────────────────────

test('attachFreeSources leaves a result untouched while the switch is off', async (t) => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const email = resolveEmailOSINT('test@example.com');
  const untouchedOff = await attachFreeSources(email, {
    enabled: false,
    fetchImpl,
  });
  assert.equal(untouchedOff.freeSources, undefined);
  // An absent config means OFF too.
  const untouchedAbsent = await attachFreeSources(
    resolveEmailOSINT('test@example.com'),
    {},
  );
  assert.equal(untouchedAbsent.freeSources, undefined);
  assert.equal(fetchCalls, 0, 'zero network calls while off');
});

test('the free-source adapter never fetches for an out-of-scope kind', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('no fetch for this kind');
  };
  const handle = { type: 'username', normalized: 'someone', success: true };
  const result = await attachFreeSources(handle, { enabled: true, fetchImpl });
  assert.equal(result.freeSources, undefined);
  assert.equal(fetchCalls, 0);
});

// ── HaveIBeenPwned adapter ───────────────────────────────────────────────────

test('HIBP with no key is an honest "not queried" — zero network calls', async () => {
  let fetchCalls = 0;
  const adapter = createFreeSourceAdapter({
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('must not fetch without a key');
    },
  });
  const result = await adapter.hibpBreachNames('test@example.com', {});
  assert.equal(result.ok, false);
  assert.equal(result.source, FREE_SOURCE_SOURCES.HIBP);
  assert.equal(result.keyRequired, true);
  assert.equal(result.url, null);
  assert.match(result.error, /requires an opt-in API key/i);
  assert.match(result.error, /nothing fabricated/i);
  assert.equal(fetchCalls, 0, 'no key means no call — nothing is invented');
});

test('HIBP with a key returns labelled breach names and identifies the app', async () => {
  const calls = [];
  const adapter = createFreeSourceAdapter({
    fetchImpl: recordingFetch(calls, (url) =>
      jsonResponse(200, [{ Name: 'Adobe' }, { Name: 'Gawker' }]),
    ),
  });
  const result = await adapter.hibpBreachNames('test@example.com', {
    apiKey: 'k'.repeat(32),
  });
  assert.equal(result.ok, true);
  assert.equal(result.source, FREE_SOURCE_SOURCES.HIBP);
  assert.equal(result.url, `${HIBP_API_BASE_URL}/breachedAccount/test%40example.com`);
  assert.equal(result.data.found, true);
  assert.deepEqual(result.data.breaches, [{ name: 'Adobe' }, { name: 'Gawker' }]);
  // One call, identified to HIBP, key sent.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['User-Agent'], FREE_SOURCE_USER_AGENT);
  assert.equal(calls[0].headers['hibp-api-key'], 'k'.repeat(32));
});

test('HIBP 404 is a definitive miss, never "never breached"', async () => {
  const adapter = createFreeSourceAdapter({
    fetchImpl: async () => jsonResponse(404, ''),
  });
  const result = await adapter.hibpBreachNames('test@example.com', {
    apiKey: 'k'.repeat(32),
  });
  assert.equal(result.ok, true, 'a 404 is a definitive answer, not an error');
  assert.equal(result.status, 404);
  assert.equal(result.data.found, false);
  assert.deepEqual(result.data.breaches, []);
  assert.match(result.data.caveat, /does not prove/i);
});

test('HIBP rejects a bad key honestly (401) and degrades offline', async () => {
  const unauthorized = createFreeSourceAdapter({
    fetchImpl: async () => jsonResponse(401, ''),
  });
  const denied = await unauthorized.hibpBreachNames('test@example.com', {
    apiKey: 'bad',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);
  assert.match(denied.error, /rejected the API key/i);

  const offline = createFreeSourceAdapter({
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  const down = await offline.hibpBreachNames('test@example.com', {
    apiKey: 'k'.repeat(32),
  });
  assert.equal(down.ok, false);
  assert.equal(down.offline, true);
});

// ── Gravatar adapter ─────────────────────────────────────────────────────────

test('Gravatar hashes the trimmed lowercase email and reports existence', async () => {
  const calls = [];
  const adapter = createFreeSourceAdapter({
    fetchImpl: recordingFetch(calls, () =>
      jsonResponse(200, {
        hash: TEST_EMAIL_SHA256,
        display_name: 'Casey Morgan',
        profile_url: 'https://gravatar.com/casemorgan',
        location: 'Austin, TX',
        verified_accounts: [
          { service_label: 'Twitter', url: 'https://twitter.com/casemorgan' },
        ],
      }),
    ),
  });
  // Mixed case + trailing space must fold to the same identifier.
  const result = await adapter.gravatarProfile('  Test@Example.com ');
  assert.equal(result.ok, true);
  assert.equal(result.source, FREE_SOURCE_SOURCES.GRAVATAR);
  assert.equal(result.url, `${GRAVATAR_PROFILES_URL}/${TEST_EMAIL_SHA256}`);
  assert.equal(result.data.exists, true);
  assert.equal(result.data.profile.displayName, 'Casey Morgan');
  assert.equal(result.data.profile.verifiedAccounts.length, 1);
  assert.equal(calls.length, 1, 'one call per lookup');
  assert.equal(calls[0].headers['User-Agent'], FREE_SOURCE_USER_AGENT);
});

test('Gravatar 404 is a definitive "no profile", never proof of absence', async () => {
  const adapter = createFreeSourceAdapter({
    fetchImpl: async () => jsonResponse(404, ''),
  });
  const result = await adapter.gravatarProfile('test@example.com');
  assert.equal(result.ok, true, 'a 404 is a definitive answer, not an error');
  assert.equal(result.status, 404);
  assert.equal(result.data.exists, false);
  assert.match(result.data.caveat, /absence is not proof/i);
});

test('Gravatar reports a rate limit and degrades offline without throwing', async () => {
  const limited = createFreeSourceAdapter({
    fetchImpl: async () => jsonResponse(429, ''),
  });
  const throttled = await limited.gravatarProfile('test@example.com');
  assert.equal(throttled.ok, false);
  assert.equal(throttled.status, 429);
  assert.match(throttled.error, /rate limit/i);

  const offline = createFreeSourceAdapter({
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  const down = await offline.gravatarProfile('test@example.com');
  assert.equal(down.ok, false);
  assert.equal(down.offline, true);
});

// ── RDAP reuse (existing adapter, no duplicate client) ───────────────────────

test('a domain free-source lookup reuses the existing RDAP adapter', async () => {
  const calls = [];
  const domain = await resolveDomainOrIpOSINT('example.com', {
    network: { enabled: true, fetchImpl: recordingFetch(calls, rdapResponder) },
  });
  assert.equal(domain.success, true);
  // The free-source layer reuses the vertical's RDAP call rather than
  // re-querying — no extra fetch happens for the ownership finding.
  const fetchesBefore = calls.length;
  const enriched = await attachFreeSources(domain, {
    enabled: true,
    fetchImpl: recordingFetch(calls, rdapResponder),
  });
  assert.equal(enriched.freeSources.enabled, true);
  assert.equal(calls.length, fetchesBefore, 'the RDAP call is reused, not duplicated');
  const [rdap] = enriched.freeSources.calls;
  assert.equal(rdap.source, FREE_SOURCE_SOURCES.RDAP);
  assert.equal(rdap.source, 'rdap');
  assert.equal(rdap.ok, true);
});

test('RDAP ownership surfaces registrant/registrar when the registry provides them', async () => {
  const adapter = createNetworkAdapter({ fetchImpl: rdapResponder });
  const result = await adapter.rdapDomain('example.com');
  assert.equal(result.ok, true);
  assert.equal(result.data.registrant, 'Example Registrant Ltd');
  assert.equal(result.data.registrar, 'Example Registrar Inc');
});

/** A fetch stub answering RDAP with a faithful registrant-bearing payload. */
async function rdapResponder(url) {
  if (url.startsWith(RDAP_BASE_URL)) {
    return jsonResponse(200, {
      objectClassName: 'domain',
      handle: 'EXAMPLE-1234',
      ldhName: 'example.com',
      ip: '93.184.216.34',
      events: [
        { eventAction: 'registration', eventDate: '1995-08-14T04:00:00Z' },
      ],
      entities: [
        {
          objectClassName: 'entity',
          roles: ['registrant'],
          vcardArray: [
            'vcard',
            [
              ['version', {}, 'text', '4.0'],
              ['fn', {}, 'text', 'Example Registrant Ltd'],
            ],
          ],
        },
        {
          objectClassName: 'entity',
          roles: ['registrar'],
          vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar Inc']]],
        },
      ],
    });
  }
  return jsonResponse(200, { Status: 0, Answer: [] });
}

// ── attachFreeSources orchestration ──────────────────────────────────────────

test('an enabled email lookup makes HIBP + Gravatar calls, sequentially', async () => {
  const calls = [];
  const email = resolveEmailOSINT('test@example.com');
  const enriched = await attachFreeSources(email, {
    enabled: true,
    hibpApiKey: 'k'.repeat(32),
    fetchImpl: recordingFetch(calls, (url) =>
      url.startsWith(HIBP_API_BASE_URL)
        ? jsonResponse(200, [{ Name: 'Adobe' }])
        : jsonResponse(200, { display_name: 'Casey Morgan' }),
    ),
  });
  assert.equal(enriched.freeSources.enabled, true);
  assert.equal(enriched.freeSources.calls.length, 2);
  assert.equal(calls.length, 2, 'one call per source, no bursts');
  assert.equal(enriched.freeSources.calls[0].source, 'hibp');
  assert.equal(enriched.freeSources.calls[1].source, 'gravatar');
  assert.equal(enriched.freeSources.note, FREE_SOURCE_NOTE);
  // The offline-first email facts are untouched.
  assert.equal(enriched.success, true);
  assert.equal(enriched.normalized, 'test@example.com');
});

test('a failed call is annotated, never thrown, and the lookup still succeeds', async () => {
  const email = resolveEmailOSINT('test@example.com');
  const enriched = await attachFreeSources(email, {
    enabled: true,
    hibpApiKey: 'k'.repeat(32),
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  assert.equal(enriched.success, true, 'the deterministic vertical still renders');
  for (const call of enriched.freeSources.calls) {
    assert.equal(call.ok, false);
    assert.equal(call.offline, true);
    assert.equal(call.note, 'unavailable offline');
  }
});

// ── Correlation wiring: free-source findings flow into the graph ─────────────

test('Gravatar findings extract person/handle/domain entities into the graph', () => {
  const freeSourceResult = {
    type: 'free-source',
    input: 'test@example.com',
    sourceId: 'free-source',
    calls: [
      { source: 'hibp', ok: true, data: { found: true, breaches: [{ name: 'Adobe' }] } },
      {
        source: 'gravatar',
        ok: true,
        data: {
          exists: true,
          profile: {
            displayName: 'Casey Morgan',
            verifiedAccounts: [
              { serviceLabel: 'Twitter', url: 'https://twitter.com/casemorgan' },
            ],
          },
        },
      },
    ],
  };
  const entities = extractEntities(freeSourceResult, 'free-source');
  const kinds = entities.map((entity) => entity.kind).sort();
  assert.deepEqual(kinds, ['domain', 'handle', 'person']);
  const person = entities.find((entity) => entity.kind === 'person');
  assert.equal(person.label, 'Casey Morgan');
  assert.equal(person.field, 'gravatar.displayName');
  const handle = entities.find((entity) => entity.kind === 'handle');
  assert.equal(handle.label, 'casemorgan');
  const domain = entities.find((entity) => entity.kind === 'domain');
  assert.equal(domain.label, 'twitter.com');
});

test('a HIBP-only or failed free-source set contributes no entities (never a guess)', () => {
  const hibpOnly = {
    type: 'free-source',
    calls: [{ source: 'hibp', ok: true, data: { found: true, breaches: [{ name: 'Adobe' }] } }],
  };
  assert.deepEqual(extractEntities(hibpOnly, 'free-source'), []);
  const failed = {
    type: 'free-source',
    calls: [{ source: 'gravatar', ok: false, offline: true }],
  };
  assert.deepEqual(extractEntities(failed, 'free-source'), []);
});

test('buildEntityGraph correlates a free-source set against the vertical result', () => {
  const email = resolveEmailOSINT('casey@example.com');
  const freeSourceResult = {
    type: 'free-source',
    input: 'casey@example.com',
    sourceId: 'free-source',
    calls: [
      {
        source: 'gravatar',
        ok: true,
        data: {
          exists: true,
          profile: {
            displayName: 'Casey Example',
            verifiedAccounts: [
              { serviceLabel: 'GitHub', url: 'https://github.com/caseyexample' },
            ],
          },
        },
      },
    ],
  };
  const graph = buildEntityGraph([email, freeSourceResult]);
  // The graph is plain, frozen data with nodes from both sources.
  assert.ok(Array.isArray(graph.nodes));
  assert.ok(Array.isArray(graph.edges));
  const sources = new Set(graph.nodes.map((node) => node.source));
  assert.ok(sources.has('source-0'), 'the vertical result is a source');
  assert.ok(sources.has('free-source'), 'the free-source set is a source');
  // The Gravatar handle/domain are correlatable nodes.
  const kinds = graph.nodes.map((node) => node.kind);
  assert.ok(kinds.includes('handle'));
  assert.ok(kinds.includes('person'));
});

// ── Banned-claim honesty ─────────────────────────────────────────────────────

test('the free-source result never leaks an invented identity or account claim', () => {
  const call = {
    source: 'gravatar',
    ok: true,
    data: {
      exists: true,
      profile: { displayName: 'Casey Morgan' },
    },
  };
  const rendered = `${FREE_SOURCE_NOTE}\n${call.data.profile.displayName}\n${GRAVATAR_EXISTS_LABEL}\n${GRAVATAR_MISS_LABEL}\n${HIBP_SOURCE_LABEL}\n${RDAP_SOURCE_LABEL}`.toLowerCase();
  for (const banned of [
    'is the same person',
    'same identity',
    'account found',
    'account confirmed',
    'identity confirmed',
    'is definitely',
    'proves the owner',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
  // The honesty markers are present instead.
  assert.match(FREE_SOURCE_NOTE, /never proof/i);
  assert.match(FREE_SOURCE_NOTE, /NOT reliably achievable from free sources/i);
  assert.match(GRAVATAR_EXISTS_LABEL, /not identity proof/i);
  assert.match(HIBP_SOURCE_LABEL, /HaveIBeenPwned/i);
});

// ── Cache behaviour: enrichment rides the cached result ──────────────────────

test('free-source enrichment is cached — a cache hit re-queries nothing', async (t) => {
  silenceConsole(t);
  const store = new Map();
  const cache = {
    get: (key) => store.get(key) ?? null,
    set: (key, data) => store.set(key, data),
    stats: () => ({ entries: store.size }),
    clear: () => store.clear(),
    size: () => store.size,
  };
  let fetchCalls = 0;
  const resolver = new OSINTResolver({ cache });
  // A transport that counts calls and answers HIBP + Gravatar faithfully.
  const fetchImpl = recordingFetch([], (url) => {
    fetchCalls++;
    return url.startsWith(HIBP_API_BASE_URL)
      ? jsonResponse(200, [{ Name: 'Adobe' }])
      : jsonResponse(200, { display_name: 'Casey Morgan' });
  });
  const context = {
    freeSources: { enabled: true, hibpApiKey: 'k'.repeat(32), fetchImpl },
  };

  // First lookup: cache miss → the handler runs → enrichment + one fetch pair.
  const first = await resolver.resolve({
    type: 'email',
    value: 'test@example.com',
    context,
  });
  assert.equal(first.success, true);
  assert.equal(first.source, undefined);
  assert.equal(first.freeSources.enabled, true);
  assert.equal(fetchCalls, 2, 'HIBP + Gravatar, once each');

  // Second lookup: cache hit → the enriched result is served, nothing re-queries.
  const second = await resolver.resolve({
    type: 'email',
    value: 'test@example.com',
    context,
  });
  assert.equal(second.success, true);
  assert.equal(second.source, 'cache');
  assert.equal(second.freeSources.enabled, true, 'the cached result carries the enrichment');
  assert.equal(fetchCalls, 2, 'a cache hit makes zero further network calls');
});

// ── Service-level surfacing + honesty pins ───────────────────────────────────

test('investigate surfaces labelled free-source findings and never an invented claim', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const fetchImpl = recordingFetch([], (url) =>
    url.startsWith(HIBP_API_BASE_URL)
      ? jsonResponse(200, [{ Name: 'Adobe' }])
      : jsonResponse(200, { display_name: 'Casey Morgan' }),
  );
  const service = new OSINTService({ fetchImpl });
  service.configureFreeSources({ enabled: true, hibpApiKey: 'k'.repeat(32) });

  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.freeSources?.enabled, true);
  // The workbench renders findings as label/value rows; the free-source rows
  // are labelled by source and kept apart from the deterministic facts.
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(labels.includes(HIBP_SOURCE_LABEL), 'HIBP row is source-labelled');
  assert.ok(
    labels.includes(GRAVATAR_EXISTS_LABEL),
    'Gravatar row is source-labelled',
  );
  assert.ok(labels.includes('Free-source limits'), 'the honest limits row renders');
  // The correlation graph rode along (deterministic, local).
  assert.ok(Array.isArray(result.freeSources.correlation?.nodes));

  // Banned-claim honesty: nothing rendered claims identity or account
  // existence, and no invented name/breach appears beyond what the source said.
  const rendered = `${result.findings
    .map((finding) => `${finding.label}: ${JSON.stringify(finding.value)}`)
    .join('\n')}\n${result.freeSources.note}`.toLowerCase();
  for (const banned of [
    'is the same person',
    'same identity',
    'account found',
    'account confirmed',
    'identity confirmed',
    'proves the owner',
    'verified owner',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
  // The source's own words are reported, labelled — not embellished.
  assert.ok(rendered.includes('adobe'), 'the breach name the source returned is reported');
  assert.ok(rendered.includes('casey morgan'), 'the self-declared name is reported as a signal');
});

test('a phone lookup with free sources queries HIBP for the number, labelled', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const fetchImpl = recordingFetch([], (url) => {
    assert.ok(url.startsWith(HIBP_API_BASE_URL), 'phone free sources hit HIBP only');
    return jsonResponse(200, [{ Name: 'Adobe' }]);
  });
  const service = new OSINTService({ fetchImpl });
  service.configureFreeSources({ enabled: true, hibpApiKey: 'k'.repeat(32) });
  const result = await service.investigate('+15125550123');
  assert.equal(result.success, true);
  assert.equal(result.freeSources?.enabled, true);
  assert.equal(result.freeSources.calls.length, 1, 'one source (HIBP) for a phone');
  assert.equal(result.freeSources.calls[0].source, 'hibp');
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(labels.includes(HIBP_SOURCE_LABEL));
});