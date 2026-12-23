import assert from 'node:assert/strict';
import test from 'node:test';

import { OSINTCache } from './osintCache.js';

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

test('cache entries survive a save/load round-trip', (t) => {
  const storage = fakeStorage(t);
  const cache = new OSINTCache();
  cache.set('phone:+15125550123', { isValid: true }, { tags: ['phone'] });
  cache.set('geo:ac:512', { city: 'Austin' });

  // A second instance loads the same storage: entries must come back whole.
  const reopened = new OSINTCache();
  assert.equal(reopened.get('phone:+15125550123').isValid, true);
  assert.deepEqual(reopened.get('geo:ac:512'), { city: 'Austin' });
  assert.deepEqual(reopened.keys().sort(), [
    'geo:ac:512',
    'phone:+15125550123',
  ]);
  assert.equal(reopened.has('geo:ac:512'), true);

  // The persisted payload is an array of [key, entry] pairs — the same
  // shape AnnotationPersistence writes — not a keyed object.
  const payload = JSON.parse(storage.get('gev_osint_cache'));
  assert.ok(Array.isArray(payload));
  assert.deepEqual(
    payload.map(([key]) => key).sort(),
    ['geo:ac:512', 'phone:+15125550123'],
  );
});

test('maxSize eviction keeps the cache bounded', (t) => {
  fakeStorage(t);
  const cache = new OSINTCache({ maxSize: 2 });
  cache.set('a', 1);
  // Backdate the oldest entry so eviction order is deterministic.
  cache._cache.get('a').timestamp -= 1000;
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.size(), 2);
  assert.equal(cache.get('a'), null);
  assert.equal(cache.get('b'), 2);
  assert.equal(cache.get('c'), 3);
});

test('expired entries are not loaded from storage', (t) => {
  fakeStorage(t, {
    gev_osint_cache: JSON.stringify([
      ['fresh', { data: 'kept', timestamp: Date.now(), ttl: 60000, tags: [] }],
      [
        'stale',
        {
          data: 'dropped',
          timestamp: Date.now() - 120000,
          ttl: 1000,
          tags: [],
        },
      ],
    ]),
  });
  const cache = new OSINTCache();
  assert.equal(cache.get('fresh'), 'kept');
  assert.equal(cache.get('stale'), null);
});

test('get() drops an entry once its TTL has passed', (t) => {
  fakeStorage(t);
  const cache = new OSINTCache();
  cache.set('short-lived', 'data', { ttl: 60000 });
  // Move the entry's timestamp into the past instead of waiting out the TTL.
  cache._cache.get('short-lived').timestamp -= 120000;
  assert.equal(cache.get('short-lived'), null);
  // has() is falsy (not necessarily strictly false) for expired entries.
  assert.ok(!cache.has('short-lived'));
});

test('a malformed storage payload clears the cache instead of throwing', (t) => {
  // The pre-fix writer stored a keyed object; a reader must recover,
  // warn, and not take the process down.
  fakeStorage(t, { gev_osint_cache: '{"phone:+15125550123":{"data":1}}' });
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  t.after(() => {
    console.warn = original;
  });
  const cache = new OSINTCache();
  assert.equal(cache.size(), 0);
  assert.ok(
    warnings.some(([message]) =>
      String(message).includes('[OSINTCache] Failed to load'),
    ),
  );
});

test('a legacy-format payload is dropped once, not warned about forever', (t) => {
  // The pre-hardening saver wrote a keyed object. The loader treats it as
  // empty and drops it, so the second load over the same storage finds
  // nothing to tolerate: one warning, not one per load.
  const storage = fakeStorage(t, {
    gev_osint_cache: '{"phone:+15125550123":{"data":1}}',
  });
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  t.after(() => {
    console.warn = original;
  });
  const cache = new OSINTCache();
  assert.equal(cache.size(), 0);
  assert.equal(
    storage.has('gev_osint_cache'),
    false,
    'the legacy payload is dropped from storage',
  );
  const reopened = new OSINTCache();
  assert.equal(reopened.size(), 0);
  assert.equal(
    warnings.length,
    1,
    'the legacy payload warns once, not on every load',
  );
  // A save after the tolerance writes the current pair format back.
  reopened.set('geo:ac:512', { city: 'Austin' });
  assert.ok(Array.isArray(JSON.parse(storage.get('gev_osint_cache'))));
});