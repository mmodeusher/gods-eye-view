import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OSINTService,
  createDefaultOSINTService,
} from './osintService.js';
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