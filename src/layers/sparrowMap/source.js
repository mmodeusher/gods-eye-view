import { readResponseJsonCapped } from '../../sources/httpBody.js';
import {
  normalizeCameraRow,
  normalizePolicy,
  normalizeSightingRow,
  normalizeStats,
  safeSnapName,
  splitSightingRecords,
} from './records.js';
import {
  SPARROWMAP_ANONYMOUS_WINDOW_SEC,
  SPARROWMAP_BASE_URL,
  SPARROWMAP_BOX_MAX_DEGREES,
  SPARROWMAP_BOX_SNAP_DEGREES,
  SPARROWMAP_GOVERNMENT_WINDOW_SEC,
  SPARROWMAP_LIMIT_CAP,
  SPARROWMAP_READ_PATHS,
  SPARROWMAP_RESPONSE_MAX_BYTES,
  SPARROWMAP_SNAP_PREFIX,
  SPARROWMAP_USER_AGENT,
} from './policy.js';

/**
 * SparrowMap source — a READER of the network's documented public API
 * (docs/PUBLIC_API.md), polite by construction:
 *
 * - documented read endpoints only; a request outside the allowlist is a
 *   programming error and is refused (write/ingest paths can never be
 *   reached from here);
 * - one request at a time (every request joins a serialization queue);
 * - identical query strings are reused: a canonical parameter order plus a
 *   local cache keyed on the exact URL, so their edge cache keeps hitting;
 * - `since=<last ts seen>` cursors instead of re-downloading windows;
 * - a contact User-Agent that says what this app is and how to reach the
 *   operator;
 * - `/api/nodes` is ALWAYS bounded — a viewport `box` snapped outward to
 *   their 0.5° cache grid, or `public_cams=0`; the unfiltered ~4 MB answer
 *   is never requested;
 * - `fetchImpl` is injectable and results are normalized
 *   `{ ok, source, … }`; a network or HTTP failure resolves, never throws,
 *   and marks the call `offline` when the transport itself failed. An
 *   AbortError is the one exception: cancellation propagates, as the
 *   browser source contract requires.
 *
 * Measured live 2026-12-28 (probe results in plans/sparrowmap-research.md):
 * every endpoint answers as documented except that node rows no longer
 * carry any position for volunteers — this source normalizes what actually
 * responds and never invents a position.
 */

/** The source label every normalized call carries. */
export const SPARROWMAP_SOURCE = 'sparrowmap';

/** Refuse any path that is not a documented read endpoint. */
function assertReadPath(path) {
  if (
    !SPARROWMAP_READ_PATHS.includes(path) &&
    !path.startsWith(SPARROWMAP_SNAP_PREFIX)
  )
    throw new TypeError(`Not a SparrowMap read endpoint: ${path}`);
}

/** A viewport box snapped OUTWARD to their grid, the way their cache keys it. */
export function snapBoxOutward(box) {
  const snap = SPARROWMAP_BOX_SNAP_DEGREES;
  const floor = (value) => Math.floor(value / snap) * snap;
  const ceil = (value) => Math.ceil(value / snap) * snap;
  return `${floor(box.south)},${floor(box.west)},${ceil(box.north)},${ceil(box.east)}`;
}

/** Whether a box is a sane viewport box the source will send as `box`. */
function usableBox(box) {
  if (!box || typeof box !== 'object') return false;
  const { south, west, north, east } = box;
  const numbers = [south, west, north, east];
  if (!numbers.every((value) => Number.isFinite(value))) return false;
  if (
    Math.abs(south) > 90 ||
    Math.abs(north) > 90 ||
    Math.abs(west) > 180 ||
    Math.abs(east) > 180
  )
    return false;
  if (north <= south) return false;
  const width = east >= west ? east - west : 360 - west + east;
  return (
    width > 0 && Math.max(north - south, width) <= SPARROWMAP_BOX_MAX_DEGREES
  );
}

function maxAgeMs(cacheControl) {
  const match = /max-age=(\d+)/.exec(String(cacheControl || ''));
  if (!match) return 60_000;
  return Math.min(600_000, Math.max(1_000, Number(match[1]) * 1000));
}

/**
 * Create the SparrowMap reader.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] Injectable transport (tests stub it;
 *   the default is the global fetch).
 * @param {Function} [options.now] Injectable clock, epoch ms.
 * @param {string} [options.baseUrl] Override for tests; the published base.
 */
