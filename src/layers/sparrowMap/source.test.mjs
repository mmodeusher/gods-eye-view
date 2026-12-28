import test from 'node:test';
import assert from 'node:assert/strict';
import { createSparrowMapSource, snapBoxOutward } from './source.js';
import { SPARROWMAP_READ_PATHS, SPARROWMAP_USER_AGENT } from './policy.js';

/** A fetch stub that records every call and answers from a route table. */
function stubFetch(routes, { delayMs = 0 } = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const route = routes.find((entry) => entry.match(String(url)));
      if (!route)
        return new Response('{"error":"unrouted"}', {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      if (route.reject) throw new TypeError('Failed to fetch');
      return Response.json(route.body, {
        status: route.status || 200,
        headers: route.headers || { 'cache-control': 'public, max-age=4' },
      });
    } finally {
      active -= 1;
    }
  };
  return { fetchImpl, calls, maxActive: () => maxActive };
}

const sighting = (id, extra = {}) => ({
  id,
  node_id: 'n:abc',
  ts: 1798436494.228,
  lat: 47.56,
  lon: -122.38,
  tier: 'private',
  vclass: 'civilian',
  vclass_why: 'no distinguishing signals; treated as private',
  source: 'phone_node',
  reviewed: 'auto_discarded',
  ...extra,
});

const node = (id, extra = {}) => ({
  id,
  name: '.',
  kind: 'phone',
  sightings: 10,
  last_seen: 1798436400,
  last_beat: 1798436400,
  online: false,
  ...extra,
});

const SIGHTINGS_ROUTE = (body) => ({
  match: (url) => url.includes('/api/sightings?'),
  body,
});
const NODES_ROUTE = (body) => ({
  match: (url) => url.includes('/api/nodes?'),
  body,
});
const STATS_ROUTE = {
  match: (url) => url.includes('/api/stats'),
  body: { nodes_online: 3, sightings_24h: 40, junk: 'dropped' },
};

test('every request is a GET of a documented read path with the contact UA', async () => {
  const stub = stubFetch([SIGHTINGS_ROUTE([]), NODES_ROUTE([]), STATS_ROUTE]);
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  await source.getSnapshot();
  assert.ok(stub.calls.length >= 3);
  for (const call of stub.calls) {
    // GET only: no method is ever set, and never a write verb.
    assert.ok(
      call.init.method == null || call.init.method === 'GET',
      `method must not be set: ${call.init.method}`,
    );
    const url = new URL(call.url);
    const path = url.pathname;
    assert.ok(
      SPARROWMAP_READ_PATHS.includes(path),
      `read allowlist violated: ${path}`,
    );
    // The write/ingest paths can never appear.
    assert.ok(
      !/enroll|heartbeat|\/hit|report|review|operator|purge/.test(path),
    );
    assert.equal(call.init.headers['User-Agent'], SPARROWMAP_USER_AGENT);
    assert.equal(call.init.headers.Accept, 'application/json');
    // The contact string says what the app is and how to reach the operator.
    assert.match(call.init.headers['User-Agent'], /gods-eye-view/);
    assert.match(call.init.headers['User-Agent'], /https:\/\//);
  }
});

test('the snapshot never throws, splits tiers, and normalizes rows', async () => {
  const stub = stubFetch([
    {
      match: (url) => url.includes('vclass=public'),
      body: [
        sighting(1, {
          tier: 'public',
          vclass: 'police',
          vclass_why:
            'confirmed by reviewer lab-os police wall as a patrol vehicle',
          snap: '1798386753_dd81ef72.jpg',
          plate_text: 'SHOULD NOT SURVIVE',
          plate_hash: 'a3f…9d21',
        }),
      ],
    },
    {
      match: (url) =>
        url.includes('/api/sightings?') && !url.includes('vclass='),
      body: [sighting(2), sighting(2), sighting(3, { lat: 'nope' })],
    },
    NODES_ROUTE([node('n1'), node('n2', { lat: 30.2, lon: -97.7 })]),
    STATS_ROUTE,
  ]);
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  const snapshot = await source.getSnapshot();
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.source, 'sparrowmap');
  assert.equal(snapshot.government.length, 1);
  assert.equal(snapshot.anonymous.length, 1, 'duplicates and bad rows dropped');
  const gov = snapshot.government[0];
  assert.equal(gov.id, '1');
  assert.equal(gov.atMs, 1798436494228);
  assert.equal(gov.vclass, 'police');
  assert.equal(gov.snap, '1798386753_dd81ef72.jpg');
  // The honesty rails: plate strings and hashes never survive normalization.
  assert.equal(Object.hasOwn(gov, 'plate_text'), false);
  assert.equal(Object.hasOwn(gov, 'plate_hash'), false);
  assert.equal(JSON.stringify(snapshot).includes('SHOULD NOT SURVIVE'), false);
  assert.equal(JSON.stringify(snapshot).includes('a3f4b5c6d7e8f901'), false);
  assert.equal(snapshot.cameras.length, 2);
  assert.equal(snapshot.stats.nodes_online, 3);
  assert.equal(Object.hasOwn(snapshot.stats, 'junk'), false);
});

