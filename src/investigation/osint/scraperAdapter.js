/**
 * Scoped opt-in scraper adapter — the transport for the Phase-2 scraper
 * layer (user decision, 2026-12-25, after an explicit discussion of the
 * implications).
 *
 * Phase 2 of the free-source build: opt-in scrapers that (a) check handle
 * existence on a scoped subset of the bundled public platforms and (b) pull
 * lead material from one people-search aggregator, correlating the findings
 * into the existing entity engine (`osint/entityGraph.js`) with the local AI
 * narrating when `withAi` is set. This module is the transport half; the
 * correlation half rides the entity engine and the service facade
 * (`osintService.js`), mirroring Phase 1 (`osint/freeSourceAdapter.js`).
 *
 * ── The reality this module is built under (stated plainly, never hidden) ──
 *
 * - REQUESTING these pages can violate the platforms' Terms of Service. The
 *   user decided, with that implication explicitly on the table, to build
 *   scoped opt-in scrapers anyway. Every call is opt-in, labelled, and
 *   rate-limited; nothing here pretends the ToS position is anything else.
 * - People-search aggregators carry additional legal and privacy weight:
 *   their data is third-party-sourced, frequently inaccurate, and its use is
 *   regulated in some jurisdictions. Every people-search finding is labelled
 *   "scraped — unverified (people-search aggregator)" and is LEAD MATERIAL,
 *   never proof.
 * - These scrapers are FRAGILE by nature: anti-bot walls and site changes
 *   break them at any time, often silently. A result is a snapshot of what
 *   the page said on the day it was fetched — nothing more.
 * - HARD LIMITS, honoured by construction: no auth or paywall bypass, no
 *   bulk harvesting (one call per platform per lookup, sequential, with a
 *   per-lookup delay), no credential collection, and no storage of scraped
 *   personal data beyond the transient lookup result (which rides the
 *   standard resolver cache and its TTL, like every other finding).
 *
 * ── Existence-signal reality, verified by honest sequential probes on
 *    2026-12-25 (honest User-Agent, ~1 s gaps, ~35 requests total) ────────
 *
 * A 200 is NOT proof an account exists: platforms soft-200 on spam,
 * anti-bot challenges and removed accounts. A 404 is NOT proof it does not:
 * removals, region locks and anti-bot responses all 404. Every existence
 * result therefore carries its own caveat and is labelled "scraped,
 * unverified"; this module never claims an account or identity is
 * "confirmed".
 *
 * Buildable (verified contrast or unambiguous server-rendered signal):
 * - GitHub   — status: 404 for an unknown handle, 200 for a known one.
 * - YouTube  — status: 404 for an unknown @handle.
 * - DEV.to   — status: 404 for an unknown handle.
 * - RubyGems — status: 404 for an unknown profile.
 * - Docker Hub — status: 404 for an unknown user page.
 * - Hacker News — content: the server renders the literal body "No such
 *   user." for an unknown id; a known one renders a full HTML page.
 *
 * Probed and REJECTED (no honest existence signal; not queried):
 * - X/Twitter — soft-200 SPA shell for both existing and unknown handles.
 * - Instagram — connection failure to anonymous requests (login wall).
 * - TikTok    — connection failure; aggressive anti-bot.
 * - Facebook  — soft-200 page carrying challenge/login markers.
 * - Pinterest — soft-200 page carrying challenge markers.
 * - LinkedIn  — HTTP 999 (its documented anti-bot status).
 * - Snapchat  — a 404 was observed for an unknown handle, but no verified
 *   contrast behaviour exists and anti-bot responses can 404 too; a signal
 *   this ambiguous is not shipped.
 * - Telegram  — t.me/<handle> redirected to telegram.org for an unknown
 *   handle; the page does not honestly reveal existence.
 * - Twitch    — 200 challenge page for an unknown channel (soft-200).
 * - Reddit    — existing and unknown user pages render near-identically to
 *   anonymous requests, both with challenge markers; about.json is 403.
 * - GitLab    — 302 redirect to sign-in for anonymous requests.
 * - Codeberg  — connection timeout/failure for anonymous requests.
 * - PyPI      — 200 challenge page for an unknown user.
 * - crates.io — 200 JS shell for an unknown user.
 * - Medium    — 403 challenge.
 *
 * The remaining bundled platforms were NOT probed: no verified
 * existence-signal convention is known for them, and an unverified check
 * would be dishonest, so they are never queried.
 *
 * People-search aggregators, verified the same way:
 * - Spokeo — the one aggregator that served real server-rendered HTML to an
 *   honest User-Agent (200, title echo + match count + JSON-LD). It also
 *   produced one connection timeout on a repeat fetch, which is itself the
 *   fragility evidence. The scraper extracts PAGE-LEVEL facts only (status,
 *   title echo, match count, schema types); address/phone detail linkage
 *   was NOT built because the page structure could not be verified — a
 *   parser shipped against an unverifiable structure would be a broken
 *   scraper, and this module does not ship broken scrapers.
 * - Whitepages, FastPeopleSearch, FamilyTreeNow, Legacy.com, ZapBasearch,
 *   192.com — anti-bot challenges (403) to honest anonymous requests:
 *   unbuildable without bypassing anti-bot, which is out of scope.
 * - Anywho — an ambiguous 404 carrying challenge markers: not trustworthy.
 *
 * ── Honesty rules this module holds itself to (Phase-1 discipline) ────────
 * - OFF by construction: reached only through
 *   `osintService.configureScrapers({ enabled: true })`. With it off, no
 *   call is ever made and nothing phones home.
 * - Never throws: every call resolves to a normalized
 *   `{ ok, source, url, status?, data? | error?, offline? }`. A fetch
 *   failure marks the call `offline: true` ("unavailable offline"); the
 *   deterministic lookups that consume this layer keep rendering.
 * - Rate-limit friendly: calls are awaited sequentially (no bursts), at
 *   most one call per platform per lookup, with a small per-lookup delay
 *   between calls (`SCRAPER_DELAY_MS`, injectable; tests pass 0).
 * - `fetchImpl` is injectable (the repo's standard transport-stubbing
 *   idiom, see `osint/ai/localModelClient.js`) so unit tests need no
 *   network.
 * - No fabrication: a miss is reported as a miss, a blocked call is
 *   reported as blocked, an unprobed platform is reported as not queried,
 *   and nothing here invents names, accounts or identities.
 *
 * Strings in this module are transport-level only; no user-facing copy
 * lives here (wording happens at render time, per docs/I18N.md). The
 * honest ToS/legal/privacy/fragility notes are service-level English
 * assembled for the result shape, mirroring `osint/freeSourceAdapter.js`.
 *
 * @module osint/scraperAdapter
 */

