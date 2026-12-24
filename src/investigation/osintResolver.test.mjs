import assert from 'node:assert/strict';
import test from 'node:test';

import { OSINTResolver } from './osintResolver.js';
import { OSINTCache, CACHE_TTL } from './osintCache.js';

/** A resolver with an in-memory cache (no localStorage) and quiet tracing. */
function quietResolver(t) {
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  t.after(() => Object.assign(console, original));
  return new OSINTResolver({
    cache: new OSINTCache({ useStorage: false }),
  });
}

// ── Handler registration ─────────────────────────────────────────────────────

test('the six verticals plus the legacy types all have handlers', (t) => {
  const resolver = quietResolver(t);
  for (const type of [
    'phone',
    'phone-correlation',
    'geolocation',
    'identity',
    'cctv',
    'email',
    'username',
    'domain',
    'ip',
    'media',
    'correlation',
  ]) {
    assert.ok(resolver._handlers.has(type), `${type} has no handler`);
  }
});

test('an unregistered type fails honestly', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({ type: 'banana', value: 'x' });
  assert.equal(result.success, false);
  assert.match(result.error, /No handler registered/);
});

// ── Routing per kind ─────────────────────────────────────────────────────────

test('email routing reaches the offline-first email vertical', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({
    type: 'email',
    value: 'someone@example.com',
  });
  assert.equal(result.success, true);
  assert.equal(result.type, 'email');
  // Real analysis, not a stub: no stub flag, no fabricated data.
  assert.equal(result.stub, undefined);
  assert.equal(result.provider, null);
  assert.equal(result.accountType, 'custom-domain');
  assert.match(result.note, /offline/i);
});

test('username routing reaches the offline-first username vertical', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({
    type: 'username',
    value: '@casey_dev',
  });
  assert.equal(result.success, true);
  assert.equal(result.stub, undefined);
  assert.equal(result.normalized, 'casey_dev');
  assert.ok(result.platformCount > 0);
  // Display-only templates: the note says the list is unverified.
  assert.match(result.note, /unverified/i);
});

test('a successful username lookup is cached and served from cache', async (t) => {
  const resolver = quietResolver(t);
  const first = await resolver.resolve({
    type: 'username',
    value: '@casey_dev',
  });
  assert.equal(first.source, undefined);

  const entry = resolver.cache._cache.get('username:@casey_dev');
  assert.ok(entry, 'the username result was not cached');
  assert.equal(entry.ttl, CACHE_TTL.DEFAULT_MS);

  const second = await resolver.resolve({
    type: 'username',
    value: '@casey_dev',
  });
  assert.equal(second.source, 'cache');
  assert.equal(second.normalized, first.normalized);
});

test('media routing: filename-only input is an honest stub asking for bytes', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({
    type: 'media',
    value: 'IMG_1234.JPG',
  });
  assert.equal(result.success, false);
  assert.equal(result.stub, true);
  // The EXIF pipeline is real; a filename alone reveals nothing.
  assert.match(result.error, /bytes/i);
  assert.ok(Array.isArray(result.nextSteps));
});

test('correlation routing builds a real graph over free text, honestly', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({
    type: 'correlation',
    value: 'who was at the warehouse',
  });
  // Real analysis now (Phase 4): a graph over whatever the text holds.
  // This text holds no correlatable identifiers, so the graph is honestly
  // empty — never a fabricated connection.
  assert.equal(result.success, true);
  assert.equal(result.stub, undefined);
  assert.equal(result.type, 'correlation');
  assert.deepEqual(result.graph.nodes, []);
  assert.deepEqual(result.graph.edges, []);
  assert.deepEqual(result.pivots, []);
  // No case backends injected: the case matches are honestly empty.
  assert.deepEqual(result.caseMatches, []);
  assert.match(result.note, /hypothesis engine/i);
});

test('domain routing reports real structural validation, opt-in network off', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({
    type: 'domain',
    value: 'example.com',
  });
  assert.equal(result.success, true);
  assert.equal(result.type, 'domain');
  assert.equal(result.kind, 'domain');
  // Real analysis, not a stub — and no network without the opt-in switch.
  assert.equal(result.stub, undefined);
  assert.equal(result.network.enabled, false);
  assert.deepEqual(result.structural.labels, ['example', 'com']);
  assert.equal(result.decomposition.suffix, 'com');
});

test('ip routing reports real structural validation, opt-in network off', async (t) => {
  const resolver = quietResolver(t);
  const result = await resolver.resolve({ type: 'ip', value: '192.168.1.1' });
  assert.equal(result.success, true);
  assert.equal(result.type, 'ip');
  assert.equal(result.kind, 'ipv4');
  assert.equal(result.stub, undefined);
  assert.equal(result.network.enabled, false);
  assert.equal(result.structural.addressClass, 'private');
  assert.equal(result.structural.isPrivate, true);
});

test('the identity and cctv placeholders point at the real verticals', async (t) => {
  const resolver = quietResolver(t);
  const identity = await resolver.resolve({ type: 'identity', value: 'x' });
  assert.equal(identity.status, 'pending');
  assert.match(identity.note, /correlate\.js/);
  const cctv = await resolver.resolve({ type: 'cctv', value: 'x' });
  assert.equal(cctv.status, 'pending');
  assert.match(cctv.note, /discoverCamerasNear/);
});

// ── Cache integration ────────────────────────────────────────────────────────

test('a successful lookup is cached and served from cache with its TTL', async (t) => {
  const resolver = quietResolver(t);
  const first = await resolver.resolve({
    type: 'domain',
    value: 'example.com',
  });
  assert.equal(first.source, undefined);

  const key = 'domain:example.com';
  assert.ok(resolver.cache.has(key), 'result was not cached');
  const entry = resolver.cache._cache.get(key);
  assert.equal(entry.ttl, CACHE_TTL.DEFAULT_MS);

  const second = await resolver.resolve({
    type: 'domain',
    value: 'example.com',
  });
  assert.equal(second.source, 'cache');
  assert.deepEqual(second.structural, first.structural);
});

test('failed lookups are never cached', async (t) => {
  const resolver = quietResolver(t);
  await resolver.resolve({ type: 'email', value: 'not-an-email' });
  // NB: OSINTCache.has() yields undefined (not false) for a missing key.
  assert.ok(!resolver.cache.has('email:not-an-email'));
});

test('a successful email lookup is cached and served from cache', async (t) => {
  const resolver = quietResolver(t);
  const first = await resolver.resolve({
    type: 'email',
    value: 'casey@gmail.com',
  });
  assert.equal(first.source, undefined);

  const entry = resolver.cache._cache.get('email:casey@gmail.com');
  assert.ok(entry, 'the email result was not cached');
  assert.equal(entry.ttl, CACHE_TTL.DEFAULT_MS);

  const second = await resolver.resolve({
    type: 'email',
    value: 'casey@gmail.com',
  });
  assert.equal(second.source, 'cache');
  assert.equal(second.normalized, first.normalized);
});

test('a cached result survives a force context change', async (t) => {
  const resolver = quietResolver(t);
  await resolver.resolve({ type: 'domain', value: 'example.com' });
  // The case-scoped key is distinct from the bare key.
  const scoped = await resolver.resolve({
    type: 'domain',
    value: 'example.com',
    context: { caseId: 'case-1' },
  });
  assert.notEqual(scoped.source, 'cache');
  assert.ok(resolver.cache.has('domain:example.com:case-1'));
});
