import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createScraperAdapter,
  attachScraperFindings,
  SPOKEO_BASE_URL,
  SCRAPER_USER_AGENT,
  SCRAPER_SOURCES,
  SCRAPER_DELAY_MS,
  HANDLE_EXISTENCE_PLATFORMS,
  UNSUPPORTED_HANDLE_PLATFORMS,
  PEOPLE_SEARCH_AGGREGATORS,
  SCRAPERS_NOTE,
  SCRAPED_UNVERIFIED_LABEL,
  PEOPLE_SEARCH_ROW_LABEL,
} from './scraperAdapter.js';
import { extractEntities, buildEntityGraph } from './entityGraph.js';
import { resolveUsernameOSINT } from './username.js';
import { resolveCorrelationOSINT } from './correlate.js';
import { HANDLE_PLATFORMS } from './data/handlePlatforms.js';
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

// The fixtures below are synthetic: no real network, no real platforms, no
// real identities — invented placeholder values that pin the honest shape of
// each scraper's answers. Every test answers its own fetches (the repo's
// transport-stubbing idiom); `npm test` blocks the network anyway.

/** A recording fetch stub that answers by URL prefix. */
function recordingFetch(calls, responder) {
  return async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return responder(url, calls);
  };
}

/** An HTML response stub. */
function htmlResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  };
}

/** A stub answering the six verified handle-existence platforms. */
function existenceResponder(url) {
  if (url.startsWith('https://news.ycombinator.com/')) {
    return htmlResponse(200, 'No such user.');
  }
  return htmlResponse(404, '');
}

// ── Opt-in gating: OFF by construction ───────────────────────────────────────

test('attachScraperFindings leaves a result untouched while the switch is off', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const username = resolveUsernameOSINT('@casey_dev');
  const untouchedOff = await attachScraperFindings(username, {
    enabled: false,
    fetchImpl,
  });
  assert.equal(untouchedOff.scrapers, undefined);
  // An absent config means OFF too.
  const untouchedAbsent = await attachScraperFindings(
    resolveUsernameOSINT('@casey_dev'),
    {},
  );
  assert.equal(untouchedAbsent.scrapers, undefined);
  assert.equal(fetchCalls, 0, 'zero network calls while off');
});

test('the scraper layer never fetches for an out-of-scope kind', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls++;
    throw new Error('no fetch for this kind');
  };
  const email = { type: 'email', normalized: 'test@example.com', success: true };
  const result = await attachScraperFindings(email, { enabled: true, fetchImpl });
  assert.equal(result.scrapers, undefined);
  assert.equal(fetchCalls, 0);
});

// ── Handle-existence: honest absence for unverified platforms ────────────────

test('a platform without a verified signal is not queried — zero network calls', async () => {
  let fetchCalls = 0;
  const adapter = createScraperAdapter({
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('must not fetch an unverified platform');
    },
  });
  const rejected = await adapter.handleExists('x', 'casey_dev');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.notQueried, true);
  assert.equal(rejected.url, null);
  assert.match(rejected.error, /no honest existence signal/i);
  assert.equal(fetchCalls, 0, 'an unverified platform is never queried');

  const unknown = await adapter.handleExists('not-a-platform', 'casey_dev');
  assert.equal(unknown.notQueried, true);
  assert.equal(fetchCalls, 0);

  const noHandle = await adapter.handleExists('github', '   ');
  assert.equal(noHandle.notQueried, true);
  assert.equal(fetchCalls, 0);
});

// ── Handle-existence: verified platforms read honestly ───────────────────────

test('GitHub 404 is a definitive "no page served", never proof of absence', async () => {
  const calls = [];
  const adapter = createScraperAdapter({
    fetchImpl: recordingFetch(calls, () => htmlResponse(404, '')),
  });
  const result = await adapter.handleExists('github', 'casey_dev');
  assert.equal(result.ok, true, 'a 404 is a definitive reading, not an error');
  assert.equal(result.source, SCRAPER_SOURCES.HANDLE_EXISTENCE);
  assert.equal(result.platform, 'github');
  assert.equal(result.name, 'GitHub');
  assert.equal(result.url, 'https://github.com/casey_dev');
  assert.equal(result.status, 404);
  assert.equal(result.data.served, false);
  assert.equal(result.data.signal, 'not-served');
  assert.match(result.data.caveat, /NOT proof no account exists/i);
  assert.match(result.data.caveat, /scraped, unverified/i);
  assert.equal(calls.length, 1, 'one call per platform per lookup');
  assert.equal(calls[0].headers['User-Agent'], SCRAPER_USER_AGENT);
});

