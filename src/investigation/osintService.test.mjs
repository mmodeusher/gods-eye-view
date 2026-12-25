import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OSINTService,
  createDefaultOSINTService,
  FREE_SOURCE_LIMITS_LABEL,
  SCRAPER_SCOPE_LABEL,
  SCRAPER_LIMITS_LABEL,
} from './osintService.js';
import { HIBP_SOURCE_LABEL } from './osint/freeSourceAdapter.js';
import { SCRAPED_UNVERIFIED_LABEL } from './osint/scraperAdapter.js';
import { CaseManager } from './caseManager.js';
import { AnnotationPersistence } from './annotationPersistence.js';
import { DEFAULT_MODEL } from './osint/ai/localModelClient.js';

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

/** A resolver stub answering with `outcome`; cache stats are inert. */
function stubResolver(outcome) {
  return {
    cache: { size: () => 0, stats: () => ({ entries: 0 }) },
    resolve: async () => outcome,
  };
}

test('cacheHits counts only lookups served from cache', async (t) => {
  fakeStorage(t);
  silenceConsole(t);

  // A fresh (uncached) successful lookup is not a cache hit.
  const fresh = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
  });
  await fresh.lookupPhoneNumber('+15125550123');
  let stats = fresh.getStats();
  assert.equal(stats.cacheHits, 0);
  assert.equal(stats.successfulLookups, 1);

  // A result the resolver served from cache counts as a hit.
  const cached = new OSINTService({
    resolver: stubResolver({
      success: true,
      type: 'phone',
      source: 'cache',
    }),
  });
  await cached.lookupPhoneNumber('+15125550123');
  stats = cached.getStats();
  assert.equal(stats.cacheHits, 1);
  assert.equal(stats.successfulLookups, 1);
});

test('failed lookups stay out of cacheHits', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService({
    resolver: stubResolver({
      success: false,
      type: 'phone',
      error: 'Invalid phone number: bad input',
    }),
  });
  await service.lookupPhoneNumber('not-a-phone');
  const stats = service.getStats();
  assert.equal(stats.cacheHits, 0);
  assert.equal(stats.successfulLookups, 0);
  assert.equal(stats.failedLookups, 1);
});

test('the dead enhancedCorrelatePhoneWithCase shim is gone', (t) => {
  fakeStorage(t);
  silenceConsole(t);
  // Instantiation with no options must keep working after the removal.
  const service = createDefaultOSINTService();
  assert.equal(typeof service.lookupPhoneNumber, 'function');
  assert.equal(typeof service.correlatePhoneWithCase, 'function');
  assert.equal(service.enhancedCorrelatePhoneWithCase, undefined);
  assert.equal('enhancedCorrelatePhoneWithCase' in service, false);
});

// ── Local-model AI wiring ────────────────────────────────────────────────────

/** A phone lookup result for the AI task tests. */
const PHONE_RESULT = {
  phoneNumber: '512-555-0123',
  parsed: { isValid: true, e164: '+15125550123', national: '512-555-0123' },
  geolocation: { areaCode: '512', city: 'Austin', state: 'TX' },
  carrier: { type: 'mobile' },
};

test('configureAi persists the endpoint and model, and a new service reads it back', (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  assert.deepEqual(service.getAiConfig(), {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen4:latest',
  });

  const configured = service.configureAi({
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'lm-studio-model',
  });
  assert.deepEqual(configured, {
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'lm-studio-model',
  });
  assert.deepEqual(JSON.parse(data.get('gev_osint_ai')), configured);

  // A service built after the choice starts from it.
  const reopened = createDefaultOSINTService();
  assert.deepEqual(reopened.getAiConfig(), configured);
});

test('getAiStatus reports present when the endpoint answers with models', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
    fetchImpl: async (url) => {
      assert.match(url, /\/models$/);
      return {
        ok: true,
        json: async () => ({ data: [{ id: 'qwen4:latest' }] }),
      };
    },
  });
  const presence = await service.getAiStatus();
  assert.deepEqual(presence, { status: 'present', models: ['qwen4:latest'] });
});

test('getAiStatus reports absent when nothing answers', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  const presence = await service.getAiStatus();
  assert.deepEqual(presence, { status: 'absent', models: [] });
});

