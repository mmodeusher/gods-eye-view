import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import * as picking from '../../data/pickRegistry.js';
import { createSparrowMapLayer } from './index.js';
import {
  SPARROWMAP_REFRESH_INTERVAL_MS,
  SPARROWMAP_SOURCE_LABEL,
} from './policy.js';

const govRow = (id, extra = {}) => ({
  id: String(id),
  nodeId: 'n:abc',
  atMs: 1798386753437,
  lat: 41.669932,
  lon: -0.818122,
  tier: 'public',
  vclass: 'police',
  evidence: 'light bar and push bumper; livery agrees',
  color: null,
  body: null,
  make: null,
  model: null,
  heading: null,
  speedMph: null,
  source: 'phone_node',
  reviewed: 'confirmed',
  decidedBy: 'human',
  snap: '1798386753_dd81ef72.jpg',
  kind: 'government',
  ...extra,
});

const anonRow = (id, extra = {}) => ({
  id: String(id),
  nodeId: 'n:abc',
  atMs: 1798436494228,
  lat: 47.560671,
  lon: -122.386791,
  tier: 'private',
  vclass: 'civilian',
  evidence: 'no distinguishing signals; treated as private',
  source: 'phone_node',
  reviewed: 'auto_discarded',
  kind: 'anonymous',
  ...extra,
});

const cameraRow = (id, extra = {}) => ({
  id,
  name: 'Main St',
  // The node's own kind, as the feed publishes it.
  nodeKind: 'public_cam',
  sightings: 12,
  atMs: 1798436400000,
  beatMs: 1798436400000,
  online: true,
  lat: 30.2672,
  lon: -97.7431,
  span: null,
  kind: 'camera',
  ...extra,
});

const snapshot = (extra = {}) => ({
  ok: true,
  source: 'sparrowmap',
  fetchedAt: 1798436500000,
  government: [govRow(1)],
  anonymous: [anonRow(2)],
  cameras: [
    cameraRow('n_pub'),
    cameraRow('n_vol', {
      lat: null,
      lon: null,
      nodeKind: 'phone',
      name: '.',
    }),
  ],
  stats: { nodes_online: 3 },
  ...extra,
});

function harness({
  snapshots = [],
  now = () => 1798436500000,
  ImageLoader = null,
} = {}) {
  const cards = [];
  const handlers = [];
  let pickResult = null;
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const queue = [...snapshots];
  const requests = [];
  picking.setClickCardHitTest(() => null);
  const layer = createSparrowMapLayer({
    source: {
      getSnapshot({ signal }) {
        requests.push(signal);
        const next = queue.shift();
        if (next instanceof Error) return Promise.reject(next);
        return next instanceof Promise
          ? next
          : Promise.resolve(next ?? snapshot());
      },
      snapshotUrl: (record) =>
        record?.snap ? `https://map.sparrowmap.com/snap/${record.snap}` : null,
    },
    overlayHost: {
      setEntries: (_source, entries) => cards.push(entries),
      setVisible() {},
    },
    input: () => ({
      onClick(callback) {
        const handler = {
          click: (event) =>
            callback({
              ...event,
              topHit: pickResult
                ? { set: 'sparrow-map:', id: pickResult, surface: false }
                : null,
              id: pickResult,
            }),
          destroyed: false,
        };
        handlers.push(handler);
        return () => {
          handler.destroyed = true;
        };
      },
    }),
    picking,
    pointer: { isPointerFree: () => true },
    now,
    ImageLoader,
  });
  layer.init(viewer);
  const setOf = (prefix) => draw.find(prefix);
  return {
    layer,
    markers: {
      get set() {
        return setOf('sparrow-map:markers');
      },
      get billboards() {
        const set = setOf('sparrow-map:markers');
        return set && !set.disposed ? [...set.items.values()] : [];
      },
    },
    cameras: {
      get set() {
        return setOf('sparrow-map:cameras');
      },
      get billboards() {
        const set = setOf('sparrow-map:cameras');
        return set && !set.disposed ? [...set.items.values()] : [];
      },
    },
    cards,
    handlers,
    requests,
    pick(id) {
      pickResult = id ? `sparrow:${id}` : null;
    },
    lastCard: () => cards.at(-1),
  };
}

