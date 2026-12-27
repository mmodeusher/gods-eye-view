/**
 * Censys adapter — the opt-in, OFFICIAL programmatic path for the
 * domain/IP vertical's internet-wide-scan recon (user decision, 2026-12-26:
 * add automated search/recon engines beyond Google, each opt-in with the
 * user's own keys, honestly capped and labelled).
 *
 * ── The reality this module is built under (stated plainly, never hidden) ──
 *
 * - Programmatic censys.io HTML is NOT an option here: this module NEVER
 *   queries it. The only official programmatic path is the Censys Platform
 *   API (https://api.platform.censys.io), which is what this adapter speaks.
 *   The legacy Search API v2 (search.censys.io/api/v2) has been disabled
 *   for Free users; this adapter pins the current Platform API.
 * - The official path needs the USER'S OWN Personal Access Token (the
 *   `Authorization: Bearer` header), an opt-in setting persisted locally.
 *   OFF by default; with the token absent, the honest answer is "not
 *   queried" and ZERO network calls are made.
 * - FREE-TIER CAP, surfaced with every result: Censys Free accounts get 100
 *   credits per month (unused credits expire monthly) plus five free
 *   Platform API or UI actions per day, ONE concurrent request, and one page
 *   of 100 results per query. Free users only have access to the host, web
 *   property and certificate LOOKUP endpoints — the search endpoints are
 *   paid-tier only. This adapter runs at most one lookup per lookup,
 *   awaited sequentially, and never pages.
 * - Censys surfaces INFRASTRUCTURE facts (services, ports, banners,
 *   certificates, hostnames, ASN) about internet-wide scan data — NEVER
 *   people data. Every finding here is labelled "Censys — internet-wide
 *   scan data" and is LEAD MATERIAL, never proof. Nothing in this module
 *   confirms an account, an identity, or ownership — ever.
 *
 * ── Honesty rules this module holds itself to (Phase-1 discipline) ────────
 * - OFF by construction: reached only through
 *   `osintService.configureEngines({ censys: { enabled: true } })`. With it
 *   off, no call is ever made and nothing phones home.
 * - Never throws: every call resolves to a normalized
 *   `{ ok, source, url, status?, data? | error?, offline? }`. A fetch
 *   failure marks the call `offline: true` ("unavailable offline"); the
 *   deterministic lookups that consume this layer keep rendering.
 * - `fetchImpl` is injectable (the repo's standard transport-stubbing
 *   idiom, see `osint/ai/localModelClient.js`) so unit tests need no
 *   network — and zero tests here touch the real network.
 * - No fabrication: a miss is reported as a miss, an absent token is
 *   reported as an absent token, a credit wall is reported as a credit
 *   wall. A 404 is NOT proof the asset does not exist.
 *
 * Strings in this module are transport-level only; no user-facing copy
 * lives here (wording happens at render time, per docs/I18N.md). The
 * honest ToS/cap/credit notes are service-level English assembled for the
 * result shape, mirroring `osint/customSearchAdapter.js`.
 *
 * @module osint/censysAdapter
 */

/** The official Censys Platform API base URL. */
export const CENSYS_API_BASE = 'https://api.platform.censys.io';

/** The official host-lookup endpoint path (host_id is the IP address). */
export const CENSYS_HOST_PATH = '/v3/global/asset/host';

/**
 * The official web-property-lookup endpoint path. Censys keys web
 * properties by `hostname:port` — a bare domain is NOT a valid identifier,
 * so the adapter pins the standard HTTPS port and states the presumption
 * with every result (a 404 there is NOT proof the domain has no web
 * property; other ports were not queried).
 */
export const CENSYS_WEBPROPERTY_PATH = '/v3/global/asset/webproperty';

/** The port a domain's web property is looked up on (the honest presumption). */
export const CENSYS_WEBPROPERTY_PORT = 443;

/** The source label carried on every normalized call. */
export const CENSYS_SOURCE = 'censys';

/**
 * The User-Agent every request sends: it names this app and links its
 * repository so the endpoint is unambiguous on the wire.
 */
export const CENSYS_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The label a rendered Censys finding carries. */
export const CENSYS_SOURCE_LABEL = 'Censys — internet-wide scan data';

