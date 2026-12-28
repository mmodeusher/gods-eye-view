import {
  SPARROWMAP_ANONYMOUS_RETENTION_DAYS,
  SPARROWMAP_SNAP_NAME,
  SPARROWMAP_VCLASSES,
} from './policy.js';

/**
 * SparrowMap record normalization — pure functions over the rows their
 * documented endpoints return (measured live 2026-12-28; nulls are dropped
 * from their replies, so every field here is optional unless noted).
 *
 * Honesty rails this file holds itself to:
 * - `plate_hash` and `plate_text` are DROPPED, never normalized, never
 *   stored: plate text is empty in practice, the hash rides a rotating
 *   pepper, and keeping either would invite exactly the plate-string and
 *   cross-rotation join dependence they publish against.
 * - A missing timestamp is null, never the time the response was received.
 * - A camera without a published position stays positionless; nothing here
 *   invents or estimates one.
 */

function finiteNumber(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Unix seconds (their unit, float) → epoch ms, or null when not a time. */
function epochMs(value) {
  const seconds = finiteNumber(value);
  if (seconds == null || seconds <= 0) return null;
  const ms = seconds * 1000;
  return ms <= 8640000000000000 ? ms : null;
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function coordinates(lat, lon) {
  const latitude = finiteNumber(lat);
  const longitude = finiteNumber(lon);
  return latitude != null &&
    Math.abs(latitude) <= 90 &&
    longitude != null &&
    Math.abs(longitude) <= 180
    ? { lat: latitude, lon: longitude }
    : null;
}

/** A snapshot file name only as published: `<unixts>_<hex>.jpg`, nothing else. */
export function safeSnapName(value) {
  const name = text(value);
  return name !== null && SPARROWMAP_SNAP_NAME.test(name) ? name : null;
}

/**
 * One sighting row → a normalized record, or null when it is not a row this
 * app can honestly place. `tier: "public"` rows are the published
 * government-vehicle record; every other row is an anonymous live-road dot.
 */
export function normalizeSightingRow(row) {
  if (!row || typeof row !== 'object') return null;
  const id = row.id == null ? null : String(row.id);
  if (!id) return null;
  const position = coordinates(row.lat, row.lon);
  if (!position) return null;
  const vclass = SPARROWMAP_VCLASSES.includes(row.vclass)
    ? row.vclass
    : 'unknown';
  return {
    id,
    nodeId: text(row.node_id),
    atMs: epochMs(row.ts),
    lat: position.lat,
    lon: position.lon,
    tier: row.tier === 'public' || row.tier === 'private' ? row.tier : null,
    vclass,
    // The classifier's own evidence for the class, verbatim; a wrong call
    // stays visible and arguable because this rides along.
    evidence: text(row.vclass_why),
    color: text(row.color),
    body: text(row.body),
    make: text(row.make),
    model: text(row.model),
    heading: finiteNumber(row.heading),
    speedMph: finiteNumber(row.speed_mph),
    source: text(row.source),
    reviewed: text(row.reviewed),
    decidedBy: text(row.decided_by),
    snap: safeSnapName(row.snap),
    snapFull: safeSnapName(row.snap_full),
  };
}

/** Split normalized rows into the two feeds this app draws, honestly. */
export function splitSightingRecords(records) {
  const government = [];
  const anonymous = [];
  for (const record of records) {
    if (!record) continue;
    // The public tier IS the government-vehicle record; everything else on
    // the live road is an anonymous dot, never an identity.
    (record.tier === 'public' ? government : anonymous).push(record);
  }
  return { government, anonymous };
}

/**
 * One camera/node row → a normalized record, or null when it is not a row.
 * Volunteer positions are NOT published at all (measured 2026-12-28);
 * `lat`/`lon` appear only for government traffic cameras, and `span`/
 * `roadName`/`spanSource` only where the contributor opted in to publish
 * the watched-road span. A positionless row is honest, not malformed.
 */
export function normalizeCameraRow(row) {
  if (!row || typeof row !== 'object') return null;
  const id = row.id == null ? null : String(row.id);
  if (!id) return null;
  const position = coordinates(row.lat, row.lon);
  let span = null;
  if (
    Array.isArray(row.span) &&
    row.span.length === 2 &&
    row.span.every((end) => coordinates(end?.[0], end?.[1]))
  ) {
    span = [
      [row.span[0][0], row.span[0][1]],
      [row.span[1][0], row.span[1][1]],
    ];
  }
  return {
    id,
    name: text(row.name),
    kind: text(row.kind),
    sightings: finiteNumber(row.sightings),
    atMs: epochMs(row.last_seen),
    beatMs: epochMs(row.last_beat),
    online: typeof row.online === 'boolean' ? row.online : null,
    // Published only for government traffic cameras; null is the normal
    // volunteer answer, and nothing here estimates one.
    lat: position ? position.lat : null,
    lon: position ? position.lon : null,
    span,
    roadName: text(row.road_name),
    spanSource: text(row.span_source),
  };
}

/** Their documented counters, kept as the numbers they are (null when absent). */
const STATS_KEYS = Object.freeze([
  'nodes_online',
  'nodes_active',
  'nodes_ever_produced',
  'sightings_24h',
  'public_24h',
  'vehicles_24h',
  'vehicles_countable',
  'traffic_1h',
  'traffic_24h',
  'heartbeats_total',
  'total',
]);

export function normalizeStats(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return null;
  const out = {};
  for (const key of STATS_KEYS) {
    const value = finiteNumber(payload[key]);
    if (value != null) out[key] = value;
  }
  return out;
}

/** Their machine-readable privacy posture, kept verbatim where documented. */
const POLICY_KEYS = Object.freeze([
  'site',
  'public_tiers',
  'civilian_retention_days',
  'public_retention_days',
  'pepper_rotation_days',
  'node_position_jitter_m',
  'min_plate_confidence',
  'public_threshold',
  'private_plate_lookup',
  'stores_video',
  'stores_full_frames',
  'publishes_public_tier',
  'route_logging',
  'route_third_party',
  'routing_engine',
]);

export function normalizePolicy(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return null;
  const out = {};
  for (const key of POLICY_KEYS) {
    const value = payload[key];
    if (
      value == null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      Number.isFinite(value)
    ) {
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}

/**
 * The anonymous tier's published retention in days: what their own policy
 * endpoint reports when it answers, else the documented default. Never a
 * guess beyond the two.
 */
export function anonymousRetentionDays(policy) {
  const days = finiteNumber(policy?.civilian_retention_days);
  return days != null && days > 0 ? days : SPARROWMAP_ANONYMOUS_RETENTION_DAYS;
}