test('AI tasks use the model when it answers and fall back deterministically when it does not', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const chatCalls = [];
  const service = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
    fetchImpl: async (url, init) => {
      if (url.endsWith('/chat/completions')) {
        chatCalls.push(JSON.parse(init.body));
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: 'A valid Austin number.' } }],
          }),
        };
      }
      throw new Error('no models here');
    },
  });

  const summary = await service.summarizeHits({
    kind: 'phone',
    result: PHONE_RESULT,
  });
  assert.equal(summary.ai, true);
  assert.equal(summary.text, 'A valid Austin number.');
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].model, 'qwen4:latest');

  // The same tasks with a dead endpoint answer deterministically, never throw.
  const offline = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  const fallback = await offline.summarizeHits({
    kind: 'phone',
    result: PHONE_RESULT,
  });
  assert.equal(fallback.ai, false);
  assert.match(fallback.text, /\+15125550123/);

  const classified = await offline.classifyInput('+15125550123');
  assert.equal(classified.kind, 'phone');
  assert.equal(classified.ai, false);

  const leads = await offline.suggestLeads({
    kind: 'phone',
    result: PHONE_RESULT,
  });
  assert.equal(leads.ai, false);
  assert.ok(Array.isArray(leads.data.leads));
  assert.ok(leads.data.leads.length > 0);

  const narrative = await offline.correlateEntities({
    entities: [],
    connections: [],
  });
  assert.equal(narrative.ai, false);

  const chat = await offline.chat({
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(chat.ok, false);
  assert.equal(chat.error.code, 'network');
});

// ── Project policy filter: decensored "-heretic" variants ────────────────────
// User decision (2026-12-23): a heretic model name in the config is never
// selected — the default takes its place and the reason is recorded.

test('a persisted heretic model is never selected and falls back to the default', (t) => {
  const data = fakeStorage(t, {
    gev_osint_ai: JSON.stringify({ model: 'qwen4-heretic:latest' }),
  });
  silenceConsole(t);
  const service = createDefaultOSINTService();
  assert.equal(service.getAiConfig().model, DEFAULT_MODEL);
  // Storage is normalized too, so the excluded name does not linger.
  assert.equal(JSON.parse(data.get('gev_osint_ai')).model, DEFAULT_MODEL);
});

test('configureAi refuses a heretic model name and keeps the default', (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const configured = service.configureAi({ model: 'qwen3-heretic:8b' });
  assert.equal(configured.model, DEFAULT_MODEL);
  assert.equal(JSON.parse(data.get('gev_osint_ai')).model, DEFAULT_MODEL);
});

// ── investigate(): kind detection + six-vertical routing (Phase 2) ───────────

/** A recording resolver that answers every lookup with `outcome`. */
function recordingResolver(outcome) {
  const requests = [];
  return {
    requests,
    cache: { size: () => 0, stats: () => ({ entries: 0 }) },
    resolve: async (params) => {
      requests.push(params);
      return typeof outcome === 'function' ? outcome(params) : outcome;
    },
  };
}

test('investigate detects kind and routes phone to the phone handler', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('512-555-0123');
  assert.equal(result.kind, 'phone');
  assert.equal(result.handler, 'phone');
  assert.equal(result.input, '512-555-0123');
  assert.equal(result.success, true);
  assert.equal(result.source, 'live');
  assert.equal(result.stub, false);
  assert.deepEqual(result.leads, []);
  assert.ok(
    result.findings.some(
      (finding) =>
        finding.label === 'Number' && finding.value === '+15125550123',
    ),
  );
  assert.ok(!Number.isNaN(Date.parse(result.timestamp)));
});

test('investigate routes every detected kind to its vertical handler', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const resolver = recordingResolver({
    success: true,
    type: 'phone',
    timestamp: '2026-12-23T00:00:00.000Z',
  });
  const service = new OSINTService({ resolver });
  const expectations = [
    ['512-555-0123', 'phone', 'phone'],
    ['someone@example.com', 'email', 'email'],
    ['@casey_dev', 'username', 'username'],
    ['example.com', 'domain', 'domain'],
    ['192.168.1.1', 'ip', 'ip'],
    ['https://example.com/x', 'url', 'domain'],
    ['IMG_1234.JPG', 'media', 'media'],
    ['just some words', 'text', 'correlation'],
  ];
  for (const [input, kind, handler] of expectations) {
    const result = await service.investigate(input);
    assert.equal(result.kind, kind, input);
    assert.equal(result.handler, handler, input);
    assert.equal(resolver.requests.at(-1).type, handler, input);
  }
});