import { HANDLE_PLATFORMS } from './data/handlePlatforms.js';
import { extractEntitiesFromText } from './entityGraph.js';

/** Spokeo's public name-search URL base (the one verified aggregator). */
export const SPOKEO_BASE_URL = 'https://www.spokeo.com';

/**
 * The User-Agent every scraper request sends: it names this app and links
 * its repository so the target is unambiguous on the wire. An anonymous or
 * spoofed agent would be dishonest; this one is not.
 */
export const SCRAPER_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The source labels carried on every normalized call. */
export const SCRAPER_SOURCES = Object.freeze({
  HANDLE_EXISTENCE: 'handle-existence',
  PEOPLE_SEARCH: 'people-search',
});

/**
 * The small per-lookup delay between sequential scraper calls (ms). One
 * call per platform per lookup, awaited sequentially with this gap — no
 * bursts. Injectable (0 in tests); the honest resting rate is the default.
 * A username lookup with the switch on waits at most
 * `(platforms - 1) * SCRAPER_DELAY_MS` ≈ 2 s in gaps — the cost of
 * rate-limit friendliness, stated plainly rather than hidden.
 */
export const SCRAPER_DELAY_MS = 400;

/**
 * Platforms with a VERIFIED existence signal (probed 2026-12-25). `signal`
 * is the method: 'status' reads the HTTP status; 'content' reads a minimal
 * server-rendered marker where the platform gives one. Both readings are
 * caveated on every result — neither is proof.
 *
 * @type {ReadonlyArray<{ id: string, name: string, signal: 'status' | 'content', marker?: string, verified: string, observation: string }>}
 */
