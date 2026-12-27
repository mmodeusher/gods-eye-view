/**
 * Shodan adapter — the opt-in, OFFICIAL programmatic path for the
 * domain/IP vertical's infrastructure recon (user decision, 2026-12-26:
 * add automated search/recon engines beyond Google, each opt-in with the
 * user's own keys, honestly capped and labelled).
 *
 * ── The reality this module is built under (stated plainly, never hidden) ──
 *
 * - Programmatic shodan.io HTML is NOT an option here: this module NEVER
 *   queries it. The only official programmatic path is the Shodan REST API
 *   (https://api.shodan.io), which is what this adapter speaks.
 * - The official path needs the USER'S OWN API key (the `key` query
 *   parameter), an opt-in setting persisted locally. OFF by default; with
 *   the key absent, the honest answer is "not queried" and ZERO network
 *   calls are made.
 * - FREE-TIER CAP, surfaced with every result: every Shodan account comes
 *   with a free API plan, but the plan is CREDIT-BASED — 1 query credit
 *   downloads up to 100 results, and a search consumes a credit when it
 *   uses a filter or asks for page 2 or beyond (a plain, first-page search
 *   consumes none). Shodan's billing page does not state the free account's
 *   credit amount; its help center states that IP host lookups may require
 *   at least a Shodan Membership. Every plan is rate-limited to 1 request
 *   per second. This adapter runs at most one call per lookup, awaited
 *   sequentially, and never pages.
 * - Shodan surfaces INFRASTRUCTURE facts (open ports, banners, hostnames,
 *   certificates, organisation) about internet-connected devices — NEVER
 *   people data. Every finding here is labelled "Shodan — internet-connected
 *   device data" and is LEAD MATERIAL, never proof. Nothing in this module
 *   confirms an account, an identity, or ownership — ever.
 *
 * ── Honesty rules this module holds itself to (Phase-1 discipline) ────────
 * - OFF by construction: reached only through
 *   `osintService.configureEngines({ shodan: { enabled: true } })`. With it
 *   off, no call is ever made and nothing phones home.
 * - Never throws: every call resolves to a normalized
 *   `{ ok, source, url, status?, data? | error?, offline? }`. A fetch
 *   failure marks the call `offline: true` ("unavailable offline"); the
 *   deterministic lookups that consume this layer keep rendering.
 * - `fetchImpl` is injectable (the repo's standard transport-stubbing
 *   idiom, see `osint/ai/localModelClient.js`) so unit tests need no
 *   network — and zero tests here touch the real network.
 * - No fabrication: a miss is reported as a miss, an absent key is
 *   reported as an absent key, a credit wall is reported as a credit wall.
 *   A 404 host miss is NOT proof the host does not exist.
 *
 * Strings in this module are transport-level only; no user-facing copy
 * lives here (wording happens at render time, per docs/I18N.md). The
 * honest ToS/cap/credit notes are service-level English assembled for the
 * result shape, mirroring `osint/customSearchAdapter.js`.
 *
 * @module osint/shodanAdapter
 */

/** The official Shodan REST API base URL. */
export const SHODAN_API_BASE = 'https://api.shodan.io';

/** The official host-information endpoint (IP → services Shodan recorded). */
export const SHODAN_HOST_PATH = '/shodan/host';

/** The official search endpoint (Shodan query syntax). */
export const SHODAN_SEARCH_PATH = '/shodan/host/search';

/** The source label carried on every normalized call. */
export const SHODAN_SOURCE = 'shodan';

/**
 * The User-Agent every request sends: it names this app and links its
 * repository so the endpoint is unambiguous on the wire.
 */
export const SHODAN_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The label a rendered Shodan finding carries. */
export const SHODAN_SOURCE_LABEL = 'Shodan — internet-connected device data';

/**
 * Free-tier reality, stated as constants so the caps are never vague.
 * Shodan's billing page does not state the free account's credit amount;
 * the help center states IP host lookups may require at least a Shodan
 * Membership, and every plan is rate-limited to 1 request per second.
 */
export const SHODAN_RATE_LIMIT_REQUESTS_PER_SECOND = 1;
export const SHODAN_QUERY_CREDIT_RESULTS = 100;