/** Every user-facing string the layer can put on a surface. */
function renderedStrings(h) {
  const controls = h.layer.getRowControls();
  const strings = [
    h.layer.name,
    h.layer.source,
    controls.info,
    controls.infoTitle,
    ...controls.legend.map((entry) => entry.label),
    ...controls.chips.map((chip) => chip.label + ' ' + chip.title),
  ];
  for (const card of h.cards) {
    for (const entry of card || []) {
      strings.push(entry.title, ...(entry.details || []));
    }
  }
  for (const record of h.layer.getAnalystRecords()) {
    strings.push(record.source, record.kind);
  }
  return strings.join('\n');
}

test('the layer registers with its honest name, source and gentle cadence', () => {
  const h = harness();
  assert.equal(h.layer.id, 'sparrow-map');
  assert.equal(h.layer.name, 'SparrowMap');
  assert.equal(h.layer.source, SPARROWMAP_SOURCE_LABEL);
  // On-demand plus an optional refresh no faster than 60 s — never ~4 s.
  assert.equal(h.layer.updateInterval, SPARROWMAP_REFRESH_INTERVAL_MS);
  assert.ok(h.layer.updateInterval >= 60_000);
  h.layer.destroy();
});

test('enabling fetches on demand and draws each feed where it honestly is', async () => {
  const h = harness();
  assert.equal(h.markers.set.show, false);
  h.layer.enable();
  assert.equal(h.markers.set.show, true);
  assert.equal(await h.layer.update(), true);
  // One marker per government record and per anonymous dot.
  assert.equal(h.markers.billboards.length, 2);
  assert.equal(h.markers.billboards[0].id, 'sparrow:government:1');
  assert.equal(h.markers.billboards[1].id, 'sparrow:anonymous:2');
  // A traffic camera is drawn; a positionless volunteer is counted, not drawn.
  assert.equal(h.cameras.billboards.length, 1);
  assert.equal(h.cameras.billboards[0].id, 'sparrow:camera:n_pub');
  const stats = h.layer.getStats();
  assert.equal(stats.count, 4, 'the positionless volunteer still counts');
  assert.equal(stats.error, null);
  h.layer.disable();
  assert.equal(h.markers.set.show, false);
  assert.equal(h.handlers[0].destroyed, true);
  h.layer.destroy();
  assert.equal(h.markers.set, undefined, 'the set is disposed');
});

test('the optional refresh is toggleable; off means on-demand only', async () => {
  const h = harness();
  h.layer.enable();
  assert.equal(await h.layer.update(), true, 'the on-demand fetch');
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.layer.getParams(), { autoRefresh: true });
  // Off: the owed on-demand fetch was already spent, so nothing polls.
  assert.equal(h.layer.setParams({ autoRefresh: false }), true);
  assert.equal(await h.layer.update(), false);
  assert.equal(h.requests.length, 1, 'no request while the refresh is off');
  // On again: the 60 s cadence answers.
  assert.equal(h.layer.setParams({ autoRefresh: true }), true);
  assert.equal(await h.layer.update(), true);
  assert.equal(h.requests.length, 2);
  h.layer.destroy();
});

test('an unavailable feed is reported, and what arrived is kept', async () => {
  const h = harness({
    snapshots: [
      snapshot({
        ok: false,
        offline: true,
        errors: { government: 'HTTP 503' },
      }),
    ],
  });
  h.layer.enable();
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().error, 'SparrowMap unavailable (offline)');
  assert.equal(
    h.markers.billboards.length,
    2,
    'the rows that arrived are drawn',
  );
  h.layer.destroy();
});

test('the anonymous dot is labelled as anonymous, never an identity', async () => {
  const h = harness();
  h.layer.enable();
  await h.layer.update();
  h.pick('anonymous:2');
  h.handlers[0].click({ x: 0, y: 0 });
  const card = h.lastCard();
  assert.ok(card, 'a card opens');
  assert.equal(card[0].title, 'Anonymous vehicle pass');
  const details = card[0].details.join('\n');
  assert.match(details, /SparrowMap — volunteer camera network/);
  assert.match(details, /Anonymous — never an identity/);
  assert.match(details, /Position, time and class only/);
  assert.match(details, /Deleted after 14 days/);
  assert.match(details, /A record, not a live feed/);
  h.layer.destroy();
});