test('the correlation vertical reports honestly through investigate (no fabricated claims)', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  // Correlation shipped its real engine in Phase 4: free text routes to
  // the correlation handler and comes back as a graph with evidence.
  const result = await service.investigate('call 512-555-0123 or email casey@example.com');
  assert.equal(result.kind, 'text');
  assert.equal(result.handler, 'correlation');
  assert.equal(result.success, true);
  assert.equal(result.stub, false);
  assert.ok(result.findings.length > 0);
  assert.match(result.note, /hypothesis engine/i);
  // No fabricated network or identity claims in the rendered result.
  const rendered = `${result.note}\n${result.findings
    .map((finding) => `${finding.label}: ${finding.value}`)
    .join('\n')}`.toLowerCase();
  for (const banned of [
    'is the same person',
    'same identity',
    'account found',
    'account confirmed',
    'identity confirmed',
    'verified',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }

  // Media: a filename-only reference stays an honest stub — the EXIF
  // pipeline is real for bytes input (pinned in media.test.mjs).
  const media = await service.investigate('IMG_1234.JPG');
  assert.equal(media.kind, 'media');
  assert.equal(media.success, false);
  assert.equal(media.stub, true);
  assert.deepEqual(media.findings, []);
  assert.match(media.note, /bytes/i);
  for (const banned of ['geolocation', 'carrier', 'connections', 'summary']) {
    assert.equal(media[banned], undefined, banned);
  }
});