export const HANDLE_EXISTENCE_PLATFORMS = Object.freeze([
  {
    id: 'github',
    name: 'GitHub',
    signal: 'status',
    verified: '2026-12-25',
    observation:
      'GET https://github.com/<handle> returned 404 for an unknown handle ' +
      'and 200 for a known one.',
  },
  {
    id: 'youtube',
    name: 'YouTube',
    signal: 'status',
    verified: '2026-12-25',
    observation:
      'GET https://www.youtube.com/@<handle> returned 404 for an unknown ' +
      'handle.',
  },
  {
    id: 'devto',
    name: 'DEV Community',
    signal: 'status',
    verified: '2026-12-25',
    observation:
      'GET https://dev.to/<handle> returned 404 for an unknown handle.',
  },
  {
    id: 'rubygems',
    name: 'RubyGems',
    signal: 'status',
    verified: '2026-12-25',
    observation:
      'GET https://rubygems.org/profiles/<handle> returned 404 for an ' +
      'unknown profile.',
  },
  {
    id: 'dockerhub',
    name: 'Docker Hub',
    signal: 'status',
    verified: '2026-12-25',
    observation:
      'GET https://hub.docker.com/u/<handle> returned 404 for an unknown ' +
      'user page.',
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    signal: 'content',
    marker: 'No such user.',
    verified: '2026-12-25',
    observation:
      'GET https://news.ycombinator.com/user?id=<handle> rendered the ' +
      'literal body "No such user." for an unknown id; a known id rendered ' +
      'a full HTML page.',
  },
]);

/**
 * Platforms that were PROBED and REJECTED (verified 2026-12-25): no honest
 * existence signal is available to them without bypassing anti-bot or auth,
 * which is out of scope. They are never queried; `handleExists` reports
 * them as not queried with the reason below.
 *
 * The remaining bundled platforms were not probed at all — no verified
 * existence-signal convention is known for them, and an unverified check
 * would be dishonest.
 *
 * @type {ReadonlyArray<{ id: string, name: string, reason: string }>}
 */
export const UNSUPPORTED_HANDLE_PLATFORMS = Object.freeze([
  {
    id: 'x',
    name: 'X',
    reason:
      'soft-200 SPA shell for both existing and unknown handles (verified ' +
      '2026-12-25) — no honest existence signal without an API.',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    reason:
      'connection failure to anonymous requests (verified 2026-12-25) — ' +
      'login wall.',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    reason:
      'connection failure and aggressive anti-bot (verified 2026-12-25) — ' +
      'no honest existence signal.',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    reason:
      'soft-200 page carrying challenge/login markers (verified 2026-12-25) ' +
      '— no honest existence signal.',
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    reason:
      'soft-200 page carrying challenge markers (verified 2026-12-25) — no ' +
      'honest existence signal.',
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    reason:
      'HTTP 999, its documented anti-bot status (verified 2026-12-25) — no ' +
      'honest existence signal.',
  },
  {
    id: 'snapchat',
    name: 'Snapchat',
    reason:
      'a 404 was observed for an unknown handle (verified 2026-12-25), but ' +
      'no verified contrast behaviour exists and anti-bot responses can 404 ' +
      'too — a signal this ambiguous is not shipped.',
  },
  {
    id: 'telegram',
    name: 'Telegram',
    reason:
      't.me/<handle> redirected to telegram.org for an unknown handle ' +
      '(verified 2026-12-25) — the page does not honestly reveal existence.',
  },
  {
    id: 'twitch',
    name: 'Twitch',
    reason:
      '200 challenge page for an unknown channel (verified 2026-12-25) — ' +
      'soft-200, no honest existence signal.',
  },
  {
    id: 'reddit',
    name: 'Reddit',
    reason:
      'existing and unknown user pages render near-identically to anonymous ' +
      'requests, both with challenge markers (verified 2026-12-25); the ' +
      'about.json endpoint is 403 — no honest existence signal.',
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    reason:
      '302 redirect to sign-in for anonymous requests (verified 2026-12-25) ' +
      '— no honest existence signal.',
  },
  {
    id: 'codeberg',
    name: 'Codeberg',
    reason:
      'connection timeout/failure for anonymous requests (verified ' +
      '2026-12-25) — unreliable.',
  },
  {
    id: 'pypi',
    name: 'PyPI',
    reason:
      '200 challenge page for an unknown user (verified 2026-12-25) — ' +
      'soft-200, no honest existence signal.',
  },
  {
    id: 'crates',
    name: 'crates.io',
    reason:
      '200 JS shell for an unknown user (verified 2026-12-25) — no honest ' +
      'existence signal.',
  },
  {
    id: 'medium',
    name: 'Medium',
    reason:
      '403 challenge (verified 2026-12-25) — unbuildable without bypassing ' +
      'anti-bot, which is out of scope.',
  },
]);