test('the government record carries its class, evidence and snapshot', async () => {
  const h = harness();
  h.layer.enable();
  await h.layer.update();
  h.pick('government:1');
  h.handlers[0].click({ x: 0, y: 0 });
  const card = h.lastCard();
  assert.equal(card[0].title, 'Government vehicle record');
  const details = card[0].details.join('\n');
  assert.match(details, /SparrowMap — volunteer camera network/);
  assert.match(details, /Class: Police/);
  assert.match(details, /Evidence: light bar and push bumper; livery agrees/);
  assert.match(details, /Snapshot: https:\/\/map\.sparrowmap\.com\/snap\//);
  h.layer.destroy();
});

test('no rendered string makes a claim this data cannot support', async () => {
  const h = harness();
  h.layer.enable();
  await h.layer.update();
  h.pick('anonymous:2');
  h.handlers[0].click({ x: 0, y: 0 });
  h.pick('government:1');
  h.handlers[0].click({ x: 0, y: 0 });
  const rendered = renderedStrings(h);
  // Banned claims: no confirmation, no identity, no person attribution.
  // This data has no plate strings to attribute and no people in it at all.
  for (const banned of [
    'vehicle confirmed',
    'confirmed vehicle',
    'identified as',
    'the driver',
    'the person',
    'registered to',
    'owner of',
    'plate number',
    'its plate',
  ]) {
    assert.ok(
      !rendered.toLowerCase().includes(banned),
      `banned claim leaked: ${banned}`,
    );
  }
  // The honesty phrases the data does support are present.
  for (const honest of [
    'never an identity',
    'not a live feed',
    'coarse by design',
    'positions not published',
    'rotating pepper',
  ]) {
    assert.ok(rendered.includes(honest), `honesty note missing: ${honest}`);
  }
  h.layer.destroy();
});

test('analyst records carry the source label and an honest kind', async () => {
  const h = harness();
  h.layer.enable();
  await h.layer.update();
  const records = h.layer.getAnalystRecords();
  assert.equal(records.length, 4);
  for (const record of records) {
    assert.equal(record.source, SPARROWMAP_SOURCE_LABEL);
    assert.ok(['government', 'anonymous', 'camera'].includes(record.kind));
    // No plate data rides along.
    assert.equal(Object.hasOwn(record, 'plate_text'), false);
    assert.equal(Object.hasOwn(record, 'plate_hash'), false);
  }
  h.layer.destroy();
});

/**
 * A fake snapshot loader: records every image made and settles it (or
 * rejects it) on the next microtask, so no suite ever fetches a real
 * network image and the load lifecycle is deterministic.
 */
function fakeSnapshotLoader({ fail = false } = {}) {
  const made = [];
  const loader = () => {
    const img = { onload: null, onerror: null, src: null };
    made.push(img);
    queueMicrotask(() => {
      if (fail) img.onerror?.();
      else img.onload?.();
    });
    return img;
  };
  return { loader, made };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a government card with a snapshot carries a source-owned slot gated on a real frame', async () => {
  const fake = fakeSnapshotLoader();
  const h = harness({ ImageLoader: fake.loader });
  h.layer.enable();
  await h.layer.update();
  h.pick('government:1');
  h.handlers[0].click({ x: 0, y: 0 });
  const card = h.lastCard();
  assert.ok(card, 'the card opens');
  // The slot starts empty and painting waits for a real decoded frame.
  assert.ok(card[0].image, 'the card carries an image slot');
  assert.equal(card[0].image.stamp, 0);
  assert.equal(card[0].image.frame, null);
  assert.equal(card[0].requireImage, true);
  assert.equal(card[0].thumbnailFit, 'contain');
  // The thumbnail painter is the one painter that draws an image slot.
  assert.equal(card[0].variant, 'thumbnail');
  const details = card[0].details.join('\n');
  assert.match(details, /Snapshot: https:\/\/map\.sparrowmap\.com\/snap\//);
  assert.match(details, /SparrowMap snapshot — a record, not a live feed/);
  // The frame arrives once and the slot takes it.
  await settle();
  assert.equal(card[0].image.frame, fake.made[0]);
  assert.ok(card[0].image.stamp > 0);
  h.layer.destroy();
});

test('a snapshot that fails to load is replaced by an honest note, never silence or a placeholder', async () => {
  const fake = fakeSnapshotLoader({ fail: true });
  const h = harness({ ImageLoader: fake.loader });
  h.layer.enable();
  await h.layer.update();
  h.pick('government:1');
  h.handlers[0].click({ x: 0, y: 0 });
  await settle();
  const card = h.lastCard();
  assert.ok(card, 'the card re-issued');
  assert.equal(card[0].image, null);
  assert.equal(card[0].requireImage, false);
  const details = card[0].details.join('\n');
  assert.match(details, /Snapshot unavailable/);
  // The published URL stays: the frame failed, the source did not.
  assert.match(details, /Snapshot: https:\/\/map\.sparrowmap\.com\/snap\//);
  // No silent retry: exactly one load attempt.
  assert.equal(fake.made.length, 1);
  h.layer.destroy();
});

test('anonymous dots and cameras never carry an image, even with a stray snapshot field', async () => {
  const fake = fakeSnapshotLoader();
  const h = harness({
    snapshots: [
      snapshot({
        anonymous: [anonRow(2, { snap: 'stray.jpg' })],
        cameras: [cameraRow('n_pub', { snap: 'stray.jpg' })],
      }),
    ],
    ImageLoader: fake.loader,
  });
  h.layer.enable();
  await h.layer.update();
  h.pick('anonymous:2');
  h.handlers[0].click({ x: 0, y: 0 });
  let card = h.lastCard();
  assert.equal(card[0].image, null, 'the anonymous dot gets no slot');
  assert.equal(card[0].requireImage, false);
  h.pick('camera:n_pub');
  h.handlers[0].click({ x: 0, y: 0 });
  card = h.lastCard();
  assert.equal(card[0].image, null, 'the camera gets no slot');
  assert.equal(card[0].requireImage, false);
  // The loader was never asked for either.
  assert.equal(fake.made.length, 0);
  h.layer.destroy();
});

test('re-publishing the card reuses the slot and never re-loads the snapshot', async () => {
  const fake = fakeSnapshotLoader();
  const h = harness({
    snapshots: [snapshot(), snapshot()],
    ImageLoader: fake.loader,
  });
  h.layer.enable();
  await h.layer.update();
  h.pick('government:1');
  h.handlers[0].click({ x: 0, y: 0 });
  await settle();
  assert.equal(fake.made.length, 1);
  // A second update re-issues the selected card from the same slot.
  await h.layer.update();
  const card = h.lastCard();
  assert.equal(fake.made.length, 1, 'one load per record');
  assert.ok(card[0].image.frame, 'the frame survived the re-publish');
  h.layer.destroy();
});

test('a government record without a snapshot carries no image and no snapshot line', async () => {
  const fake = fakeSnapshotLoader();
  const h = harness({
    snapshots: [snapshot({ government: [govRow(1, { snap: null })] })],
    ImageLoader: fake.loader,
  });
  h.layer.enable();
  await h.layer.update();
  h.pick('government:1');
  h.handlers[0].click({ x: 0, y: 0 });
  const card = h.lastCard();
  assert.ok(card, 'the card opens');
  assert.equal(card[0].image, null, 'no slot without a published snapshot');
  assert.equal(card[0].requireImage, false);
  assert.notEqual(card[0].variant, 'thumbnail', 'a text-only card');
  const details = card[0].details.join('\n');
  // Absence is stated, never silent.
  assert.doesNotMatch(details, /Snapshot: https/);
  assert.match(details, /Snapshot: not published by the source/);
  assert.doesNotMatch(details, /SparrowMap snapshot —/);
  assert.equal(fake.made.length, 0, 'the loader is never asked');
  h.layer.destroy();
});

test('the row states how many records the source published snapshots for', async () => {
  const withSnap = harness();
  withSnap.layer.enable();
  await withSnap.layer.update();
  let legend = withSnap.layer.getRowControls().legend;
  let entry = legend.find((item) => item.label === 'Snapshots published');
  assert.ok(entry, 'the legend states snapshot visibility');
  assert.equal(entry.count, 1, "the fixture's one government record");
  withSnap.layer.destroy();

  const without = harness({
    snapshots: [snapshot({ government: [govRow(1, { snap: null })] })],
  });
  without.layer.enable();
  await without.layer.update();
  legend = without.layer.getRowControls().legend;
  entry = legend.find((item) => item.label === 'Snapshots published');
  assert.ok(entry, 'the legend states snapshot visibility');
  assert.equal(entry.count, 0, 'none published, none claimed');
  without.layer.destroy();
});