test('investigate reports email findings from bundled data, no network claims', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('casey.reads@gmail.com');
  assert.equal(result.kind, 'email');
  assert.equal(result.handler, 'email');
  assert.equal(result.success, true);
  assert.equal(result.stub, false);
  const facts = Object.fromEntries(
    result.findings.map((finding) => [finding.label, finding.value]),
  );
  assert.equal(facts['Email'], 'casey.reads@gmail.com');
  assert.equal(facts['Provider'], 'Google (Gmail)');
  assert.equal(facts['Account type'], 'Public mailbox provider');
  // Role/disposable/plus findings only appear when the data says so.
  assert.equal(facts['Role mailbox'], undefined);
  assert.equal(facts['Disposable-domain hint'], undefined);
  // No fabricated network claims: the note states what was NOT performed.
  assert.match(result.note, /never automatic|not performed/i);
  const rendered = `${result.note}\n${result.findings
    .map((finding) => `${finding.label}: ${finding.value}`)
    .join('\n')}`.toLowerCase();
  for (const banned of [
    'delivered',
    'breached',
    'mailbox confirmed',
    'mx record checked',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('investigate reports an unknown email domain as structural only', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('casey@acme-corp.example');
  assert.equal(result.kind, 'email');
  assert.equal(result.success, true);
  const facts = Object.fromEntries(
    result.findings.map((finding) => [finding.label, finding.value]),
  );
  assert.equal(facts['Provider'], undefined);
  assert.equal(
    facts['Account type'],
    'Custom domain (ownership unknown offline)',
  );
});

test('investigate reports username platform templates without existence claims', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('@casey_dev');
  assert.equal(result.kind, 'username');
  assert.equal(result.handler, 'username');
  assert.equal(result.success, true);
  assert.equal(result.stub, false);
  const facts = Object.fromEntries(
    result.findings.map((finding) => [finding.label, finding.value]),
  );
  assert.equal(facts['Handle'], 'casey_dev');
  assert.ok(facts['Bundled platform templates'] > 0);
  assert.match(facts['Plausible for this handle'], /of \d+ platforms/);
  // No fabricated network claims: the note says the templates are
  // unverified and the app never checks account existence.
  assert.match(result.note, /unverified/i);
  assert.match(result.note, /claims whether an account exists/i);
  const rendered = `${result.note}\n${result.findings
    .map((finding) => `${finding.label}: ${finding.value}`)
    .join('\n')}`.toLowerCase();
  for (const banned of [
    'account found',
    'account confirmed',
    'profile verified',
    'checked manually',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('investigate exposes the platform templates the username vertical produced', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('@casey_dev');
  assert.equal(result.kind, 'username');
  // The templates ride the result as the UI-consumption payload the flat
  // findings rows cannot render: display-only URL hints, never checked.
  assert.ok(Array.isArray(result.platforms), 'the templates ride the result');
  assert.equal(
    result.platforms.length,
    result.findings.find(
      (finding) => finding.label === 'Bundled platform templates',
    ).value,
    'one template per bundled platform',
  );
  const platform = result.platforms[0];
  assert.ok(typeof platform.id === 'string' && platform.id);
  assert.ok(typeof platform.name === 'string' && platform.name);
  assert.ok(
    platform.url.includes('casey_dev'),
    'the template carries the handle',
  );
  assert.equal(typeof platform.plausible, 'boolean');
  // Other kinds carry neither payload.
  const phone = await service.investigate('512-555-0123');
  assert.equal(phone.platforms, undefined);
  assert.equal(phone.correlation, undefined);
});

test('investigate exposes the correlation graph the text vertical produced', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate(
    'call 512-555-0123 or email casey@example.com',
  );
  assert.equal(result.kind, 'text');
  assert.ok(result.correlation, 'the graph rides the result');
  assert.ok(Array.isArray(result.correlation.nodes));
  assert.ok(Array.isArray(result.correlation.edges));
  assert.ok(Array.isArray(result.correlation.pivots));
  assert.ok(Array.isArray(result.correlation.caseMatches));
  // The workbench runs one input: one source, so the graph honestly holds
  // the extracted entities and no cross-source correlations, pivots or
  // case matches — the UI renders what is there, nothing invented.
  assert.ok(result.correlation.nodes.length > 0);
  assert.equal(result.correlation.edges.length, 0);
  assert.equal(result.correlation.pivots.length, 0);
  assert.equal(result.correlation.caseMatches.length, 0);
  // Other kinds carry neither payload.
  const email = await service.investigate('casey@example.com');
  assert.equal(email.platforms, undefined);
  assert.equal(email.correlation, undefined);
});

test('investigate reports domain/IP structural findings with the opt-in switch off', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('192.168.1.1');
  assert.equal(result.kind, 'ip');
  assert.equal(result.success, true);
  // Real structural analysis — no stub flag, no network claims.
  assert.equal(result.stub, false);
  const facts = Object.fromEntries(
    result.findings.map((finding) => [finding.label, finding.value]),
  );
  assert.equal(facts['Structure'], 'ipv4');
  assert.equal(facts['Address class'], 'private');
  assert.equal(facts['Private'], true);
  // The honest note says network lookups are disabled, and no network
  // finding is rendered.
  assert.match(result.note, /network lookups.*disabled/i);
  assert.equal(facts['Network lookups (opt-in)'], undefined);
  assert.equal(facts['RDAP lookup'], undefined);
});

test('configureNetwork persists the opt-in choice and a new service reads it back', (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  // OFF by default — the honest resting state.
  assert.deepEqual(service.getNetworkStatus(), { enabled: false });

  const enabled = service.configureNetwork({ enabled: true });
  assert.deepEqual(enabled, { enabled: true });
  assert.deepEqual(JSON.parse(data.get('gev_osint_network')), {
    enabled: true,
  });

  // A service built after the opt-in starts from it.
  const reopened = createDefaultOSINTService();
  assert.deepEqual(reopened.getNetworkStatus(), { enabled: true });

  // Turning it off again is symmetric.
  assert.deepEqual(reopened.configureNetwork({ enabled: false }), {
    enabled: false,
  });
  assert.deepEqual(JSON.parse(data.get('gev_osint_network')), {
    enabled: false,
  });
});

test('an opted-in domain investigation labels network-sourced findings by source', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const calls = [];
  const service = new OSINTService({
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.startsWith('https://rdap.org/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            handle: 'EXAMPLE-1234',
            ldhName: 'example.com',
            events: [
              {
                eventAction: 'registration',
                eventDate: '1995-08-14T04:00:00Z',
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          Status: 0,
          Answer: [
            { name: 'example.com', type: 1, TTL: 300, data: '93.184.216.34' },
          ],
        }),
      };
    },
  });
  service.configureNetwork({ enabled: true });
  const result = await service.investigate('example.com');
  assert.equal(result.success, true);
  assert.equal(result.stub, false);
  // One RDAP + one DNS-over-HTTPS call, sequential — no bursts.
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^https:\/\/rdap\.org\/domain\/example\.com$/);
  assert.match(
    calls[1],
    /^https:\/\/dns\.google\/resolve\?name=example\.com&type=A$/,
  );
  const facts = Object.fromEntries(
    result.findings.map((finding) => [finding.label, finding.value]),
  );
  // Local facts and network-sourced facts are both present, labelled.
  assert.equal(facts['Structure'], 'domain');
  assert.equal(facts['Public suffix'], 'com');
  assert.equal(facts['Registrable domain'], 'example.com');
  assert.match(facts['Network lookups (opt-in)'], /2\/2 succeeded/);
  assert.match(facts['RDAP lookup'], /handle EXAMPLE-1234, 1 event/);
  assert.equal(facts['DNS-over-HTTPS lookup'], '1 A record(s)');
});