/**
 * People-search / public-records aggregators, verified 2026-12-25. Only
 * Spokeo is buildable, and only at page level; the rest are anti-bot
 * protected and are never queried. `buildable: false` entries exist so the
 * honest verdict is part of the data, not a comment.
 *
 * @type {ReadonlyArray<{ id: string, name: string, buildable: boolean, urlTemplate?: string, verified: string, observation: string, caveat?: string }>}
 */
export const PEOPLE_SEARCH_AGGREGATORS = Object.freeze([
  {
    id: 'spokeo',
    name: 'Spokeo',
    buildable: true,
    urlTemplate: `${SPOKEO_BASE_URL}/{name}`,
    verified: '2026-12-25',
    observation:
      'served real server-rendered HTML to an honest User-Agent (200, title ' +
      'echo + match count + JSON-LD blocks); also produced one connection ' +
      'timeout on a repeat fetch — the fragility evidence.',
    caveat:
      'page-level facts only: address/phone detail linkage was NOT extracted ' +
      'because the page structure could not be verified — a parser shipped ' +
      'against an unverifiable structure would be a broken scraper.',
  },
  {
    id: 'whitepages',
    name: 'Whitepages',
    buildable: false,
    verified: '2026-12-25',
    observation: '403 anti-bot challenge to honest anonymous requests.',
  },
  {
    id: 'fastpeoplesearch',
    name: 'FastPeopleSearch',
    buildable: false,
    verified: '2026-12-25',
    observation: '403 anti-bot challenge to honest anonymous requests.',
  },
  {
    id: 'familytreenow',
    name: 'FamilyTreeNow',
    buildable: false,
    verified: '2026-12-25',
    observation: '403 anti-bot challenge to honest anonymous requests.',
  },
  {
    id: 'legacy',
    name: 'Legacy.com',
    buildable: false,
    verified: '2026-12-25',
    observation: '403 anti-bot challenge to honest anonymous requests.',
  },
  {
    id: 'zabasearch',
    name: 'ZapBasearch',
    buildable: false,
    verified: '2026-12-25',
    observation: '403 anti-bot challenge to honest anonymous requests.',
  },
  {
    id: '192com',
    name: '192.com',
    buildable: false,
    verified: '2026-12-25',
    observation: '403 anti-bot challenge to honest anonymous requests.',
  },
  {
    id: 'anywho',
    name: 'AnyWho',
    buildable: false,
    verified: '2026-12-25',
    observation:
      'ambiguous 404 carrying challenge markers — not a trustworthy signal.',
  },
]);

/**
 * The honest scope note every enabled scraper result carries: opt-in only,
 * ToS/legal/privacy/fragility reality, lead material never proof, and the
 * soft-200/404 honesty. This is the note the result shape surfaces.
 */