/** The Accept header the host-lookup endpoint documents. */
export const CENSYS_HOST_ACCEPT = 'application/vnd.censys.api.v3.host.v1+json';

/** The Accept header the web-property-lookup endpoint documents. */
export const CENSYS_WEBPROPERTY_ACCEPT =
  'application/vnd.censys.api.v3.webproperty.v1+json';

/**
 * Free-tier reality, stated as constants so the caps are never vague.
 * Free accounts: 100 credits/month (expiring), five free Platform API or UI
 * actions per day, one concurrent request, one page of 100 results.
 */
export const CENSYS_FREE_CREDITS_PER_MONTH = 100;
export const CENSYS_FREE_DAILY_ACTIONS = 5;
export const CENSYS_FREE_CONCURRENT_REQUESTS = 1;

/**
 * At most this many Censys lookups run per lookup — one host lookup for an
 * IP input, one web-property lookup for a domain input. Sequential, never
 * paging.
 */
export const MAX_CENSYS_LOOKUPS_PER_LOOKUP = 1;

/**
 * The honest scope note every enabled Censys result carries: the
 * official-API-only discipline, the credit/concurrency reality, the
 * infrastructure-only scope, and the lead-material caveat.
 */
export const CENSYS_NOTE =
  'Official Censys Platform API only — this app NEVER queries the censys.io ' +
  'HTML site programmatically, and the legacy Search API v2 has been ' +
  'disabled for Free users. Censys surfaces INFRASTRUCTURE facts (services, ' +
  'ports, banners, certificates, hostnames, ASN) about internet-wide scan ' +
  'data — NEVER people data; these results are never identity evidence. ' +
  'Free accounts get 100 credits per month (expiring) plus five free API ' +
  'actions per day, one concurrent request, and one page of 100 results; ' +
  'Free users only have the host/web-property/certificate LOOKUP endpoints ' +
  '(search is paid-tier). At most 1 lookup runs per lookup. Web properties ' +
  'are keyed by hostname:port — a domain is looked up on port 443 only, and ' +
  'a 404 there is NOT proof the domain has no web property. A 404 is never ' +
  'proof an asset does not exist. Every finding is lead material, never ' +
  'proof — no account, identity or ownership is ever confirmed here.';

/**
 * @param {unknown} value
 * @returns {string} A trimmed string ('' for null/undefined).
 */
function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Create the opt-in Censys adapter.
 *
 * `host` and `webProperty` return `{ ok, source, url, status?, data? |
 * error?, offline?, keyRequired? }` and never throw. With the Personal
 * Access Token absent, the honest answer is "not queried" and ZERO network
 * calls are made. `fetchImpl` is injectable so tests need no network.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport (tests stub
 *   it; the default is the global fetch)
 * @returns {{
 *   host: (ip: string, options?: { pat?: string }) => Promise<object>,
 *   webProperty: (domain: string, options?: { pat?: string }) => Promise<object>
 * }}
 */