test('an opted-in investigation degrades gracefully when the network is unreachable', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = new OSINTService({
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    },
  });
  service.configureNetwork({ enabled: true });
  const result = await service.investigate('example.com');
  // The local parts still render.
  assert.equal(result.success, true);
  const facts = Object.fromEntries(
    result.findings.map((finding) => [finding.label, finding.value]),
  );
  assert.equal(facts['Structure'], 'domain');
  assert.match(facts['Network lookups (opt-in)'], /0\/2 succeeded/);
  assert.equal(facts['RDAP lookup'], 'unavailable offline');
  assert.equal(facts['DNS-over-HTTPS lookup'], 'unavailable offline');
});

test('investigate counts cacheHits only for results served from cache', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const cached = new OSINTService({
    resolver: recordingResolver({
      success: true,
      type: 'domain',
      source: 'cache',
    }),
  });
  await cached.investigate('example.com');
  let stats = cached.getStats();
  assert.equal(stats.cacheHits, 1);
  assert.equal(stats.successfulLookups, 1);

  const fresh = new OSINTService({
    resolver: recordingResolver({ success: true, type: 'domain' }),
  });
  await fresh.investigate('example.com');
  stats = fresh.getStats();
  assert.equal(stats.cacheHits, 0);
  assert.equal(stats.successfulLookups, 1);
});

test('investigate stays deterministic unless withAi is set', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  let fetchCalls = 0;
  const service = new OSINTService({
    resolver: recordingResolver({ success: true, type: 'phone' }),
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('offline');
    },
  });

  const plain = await service.investigate('512-555-0123');
  assert.equal(fetchCalls, 0, 'a plain investigate must not reach the model');
  assert.equal(plain.summary, undefined);
  assert.deepEqual(plain.leads, []);

  const enriched = await service.investigate('512-555-0123', {
    withAi: true,
  });
  assert.ok(fetchCalls > 0);
  // No model answering: the deterministic fallbacks still fill the slots.
  assert.equal(enriched.summary.ai, false);
  assert.ok(typeof enriched.summary.text === 'string');
  assert.ok(Array.isArray(enriched.leads));
  assert.ok(enriched.leads.length > 0);
});

test('the explicit vertical wrappers force their handler regardless of shape', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const resolver = recordingResolver({
    success: false,
    type: 'email',
    stub: true,
    error: 'not yet implemented',
  });
  const service = new OSINTService({ resolver });
  // Phone-shaped input, but the wrapper names the vertical explicitly.
  await service.lookupEmail('+15125550123');
  assert.equal(resolver.requests.at(-1).type, 'email');
  await service.lookupUsername('example.com');
  assert.equal(resolver.requests.at(-1).type, 'username');
  await service.lookupDomainOrIp('192.168.1.1');
  assert.equal(resolver.requests.at(-1).type, 'ip');
  await service.analyzeMedia('notes.txt');
  assert.equal(resolver.requests.at(-1).type, 'media');
});

test('AI tasks use the default model when the config names a heretic variant', async (t) => {
  fakeStorage(t, {
    gev_osint_ai: JSON.stringify({ model: 'qwen4-heretic:latest' }),
  });
  silenceConsole(t);
  const chatCalls = [];
  const service = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
    fetchImpl: async (url, init) => {
      if (url.endsWith('/chat/completions')) {
        chatCalls.push(JSON.parse(init.body));
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: 'A valid Austin number.' } }],
          }),
        };
      }
      throw new Error('no models here');
    },
  });
  const summary = await service.summarizeHits({
    kind: 'phone',
    result: PHONE_RESULT,
  });
  assert.equal(summary.ai, true);
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].model, DEFAULT_MODEL);
});

// ── Phase 3: real case matching wired through the service ────────────────────

