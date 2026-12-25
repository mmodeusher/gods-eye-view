/**
 * Google Custom Search JSON API adapter — the opt-in, OFFICIAL programmatic
 * path for running dork queries (user decision, 2026-12-25: add Google
 * dorking as a data-collection tool to reduce scraping reliance).
 *
 * ── The reality this module is built under (stated plainly, never hidden) ──
 *
 * - Programmatic `google.com/search` is anti-bot-walled AND against
 *   Google's Terms of Service. This module NEVER queries it — the only
 *   official programmatic path is the Google Custom Search JSON API
 *   (https://www.googleapis.com/customsearch/v1), which is what this
 *   adapter speaks.
 * - The official path needs the USER'S OWN credentials: an API key and a
 *   search-engine (cx) id, both opt-in settings persisted locally. OFF by
 *   default; with them absent, the honest answer is "not queried" and ZERO
 *   network calls are made.
 * - FREE-TIER CAP, surfaced with every result: ~100 queries/day and 10
 *   results per query. This adapter therefore runs at most
 *   MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP dork queries per lookup, awaited
 *   sequentially — no bursts, budget-friendly by construction.
 * - Dorks surface what the engine has INDEXED: incomplete and delayed, and
 *   indexed snippets may include content that has since been removed.
 *   Every finding here is labelled "Google Custom Search — indexed public
 *   result" and is LEAD MATERIAL, never proof. Nothing in this module
 *   confirms an account, an identity, or ownership — ever.
 *
 * ── Honesty rules this module holds itself to (Phase-1 discipline) ────────
 * - OFF by construction: reached only through
 *   `osintService.configureDorking({ enabled: true })`. With it off, no
 *   call is ever made and nothing phones home.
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
 * assembled for the result shape, mirroring `osint/freeSourceAdapter.js`.
 *
 * @module osint/customSearchAdapter
 */

import { generateDorks } from './dorkGenerator.js';

/** The official Google Custom Search JSON API endpoint. */
export const CUSTOM_SEARCH_API_URL =
  'https://www.googleapis.com/customsearch/v1';

/** The source label carried on every normalized call. */
export const CUSTOM_SEARCH_SOURCE = 'google-custom-search';

/**
 * The User-Agent every request sends: it names this app and links its
 * repository so the endpoint is unambiguous on the wire.
 */
export const CUSTOM_SEARCH_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The label a rendered Custom Search finding carries. */
export const CUSTOM_SEARCH_SOURCE_LABEL =
  'Google Custom Search — indexed public result';

/** Free-tier reality, stated as constants so the caps are never vague. */
export const CUSTOM_SEARCH_FREE_QUERIES_PER_DAY = 100;
export const CUSTOM_SEARCH_RESULTS_PER_QUERY = 10;

/**
 * At most this many dork queries run per lookup — a third of the free
 * daily quota, so a handful of lookups cannot exhaust the day's budget.
 * Sequential awaits, no bursts.
 */
export const MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP = 3;

/**
 * The honest scope note every enabled Custom Search result carries: the
 * ToS reality of the programmatic web-search path, the official-API-only
 * discipline, the free-tier cap, and the index-completeness caveat.
 */
export const CUSTOM_SEARCH_NOTE =
  'Official Google Custom Search JSON API only — this app NEVER queries ' +
  "google.com/search programmatically (anti-bot-walled and against Google's " +
  'Terms of Service). Dorks surface what the engine has INDEXED, which is ' +
  'incomplete and delayed and may include content that has since been ' +
  'removed. Free tier: ~100 queries/day, 10 results per query; at most ' +
  '3 dork queries run per lookup. Every finding is lead material, never ' +
  'proof — no account, identity or ownership is ever confirmed here.';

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
 * Create the opt-in Google Custom Search JSON API adapter.
 *
 * `search` returns `{ ok, source, url, status?, data? | error?, offline?,
 * keyRequired? }` and never throws. With the key or the search-engine id
 * absent, the honest answer is "not queried" and ZERO network calls are
 * made. `fetchImpl` is injectable so tests need no network.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport (tests stub
 *   it; the default is the global fetch)
 * @returns {{
 *   search: (query: string, options?: { apiKey?: string, cx?: string }) => Promise<object>
 * }}
 */