export const SCRAPERS_NOTE =
  'Scoped, opt-in scrapers only — every finding is labelled "scraped, ' +
  'unverified" and is lead material, never proof. Requesting these pages ' +
  "can violate the platforms' Terms of Service; people-search aggregators " +
  'additionally carry legal and privacy weight (their data is ' +
  'third-party-sourced and frequently inaccurate). These scrapers are ' +
  'fragile: anti-bot walls and site changes break them at any time. A 200 ' +
  'is NOT proof an account exists (platforms soft-200 on spam, anti-bot ' +
  'and removed accounts) and a 404 is NOT proof it does not (removals, ' +
  'region locks, anti-bot). Nothing here bypasses auth or paywalls, ' +
  'harvests in bulk, collects credentials, or stores scraped personal data ' +
  'beyond the transient lookup result.';

/** The label fragment every scraped finding row carries. */
export const SCRAPED_UNVERIFIED_LABEL = 'scraped, unverified';

/** The label a rendered people-search finding row carries. */
export const PEOPLE_SEARCH_ROW_LABEL =
  'People-search — scraped, unverified (people-search aggregator)';

/** The caveat a rendered people-search hit carries. */
export const PEOPLE_SEARCH_CAVEAT =
  'Page-level facts only — the aggregator served a results page for this ' +
  'name. Address/phone detail linkage was NOT extracted (the page structure ' +
  'could not be verified); nothing is fabricated. Scraped, unverified — ' +
  'lead material, never proof.';

/**
 * Create the opt-in scraper adapter.
 *
 * Each method returns `{ ok, source, url, status?, data? | error?, offline? }`
 * and never throws. `fetchImpl` is injectable so tests need no network; the
 * default is the global fetch.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport
 * @returns {{
 *   handleExists: (platformId: string, handle: string) => Promise<object>,
 *   personSearch: (name: string) => Promise<object>
 * }}
 */