test('one request at a time even when snapshots overlap', async () => {
  const stub = stubFetch(
    [
      {
        match: (url) => url.includes('/api/sightings?'),
        body: [],
        delayMs: 5,
      },
      NODES_ROUTE([]),
      STATS_ROUTE,
    ],
    { delayMs: 5 },
  );
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  await Promise.all([source.getSnapshot(), source.getSnapshot()]);
  assert.equal(stub.maxActive(), 1, 'the queue serializes every request');
});

test('identical query strings are reused within their published max-age', async () => {
  const stub = stubFetch([SIGHTINGS_ROUTE([]), NODES_ROUTE([]), STATS_ROUTE]);
  // A fixed clock: the same second answers the same query string.
  const source = createSparrowMapSource({
    fetchImpl: stub.fetchImpl,
    now: () => 1_798_436_400_000,
  });
  await source.getSnapshot();
  const first = stub.calls.length;
  // An empty answer keeps the cursors, so the next identical query string
  // reuses the cache instead of minting a new one.
  await source.getSnapshot();
  assert.equal(stub.calls.length, first, 'the identical queries hit cache');
});

test('the since cursor advances to the last timestamp seen, not the window', async () => {
  let clock = 1_798_436_400_000;
  const stub = stubFetch([
    {
      match: (url) => url.includes('vclass=public'),
      body: [sighting(1, { tier: 'public', ts: 1_798_436_300.5 })],
    },
    {
      match: (url) =>
        url.includes('/api/sightings?') && !url.includes('vclass='),
      body: [sighting(2, { ts: 1_798_436_350.25 })],
    },
    NODES_ROUTE([]),
    STATS_ROUTE,
  ]);
  const source = createSparrowMapSource({
    fetchImpl: stub.fetchImpl,
    now: () => clock,
  });
  await source.getSnapshot();
  assert.deepEqual(source.cursors(), {
    government: 1798436300.5,
    anonymous: 1798436350.25,
  });
  // Past the cache's max-age, the refresh asks from the cursor, not the window.
  clock += 60_000;
  await source.getSnapshot();
  const refreshed = stub.calls.filter((call) =>
    call.url.includes('vclass=public'),
  );
  assert.equal(refreshed.length, 2);
  assert.match(refreshed[1].url, /since=1798436300/);
  assert.match(refreshed[1].url, /vclass=public/);
});

test('cameras are always bounded: public_cams=0, or a box snapped outward', async () => {
  const stub = stubFetch([SIGHTINGS_ROUTE([]), NODES_ROUTE([]), STATS_ROUTE]);
  // A clock that moves: every call asks its own question, so no answer is
  // reused and the URL shapes below are the ones actually sent.
  let clock = 1_798_436_400_000;
  const source = createSparrowMapSource({
    fetchImpl: stub.fetchImpl,
    now: () => (clock += 10_000),
  });
  await source.getCameras();
  const unbounded = stub.calls.at(-1);
  assert.match(unbounded.url, /\/api\/nodes\?public_cams=0$/);
  await source.getCameras({
    box: { south: 30.1, west: -97.9, north: 30.2, east: -97.8 },
  });
  const boxed = stub.calls.at(-1);
  // Snapped OUTWARD to their 0.5° grid — a superset, never a shrink.
  assert.match(boxed.url, /\/api\/nodes\?box=30,-98,30.5,-97.5$/);
  // A box wider than the source will bound is refused in favour of the
  // bounded volunteer list; the unfiltered ~4 MB answer is never asked.
  await source.getCameras({
    box: { south: 0, west: 0, north: 40, east: 40 },
  });
  assert.match(stub.calls.at(-1).url, /public_cams=0$/);
  assert.equal(
    stub.calls.some(
      (call) => /\/api\/nodes(\?|$)/.test(call.url) && !call.url.includes('='),
    ),
    false,
    'no unfiltered nodes request',
  );
});