export function createSparrowMapSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  baseUrl = SPARROWMAP_BASE_URL,
} = {}) {
  // One request at a time: every request joins this queue.
  let queue = Promise.resolve();
  // Identical URLs answered recently are reused until their published
  // max-age passes — the local half of "reuse the same query string".
  const cache = new Map();
  // since=<last ts seen> cursors, unix seconds (their unit).
  const cursors = { government: null, anonymous: null };

  function buildUrl(path, params) {
    // The values this source sends are numbers and fixed enums (since,
    // limit, vclass, box, public_cams), so the query is assembled raw —
    // exactly the shape their docs and their own cache key use (a box's
    // commas are not escaped, the way curl sends them).
    const query = params
      ? Object.entries(params)
          .map(([key, value]) => {
            // Raw assembly is only honest for values that cannot break the
            // query; anything else is a programming error, refused.
            if (!/^[A-Za-z0-9.,_=-]+$/.test(`${key}=${value}`))
              throw new TypeError(`Unsafe SparrowMap query value: ${key}`);
            return `${key}=${value}`;
          })
          .join('&')
      : '';
    return `${baseUrl}${path}${query ? `?${query}` : ''}`;
  }

  /**
   * One documented GET, normalized. Never throws for network or HTTP
   * outcomes; a path outside the read allowlist is a programming error and
   * throws (no caller in this module can produce one). Cancellation
   * (AbortError) propagates.
   */
  async function deliver(url, signal) {
    signal?.throwIfAborted();
    const cached = cache.get(url);
    if (cached && now() - cached.at < cached.ttl)
      return { ...cached.result, cached: true };
    const entry = {
      ok: false,
      source: SPARROWMAP_SOURCE,
      url,
      status: null,
      error: null,
    };
    try {
      const response = await fetchImpl(url, {
        signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': SPARROWMAP_USER_AGENT,
        },
      });
      signal?.throwIfAborted();
      entry.status = response.status ?? null;
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        // i18n-ignore: transport-level status text, never shown as UI copy
        entry.error = `HTTP ${response.status}`;
        return entry;
      }
      let payload;
      try {
        payload = await readResponseJsonCapped(
          response,
          SPARROWMAP_RESPONSE_MAX_BYTES,
          signal,
        );
      } catch {
        signal?.throwIfAborted();
        // i18n-ignore: transport-level status text, never shown as UI copy
        entry.error = 'Unreadable response';
        return entry;
      }
      signal?.throwIfAborted();
      entry.data = payload;
      entry.ok = true;
      const ttl = maxAgeMs(response.headers?.get?.('cache-control'));
      cache.set(url, { at: now(), ttl, result: entry });
      while (cache.size > 32) cache.delete(cache.keys().next().value);
      return entry;
    } catch (error) {
      signal?.throwIfAborted();
      // A transport failure is an honest offline answer, never a throw.
      entry.error = String(error?.message || error || 'network error');
      entry.offline = true;
      return entry;
    }
  }

  function request(path, { params, signal } = {}) {
    assertReadPath(path);
    const url = buildUrl(path, params);
    const quick = cache.get(url);
    if (quick && now() - quick.at < quick.ttl)
      return Promise.resolve({ ...quick.result, cached: true });
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const step = () =>
        deliver(url, signal).then(resolve, (error) => {
          if (error?.name === 'AbortError') reject(error);
          else
            resolve({
              ok: false,
              source: SPARROWMAP_SOURCE,
              url,
              status: null,
              error: String(error?.message || error || 'network error'),
              offline: true,
            });
        });
      // The queue serializes and never drops: both lanes continue it.
      queue = queue.then(step, step);
    });
  }

  function normalizeRows(payload, normalize) {
    if (!Array.isArray(payload)) return null;
    const records = [];
    const seen = new Set();
    for (const row of payload) {
      const record = normalize(row);
      if (record && !seen.has(record.id)) {
        records.push(record);
        seen.add(record.id);
      }
    }
    return records;
  }

  /** The newest timestamp a feed returned, unix seconds, or null. */
  function newestTs(records) {
    let newest = null;
    for (const record of records) {
      if (record.atMs == null) continue;
      const seconds = record.atMs / 1000;
      if (newest == null || seconds > newest) newest = seconds;
    }
    return newest;
  }

  async function readSightings({ vclass, sinceSec, limit, signal }) {
    const params = {
      since: String(Math.floor(sinceSec)),
      limit: String(Math.min(limit, SPARROWMAP_LIMIT_CAP)),
    };
    if (vclass) params.vclass = vclass;
    const result = await request('/api/sightings', { params, signal });
    if (!result.ok) return { ...result, records: null };
    const records = normalizeRows(result.data, normalizeSightingRow);
    if (records == null)
      return {
        ...result,
        ok: false,
        error: 'Malformed sightings response',
        records: null,
      };
    return { ...result, records };
  }

  /**
   * The bounded cameras feed: a viewport `box` snapped outward to their
   * grid, else `public_cams=0`. Never unfiltered.
   */
  async function readCameras({ box, signal } = {}) {
    const params = usableBox(box)
      ? { box: snapBoxOutward(box) }
      : { public_cams: '0' };
    const result = await request('/api/nodes', { params, signal });
    if (!result.ok) return { ...result, records: null };
    const records = normalizeRows(result.data, normalizeCameraRow);
    if (records == null)
      return {
        ...result,
        ok: false,
        error: 'Malformed nodes response',
        records: null,
      };
    return { ...result, records };
  }

  return {
    /**
     * One on-demand snapshot: the published government-vehicle record, the
     * anonymous live road, the bounded cameras and the network stats, each
     * normalized. Never throws; `ok` is true when both sighting feeds
     * answered, and whatever did arrive is kept with `errors` naming the
     * rest. `offline` is true when the transport itself failed.
     */
    async getSnapshot({ signal, box = null } = {}) {
      const atMs = now();
      const seconds = Math.floor(atMs / 1000);
      const errors = {};
      const read = async (name, run) => {
        try {
          return await run();
        } catch (error) {
          signal?.throwIfAborted();
          errors[name] = String(error?.message || error);
          return null;
        }
      };
      // One request at a time, in a fixed order: government, anonymous,
      // cameras, stats.
      const governmentSince =
        cursors.government != null
          ? Math.max(
              cursors.government,
              seconds - SPARROWMAP_GOVERNMENT_WINDOW_SEC,
            )
          : seconds - SPARROWMAP_GOVERNMENT_WINDOW_SEC;
      const anonymousSince =
        cursors.anonymous != null
          ? Math.max(
              cursors.anonymous,
              seconds - SPARROWMAP_ANONYMOUS_WINDOW_SEC,
            )
          : seconds - SPARROWMAP_ANONYMOUS_WINDOW_SEC;
      const government = await read('government', () =>
        readSightings({
          vclass: 'public',
          sinceSec: governmentSince,
          limit: 500,
          signal,
        }),
      );
      const anonymous = await read('anonymous', () =>
        readSightings({
          sinceSec: anonymousSince,
          limit: 400,
          signal,
        }),
      );
      const cameras = await read('cameras', () => readCameras({ box, signal }));
      const stats = await read('stats', async () => {
        const result = await request('/api/stats', { signal });
        if (!result.ok) return null;
        return normalizeStats(result.data);
      });
      for (const [name, result] of [
        ['government', government],
        ['anonymous', anonymous],
        ['cameras', cameras],
      ]) {
        if (result && !result.ok) errors[name] = result.error || 'Unavailable';
      }
      const governmentRecords = government?.records || [];
      const anonymousRecords = anonymous?.records || [];
      const { government: govTier, anonymous: anonTier } = splitSightingRecords(
        [...governmentRecords, ...anonymousRecords],
      );
      const newestGovernment = newestTs(governmentRecords);
      const newestAnonymous = newestTs(anonymousRecords);
      // The cursor advances only when rows arrived: an empty answer keeps
      // the previous cursor, so the next identical query string keeps
      // hitting their cache instead of minting a new one every poll.
      if (newestGovernment != null) cursors.government = newestGovernment;
      if (newestAnonymous != null) cursors.anonymous = newestAnonymous;
      return {
        ok: Boolean(government?.ok) && Boolean(anonymous?.ok),
        source: SPARROWMAP_SOURCE,
        fetchedAt: atMs,
        government: govTier,
        anonymous: anonTier,
        cameras: cameras?.records || [],
        stats: stats || null,
        ...(Object.keys(errors).length ? { errors } : {}),
        ...(government?.offline || anonymous?.offline || cameras?.offline
          ? { offline: true }
          : {}),
      };
    },

    /** The bounded cameras feed on its own. */
    async getCameras({ box = null, signal } = {}) {
      const result = await readCameras({ box, signal });
      return {
        ok: result.ok,
        source: SPARROWMAP_SOURCE,
        url: result.url,
        status: result.status,
        records: result.records || [],
        ...(result.error ? { error: result.error } : {}),
        ...(result.offline ? { offline: true } : {}),
      };
    },

    async getStats({ signal } = {}) {
      const result = await request('/api/stats', { signal });
      return {
        ok: result.ok,
        source: SPARROWMAP_SOURCE,
        url: result.url,
        status: result.status,
        stats: result.ok ? normalizeStats(result.data) : null,
        ...(result.error ? { error: result.error } : {}),
        ...(result.offline ? { offline: true } : {}),
      };
    },

    async getPolicy({ signal } = {}) {
      const result = await request('/api/policy', { signal });
      return {
        ok: result.ok,
        source: SPARROWMAP_SOURCE,
        url: result.url,
        status: result.status,
        policy: result.ok ? normalizePolicy(result.data) : null,
        ...(result.error ? { error: result.error } : {}),
        ...(result.offline ? { offline: true } : {}),
      };
    },

    async getPlaces({ signal } = {}) {
      const result = await request('/api/places', { signal });
      return {
        ok: result.ok,
        source: SPARROWMAP_SOURCE,
        url: result.url,
        status: result.status,
        places: result.ok && result.data ? result.data : null,
        ...(result.error ? { error: result.error } : {}),
        ...(result.offline ? { offline: true } : {}),
      };
    },

    /**
     * The snapshot image a public-tier row publishes, as a URL the browser
     * loads (this app never fetches images itself), or null when the row
     * published none or the name is not the published shape.
     */
    snapshotUrl(record) {
      const name = safeSnapName(record?.snap ?? record?.snapFull);
      return name ? `${baseUrl}${SPARROWMAP_SNAP_PREFIX}${name}` : null;
    },

    /** The since-cursors, for tests and honest reporting. */
    cursors() {
      return { ...cursors };
    },
  };
}
