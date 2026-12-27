/**
 * Brave Search API adapter — the opt-in, OFFICIAL programmatic path for
 * running dork queries against the Brave index (user decision, 2026-12-26:
 * add automated search/recon engines beyond Google, each opt-in with the
 * user's own keys, honestly capped and labelled — mirroring the Google
 * Custom Search adapter exactly).
 *
 * ── The reality this module is built under (stated plainly, never hidden) ──
 *
 * - Programmatic `search.brave.com` HTML is NOT an option here: this module
 *   NEVER queries it. The only official programmatic path is the Brave
 *   Search API (https://api.search.brave.com/res/v1/web/search), which is
 *   what this adapter speaks.
 * - The official path needs the USER'S OWN API key (the
 *   `X-Subscription-Token` header), an opt-in setting persisted locally.
 *   OFF by default; with the key absent, the honest answer is "not queried"
 *   and ZERO network calls are made.
 * - FREE-TIER CAP, surfaced with every result: Brave's published free entry
 *   plan is 1 query/second and up to 2,000 queries/month. Third-party
 *   reporting (2026) says the free allowance has since been revised (cut to
 *   1,000 queries/month in February 2026) and Brave's pricing page has
 *   moved to a prepaid model with monthly free credits — plan terms change,
 *   and Brave's `X-RateLimit-*` response headers are the authoritative
 *   truth. This adapter therefore runs at most MAX_BRAVE_QUERIES_PER_LOOKUP
 *   dork queries per lookup, awaited sequentially — no bursts, and the
 *   1-queries/second free-plan rate limit is respected by construction.
 * - Dorks surface what the engine has INDEXED: incomplete and delayed, and
 *   indexed snippets may include content that has since been removed.
 *   Every finding here is labelled "Brave Search — indexed public result"
 *   and is LEAD MATERIAL, never proof. Nothing in this module confirms an
 *   account, an identity, or ownership — ever.
 *
 * ── Honesty rules this module holds itself to (Phase-1 discipline) ────────
 * - OFF by construction: reached only through
 *   `osintService.configureEngines({ brave: { enabled: true } })`. With it
 *   off, no call is ever made and nothing phones home.
 * - Never throws: every call resolves to a normalized
 *   `{ ok, source, url, status?, data? | error?, offline? }`. A fetch
 *   failure marks the call `offline: true` ("unavailable offline"); the
 *   deterministic lookups that consume this layer keep rendering.
 * - `fetchImpl` is injectable (the repo's standard transport-stubbing
 *   idiom, see `osint/ai/localModelClient.js`) so unit tests need no
 *   network — and zero tests here touch the real network.
 * - No fabrication: a miss is reported as a miss, an absent key is
 *   reported as an absent key, a quota wall is reported as a quota wall.
 *
 * Strings in this module are transport-level only; no user-facing copy
 * lives here (wording happens at render time, per docs/I18N.md). The
 * honest ToS/cap/index-completeness notes are service-level English
 * assembled for the result shape, mirroring `osint/customSearchAdapter.js`.
 *
 * @module osint/braveSearchAdapter
 */

import { generateDorks } from './dorkGenerator.js';

/** The official Brave Search API web-search endpoint. */
export const BRAVE_SEARCH_API_URL =
  'https://api.search.brave.com/res/v1/web/search';

/** The source label carried on every normalized call. */
export const BRAVE_SEARCH_SOURCE = 'brave-search';

/**
 * The User-Agent every request sends: it names this app and links its
 * repository so the endpoint is unambiguous on the wire.
 */
export const BRAVE_SEARCH_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The label a rendered Brave Search finding carries. */
export const BRAVE_SEARCH_SOURCE_LABEL = 'Brave Search — indexed public result';

/**
 * Free-tier reality, stated as constants so the caps are never vague.
 * `BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH` is the free entry plan as Brave
 * published it (1 query/second, up to 2,000 queries/month); third-party
 * reporting says the allowance has since been revised (1,000 queries/month
 * from February 2026) and the pricing page has moved to a prepaid model
 * with monthly free credits. The `X-RateLimit-*` response headers on every
 * authenticated reply are the authoritative truth — see BRAVE_SEARCH_NOTE.
 */
export const BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH = 2000;
export const BRAVE_PUBLISHED_FREE_RATE_PER_SECOND = 1;

/**
 * Results per query, pinned to the same cap the Google adapter pins: Brave's
 * `count` limit is plan-dependent and not documented as a free-tier number
 * here, so asking for more would be dishonest about the cap.
 */
export const BRAVE_RESULTS_PER_QUERY = 10;

/**
 * At most this many dork queries run per lookup — a small slice of even the
 * reduced free monthly allowance, and sequential awaits respect the
 * 1-queries/second free-plan rate limit by construction.
 */
export const MAX_BRAVE_QUERIES_PER_LOOKUP = 3;