test('snapBoxOutward rounds outward on every edge', () => {
  assert.equal(
    snapBoxOutward({ south: 30.1, west: -97.9, north: 30.2, east: -97.8 }),
    '30,-98,30.5,-97.5',
  );
  assert.equal(
    snapBoxOutward({ south: 30, west: -98, north: 30.5, east: -97.5 }),
    '30,-98,30.5,-97.5',
  );
});

test('a transport failure resolves as an honest offline answer, never throws', async () => {
  const stub = stubFetch(
    [
      {
        match: (url) => url.includes('/api/sightings?'),
        body: [],
        reject: true,
      },
      NODES_ROUTE([]),
      STATS_ROUTE,
    ],
    { delayMs: 1 },
  );
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  const snapshot = await source.getSnapshot();
  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.offline, true);
  assert.ok(snapshot.errors.government);
  // What did arrive is kept.
  assert.ok(Array.isArray(snapshot.anonymous));
  const stats = await source.getStats();
  assert.equal(stats.ok, true, 'the stats endpoint still answers');
});

test('an HTTP failure is reported, not thrown', async () => {
  const stub = stubFetch([
    {
      match: (url) => url.includes('/api/sightings?'),
      body: {},
      status: 503,
    },
    NODES_ROUTE([]),
    STATS_ROUTE,
  ]);
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  const snapshot = await source.getSnapshot();
  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.errors.government, 'HTTP 503');
  assert.equal(snapshot.offline, undefined);
});

test('a malformed feed is reported, not thrown', async () => {
  const stub = stubFetch([
    {
      match: (url) => url.includes('/api/sightings?'),
      body: { not: 'an array' },
    },
    NODES_ROUTE([]),
    STATS_ROUTE,
  ]);
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  const snapshot = await source.getSnapshot();
  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.errors.government, 'Malformed sightings response');
});

test('the limit never exceeds their documented cap', async () => {
  const stub = stubFetch([SIGHTINGS_ROUTE([]), NODES_ROUTE([]), STATS_ROUTE]);
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  await source.getSnapshot();
  for (const call of stub.calls.filter((entry) =>
    entry.url.includes('/api/sightings?'),
  )) {
    const limit = Number(new URL(call.url).searchParams.get('limit'));
    assert.ok(limit > 0 && limit <= 2000, `limit out of cap: ${limit}`);
  }
});

test('snapshot URLs are built only from published snapshot names', () => {
  const source = createSparrowMapSource({
    fetchImpl: async () => Response.json({}),
  });
  assert.equal(
    source.snapshotUrl({ snap: '1798386753_dd81ef72.jpg' }),
    'https://map.sparrowmap.com/snap/1798386753_dd81ef72.jpg',
  );
  assert.equal(source.snapshotUrl({ snap: '../../etc/passwd' }), null);
  assert.equal(source.snapshotUrl({}), null);
  assert.equal(source.snapshotUrl(null), null);
});

test('policy and places normalize without throwing', async () => {
  const stub = stubFetch([
    {
      match: (url) => url.includes('/api/policy'),
      body: {
        site: 'sparrowmap',
        civilian_retention_days: 14,
        private_plate_lookup: false,
        stores_video: false,
        surprise: 'dropped',
      },
    },
    {
      match: (url) => url.includes('/api/places'),
      body: { cameras_placed: 1, places: [] },
    },
  ]);
  const source = createSparrowMapSource({ fetchImpl: stub.fetchImpl });
  const policy = await source.getPolicy();
  assert.equal(policy.ok, true);
  assert.equal(policy.policy.civilian_retention_days, 14);
  assert.equal(Object.hasOwn(policy.policy, 'surprise'), false);
  const places = await source.getPlaces();
  assert.equal(places.ok, true);
  assert.deepEqual(places.places, { cameras_placed: 1, places: [] });
});