/**
 * Search matches reported per call — Shodan serves 100 per page; reporting
 * all of them (with their banners) would bloat the result, so the first
 * matches are reported faithfully and the total is surfaced as-is.
 */
export const SHODAN_SEARCH_MATCHES_REPORTED = 10;

/**
 * At most this many Shodan calls run per lookup — one host lookup for an
 * IP input, one plain search for a domain input. Sequential, never paging.
 */
export const MAX_SHODAN_LOOKUPS_PER_LOOKUP = 1;

/**
 * The honest scope note every enabled Shodan result carries: the
 * official-API-only discipline, the credit/rate-limit reality, the
 * infrastructure-only scope, and the lead-material caveat.
 */
export const SHODAN_NOTE =
  'Official Shodan REST API only — this app NEVER queries the shodan.io ' +
  'HTML site programmatically. Shodan surfaces INFRASTRUCTURE facts ' +
  '(open ports, banners, hostnames, certificates, organisation) about ' +
  'internet-connected devices — NEVER people data; these results are ' +
  'never identity evidence. Every account comes with a free API plan, but ' +
  'it is credit-based (1 query credit downloads up to 100 results; a ' +
  'filtered search or page 2+ consumes one — a plain first-page search ' +
  "consumes none), the billing page does not state the free account's " +
  'credit amount, and its help center states IP host lookups may require ' +
  'at least a Shodan Membership. All plans are rate-limited to 1 request ' +
  'per second; at most 1 call runs per lookup. A 404 host miss is NOT ' +
  'proof the host does not exist. Every finding is lead material, never ' +
  'proof — no account, identity or ownership is ever confirmed here.';

/**
 * @param {unknown} value
 * @returns {string} A trimmed string ('' for null/undefined).
 */
function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param {string[]} values
 * @returns {string[]} The same list, trimmed and filtered to non-empty.
 */
function cleanList(values) {
  return (Array.isArray(values) ? values : [])
    .map((value) => asText(value))
    .filter(Boolean);
}

/**
 * Create the opt-in Shodan adapter.
 *
 * `host` and `search` return `{ ok, source, url, status?, data? | error?,
 * offline?, keyRequired? }` and never throw. With the key absent, the
 * honest answer is "not queried" and ZERO network calls are made.
 * `fetchImpl` is injectable so tests need no network.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport (tests stub
 *   it; the default is the global fetch)
 * @returns {{
 *   host: (ip: string, options?: { apiKey?: string }) => Promise<object>,
 *   search: (query: string, options?: { apiKey?: string }) => Promise<object>
 * }}
 */