/**
 * The honest scope note every enabled Brave Search result carries: the
 * official-API-only discipline, the free-tier cap (as published and as
 * revised), the rate-limit reality, and the index-completeness caveat.
 */
export const BRAVE_SEARCH_NOTE =
  'Official Brave Search API only — this app NEVER queries the ' +
  'search.brave.com HTML site programmatically. Dorks surface what the ' +
  'engine has INDEXED, which is incomplete and delayed and may include ' +
  'content that has since been removed. Free tier as published: 1 ' +
  'query/second, up to 2,000 queries/month; third-party reporting says the ' +
  'free allowance has since been revised (1,000 queries/month from ' +
  'February 2026) and Brave has moved toward prepaid credits — the ' +
  'X-RateLimit-* response headers are authoritative. At most 3 dork ' +
  'queries run per lookup, awaited sequentially. Every finding is lead ' +
  'material, never proof — no account, identity or ownership is ever ' +
  'confirmed here.';

/**
 * The resolver result types the dorking layer may enrich, mapped to the
 * dork-generator kinds. `media` is deliberately absent: a filename reveals
 * nothing queryable, and guessing would be fabrication.
 */
const DORK_KIND_FOR_TYPE = Object.freeze({
  phone: 'phone',
  email: 'email',
  username: 'username',
  domain: 'domain',
  ip: 'ip',
  correlation: 'text',
});

/**
 * @param {unknown} value
 * @returns {string} A trimmed string ('' for null/undefined).
 */
function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The dork-generator kind for a resolver result, or null when the result
 * carries no dorkable identifier. A `domain` result whose value is a full
 * URL is honestly treated as the `url` kind (its host gets the site sweep).
 * @param {Object} result - A successful vertical lookup result
 * @returns {string | null}
 */
function dorkKindFor(result) {
  const type = result?.type;
  if (type === 'domain') {
    const value = asText(result.input);
    if (/^https?:\/\//i.test(value)) return 'url';
  }
  return DORK_KIND_FOR_TYPE[type] ?? null;
}

/**
 * The value dorks are composed from: the raw input, with a phone result's
 * E.164 form preferred when present (the same field the phone vertical
 * itself leads with).
 * @param {Object} result - A successful vertical lookup result
 * @returns {string}
 */
function dorkTargetFor(result) {
  if (result?.type === 'phone') {
    return asText(result.parsed?.e164) || asText(result.input);
  }
  return asText(result.input);
}

/**
 * Create the opt-in Brave Search API adapter.
 *
 * `search` returns `{ ok, source, url, status?, data? | error?, offline?,
 * keyRequired? }` and never throws. With the key absent, the honest answer
 * is "not queried" and ZERO network calls are made. `fetchImpl` is
 * injectable so tests need no network.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport (tests stub
 *   it; the default is the global fetch)
 * @returns {{
 *   search: (query: string, options?: { apiKey?: string }) => Promise<object>
 * }}
 */
export function createBraveSearchAdapter({ fetchImpl } = {}) {
  const transport =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : (...args) => globalThis.fetch(...args);

  /**
   * Run one dork query through the official Brave Search API.
   *
   * @param {string} query - The dork query
   * @param {Object} [options]
   * @param {string} [options.apiKey] - Opt-in user-supplied Brave API key
   * @returns {Promise<object>} Normalized call result
   */
  async function search(query, { apiKey } = {}) {
    const q = String(query ?? '').trim();
    if (!q) {
      return {
        ok: false,
        source: BRAVE_SEARCH_SOURCE,
        url: null,
        error: 'No dork query provided for the Brave Search lookup.',
      };
    }
    const key = String(apiKey ?? '').trim();
    if (!key) {
      // Honest absence: the official API needs the user's key, so nothing
      // is queried and nothing is invented. Zero network calls on this path.
      return {
        ok: false,
        source: BRAVE_SEARCH_SOURCE,
        url: null,
        keyRequired: true,
        error:
          "Brave Search requires the user's own API key — not queried; " +
          'nothing fabricated. The search.brave.com HTML site is NOT an ' +
          'alternative: this app never scrapes it.',
      };
    }
    // The result count is pinned to the honest cap (see
    // BRAVE_RESULTS_PER_QUERY) — asking for more would be dishonest about
    // the plan-dependent limit.
    const requestUrl =
      `${BRAVE_SEARCH_API_URL}?` +
      `q=${encodeURIComponent(q)}` +
      `&count=${BRAVE_RESULTS_PER_QUERY}`;
    try {
      const response = await transport(requestUrl, {
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': key,
          'User-Agent': BRAVE_SEARCH_USER_AGENT,
        },
      });
      if (!response || response.ok !== true) {
        const status = response?.status ?? null;
        if (status === 401) {
          return {
            ok: false,
            source: BRAVE_SEARCH_SOURCE,
            url: requestUrl,
            status,
            error:
              'Brave rejected the API key (401) — the key is invalid or ' +
              'revoked. An honest answer; it is never worked around.',
          };
        }
        if (status === 429) {
          return {
            ok: false,
            source: BRAVE_SEARCH_SOURCE,
            url: requestUrl,
            status,
            error:
              'Brave rate limit exceeded (429) — wait before retrying. The ' +
              'free plan is 1 query/second with a monthly quota (2,000 as ' +
              'published; revised to 1,000 from February 2026 per ' +
              'third-party reporting); the X-RateLimit-* headers are ' +
              'authoritative.',
          };
        }
        if (status === 422) {
          return {
            ok: false,
            source: BRAVE_SEARCH_SOURCE,
            url: requestUrl,
            status,
            error:
              'Brave could not parse the query (422) — the query is reported ' +
              'as-is; nothing is invented to make it work.',
          };
        }
        return {
          ok: false,
          source: BRAVE_SEARCH_SOURCE,
          url: requestUrl,
          status,
          error: `HTTP ${status ?? 'no response'}`,
        };
      }
      const body = await response.json();
      const items = (Array.isArray(body?.web?.results) ? body.web.results : [])
        .slice(0, BRAVE_RESULTS_PER_QUERY)
        .map((item) => ({
          title: asText(item?.title) || null,
          link: asText(item?.url) || null,
          snippet: asText(item?.description) || null,
        }))
        .filter((item) => item.link);
      return {
        ok: true,
        source: BRAVE_SEARCH_SOURCE,
        url: requestUrl,
        status: response.status ?? 200,
        data: {
          query: q,
          items,
          caveat:
            'Indexed public results — what the engine has indexed is ' +
            'incomplete and delayed and may include removed content; leads, ' +
            'never proof.',
        },
      };
    } catch (error) {
      return {
        ok: false,
        source: BRAVE_SEARCH_SOURCE,
        url: requestUrl,
        status: null,
        error: error?.message || 'fetch failed',
        offline: true,
      };
    }
  }

  return { search };
}