test('service phone case matching uses the injected case backends', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const service = new OSINTService({
    resolver: stubResolver({ success: true, type: 'phone' }),
    caseManager,
    annotationPersistence,
  });

  const exactCase = caseManager.createCase('Exact case');
  const partialCase = caseManager.createCase('Partial case');
  const otherCase = caseManager.createCase('Unrelated case');
  const store = (caseId, annotationId, phoneNumber) => {
    annotationPersistence.persist(annotationId, {
      caseId,
      source: 'manual',
      metadata: { type: 'phone_osint', phoneNumber },
      isPersistent: true,
    });
    caseManager.addAnnotationToCase(caseId, annotationId);
  };
  store(exactCase.id, 'ann-1', '(512) 555-0123');
  store(partialCase.id, 'ann-2', '555-0123');
  store(otherCase.id, 'ann-3', '(212) 555-0100');

  // Same number, different format: exact match through the service.
  const matches = await service.findPhoneMatchesInCase(
    '+1 (512) 555-0123',
    exactCase.id,
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].annotationId, 'ann-1');
  assert.equal(matches[0].matchType, 'exact');

  // A different number: honest empty result.
  const none = await service.findPhoneMatchesInCase(
    '+15125559999',
    exactCase.id,
  );
  assert.deepEqual(none, []);

  // Across cases: ranked by best score, unrelated case omitted.
  const ranked = await service.findPhoneMatchesAcrossCases('+1 (512) 555-0123');
  assert.deepEqual(
    ranked.map((entry) => entry.caseId),
    [exactCase.id, partialCase.id],
  );
  assert.equal(ranked[0].bestScore, 1);
  assert.equal(ranked[1].bestScore, 0.5);
});

test('service phone case matching without backends is honestly empty', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  assert.deepEqual(
    await service.findPhoneMatchesInCase('+15125550123', 'x'),
    [],
  );
  assert.deepEqual(
    await service.findPhoneMatchesAcrossCases('+15125550123'),
    [],
  );
});

test("correlateWithCase resolves the case's annotations through the real stores", async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const service = new OSINTService({
    resolver: stubResolver({
      success: true,
      type: 'phone',
      parsed: {
        isValid: true,
        e164: '+15125550123',
        national: '(512) 555-0123',
      },
      geolocation: { areaCode: '512', city: 'Austin', state: 'TX' },
      carrier: { type: 'mobile' },
    }),
    caseManager,
    annotationPersistence,
  });

  const testCase = caseManager.createCase('Correlation case');
  const store = (annotationId, phoneNumber, geolocation) => {
    annotationPersistence.persist(annotationId, {
      caseId: testCase.id,
      source: 'osint',
      metadata: { type: 'phone_osint', phoneNumber, geolocation },
      isPersistent: true,
    });
    caseManager.addAnnotationToCase(testCase.id, annotationId);
  };
  // Same state and city as the number's area: both must correlate.
  store('ann-loc', '(212) 555-0100', { city: 'Austin', state: 'TX' });
  // A different state: it must not correlate.
  store('ann-other', '(305) 555-0100', { city: 'Miami', state: 'FL' });

  const result = await service.correlateWithCase('512-555-0123', testCase.id);
  assert.equal(result.success, true);
  assert.ok(
    result.correlations.some(
      (c) => c.type === 'state_match' && c.annotationId === 'ann-loc',
    ),
    "the matching annotation's state correlates",
  );
  assert.ok(
    result.correlations.some(
      (c) => c.type === 'city_match' && c.annotationId === 'ann-loc',
    ),
    "the matching annotation's city correlates",
  );
  assert.ok(
    !result.correlations.some((c) => c.annotationId === 'ann-other'),
    'a different-state annotation does not correlate',
  );
});

test('a case lookup persists an annotation the case reads back', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const service = new OSINTService({
    resolver: stubResolver({
      success: true,
      type: 'phone',
      parsed: {
        isValid: true,
        e164: '+13184697461',
        national: '(318) 469-7461',
      },
      geolocation: { areaCode: '318', city: 'Shreveport', state: 'LA' },
      carrier: { type: 'unknown' },
    }),
    caseManager,
    annotationPersistence,
  });

  const testCase = caseManager.createCase('Round trip');
  await service.lookupPhoneNumber('3184697461', {
    caseId: testCase.id,
    saveToCase: true,
  });

  // The annotation is stored with its case and metadata intact…
  const stored = [...annotationPersistence.getAll().entries()];
  assert.equal(stored.length, 1, 'one annotation was persisted');
  const [annotationId, extension] = stored[0];
  assert.equal(extension.caseId, testCase.id);
  assert.equal(extension.metadata.type, 'phone_osint');
  assert.equal(extension.metadata.phoneNumber, '3184697461');
  assert.equal(extension.metadata.geolocation.city, 'Shreveport');
  // …linked to the case…
  assert.ok(
    caseManager.getCase(testCase.id).annotationIds.includes(annotationId),
    'the case carries the annotation id',
  );
  // …and read back for the case.
  const readBack = await service.getPhoneOSINTForCase(testCase.id);
  assert.equal(readBack.length, 1);
  assert.equal(readBack[0].annotationId, annotationId);
  assert.equal(readBack[0].metadata.geolocation.state, 'LA');

  // A lookup that asks not to save persists nothing.
  await service.lookupPhoneNumber('2145551234', {
    caseId: testCase.id,
    saveToCase: false,
  });
  assert.equal(
    annotationPersistence.getAll().size,
    1,
    'saveToCase: false persists nothing',
  );
});

