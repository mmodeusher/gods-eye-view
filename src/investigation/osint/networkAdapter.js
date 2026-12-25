/**
 * Network adapter — the opt-in RDAP / DNS-over-HTTPS transport for the
 * domain/IP vertical (plans/osint-ai-buildout.md §8 Q6, decision #6).
 *
 * This module is OFF by construction: it is only ever reached through
 * `osintService.configureNetwork({ enabled: true })`, and every result it
 * produces is clearly labelled with its network source so local facts and
 * network-sourced facts are never confused. It speaks two public, passive
 * data protocols and nothing else:
 *
 * - RDAP (RFC 9082/9083) via the rdap.org bootstrap — registration data
 *   for a domain (`/domain/<name>`) or an IP (`/ip/<ip>`).
 * - DNS-over-HTTPS (RFC 8484) via dns.google/resolve — an A-record answer
 *   for a domain.
 *
 * No scraping, no active reconnaissance, no bursts: the vertical awaits
 * these calls sequentially and makes at most one call per lookup type per
 * domain. Every call resolves to a normalized result and never throws — an
 * offline machine must not break the deterministic lookups that consume
 * this layer; `fetchImpl` is injectable (the repo's standard
 * transport-stubbing idiom, see `osint/ai/localModelClient.js`) so unit
 * tests need no network.
 *
 * Strings in this module are transport-level only; no user-facing copy
 * lives here (wording happens at render time, per docs/I18N.md).
 *
 * @module osint/networkAdapter
 */

/** RDAP bootstrap endpoint (rdap.org redirects to the right registry). */
export const RDAP_BASE_URL = 'https://rdap.org';

/** DNS-over-HTTPS resolver endpoint (Google Public DNS, RFC 8484). */
export const DOH_RESOLVE_URL = 'https://dns.google/resolve';

/** The lookup kinds this adapter speaks, as labels on every result. */
export const NETWORK_SOURCES = Object.freeze({
  RDAP: 'rdap',
  DOH: 'doh',
});

/**
 * Create the opt-in network adapter.
 *
 * Each method returns `{ ok, source, url, ... }` and never throws:
 * transport failures carry `offline: true` (the machine could not be
 * reached), HTTP failures carry the status, and successful calls carry a
 * compact, faithful subset of the response under `data` (never the raw
 * payload — cached results stay small and nothing is embellished).
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport (tests stub
 *   it; the default is the global fetch)
 * @returns {{
 *   rdapDomain: (name: string) => Promise<object>,
 *   rdapIp: (ip: string) => Promise<object>,
 *   dohA: (name: string) => Promise<object>
 * }}
 */