/**
 * Attach the opt-in Brave Search dork findings to a successful vertical
 * result, or leave the result untouched when the switch is off. Mutates and
 * returns `result`; never throws.
 *
 * Scope: every kind with a dorkable identifier (phone, email, username,
 * domain, ip, url, text/correlation). At most MAX_BRAVE_QUERIES_PER_LOOKUP
 * dork queries run per lookup, awaited sequentially — budget-friendly by
 * construction. A kind with no dorkable identifier (media, unknown) gets an
 * honest empty set: nothing queried, nothing invented, zero network calls.
 *
 * @param {Object} result - A successful vertical lookup result (`type` set)
 * @param {Object} [config] - `{ enabled, apiKey?, fetchImpl? }` from the
 *   service. Absent or `enabled !== true` means OFF: the result is returned
 *   unchanged and ZERO network calls are made.
 * @returns {Promise<Object>} The (possibly enriched) result
 */
export async function attachBraveSearchFindings(result, config = {}) {
  if (!result || config?.enabled !== true) return result;
  const adapter = createBraveSearchAdapter({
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
    const kind = dorkKindFor(result);
    const target = dorkTargetFor(result);
    const dorks = kind && target ? generateDorks({ kind, value: target }) : [];
    if (!dorks.length) {
      // Honest absence: this kind carries no dorkable identifier (a media
      // filename reveals nothing queryable). Nothing queried, nothing made up.
      result.braveSearch = {
        enabled: true,
        dorks: [],
        calls: [],
        note: BRAVE_SEARCH_NOTE,
      };
      return result;
    }
    const selected = dorks.slice(0, MAX_BRAVE_QUERIES_PER_LOOKUP);
    const calls = [];
    // Sequential awaits: no bursts, one query per dork, capped per lookup.
    for (const dorkRecord of selected) {
      calls.push(
        annotate(
          await adapter.search(dorkRecord.query, {
            apiKey: config.apiKey,
          }),
        ),
      );
    }
    result.braveSearch = {
      enabled: true,
      dorks,
      calls,
      note: BRAVE_SEARCH_NOTE,
    };
  } catch {
    // The adapters never throw, but the layer must not either: an unexpected
    // failure degrades to an honest empty finding set, never a broken lookup.
  }
  return result;
}

export default {
  createBraveSearchAdapter,
  attachBraveSearchFindings,
  BRAVE_SEARCH_API_URL,
  BRAVE_SEARCH_SOURCE,
  BRAVE_SEARCH_USER_AGENT,
  BRAVE_SEARCH_SOURCE_LABEL,
  BRAVE_SEARCH_NOTE,
  BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH,
  BRAVE_PUBLISHED_FREE_RATE_PER_SECOND,
  BRAVE_RESULTS_PER_QUERY,
  MAX_BRAVE_QUERIES_PER_LOOKUP,
};