test('investigate withAi falls back to grounded phone templates when the model is absent', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  let fetchCalls = 0;
  const service = new OSINTService({
    resolver: stubResolver({
      success: true,
      type: 'phone',
      parsed: {
        isValid: true,
        e164: '+15125550123',
        national: '(512) 555-0123',
      },
      geolocation: { areaCode: '512', city: 'Austin', state: 'TX' },
      carrier: { type: 'mobile' },
    }),
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('Failed to fetch'); // aiStatus: absent
    },
  });

  const result = await service.investigate('+15125550123', { withAi: true });
  assert.ok(fetchCalls > 0, 'the model is attempted, then abandoned');
  assert.equal(result.summary.ai, false);
  assert.match(result.summary.text, /\+15125550123/);
  assert.match(result.summary.text, /Austin, TX/);
  // Grounded leads: carrier verification hint, no invented facts.
  assert.ok(result.leads.some((lead) => lead.includes('mobile')));
  for (const banned of ['Verizon', 'AT&T', 'T-Mobile', '@']) {
    assert.ok(
      !`${result.summary.text}\n${result.leads.join('\n')}`.includes(banned),
      `invented field leaked: ${banned}`,
    );
  }
});

// ── Investigation persistence: findings + graph into the case ────────────────
// The display/persistence polish pass: an investigation's findings and
// correlation graph persist into the ACTIVE case (the _savePhoneOSINTToCase
// discipline from b7d4fe5df), survive a reload, and re-display when the case
// is selected again — one case's findings never stand under another's.

test('a free-source investigation persists its findings and graph into the active case', async (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const fetchImpl = async (url) =>
    url.startsWith('https://haveibeenpwned.com/api/v3')
      ? { ok: true, status: 200, json: async () => [{ Name: 'Adobe' }] }
      : { ok: true, status: 200, json: async () => ({ display_name: 'Casey Morgan' }) };
  const service = new OSINTService({
    caseManager,
    annotationPersistence,
    fetchImpl,
  });
  service.configureFreeSources({ enabled: true, hibpApiKey: 'k'.repeat(32) });

  const testCase = caseManager.createCase('Free-source round trip');
  const result = await service.investigate('test@example.com');
  assert.equal(result.success, true);
  assert.equal(result.freeSources?.enabled, true);

  // The run's findings and graph persisted under the case…
  const stored = [...annotationPersistence.getAll().entries()];
  assert.equal(stored.length, 1, 'one annotation was persisted');
  const [annotationId, extension] = stored[0];
  assert.equal(extension.caseId, testCase.id);
  assert.equal(extension.metadata.type, 'osint_investigation');
  assert.equal(extension.metadata.kind, 'email');
  assert.equal(extension.metadata.input, 'test@example.com');
  assert.ok(
    extension.metadata.findings.some(
      (finding) => finding.label === HIBP_SOURCE_LABEL,
    ),
    'the HIBP row persisted source-labelled',
  );
  assert.ok(
    extension.metadata.findings.some(
      (finding) => finding.label === FREE_SOURCE_LIMITS_LABEL,
    ),
    'the honest limits row persisted',
  );
  assert.ok(
    Array.isArray(extension.metadata.correlation?.nodes) &&
      extension.metadata.correlation.nodes.length > 0,
    'the entity graph persisted',
  );
  assert.equal(extension.metadata.freeSource, true);
  assert.equal(extension.isPersistent, true);
  // …linked to the case…
  assert.ok(
    caseManager.getCase(testCase.id).annotationIds.includes(annotationId),
    'the case carries the annotation id',
  );
  // …read back for the case…
  const readBack = await service.getInvestigationsForCase(testCase.id);
  assert.equal(readBack.length, 1);
  assert.equal(readBack[0].annotationId, annotationId);
  // …and after a reload (a fresh persistence over the same storage).
  const reopened = new AnnotationPersistence(caseManager);
  const reopenedService = new OSINTService({
    caseManager,
    annotationPersistence: reopened,
  });
  const afterReload = await reopenedService.getInvestigationsForCase(
    testCase.id,
  );
  assert.equal(afterReload.length, 1, 'the findings survive a reload');
  assert.equal(
    afterReload[0].metadata.findings.length,
    extension.metadata.findings.length,
    'the stored findings come back intact',
  );
  // One case's findings never stand under another's.
  const otherCase = caseManager.createCase('Other case');
  assert.deepEqual(
    await service.getInvestigationsForCase(otherCase.id),
    [],
    'the other case has no findings of its own',
  );
  // A run that asks not to save persists nothing.
  await service.investigate('other@example.com', { saveToCase: false });
  assert.equal(
    annotationPersistence.getAll().size,
    1,
    'saveToCase: false persists nothing',
  );
  assert.ok(data.has('gev_osint_annotations'), 'the store was written');
});

