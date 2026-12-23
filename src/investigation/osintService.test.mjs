import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OSINTService,
  createDefaultOSINTService,
} from './osintService.js';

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