test('GitHub 200 is "page served", never account confirmation', async () => {
  const calls = [];
  const adapter = createScraperAdapter({
    fetchImpl: recordingFetch(calls, () => htmlResponse(200, '<html></html>')),
  });
  const result = await adapter.handleExists('github', 'casey_dev');
  assert.equal(result.ok, true);
  assert.equal(result.data.served, true);
  assert.equal(result.data.signal, 'served-unverified');
  assert.match(result.data.caveat, /NOT proof an account exists/i);
  assert.match(result.data.caveat, /soft-200/i);
  assert.match(result.data.caveat, /scraped, unverified/i);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['User-Agent'], SCRAPER_USER_AGENT);
});

test('Hacker News content marker reads absence honestly', async () => {
  const absent = createScraperAdapter({
    fetchImpl: async () => htmlResponse(200, 'No such user.'),
  });
  const miss = await absent.handleExists('hackernews', 'casey_dev');
  assert.equal(miss.ok, true);
  assert.equal(miss.data.served, false);
  assert.match(miss.data.caveat, /absence marker/i);

  const present = createScraperAdapter({
    fetchImpl: async () =>
      htmlResponse(200, '<html><title>casey_dev</title></html>'),
  });
  const hit = await present.handleExists('hackernews', 'casey_dev');
  assert.equal(hit.ok, true);
  assert.equal(hit.data.served, true);
  assert.equal(hit.data.signal, 'served-unverified');
});

