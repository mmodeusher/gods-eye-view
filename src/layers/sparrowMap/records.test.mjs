import test from 'node:test';
import assert from 'node:assert/strict';
import {
  anonymousRetentionDays,
  normalizeCameraRow,
  normalizePolicy,
  normalizeSightingRow,
  normalizeStats,
  safeSnapName,
  splitSightingRecords,
} from './records.js';

test('a sighting row normalizes to epoch ms, honest fields, and no plate data', () => {
  const record = normalizeSightingRow({
    id: 376686,
    node_id: 'n:3ad261ad',
    ts: 1786919635.26,
    lat: 30.258555,
    lon: -97.750741,
    tier: 'private',
    plate_hash: 'a3f4b5c6d7e8f901',
    plate_text: 'SECRET',
    vclass: 'civilian',
    vclass_why: 'no distinguishing signals; treated as private',
    source: 'camera',
    reviewed: 'auto_discarded',
  });
  assert.equal(record.id, '376686');
  assert.equal(record.atMs, 1786919635260);
  assert.equal(record.tier, 'private');
  assert.equal(record.vclass, 'civilian');
  // The honesty rails: plate strings and hashes are dropped, never stored.
  assert.equal(Object.hasOwn(record, 'plate_hash'), false);
  assert.equal(Object.hasOwn(record, 'plate_text'), false);
  assert.equal(JSON.stringify(record).includes('SECRET'), false);
});

test('a row without a placeable position is not a record', () => {
  assert.equal(normalizeSightingRow({ id: 1, ts: 1, lat: 'x', lon: 0 }), null);
  assert.equal(normalizeSightingRow({ id: 1, ts: 1, lat: 0, lon: 999 }), null);
  assert.equal(normalizeSightingRow(null), null);
  assert.equal(normalizeSightingRow({ ts: 1, lat: 0, lon: 0 }), null);
});

test('a missing timestamp is null, never the time the response arrived', () => {
  const record = normalizeSightingRow({ id: 1, lat: 0, lon: 0, ts: 'nope' });
  assert.equal(record.atMs, null);
});

test('an unknown vclass is unknown, never a guess', () => {
  const record = normalizeSightingRow({
    id: 1,
    lat: 0,
    lon: 0,
    ts: 1,
    vclass: 'something-else',
  });
  assert.equal(record.vclass, 'unknown');
});

test('the two tiers split honestly: public tier is the government record', () => {
  const rows = [
    normalizeSightingRow({ id: 1, lat: 0, lon: 0, ts: 1, tier: 'public' }),
    normalizeSightingRow({ id: 2, lat: 0, lon: 0, ts: 1, tier: 'private' }),
    normalizeSightingRow({ id: 3, lat: 0, lon: 0, ts: 1 }),
  ];
  const { government, anonymous } = splitSightingRecords(rows);
  assert.deepEqual(
    government.map((row) => row.id),
    ['1'],
  );
  assert.deepEqual(
    anonymous.map((row) => row.id),
    ['2', '3'],
    'a row without a tier is never upgraded to the public record',
  );
});

test('a camera row keeps its published position or stays positionless', () => {
  const volunteer = normalizeCameraRow({
    id: 'n_5d59738d',
    name: '.',
    kind: 'phone',
    sightings: 4407,
    last_seen: 1790387183,
    last_beat: 1790387183,
    online: false,
  });
  assert.equal(volunteer.lat, null, 'no position is invented');
  assert.equal(volunteer.lon, null);
  assert.equal(volunteer.online, false);
  const camera = normalizeCameraRow({
    id: 'n_public',
    kind: 'public_cam',
    lat: 30.2672,
    lon: -97.7431,
    span: [
      [30.26, -97.75],
      [30.27, -97.74],
    ],
    road_name: 'Main St',
    online: true,
  });
  assert.equal(camera.lat, 30.2672);
  assert.deepEqual(camera.span, [
    [30.26, -97.75],
    [30.27, -97.74],
  ]);
  // A malformed span is dropped, not salvaged.
  const broken = normalizeCameraRow({ id: 'n2', span: [[1, 2]] });
  assert.equal(broken.span, null);
});

test('stats and policy keep their documented fields and drop the rest', () => {
  const stats = normalizeStats({
    nodes_online: 3,
    sightings_24h: 40,
    junk: 'dropped',
  });
  assert.deepEqual(stats, { nodes_online: 3, sightings_24h: 40 });
  assert.equal(normalizeStats('nope'), null);
  const policy = normalizePolicy({
    civilian_retention_days: 14,
    private_plate_lookup: false,
    surprise: 'dropped',
  });
  assert.deepEqual(policy, {
    civilian_retention_days: 14,
    private_plate_lookup: false,
  });
});

test('the anonymous retention is what the policy reports, else 14 days', () => {
  assert.equal(anonymousRetentionDays({ civilian_retention_days: 30 }), 30);
  assert.equal(anonymousRetentionDays(null), 14);
  assert.equal(anonymousRetentionDays({ civilian_retention_days: 0 }), 14);
});

test('a snapshot name is only the published shape, nothing else', () => {
  assert.equal(
    safeSnapName('1798386753_dd81ef72.jpg'),
    '1798386753_dd81ef72.jpg',
  );
  assert.equal(safeSnapName('../../etc/passwd'), null);
  assert.equal(safeSnapName('1798386753_dd81ef72.png'), null);
  assert.equal(safeSnapName(''), null);
});