export function createScraperAdapter({ fetchImpl } = {}) {
  const transport =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : (...args) => globalThis.fetch(...args);

  /**
   * One HTML GET, normalized. Never throws. Reads at most `maxChars` of the
   * body (the rest is never held); a response without a readable text body
   * degrades honestly to a status-only reading.
   * @param {string} url
   * @param {number} [maxChars]
   * @returns {Promise<{ ok: boolean, status: number | null, text?: string, error?: string, offline?: boolean }>}
   */
  async function requestHtml(url, maxChars = 300000) {
    try {
      const response = await transport(url, {
        headers: {
          Accept: 'text/html',
          'User-Agent': SCRAPER_USER_AGENT,
        },
      });
      const status = response?.status ?? null;
      let text = '';
      if (response && typeof response.text === 'function') {
        try {
          text = String(await response.text()).slice(0, maxChars);
        } catch {
          text = '';
        }
      }
      if (!response || response.ok !== true) {
        return {
          ok: false,
          status,
          text,
          error: `HTTP ${status ?? 'no response'}`,
        };
      }
      return { ok: true, status, text };
    } catch (error) {
      return {
        ok: false,
        status: null,
        text: '',
        error: error?.message || 'fetch failed',
        offline: true,
      };
    }
  }

  /**
   * Handle-existence check for one platform.
   *
   * Only platforms with a VERIFIED existence signal are queried; everything
   * else is reported as not queried with the honest reason and ZERO network
   * calls. Every reading carries its caveat: a 200 is not proof an account
   * exists, a 404 is not proof it does not.
   *
   * @param {string} platformId - A bundled platform id (handlePlatforms.js)
   * @param {string} handle - Normalized handle (case preserved)
   * @returns {Promise<object>} `{ ok, source, platform, name, url, status?, data? | error?, offline?, notQueried? }`
   */
  async function handleExists(platformId, handle) {
    const id = String(platformId ?? '').trim();
    const value = String(handle ?? '').trim();
    const bundled = HANDLE_PLATFORMS.find((platform) => platform.id === id);
    const name = bundled?.name ?? id;
    if (!id) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: null,
        name: null,
        url: null,
        error: 'No platform provided for the handle-existence check.',
      };
    }
    if (!bundled) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url: null,
        notQueried: true,
        error:
          'Unknown platform id — not a bundled platform; nothing queried, ' +
          'nothing fabricated.',
      };
    }
    if (!value) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url: null,
        notQueried: true,
        error:
          'No handle provided for the existence check — nothing queried, ' +
          'nothing fabricated.',
      };
    }
    const verified = HANDLE_EXISTENCE_PLATFORMS.find(
      (platform) => platform.id === id,
    );
    if (!verified) {
      // Honest absence: the platform has no verified existence signal, so
      // nothing is queried and nothing is invented. Zero network calls here.
      const rejected = UNSUPPORTED_HANDLE_PLATFORMS.find(
        (platform) => platform.id === id,
      );
      return {
        ok: false,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url: null,
        notQueried: true,
        error: rejected
          ? `Not queried — no honest existence signal for ${name}: ` +
            `${rejected.reason}`
          : `Not queried — no verified existence-signal convention for ` +
            `${name}; an unverified check would be dishonest.`,
      };
    }

    // The URL comes from the bundled platform table — one source of truth.
    const url = bundled.urlTemplate
      .split('{handle}')
      .join(encodeURIComponent(value));
    const result = await requestHtml(url);

    // A 404 is read BEFORE the ok-gate: requestHtml marks any non-2xx as
    // ok:false, but a 404 here is a definitive "platform served no page"
    // reading (still never proof of absence), not a transport error.
    if (result.status === 404) {
      return {
        ok: true,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url,
        status: 404,
        data: {
          served: false,
          signal: 'not-served',
          caveat:
            'No page served (HTTP 404) — NOT proof no account exists ' +
            '(removals, region locks and anti-bot responses all 404). ' +
            'Scraped, unverified.',
        },
      };
    }
    if (result.ok) {
      if (verified.signal === 'content' && verified.marker) {
        const body = String(result.text ?? '');
        if (body.includes(verified.marker)) {
          return {
            ok: true,
            source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
            platform: id,
            name,
            url,
            status: result.status,
            data: {
              served: false,
              signal: 'not-served',
              caveat:
                `The platform rendered its absence marker ("${verified.marker}") ` +
                '— NOT proof no account exists (removals and anti-bot can do ' +
                'the same). Scraped, unverified.',
            },
          };
        }
      }
      // A 2xx page was served. That is NOT proof an account exists.
      return {
        ok: true,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url,
        status: result.status,
        data: {
          served: true,
          signal: 'served-unverified',
          caveat:
            'A page was served (HTTP ' +
            `${result.status}) — NOT proof an account exists (platforms ` +
            'soft-200 on spam, anti-bot and removed accounts). Scraped, ' +
            'unverified.',
        },
      };
    }
    if (result.status === 429) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url,
        status: 429,
        error:
          `${name} rate limit exceeded (429) — wait before retrying; ` +
          'nothing is fabricated.',
      };
    }
    if (result.status === 403) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
        platform: id,
        name,
        url,
        status: 403,
        error:
          `${name} blocked the request (403) — no result; nothing is ` +
          'fabricated.',
      };
    }
    return {
      ok: false,
      source: SCRAPER_SOURCES.HANDLE_EXISTENCE,
      platform: id,
      name,
      url,
      status: result.status,
      error: result.error,
      ...(result.offline ? { offline: true } : {}),
    };
  }

  /**
   * Build the Spokeo name-search slug: words in order, each URL-encoded,
   * joined with hyphens (the convention the verified page used). Case is
   * preserved — a name's casing is data, not noise.
   * @param {string} name
   * @returns {string}
   */
  function nameSlug(name) {
    return String(name ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => encodeURIComponent(word))
      .join('-');
  }

  /**
   * People-search lookup on the one verified aggregator (Spokeo), at page
   * level only. Never throws; never stores anything beyond this result.
   *
   * @param {string} name - A person name (the first name-like token of the
   *   lookup input — one search per lookup, never bulk)
   * @returns {Promise<object>} `{ ok, source, aggregator, url, status?, data? | error?, offline?, notQueried? }`
   */
  async function personSearch(name) {
    const value = String(name ?? '').trim();
    if (!value) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.PEOPLE_SEARCH,
        aggregator: 'spokeo',
        url: null,
        notQueried: true,
        error:
          'No name provided for the people-search lookup — nothing queried, ' +
          'nothing fabricated.',
      };
    }
    const url = `${SPOKEO_BASE_URL}/${nameSlug(value)}`;
    const result = await requestHtml(url);

    if (result.ok) {
      const body = String(result.text ?? '');
      // An anti-bot challenge served with a 200 is still a block, not a
      // result: detected and reported honestly, never parsed as data.
      if (
        body.includes('Attention Required') ||
        body.includes('Just a moment') ||
        body.includes('cf-browser-verification')
      ) {
        return {
          ok: false,
          source: SCRAPER_SOURCES.PEOPLE_SEARCH,
          aggregator: 'spokeo',
          url,
          status: result.status,
          error:
            'The aggregator served an anti-bot challenge — no result; ' +
            'nothing is fabricated. These scrapers are fragile and can stop ' +
            'working at any time.',
        };
      }
      // Page-level facts only — nothing beyond what the page verifiably
      // said. Address/phone detail linkage is NOT extracted (the page
      // structure could not be verified; a parser against an unverifiable
      // structure would be a broken scraper).
      const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].trim().slice(0, 200) : null;
      const matchCountMatch = title?.match(/\(([\d,]+)\s+match/i);
      const matchCount = matchCountMatch
        ? Number(matchCountMatch[1].replace(/,/g, ''))
        : null;
      let queryEcho = null;
      if (title && title.toLowerCase().includes(value.toLowerCase())) {
        const open = title.indexOf('(');
        queryEcho = (open > 0 ? title.slice(0, open) : title).trim() || null;
      }
      const schemaTypes = [];
      for (const script of body.matchAll(
        /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi,
      )) {
        try {
          const parsed = JSON.parse(script[1]);
          const types = Array.isArray(parsed)
            ? parsed.map((entry) => entry?.['@type'])
            : [parsed?.['@type']];
          for (const type of types) {
            const flat = String(type ?? '')
              .trim()
              .toLowerCase()
              .split(/\s+/)
              .filter(Boolean);
            for (const part of flat) {
              if (part && !schemaTypes.includes(part)) schemaTypes.push(part);
            }
          }
        } catch {
          // An unparseable block contributes nothing — never a guess.
        }
      }
      return {
        ok: true,
        source: SCRAPER_SOURCES.PEOPLE_SEARCH,
        aggregator: 'spokeo',
        url,
        status: result.status,
        data: {
          served: true,
          queryEcho,
          matchCount: Number.isFinite(matchCount) ? matchCount : null,
          schemaTypes: schemaTypes.slice(0, 8),
          caveat: PEOPLE_SEARCH_CAVEAT,
        },
      };
    }
    if (result.status === 429) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.PEOPLE_SEARCH,
        aggregator: 'spokeo',
        url,
        status: 429,
        error:
          'The aggregator rate limit exceeded (429) — wait before retrying; ' +
          'nothing is fabricated.',
      };
    }
    if (result.status === 403) {
      return {
        ok: false,
        source: SCRAPER_SOURCES.PEOPLE_SEARCH,
        aggregator: 'spokeo',
        url,
        status: 403,
        error:
          'The aggregator blocked the request (403) — no result; nothing is ' +
          'fabricated. These scrapers are fragile and can stop working at ' +
          'any time.',
      };
    }
    if (result.status === 404) {
      // Unverified semantics: what a 404 means here was not verified, so
      // it is reported as an HTTP fact, never interpreted.
      return {
        ok: false,
        source: SCRAPER_SOURCES.PEOPLE_SEARCH,
        aggregator: 'spokeo',
        url,
        status: 404,
        error:
          'The aggregator served no page for this name (HTTP 404) — what ' +
          'that means was not verified; nothing is fabricated.',
      };
    }
    return {
      ok: false,
      source: SCRAPER_SOURCES.PEOPLE_SEARCH,
      aggregator: 'spokeo',
      url,
      status: result.status,
      error: result.error,
      ...(result.offline ? { offline: true } : {}),
    };
  }

  return { handleExists, personSearch };
}