export function createShodanAdapter({ fetchImpl } = {}) {
  const transport =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : (...args) => globalThis.fetch(...args);

  /**
   * Normalize a failed or absent-credential call into the honest shape.
   * @param {string | null} url
   * @param {number | null} status
   * @param {string} error
   * @param {boolean} [keyRequired]
   * @returns {object}
   */
  const failure = (url, status, error, keyRequired) => ({
    ok: false,
    source: SHODAN_SOURCE,
    url,
    ...(status != null ? { status } : {}),
    ...(keyRequired ? { keyRequired: true } : {}),
    error,
  });

  /**
   * Look up every service Shodan has recorded on one IP address.
   * @param {string} ip - The IPv4/IPv6 address
   * @param {Object} [options]
   * @param {string} [options.apiKey] - Opt-in user-supplied Shodan API key
   * @returns {Promise<object>} Normalized call result
   */
  async function host(ip, { apiKey } = {}) {
    const address = asText(ip);
    if (!address) {
      return failure(
        null,
        null,
        'No IP address provided for the Shodan lookup.',
      );
    }
    const key = String(apiKey ?? '').trim();
    if (!key) {
      // Honest absence: the official API needs the user's key, so nothing
      // is queried and nothing is invented. Zero network calls on this path.
      return failure(
        null,
        null,
        "Shodan requires the user's own API key — not queried; nothing " +
          'fabricated. The shodan.io HTML site is NOT an alternative: this ' +
          'app never scrapes it.',
        true,
      );
    }
    const requestUrl =
      `${SHODAN_API_BASE}${SHODAN_HOST_PATH}/${encodeURIComponent(address)}` +
      `?key=${encodeURIComponent(key)}`;
    try {
      const response = await transport(requestUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': SHODAN_USER_AGENT,
        },
      });
      if (!response || response.ok !== true) {
        const status = response?.status ?? null;
        if (status === 401) {
          return failure(
            requestUrl,
            status,
            'Shodan rejected the request (401) — the API key is invalid, ' +
              "or the account lacks access to this endpoint (Shodan's help " +
              'center states IP host lookups may require at least a Shodan ' +
              'Membership). An honest answer; it is never worked around.',
          );
        }
        if (status === 404) {
          return failure(
            requestUrl,
            status,
            'Shodan has no host record for this address (404) — a miss is ' +
              "NOT proof the host does not exist; Shodan's index is " +
              'incomplete.',
          );
        }
        if (status === 429) {
          return failure(
            requestUrl,
            status,
            'Shodan rate limit exceeded (429) — every plan is limited to 1 ' +
              'request per second; wait before retrying.',
          );
        }
        return failure(requestUrl, status, `HTTP ${status ?? 'no response'}`);
      }
      const body = await response.json();
      return {
        ok: true,
        source: SHODAN_SOURCE,
        url: requestUrl,
        status: response.status ?? 200,
        data: {
          query: address,
          host: {
            ip: asText(body?.ip) || address,
            hostnames: cleanList(body?.hostnames),
            ports: (Array.isArray(body?.ports) ? body.ports : []).filter(
              (port) => typeof port === 'number',
            ),
            org: asText(body?.org) || null,
            isp: asText(body?.isp) || null,
            asn: asText(body?.asn) || null,
          },
          caveat:
            'Infrastructure facts Shodan recorded about internet-connected ' +
            'devices — never people data, never identity evidence; leads, ' +
            'never proof. Banners are not carried here (they can contain ' +
            'sensitive content and bloat the result).',
        },
      };
    } catch (error) {
      return {
        ...failure(requestUrl, null, error?.message || 'fetch failed'),
        offline: true,
      };
    }
  }

  /**
   * Run one plain-text search over Shodan's recorded banners. A plain
   * first-page search (no filter, page 1) consumes no query credits.
   * @param {string} query - The Shodan search query
   * @param {Object} [options]
   * @param {string} [options.apiKey] - Opt-in user-supplied Shodan API key
   * @returns {Promise<object>} Normalized call result
   */
  async function search(query, { apiKey } = {}) {
    const q = String(query ?? '').trim();
    if (!q) {
      return failure(
        null,
        null,
        'No search query provided for the Shodan lookup.',
      );
    }
    const key = String(apiKey ?? '').trim();
    if (!key) {
      // Honest absence: the official API needs the user's key, so nothing
      // is queried and nothing is invented. Zero network calls on this path.
      return failure(
        null,
        null,
        "Shodan requires the user's own API key — not queried; nothing " +
          'fabricated. The shodan.io HTML site is NOT an alternative: this ' +
          'app never scrapes it.',
        true,
      );
    }
    const requestUrl =
      `${SHODAN_API_BASE}${SHODAN_SEARCH_PATH}` +
      `?key=${encodeURIComponent(key)}` +
      `&query=${encodeURIComponent(q)}`;
    try {
      const response = await transport(requestUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': SHODAN_USER_AGENT,
        },
      });
      if (!response || response.ok !== true) {
        const status = response?.status ?? null;
        if (status === 401) {
          return failure(
            requestUrl,
            status,
            'Shodan rejected the request (401) — the API key is invalid, or ' +
              'the account has run out of query credits. An honest answer; ' +
              'it is never worked around.',
          );
        }
        if (status === 429) {
          return failure(
            requestUrl,
            status,
            'Shodan rate limit exceeded (429) — every plan is limited to 1 ' +
              'request per second; wait before retrying.',
          );
        }
        return failure(requestUrl, status, `HTTP ${status ?? 'no response'}`);
      }
      const body = await response.json();
      const matches = (Array.isArray(body?.matches) ? body.matches : [])
        .slice(0, SHODAN_SEARCH_MATCHES_REPORTED)
        .map((match) => ({
          ip: asText(match?.ip_str) || null,
          port: typeof match?.port === 'number' ? match.port : null,
          product: asText(match?.product) || null,
          org: asText(match?.org) || null,
          hostnames: cleanList(match?.hostnames),
        }))
        .filter((match) => match.ip);
      return {
        ok: true,
        source: SHODAN_SOURCE,
        url: requestUrl,
        status: response.status ?? 200,
        data: {
          query: q,
          matches,
          total: typeof body?.total === 'number' ? body.total : null,
          reported: matches.length,
          caveat:
            'Infrastructure facts Shodan recorded about internet-connected ' +
            'devices — never people data, never identity evidence; leads, ' +
            'never proof. A plain first-page search consumes no query ' +
            'credits; filtered searches and page 2+ consume one each.',
        },
      };
    } catch (error) {
      return {
        ...failure(requestUrl, null, error?.message || 'fetch failed'),
        offline: true,
      };
    }
  }

  return { host, search };
}