export function createCustomSearchAdapter({ fetchImpl } = {}) {
  const transport =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : (...args) => globalThis.fetch(...args);

  /**
   * Run one dork query through the official Custom Search API.
   *
   * @param {string} query - The dork query
   * @param {Object} [options]
   * @param {string} [options.apiKey] - Opt-in user-supplied Google API key
   * @param {string} [options.cx] - Opt-in user-supplied search-engine id
   * @returns {Promise<object>} Normalized call result
   */
  async function search(query, { apiKey, cx } = {}) {
    const q = String(query ?? '').trim();
    if (!q) {
      return {
        ok: false,
        source: CUSTOM_SEARCH_SOURCE,
        url: null,
        error: 'No dork query provided for the Custom Search lookup.',
      };
    }
    const key = String(apiKey ?? '').trim();
    const engineId = String(cx ?? '').trim();
    if (!key || !engineId) {
      // Honest absence: the official API needs BOTH the user's key and the
      // search-engine id, so nothing is queried and nothing is invented.
      // Zero network calls on this path.
      return {
        ok: false,
        source: CUSTOM_SEARCH_SOURCE,
        url: null,
        keyRequired: true,
        error:
          "Google Custom Search requires the user's own API key and " +
          'search-engine (cx) id — not queried; nothing fabricated. ' +
          'Programmatic google.com/search is NOT an alternative: it is ' +
          "anti-bot-walled and against Google's Terms of Service.",
      };
    }
    // The free tier serves 10 results per query; asking for more would be
    // dishonest about the cap, so num is pinned to the free-tier limit.
    const requestUrl =
      `${CUSTOM_SEARCH_API_URL}?` +
      `key=${encodeURIComponent(key)}` +
      `&cx=${encodeURIComponent(engineId)}` +
      `&q=${encodeURIComponent(q)}` +
      `&num=${CUSTOM_SEARCH_RESULTS_PER_QUERY}`;
    try {
      const response = await transport(requestUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': CUSTOM_SEARCH_USER_AGENT,
        },
      });
      if (!response || response.ok !== true) {
        const status = response?.status ?? null;
        if (status === 403) {
          return {
            ok: false,
            source: CUSTOM_SEARCH_SOURCE,
            url: requestUrl,
            status,
            error:
              'Google rejected the request (403) — the API key or search-engine ' +
              'id is invalid, OR the free-tier daily quota (~100 queries/day) ' +
              'is exhausted. Both are honest answers; neither is worked around.',
          };
        }
        if (status === 429) {
          return {
            ok: false,
            source: CUSTOM_SEARCH_SOURCE,
            url: requestUrl,
            status,
            error:
              'Google rate limit exceeded (429) — wait before retrying; the ' +
              'free tier is ~100 queries/day.',
          };
        }
        return {
          ok: false,
          source: CUSTOM_SEARCH_SOURCE,
          url: requestUrl,
          status,
          error: `HTTP ${status ?? 'no response'}`,
        };
      }
      const body = await response.json();
      const items = (Array.isArray(body?.items) ? body.items : [])
        .slice(0, CUSTOM_SEARCH_RESULTS_PER_QUERY)
        .map((item) => ({
          title: asText(item?.title) || null,
          link: asText(item?.link) || null,
          snippet: asText(item?.snippet) || null,
        }))
        .filter((item) => item.link);
      return {
        ok: true,
        source: CUSTOM_SEARCH_SOURCE,
        url: requestUrl,
        status: response.status ?? 200,
        data: {
          query: q,
          items,
          totalResults:
            typeof body?.searchInformation?.formattedTotal === 'string'
              ? body.searchInformation.formattedTotal
              : null,
          caveat:
            'Indexed public results — what the engine has indexed is ' +
            'incomplete and delayed and may include removed content; leads, ' +
            'never proof.',
        },
      };
    } catch (error) {
      return {
        ok: false,
        source: CUSTOM_SEARCH_SOURCE,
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
 * Attach the opt-in Custom Search dork findings to a successful vertical
 * result, or leave the result untouched when the switch is off. Mutates and
 * returns `result`; never throws.
 *
 * Scope: every kind with a dorkable identifier (phone, email, username,
 * domain, ip, url, text/correlation). At most
 * MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP dork queries run per lookup, awaited
 * sequentially — a third of the free daily quota, budget-friendly by
 * construction. A kind with no dorkable identifier (media, unknown) gets an
 * honest empty set: nothing queried, nothing invented, zero network calls.
 *
 * @param {Object} result - A successful vertical lookup result (`type` set)
 * @param {Object} [config] - `{ enabled, apiKey?, cx?, fetchImpl? }` from the
 *   service. Absent or `enabled !== true` means OFF: the result is returned
 *   unchanged and ZERO network calls are made.
 * @returns {Promise<Object>} The (possibly enriched) result
 */
export async function attachCustomSearchFindings(result, config = {}) {
  if (!result || config?.enabled !== true) return result;
  const adapter = createCustomSearchAdapter({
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
      result.customSearch = {
        enabled: true,
        dorks: [],
        calls: [],
        note: CUSTOM_SEARCH_NOTE,
      };
      return result;
    }
    const selected = dorks.slice(0, MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP);
    const calls = [];
    // Sequential awaits: no bursts, one query per dork, capped per lookup.
    for (const dorkRecord of selected) {
      calls.push(
        annotate(
          await adapter.search(dorkRecord.query, {
            apiKey: config.apiKey,
            cx: config.cx,
          }),
        ),
      );
    }
    result.customSearch = {
      enabled: true,
      dorks,
      calls,
      note: CUSTOM_SEARCH_NOTE,
    };
  } catch {
    // The adapters never throw, but the layer must not either: an unexpected
    // failure degrades to an honest empty finding set, never a broken lookup.
  }
  return result;
}

export default {
  createCustomSearchAdapter,
  attachCustomSearchFindings,
  CUSTOM_SEARCH_API_URL,
  CUSTOM_SEARCH_SOURCE,
  CUSTOM_SEARCH_USER_AGENT,
  CUSTOM_SEARCH_SOURCE_LABEL,
  CUSTOM_SEARCH_NOTE,
  CUSTOM_SEARCH_FREE_QUERIES_PER_DAY,
  CUSTOM_SEARCH_RESULTS_PER_QUERY,
  MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP,
};