/**
 * Small sequential delay between scraper calls (the per-lookup gap). 0 or
 * below resolves immediately (tests pass 0); the honest resting rate is
 * `SCRAPER_DELAY_MS`.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function delay(ms) {
  return ms > 0
    ? new Promise((resolve) => {
        setTimeout(resolve, ms);
      })
    : Promise.resolve();
}

/**
 * Attach the scoped opt-in scraper findings to a successful vertical result,
 * or leave the result untouched when the switch is off / the kind is out of
 * scope. Mutates and returns `result`; never throws.
 *
 * Scope (sequential awaits, one call per platform per lookup, a small
 * per-lookup delay between calls — no bursts):
 * - `username` → handle-existence checks over the platforms with a VERIFIED
 *   existence signal (the scoped subset; everything else is never queried).
 * - `correlation` → ONE people-search lookup for the first name-like token
 *   of the input (never bulk; no name-like token means nothing queried).
 *
 * Each call carries an honest `note`: "unavailable offline" on a transport
 * failure, the error otherwise, null on success.
 *
 * @param {Object} result - A successful vertical lookup result (`type` set)
 * @param {Object} [config] - `{ enabled, fetchImpl?, delayMs? }` from the
 *   service. Absent or `enabled !== true` means OFF: the result is returned
 *   unchanged and ZERO network calls are made.
 * @returns {Promise<Object>} The (possibly enriched) result
 */
