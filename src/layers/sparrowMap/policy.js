import { msg } from '../../i18n/marker.js';

/**
 * SparrowMap policy — the reader's hard constraints, from the network's own
 * published rules (docs/PUBLIC_API.md, 2026-08-16) and the live probes of
 * 2026-12-28 recorded in plans/sparrowmap-research.md §10.
 *
 * This app is a READER of SparrowMap's public data. Nothing here may ever
 * call a write/ingest endpoint (enroll, POST sightings, heartbeats, hits):
 * the allowlist below is the only set of paths the source requests, and a
 * request outside it is a programming error, refused outright.
 */

/** Their published base URL. */
export const SPARROWMAP_BASE_URL = 'https://map.sparrowmap.com';

/**
 * The contact User-Agent every request sends: what the app is and how to
 * reach the operator, mirroring the repo's documented free-source contact
 * string (src/investigation/osint/freeSourceAdapter.js). Their politeness
 * rules ask for exactly this.
 */
export const SPARROWMAP_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The source label every rendered SparrowMap item carries. */
export const SPARROWMAP_SOURCE_LABEL = msg(
  'SparrowMap — volunteer camera network',
);

/**
 * The gentlest refresh this app offers: on-demand when the layer is enabled,
 * plus an optional user-toggleable refresh no faster than this. Their own
 * frontend polls at ~4 s; that cadence is theirs, never ours.
 */
export const SPARROWMAP_REFRESH_INTERVAL_MS = 60_000;

/** Their documented hard cap on /api/sightings limit, however high we ask. */
export const SPARROWMAP_LIMIT_CAP = 2000;

/** First-fetch windows (unix seconds), then a since=<last ts> cursor. */
export const SPARROWMAP_GOVERNMENT_WINDOW_SEC = 86_400;
export const SPARROWMAP_ANONYMOUS_WINDOW_SEC = 600;

/** Bound every reply: the unfiltered /api/nodes is ~4 MB and never fetched. */
export const SPARROWMAP_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Their node-box cache grid (BOX_SNAP in hub.py): a viewport box snapped
 * OUTWARD to this grid is both their cache key and the filter, so panning
 * inside one cell reuses one cached query instead of minting one per drag.
 */
export const SPARROWMAP_BOX_SNAP_DEGREES = 0.5;

/**
 * The largest viewport box the source will send as a `box` query. Wider than
 * this the box stops bounding anything, and the bounded `public_cams=0`
 * volunteer list is the honest answer instead.
 */
export const SPARROWMAP_BOX_MAX_DEGREES = 5;

/**
 * The ONLY paths the source may request, and GET-only. Write/ingest paths
 * (enroll, POST sightings, heartbeats, hits, reports, review, operator,
 * send, key, purge, rf, sensor, radar, drive, spot, camera/report) are not
 * here and may never be added: this app reads the public record, it does
 * not contribute to it.
 */
export const SPARROWMAP_READ_PATHS = Object.freeze([
  '/api/sightings',
  '/api/nodes',
  '/api/stats',
  '/api/policy',
  '/api/places',
]);

/** Snapshot images live under this prefix; only names a feed just published. */
export const SPARROWMAP_SNAP_PREFIX = '/snap/';

/** A snapshot file name as the feeds publish them: `<unixts>_<hex>.jpg`. */
export const SPARROWMAP_SNAP_NAME = /^\d+_[0-9a-f]+\.jpg$/;

/** The vehicle classes a public-tier row can carry (their measured doc). */
export const SPARROWMAP_VCLASSES = Object.freeze([
  'police',
  'gov',
  'fleet',
  'civilian',
  'public',
  'unknown',
]);

/** Marker colours, named from the classes they stand for. */
export const SPARROWMAP_COLORS = Object.freeze({
  police: '#5b8dd9',
  gov: '#e8b84b',
  fleet: '#6fbf73',
  civilian: '#9aa7b3',
  // The tier's own word, when a row carries no finer class: the same
  // government blue, never a guess at a finer distinction.
  public: '#5b8dd9',
  unknown: '#9aa7b3',
  anonymous: '#8b97a3',
  camera: '#b48ce0',
});

/** Legend labels for the classes, in the order the legend lists them. */
export const SPARROWMAP_CLASS_LABELS = Object.freeze({
  police: msg('Police'),
  gov: msg('Government'),
  fleet: msg('Fleet'),
  civilian: msg('Civilian'),
  public: msg('Public'),
  unknown: msg('Unclassified'),
});

/**
 * The private tier's published retention (their /api/policy reports it; this
 * is the documented default). Anonymous dots are deleted after this and are
 * never identities.
 */
export const SPARROWMAP_ANONYMOUS_RETENTION_DAYS = 14;

/**
 * The honest limits note every surface carries, from the constraints they
 * publish about their own data. No claim here may be upgraded: this is a
 * record, not a live feed; positions are coarse by design; plate text is
 * empty in practice and nothing depends on plate strings; the private tier
 * is never joinable (a rotating pepper); anonymous dots are never
 * identities.
 */
export const SPARROWMAP_LIMITS_NOTE = msg(
  'SparrowMap is a record, not a live feed: a sighting appears seconds to minutes after the vehicle passed. Camera positions are coarse by design. Plate text is empty in practice — nothing here depends on plate strings. The private tier can never be joined (a rotating pepper). Anonymous dots are never identities and are deleted after 14 days.',
);