export function createNetworkAdapter({ fetchImpl } = {}) {
  const transport =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : (...args) => globalThis.fetch(...args);

  /**
   * One JSON GET, normalized. Never throws.
   * @param {string} url
   * @returns {Promise<{ ok: boolean, status: number | null, data?: object, error?: string, offline?: boolean }>}
   */
  async function requestJson(url) {
    try {
      const response = await transport(url, {
        headers: { Accept: 'application/json' },
      });
      if (!response || response.ok !== true) {
        return {
          ok: false,
          status: response?.status ?? null,
          error: `HTTP ${response?.status ?? 'no response'}`,
        };
      }
      return {
        ok: true,
        status: response.status ?? 200,
        data: await response.json(),
      };
    } catch (error) {
      return {
        ok: false,
        status: null,
        error: error?.message || 'fetch failed',
        offline: true,
      };
    }
  }

  /**
   * Faithful, compact RDAP event list (action + date pairs).
   * @param {unknown} events
   * @returns {Array<{ action: string | null, date: string | null }>}
   */
  function compactEvents(events) {
    if (!Array.isArray(events)) return [];
    return events.slice(0, 6).map((event) => ({
      action: event?.eventAction ?? null,
      date: event?.eventDate ?? null,
    }));
  }

  /**
   * Faithful, compact registrant/registrar names from an RDAP entity list.
   * Each entity carries a `roles` array and a vCard 4.0 `vcardArray`; the
   * "fn" (formatted name) of the entity whose roles include "registrant" is
   * the registrant, and "registrar" likewise. Null when absent — ownership is
   * lead material, never guessed.
   * @param {unknown} entities
   * @returns {{ registrant: string | null, registrar: string | null }}
   */
  function compactOwnership(entities) {
    const ownership = { registrant: null, registrar: null };
    if (!Array.isArray(entities)) return ownership;
    for (const entity of entities) {
      const roles = Array.isArray(entity?.roles) ? entity.roles : [];
      const role = roles.includes('registrant')
        ? 'registrant'
        : roles.includes('registrar')
          ? 'registrar'
          : null;
      if (!role || ownership[role]) continue;
      const vcard = Array.isArray(entity?.vcardArray) ? entity.vcardArray : [];
      const rows = Array.isArray(vcard[1]) ? vcard[1] : [];
      const fn = rows.find((row) => Array.isArray(row) && row[0] === 'fn');
      const name =
        Array.isArray(fn) && typeof fn[3] === 'string' ? fn[3].trim() : '';
      if (name) ownership[role] = name;
    }
    return ownership;
  }

  /**
   * RDAP registration lookup for a domain.
   * @param {string} name - Domain name (already validated upstream)
   * @returns {Promise<object>} `{ ok, source: 'rdap', url, data? | error?, offline?, status? }`
   */
  async function rdapDomain(name) {
    const url = `${RDAP_BASE_URL}/domain/${encodeURIComponent(name)}`;
    const result = await requestJson(url);
    if (!result.ok) {
      return {
        ok: false,
        source: NETWORK_SOURCES.RDAP,
        url,
        status: result.status,
        error: result.error,
        ...(result.offline ? { offline: true } : {}),
      };
    }
    return {
      ok: true,
      source: NETWORK_SOURCES.RDAP,
      url,
      status: result.status,
      data: {
        handle: result.data?.handle ?? null,
        ldhName: result.data?.ldhName ?? null,
        events: compactEvents(result.data?.events),
        ...compactOwnership(result.data?.entities),
      },
    };
  }

  /**
   * RDAP registration lookup for an IP address.
   * @param {string} ip - IPv4/IPv6 address (already validated upstream)
   * @returns {Promise<object>} `{ ok, source: 'rdap', url, data? | error?, offline?, status? }`
   */
  async function rdapIp(ip) {
    const url = `${RDAP_BASE_URL}/ip/${encodeURIComponent(ip)}`;
    const result = await requestJson(url);
    if (!result.ok) {
      return {
        ok: false,
        source: NETWORK_SOURCES.RDAP,
        url,
        status: result.status,
        error: result.error,
        ...(result.offline ? { offline: true } : {}),
      };
    }
    return {
      ok: true,
      source: NETWORK_SOURCES.RDAP,
      url,
      status: result.status,
      data: {
        handle: result.data?.handle ?? null,
        name: result.data?.name ?? null,
        ip: result.data?.ip ?? null,
        events: compactEvents(result.data?.events),
        ...compactOwnership(result.data?.entities),
      },
    };
  }

  /**
   * DNS-over-HTTPS A-record lookup for a domain.
   * @param {string} name - Domain name (already validated upstream)
   * @returns {Promise<object>} `{ ok, source: 'doh', url, data? | error?, offline?, status? }`
   */
  async function dohA(name) {
    const url = `${DOH_RESOLVE_URL}?name=${encodeURIComponent(name)}&type=A`;
    const result = await requestJson(url);
    if (!result.ok) {
      return {
        ok: false,
        source: NETWORK_SOURCES.DOH,
        url,
        status: result.status,
        error: result.error,
        ...(result.offline ? { offline: true } : {}),
      };
    }
    const answer = Array.isArray(result.data?.Answer) ? result.data.Answer : [];
    return {
      ok: true,
      source: NETWORK_SOURCES.DOH,
      url,
      status: result.status,
      data: {
        resolverStatus: result.data?.Status ?? null,
        records: answer.map((record) => ({
          name: record?.name ?? null,
          type: record?.type ?? null,
          ttl: record?.TTL ?? null,
          data: record?.data ?? null,
        })),
      },
    };
  }

  return { rdapDomain, rdapIp, dohA };
}

export default {
  createNetworkAdapter,
  RDAP_BASE_URL,
  DOH_RESOLVE_URL,
  NETWORK_SOURCES,
};