export async function attachScraperFindings(result, config = {}) {
  if (!result || config?.enabled !== true) return result;
  const type = result?.type;
  if (type !== 'username' && type !== 'correlation') return result;

  const delayMs =
    typeof config.delayMs === 'number' && config.delayMs >= 0
      ? config.delayMs
      : SCRAPER_DELAY_MS;
  const adapter = createScraperAdapter({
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
    if (type === 'username') {
      const handle = String(result.normalized ?? '').trim();
      if (!handle) return result; // Nothing to check — honest absence.
      const checks = [];
      // Sequential awaits with the per-lookup gap: no bursts.
      for (const platform of HANDLE_EXISTENCE_PLATFORMS) {
        if (checks.length) await delay(delayMs);
        checks.push(annotate(await adapter.handleExists(platform.id, handle)));
      }
      result.scrapers = {
        enabled: true,
        handleChecks: checks,
        note: SCRAPERS_NOTE,
      };
    } else if (type === 'correlation') {
      const text = String(result.input ?? '').trim();
      const persons = text
        ? extractEntitiesFromText(text, 'input').filter(
            (candidate) => candidate.kind === 'person',
          )
        : [];
      if (!persons.length) {
        // Honest absence: no name-like token, nothing queried, nothing
        // invented. Zero network calls on this path.
        result.scrapers = {
          enabled: true,
          peopleSearch: {
            ok: false,
            source: SCRAPER_SOURCES.PEOPLE_SEARCH,
            aggregator: 'spokeo',
            url: null,
            notQueried: true,
            error:
              'No name-like token in the input — nothing queried; nothing ' +
              'fabricated.',
            note: 'No name-like token in the input — nothing queried.',
          },
          note: SCRAPERS_NOTE,
        };
      } else {
        result.scrapers = {
          enabled: true,
          peopleSearch: annotate(await adapter.personSearch(persons[0].label)),
          note: SCRAPERS_NOTE,
        };
      }
    }
  } catch {
    // The adapters never throw, but the layer must not either: an unexpected
    // failure degrades to an honest empty finding set, never a broken lookup.
  }
  return result;
}

export default {
  createScraperAdapter,
  attachScraperFindings,
  SPOKEO_BASE_URL,
  SCRAPER_USER_AGENT,
  SCRAPER_SOURCES,
  SCRAPER_DELAY_MS,
  HANDLE_EXISTENCE_PLATFORMS,
  UNSUPPORTED_HANDLE_PLATFORMS,
  PEOPLE_SEARCH_AGGREGATORS,
  SCRAPERS_NOTE,
  SCRAPED_UNVERIFIED_LABEL,
  PEOPLE_SEARCH_ROW_LABEL,
  PEOPLE_SEARCH_CAVEAT,
};