export function createCensysAdapter({ fetchImpl } = {}) {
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
    source: CENSYS_SOURCE,
    url,
    ...(status != null ? { status } : {}),
    ...(keyRequired ? { keyRequired: true } : {}),
    error,
  });

  /**
   * Look up one host by IP address (the free-tier-eligible host lookup).
   * @param {string} ip - The IPv4/IPv6 address
   * @param {Object} [options]
   * @param {string} [options.pat] - Opt-in user-supplied Censys PAT
   * @returns {Promise<object>} Normalized call result
   */
  async function host(ip, { pat } = {}) {
    const address = asText(ip);
    if (!address) {
      return failure(
        null,
        null,
        'No IP address provided for the Censys lookup.',
      );
    }
    const token = String(pat ?? '').trim();
    if (!token) {
      // Honest absence: the official API needs the user's token, so nothing
      // is queried and nothing is invented. Zero network calls on this path.
      return failure(
        null,
        null,
        "Censys requires the user's own Personal Access Token — not " +
          'queried; nothing fabricated. The censys.io HTML site is NOT an ' +
          'alternative: this app never scrapes it.',
        true,
      );
    }
    const requestUrl = `${CENSYS_API_BASE}${CENSYS_HOST_PATH}/${encodeURIComponent(address)}`;
    try {
      const response = await transport(requestUrl, {
        headers: {
          Accept: CENSYS_HOST_ACCEPT,
          Authorization: `Bearer ${token}`,
          'User-Agent': CENSYS_USER_AGENT,
        },
      });
      if (!response || response.ok !== true) {
        const status = response?.status ?? null;
        if (status === 401) {
          return failure(
            requestUrl,
            status,
            'Censys rejected the Personal Access Token (401) — the token is ' +
              'invalid or inactive. An honest answer; it is never worked ' +
              'around.',
          );
        }
        if (status === 403) {
          return failure(
            requestUrl,
            status,
            'Censys refused the request (403) — the token lacks permission ' +
              'for this data on this plan (Free accounts have the lookup ' +
              'endpoints only). An honest answer; it is never worked around.',
          );
        }
        if (status === 404) {
          return failure(
            requestUrl,
            status,
            'Censys has no host record for this address (404) — a miss is ' +
              "NOT proof the host does not exist; Censys' index is " +
              'incomplete.',
          );
        }
        if (status === 429) {
          return failure(
            requestUrl,
            status,
            'Censys concurrency limit exceeded (429) — Free accounts allow ' +
              'one concurrent request; wait before retrying.',
          );
        }
        return failure(requestUrl, status, `HTTP ${status ?? 'no response'}`);
      }
      const body = await response.json();
      const resource = body?.result;
      const services = (
        Array.isArray(resource?.services) ? resource.services : []
      )
        .map((service) => ({
          port: typeof service?.port === 'number' ? service.port : null,
          service_name: asText(service?.service_name) || null,
        }))
        .filter((service) => service.port != null);
      return {
        ok: true,
        source: CENSYS_SOURCE,
        url: requestUrl,
        status: response.status ?? 200,
        data: {
          query: address,
          host: {
            ip: asText(resource?.ip) || address,
            services,
          },
          caveat:
            'Infrastructure facts from Censys internet-wide scan data — ' +
            'never people data, never identity evidence; leads, never ' +
            'proof.',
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
   * Look up one web property by hostname (keyed `hostname:port`; the port
   * is the honest presumption stated in CENSYS_NOTE).
   * @param {string} domain - The hostname (no port)
   * @param {Object} [options]
   * @param {string} [options.pat] - Opt-in user-supplied Censys PAT
   * @returns {Promise<object>} Normalized call result
   */
  async function webProperty(domain, { pat } = {}) {
    const hostname = asText(domain).toLowerCase();
    if (!hostname) {
      return failure(
        null,
        null,
        'No hostname provided for the Censys web-property lookup.',
      );
    }
    const token = String(pat ?? '').trim();
    if (!token) {
      // Honest absence: the official API needs the user's token, so nothing
      // is queried and nothing is invented. Zero network calls on this path.
      return failure(
        null,
        null,
        "Censys requires the user's own Personal Access Token — not " +
          'queried; nothing fabricated. The censys.io HTML site is NOT an ' +
          'alternative: this app never scrapes it.',
        true,
      );
    }
    // The documented identifier shape is a raw `hostname:port` (e.g.
    // `platform.censys.io:80`). A structurally plain hostname is sent raw
    // to match the documented example exactly; anything else is encoded, so
    // a hostile input can never reshape the path.
    const identifier = `${hostname}:${CENSYS_WEBPROPERTY_PORT}`;
    const idPath = /^[A-Za-z0-9.-]+$/.test(hostname)
      ? identifier
      : encodeURIComponent(identifier);
    const requestUrl = `${CENSYS_API_BASE}${CENSYS_WEBPROPERTY_PATH}/${idPath}`;
    try {
      const response = await transport(requestUrl, {
        headers: {
          Accept: CENSYS_WEBPROPERTY_ACCEPT,
          Authorization: `Bearer ${token}`,
          'User-Agent': CENSYS_USER_AGENT,
        },
      });
      if (!response || response.ok !== true) {
        const status = response?.status ?? null;
        if (status === 401) {
          return failure(
            requestUrl,
            status,
            'Censys rejected the Personal Access Token (401) — the token is ' +
              'invalid or inactive. An honest answer; it is never worked ' +
              'around.',
          );
        }
        if (status === 403) {
          return failure(
            requestUrl,
            status,
            'Censys refused the request (403) — the token lacks permission ' +
              'for this data on this plan (Free accounts have the lookup ' +
              'endpoints only). An honest answer; it is never worked around.',
          );
        }
        if (status === 404) {
          return failure(
            requestUrl,
            status,
            `Censys has no web-property record for ${identifier} (404) — a ` +
              'miss is NOT proof the domain has no web property: Censys ' +
              'keys web properties by hostname:port and other ports were ' +
              'not queried.',
          );
        }
        if (status === 429) {
          return failure(
            requestUrl,
            status,
            'Censys concurrency limit exceeded (429) — Free accounts allow ' +
              'one concurrent request; wait before retrying.',
          );
        }
        return failure(requestUrl, status, `HTTP ${status ?? 'no response'}`);
      }
      const body = await response.json();
      const resource = body?.result;
      return {
        ok: true,
        source: CENSYS_SOURCE,
        url: requestUrl,
        status: response.status ?? 200,
        data: {
          query: identifier,
          webProperty: {
            hostname: asText(resource?.hostname) || hostname,
            port:
              typeof resource?.port === 'number'
                ? resource.port
                : CENSYS_WEBPROPERTY_PORT,
          },
          caveat:
            'Infrastructure facts from Censys internet-wide scan data — ' +
            'never people data, never identity evidence; leads, never ' +
            'proof. Web properties are keyed by hostname:port; a 404 is ' +
            'NOT proof the domain has no web property.',
        },
      };
    } catch (error) {
      return {
        ...failure(requestUrl, null, error?.message || 'fetch failed'),
        offline: true,
      };
    }
  }

  return { host, webProperty };
}

/**
 * Attach the opt-in Censys findings to a successful domain/IP vertical
 * result, or leave the result untouched when the switch is off. Mutates and
 * returns `result`; never throws.
 *
 * Scope: the domain/IP vertical ONLY — an `ip` result gets one host
 * lookup, a `domain` result gets one web-property lookup on the documented
 * `hostname:443` key, and anything else (a URL, media, an unknown kind)
 * gets an honest empty set: a URL or filename is not a host/IP identifier
 * for Censys's endpoint set, and guessing would be fabrication. At most
 * MAX_CENSYS_LOOKUPS_PER_LOOKUP call runs per lookup, awaited sequentially
 * — never paging.
 *
 * @param {Object} result - A successful domain/IP vertical result
 * @param {Object} [config] - `{ enabled, pat?, fetchImpl? }` from the
 *   service. Absent or `enabled !== true` means OFF: the result is returned
 *   unchanged and ZERO network calls are made.
 * @returns {Promise<Object>} The (possibly enriched) result
 */
export async function attachCensysFindings(result, config = {}) {
  if (!result || config?.enabled !== true) return result;
  const adapter = createCensysAdapter({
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
    // Censys's endpoint set, and deriving one would be a guess. The honest
    // answer is an empty set — the host can be looked up by entering it.
    const isUrl = result?.inputWasUrl === true;
    let call = null;
    if (!isUrl && type === 'ip' && target) {
      call = annotate(await adapter.host(target, { pat: config.pat }));
    } else if (!isUrl && type === 'domain' && target) {
      call = annotate(await adapter.webProperty(target, { pat: config.pat }));
    }
    result.censys = {
      enabled: true,
      calls: call ? [call] : [],
      note: CENSYS_NOTE,
    };
  } catch {
    // The adapters never throw, but the layer must not either: an unexpected
    // failure degrades to an honest empty finding set, never a broken lookup.
  }
  return result;
}

export default {
  createCensysAdapter,
  attachCensysFindings,
  CENSYS_API_BASE,
  CENSYS_HOST_PATH,
  CENSYS_WEBPROPERTY_PATH,
  CENSYS_WEBPROPERTY_PORT,
  CENSYS_SOURCE,
  CENSYS_USER_AGENT,
  CENSYS_SOURCE_LABEL,
  CENSYS_HOST_ACCEPT,
  CENSYS_WEBPROPERTY_ACCEPT,
  CENSYS_NOTE,
  CENSYS_FREE_CREDITS_PER_MONTH,
  CENSYS_FREE_DAILY_ACTIONS,
  CENSYS_FREE_CONCURRENT_REQUESTS,
  MAX_CENSYS_LOOKUPS_PER_LOOKUP,
};