test('scraper calls degrade offline and report rate limits honestly', async () => {
  const offline = createScraperAdapter({
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  const down = await offline.handleExists('github', 'casey_dev');
  assert.equal(down.ok, false);
  assert.equal(down.offline, true);

  const limited = createScraperAdapter({
    fetchImpl: async () => htmlResponse(429, ''),
  });
  const throttled = await limited.handleExists('github', 'casey_dev');
  assert.equal(throttled.ok, false);
  assert.equal(throttled.status, 429);
  assert.match(throttled.error, /rate limit/i);

  const blocked = createScraperAdapter({
    fetchImpl: async () => htmlResponse(403, ''),
  });
  const denied = await blocked.handleExists('github', 'casey_dev');
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.match(denied.error, /blocked/i);
});

test('the sweep is sequential, in platform order, with a per-lookup delay', async () => {
  assert.equal(SCRAPER_DELAY_MS, 400, 'the honest resting gap');
  const calls = [];
  const username = resolveUsernameOSINT('@casey_dev');
  const started = Date.now();
  const enriched = await attachScraperFindings(username, {
    enabled: true,
    delayMs: 30,
    fetchImpl: recordingFetch(calls, existenceResponder),
  });
  const elapsed = Date.now() - started;
  assert.equal(enriched.scrapers.enabled, true);
  assert.equal(
    enriched.scrapers.handleChecks.length,
    HANDLE_EXISTENCE_PLATFORMS.length,
    'one check per verified platform',
  );
  assert.deepEqual(
    enriched.scrapers.handleChecks.map((check) => check.platform),
    HANDLE_EXISTENCE_PLATFORMS.map((platform) => platform.id),
    'sequential, in table order — no bursts',
  );
  assert.ok(
    elapsed >= 120,
    `the per-lookup delay ran between calls (elapsed ${elapsed}ms)`,
  );
  assert.equal(enriched.scrapers.note, SCRAPERS_NOTE);
});

// ── People-search: page-level facts, honestly labelled ───────────────────────

test('people-search extracts page-level facts and identifies the app', async () => {
  const calls = [];
  const adapter = createScraperAdapter({
    fetchImpl: recordingFetch(calls, () =>
      htmlResponse(
        200,
        '<html><head><title>Casey Morgan (463 matches): Phone Number, Email, Address - Spokeo</title>' +
          '<script type="application/ld+json">{"@type":"WebSite"}</script>' +
          '</head><body></body></html>',
      ),
    ),
  });
  const result = await adapter.personSearch('Casey Morgan');
  assert.equal(result.ok, true);
  assert.equal(result.source, SCRAPER_SOURCES.PEOPLE_SEARCH);
  assert.equal(result.aggregator, 'spokeo');
  assert.equal(result.url, `${SPOKEO_BASE_URL}/Casey-Morgan`);
  assert.equal(result.data.served, true);
  assert.equal(result.data.queryEcho, 'Casey Morgan');
  assert.equal(result.data.matchCount, 463);
  assert.ok(result.data.schemaTypes.includes('website'));
  assert.match(result.data.caveat, /page-level facts only/i);
  assert.equal(calls.length, 1, 'one search per lookup — never bulk');
  assert.equal(calls[0].headers['User-Agent'], SCRAPER_USER_AGENT);
});

test('people-search reports a block honestly (403, challenge-on-200) and offline', async () => {
  const blocked = createScraperAdapter({
    fetchImpl: async () => htmlResponse(403, ''),
  });
  const denied = await blocked.personSearch('Casey Morgan');
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.match(denied.error, /blocked/i);

  const challenged = createScraperAdapter({
    fetchImpl: async () =>
      htmlResponse(200, '<html><title>Just a moment...</title></html>'),
  });
  const walled = await challenged.personSearch('Casey Morgan');
  assert.equal(walled.ok, false, 'a challenge on a 200 is a block, not data');
  assert.match(walled.error, /anti-bot challenge/i);

  const offline = createScraperAdapter({
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  const down = await offline.personSearch('Casey Morgan');
  assert.equal(down.ok, false);
  assert.equal(down.offline, true);

  const noName = createScraperAdapter({
    fetchImpl: async () => {
      throw new Error('must not fetch without a name');
    },
  });
  const empty = await noName.personSearch('  ');
  assert.equal(empty.notQueried, true);
  assert.match(empty.error, /nothing queried/i);
});

test('the people-search table states the honest buildable verdicts', () => {
  const spokeo = PEOPLE_SEARCH_AGGREGATORS.find((a) => a.id === 'spokeo');
  assert.equal(spokeo.buildable, true);
  assert.match(spokeo.caveat, /page-level facts only/i);
  const unbuildable = PEOPLE_SEARCH_AGGREGATORS.filter((a) => !a.buildable);
  assert.ok(unbuildable.length >= 5, 'the rejected aggregators are in the data');
  for (const aggregator of unbuildable) {
    assert.match(aggregator.observation, /challenge|403|ambiguous/i);
  }
});

// ── Correlation wiring: scraper findings flow into the graph ─────────────────

test('entityGraph extracts the echoed name from a scraper set, and nothing else', () => {
  const scraperResult = {
    type: 'scraper',
    input: 'Casey Morgan was seen near the depot',
    sourceId: 'scraper',
    calls: [
      {
        source: 'handle-existence',
        ok: true,
        platform: 'github',
        data: { served: true, signal: 'served-unverified' },
      },
      {
        source: 'people-search',
        ok: true,
        data: { served: true, queryEcho: 'Casey Morgan', matchCount: 463 },
      },
    ],
  };
  const entities = extractEntities(scraperResult, 'scraper');
  assert.equal(entities.length, 1, 'handle-existence contributes no entity');
  assert.equal(entities[0].kind, 'person');
  assert.equal(entities[0].label, 'Casey Morgan');
  assert.equal(entities[0].field, 'peopleSearch.queryEcho');

  const failed = {
    type: 'scraper',
    calls: [{ source: 'people-search', ok: false, offline: true }],
  };
  assert.deepEqual(extractEntities(failed, 'scraper'), []);
});

test('buildEntityGraph correlates a scraper echo against the vertical findings', () => {
  const correlation = resolveCorrelationOSINT(
    'Casey Morgan was seen near the depot',
  );
  const scraperResult = {
    type: 'scraper',
    input: 'Casey Morgan was seen near the depot',
    sourceId: 'scraper',
    calls: [
      {
        source: 'people-search',
        ok: true,
        data: { served: true, queryEcho: 'Casey Morgan' },
      },
    ],
  };
  const graph = buildEntityGraph([correlation, scraperResult]);
  assert.ok(Array.isArray(graph.nodes));
  const sources = new Set(graph.nodes.map((node) => node.source));
  assert.ok(sources.has('source-0'), 'the vertical result is a source');
  assert.ok(sources.has('scraper'), 'the scraper set is a source');
  const persons = graph.nodes.filter((node) => node.kind === 'person');
  assert.ok(persons.length >= 2, 'the name appears in both sources');
  // The co-mention edge is low-confidence: co-occurrence is never identity.
  const coMentions = graph.edges.filter(
    (edge) => edge.kind === 'co-mentioned-name',
  );
  assert.ok(coMentions.length >= 1);
  for (const edge of coMentions) {
    assert.equal(edge.confidence, 'low');
    assert.match(edge.reason, /co-mention is not identity/i);
  }
});

// ── Banned-claim honesty ─────────────────────────────────────────────────────

test('the scraper surface never leaks an invented identity or account claim', () => {
  const rendered = `${SCRAPERS_NOTE}\n${SCRAPED_UNVERIFIED_LABEL}\n${PEOPLE_SEARCH_ROW_LABEL}`.toLowerCase();
  for (const banned of [
    'is the same person',
    'same identity',
    'account found',
    'account confirmed',
    'identity confirmed',
    'is definitely',
    'proves the owner',
    'verified owner',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
  // The honesty markers are present instead.
  assert.match(SCRAPERS_NOTE, /never proof/i);
  assert.match(SCRAPERS_NOTE, /Terms of Service/i);
  assert.match(SCRAPERS_NOTE, /fragile/i);
  assert.match(SCRAPED_UNVERIFIED_LABEL, /scraped, unverified/i);
  assert.match(PEOPLE_SEARCH_ROW_LABEL, /scraped, unverified/i);
  assert.match(PEOPLE_SEARCH_ROW_LABEL, /people-search aggregator/i);
});

// ── Cache behaviour: enrichment rides the cached result ──────────────────────

test('scraper enrichment is cached — a cache hit re-queries nothing', async (t) => {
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
  const fetchImpl = recordingFetch([], (url) => {
    fetchCalls++;
    return existenceResponder(url);
  });
  const context = { scrapers: { enabled: true, delayMs: 0, fetchImpl } };

  const first = await resolver.resolve({
    type: 'username',
    value: '@casey_dev',
    context,
  });
  assert.equal(first.success, true);
  assert.equal(first.source, undefined);
  assert.equal(first.scrapers.enabled, true);
  assert.equal(fetchCalls, HANDLE_EXISTENCE_PLATFORMS.length);

  const second = await resolver.resolve({
    type: 'username',
    value: '@casey_dev',
    context,
  });
  assert.equal(second.success, true);
  assert.equal(second.source, 'cache');
  assert.equal(second.scrapers.enabled, true, 'the cached result carries the enrichment');
  assert.equal(fetchCalls, HANDLE_EXISTENCE_PLATFORMS.length, 'a cache hit makes zero further network calls');
});

// ── Service-level surfacing + honesty pins ───────────────────────────────────

test('investigate surfaces labelled scraper findings and never an invented claim', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const fetchImpl = recordingFetch([], existenceResponder);
  const service = new OSINTService({ fetchImpl });
  service.configureScrapers({ enabled: true });

  const result = await service.investigate('@casey_dev');
  assert.equal(result.success, true);
  assert.equal(result.scrapers?.enabled, true);
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(
    labels.includes('GitHub — scraped, unverified'),
    'the GitHub row is source-labelled',
  );
  assert.ok(labels.includes('Hacker News — scraped, unverified'));
  assert.ok(labels.includes('Scraper scope'), 'the honest scope row renders');
  assert.ok(labels.includes('Scraper limits'), 'the honest limits row renders');
  // The correlation graph rode along (deterministic, local).
  assert.ok(Array.isArray(result.scrapers.correlation?.nodes));

  const rendered = `${result.findings
    .map((finding) => `${finding.label}: ${JSON.stringify(finding.value)}`)
    .join('\n')}\n${result.scrapers.note}`.toLowerCase();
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
  // The scope row states what was and was not checked, honestly.
  const scope = result.findings.find((f) => f.label === 'Scraper scope');
  assert.match(
    scope.value,
    new RegExp(`${HANDLE_EXISTENCE_PLATFORMS.length} of ${HANDLE_PLATFORMS.length}`),
  );
});

test('a username lookup with scrapers off makes zero calls', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const fetchImpl = async () => {
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  const service = new OSINTService({ fetchImpl });
  const result = await service.investigate('@casey_dev');
  assert.equal(result.success, true);
  assert.equal(result.scrapers, undefined);
});

test('a correlation lookup runs one people-search for the first name-like token', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const fetchImpl = recordingFetch(calls, () =>
    htmlResponse(
      200,
      '<html><head><title>Casey Morgan (2 matches): Phone Number, Email, Address - Spokeo</title></head><body></body></html>',
    ),
  );
  const service = new OSINTService({ fetchImpl });
  service.configureScrapers({ enabled: true });
  const result = await service.investigate(
    'Casey Morgan was seen near the depot',
  );
  assert.equal(result.success, true);
  assert.equal(result.scrapers?.enabled, true);
  assert.equal(calls.length, 1, 'one search per lookup — never bulk');
  assert.equal(result.scrapers.peopleSearch.ok, true);
  assert.equal(result.scrapers.peopleSearch.data.queryEcho, 'Casey Morgan');
  const labels = result.findings.map((finding) => finding.label);
  assert.ok(labels.includes(PEOPLE_SEARCH_ROW_LABEL));
  const rendered = `${result.findings
    .map((finding) => `${finding.label}: ${JSON.stringify(finding.value)}`)
    .join('\n')}\n${result.scrapers.note}`.toLowerCase();
  for (const banned of [
    'is the same person',
    'account confirmed',
    'identity confirmed',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('a correlation lookup with no name-like token queries nothing', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const fetchImpl = async () => {
    throw new Error('no name-like token — nothing may fetch');
  };
  const service = new OSINTService({ fetchImpl });
  service.configureScrapers({ enabled: true });
  const result = await service.investigate(
    'test@example.com and github.com/casey_dev were both mentioned',
  );
  assert.equal(result.success, true);
  assert.equal(result.scrapers?.enabled, true);
  assert.equal(result.scrapers.peopleSearch.notQueried, true);
  assert.match(result.scrapers.peopleSearch.error, /nothing queried/i);
});