/**
 * Attach the opt-in Shodan findings to a successful domain/IP vertical
 * result, or leave the result untouched when the switch is off. Mutates and
 * returns `result`; never throws.
 *
 * Scope: the domain/IP vertical ONLY — an `ip` result gets one host lookup,
 * a `domain` result gets one plain-text search, and anything else (a URL,
 * media, an unknown kind) gets an honest empty set: a URL or filename is
 * not a host/IP identifier for Shodan's endpoint set, and guessing would be
 * fabrication. At most MAX_SHODAN_LOOKUPS_PER_LOOKUP call runs per lookup,
 * awaited sequentially — never paging.
 *
 * @param {Object} result - A successful domain/IP vertical result
 * @param {Object} [config] - `{ enabled, apiKey?, fetchImpl? }` from the
 *   service. Absent or `enabled !== true` means OFF: the result is returned
 *   unchanged and ZERO network calls are made.
 * @returns {Promise<Object>} The (possibly enriched) result
 */
export async function attachShodanFindings(result, config = {}) {
  if (!result || config?.enabled !== true) return result;
  const adapter = createShodanAdapter({
    ...(typeof config.fetchImpl === 'function'
      ? { fetchImpl: config.fetchImpl }
      : {}),
  });
  const annotate = (call) => ({
    ...call,
    note: call.ok
      ? null
      : call.offline
        ? 'unavailable offline'
        : (call.error ?? 'lookup failed'),
  });

  try {
    const type = result?.type;
    const target = asText(result?.input);
    // A URL input is NOT queried: a URL is not a host/IP identifier for
    // Shodan's endpoint set, and deriving one would be a guess. The honest
    // answer is an empty set — the host can be looked up by entering it.
    const isUrl = result?.inputWasUrl === true;
    let call = null;
    if (!isUrl && type === 'ip' && target) {
      call = annotate(await adapter.host(target, { apiKey: config.apiKey }));
    } else if (!isUrl && type === 'domain' && target) {
      // A plain-text domain sweep: no filter, page 1 — the credit-free
      // search shape Shodan documents. Not a DNS/subdomain enumeration, and
      // the note says so.
      call = annotate(await adapter.search(target, { apiKey: config.apiKey }));
    }
    result.shodan = {
      enabled: true,
      calls: call ? [call] : [],
      note: SHODAN_NOTE,
    };
  } catch {
    // The adapters never throw, but the layer must not either: an unexpected
    // failure degrades to an honest empty finding set, never a broken lookup.
  }
  return result;
}

export default {
  createShodanAdapter,
  attachShodanFindings,
  SHODAN_API_BASE,
  SHODAN_HOST_PATH,
  SHODAN_SEARCH_PATH,
  SHODAN_SOURCE,
  SHODAN_USER_AGENT,
  SHODAN_SOURCE_LABEL,
  SHODAN_NOTE,
  SHODAN_RATE_LIMIT_REQUESTS_PER_SECOND,
  SHODAN_QUERY_CREDIT_RESULTS,
  SHODAN_SEARCH_MATCHES_REPORTED,
  MAX_SHODAN_LOOKUPS_PER_LOOKUP,
};