test('a scraper investigation persists its labelled findings and graph into the active case', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const service = new OSINTService({
    resolver: stubResolver({
      success: true,
      type: 'username',
      timestamp: '2026-12-25T00:00:00.000Z',
      normalized: 'casey_dev',
      platformCount: 10,
      plausibleCount: 6,
      scrapers: {
        enabled: true,
        note: 'Scoped, opt-in scrapers only.',
        handleChecks: [
          {
            name: 'GitHub',
            platform: 'github',
            ok: true,
            data: { served: true },
          },
        ],
      },
    }),
    caseManager,
    annotationPersistence,
  });
  service.configureScrapers({ enabled: true });

  const testCase = caseManager.createCase('Scraper round trip');
  const result = await service.investigate('@casey_dev');
  assert.equal(result.success, true);
  assert.equal(result.scrapers?.enabled, true);

  const stored = [...annotationPersistence.getAll().entries()];
  assert.equal(stored.length, 1, 'one annotation was persisted');
  const [, extension] = stored[0];
  assert.equal(extension.caseId, testCase.id);
  assert.equal(extension.metadata.type, 'osint_investigation');
  assert.equal(extension.metadata.kind, 'username');
  const labels = extension.metadata.findings.map((f) => f.label);
  assert.ok(
    labels.includes(`GitHub — ${SCRAPED_UNVERIFIED_LABEL}`),
    'the handle-existence row persisted "scraped, unverified"',
  );
  assert.ok(labels.includes(SCRAPER_SCOPE_LABEL), 'the scope row persisted');
  assert.ok(labels.includes(SCRAPER_LIMITS_LABEL), 'the limits row persisted');
  assert.equal(extension.metadata.scraper, true);
  assert.ok(
    Array.isArray(extension.metadata.correlation?.nodes) &&
      extension.metadata.correlation.nodes.length > 0,
    'the entity graph persisted',
  );
  const readBack = await service.getInvestigationsForCase(testCase.id);
  assert.equal(readBack.length, 1);

  // Banned-claim honesty: the persisted rows claim nothing about identity
  // or account existence that the run did not say.
  const rendered = extension.metadata.findings
    .map((finding) => `${finding.label}: ${JSON.stringify(finding.value)}`)
    .join('\n')
    .toLowerCase();
  for (const banned of [
    'is the same person',
    'account found',
    'account confirmed',
    'identity confirmed',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('a correlation investigation persists its graph into the active case', async (t) => {
  fakeStorage(t);
  silenceConsole(t);
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const service = new OSINTService({
    caseManager,
    annotationPersistence,
  });
  const testCase = caseManager.createCase('Correlation round trip');
  const result = await service.investigate(
    'call 512-555-0123 or email casey@example.com',
  );
  assert.equal(result.success, true);
  assert.ok(result.correlation, 'the vertical produced its graph');

  const stored = [...annotationPersistence.getAll().entries()];
  assert.equal(stored.length, 1, 'one annotation was persisted');
  const [, extension] = stored[0];
  assert.equal(extension.caseId, testCase.id);
  assert.equal(extension.metadata.type, 'osint_investigation');
  assert.equal(extension.metadata.kind, 'text');
  assert.ok(
    Array.isArray(extension.metadata.correlation?.nodes) &&
      extension.metadata.correlation.nodes.length > 0,
    'the entity graph persisted',
  );
  const readBack = await service.getInvestigationsForCase(testCase.id);
  assert.equal(readBack.length, 1);
});

test('an investigation without case backends persists nothing', async (t) => {
  const data = fakeStorage(t);
  silenceConsole(t);
  const service = createDefaultOSINTService();
  const result = await service.investigate('casey@example.com');
  assert.equal(result.success, true);
  assert.equal(
    data.has('gev_osint_annotations'),
    false,
    'no annotation store is written without backends',
  );
  // Without the reader, the honest answer is an empty list.
  assert.deepEqual(await service.getInvestigationsForCase('x'), []);
});
