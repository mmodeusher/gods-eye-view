/**
 * Free-source adapter — the opt-in transport for the free-source
 * correlation layer (Phase 1 of the two-phase free-source build).
 *
 * Phase 1 of the free-source build (user decision, 2026-12-25): opt-in
 * adapters that query freely/legally queryable PUBLIC sources and correlate
 * what they return into the case, with the local AI narrating and every
 * finding source-labelled. This module is the transport half; the
 * correlation half rides the existing entity engine (`osint/entityGraph.js`)
 * and the service facade (`osintService.js`). Phase 2 (scoped opt-in
 * scrapers) is a separate, later effort and is deliberately NOT here.
 *
 * ── Access models verified against the primary docs on 2026-12-25 ──────────
 *
 * HaveIBeenPwned (https://haveibeenpwned.com/API/V3):
 * - The breach-NAME lookup for an account — `GET /api/v3/breachedAccount/{account}`
 *   — REQUIRES an `hibp-api-key` header; the lowest tier that grants it is
 *   "Core" (keys: haveibeenpwned.com/API/Key). There is NO keyless path to an
 *   account's breach names: the genuinely keyless HIBP endpoint is the Pwned
 *   Passwords range API (`api.pwnedpasswords.com/range/{prefix}`), which
 *   checks PASSWORDS, not account breaches. So the key is an OPT-IN,
 *   user-supplied setting, and that limit is stated honestly — never
 *   fabricated around.
 * - The breached-account API accepts an email address, a username, OR a phone
 *   number (HIBP support), so one endpoint serves the email and phone
 *   verticals.
 * - Every authenticated request must send a User-Agent that accurately
 *   identifies the consuming application; a missing User-Agent is a 403.
 * - A 404 means "no publicly disclosable breaches for this account" — a
 *   definitive answer, NOT proof the account never appeared in a breach.
 * - Licence: the breach & paste APIs are CC BY 4.0 — HIBP must be identified
 *   as the source of the data with a link to haveibeenpwned.com wherever the
 *   data is used. Every HIBP finding here is labelled accordingly.
 * - Privacy: querying the breach-name endpoint DISCLOSES the address you
 *   looked up to HIBP. That note is surfaced with every result.
 *
 * Gravatar (https://docs.gravatar.com/rest-api/ + /rest/hash/):
 * - The Profiles API — `GET https://api.gravatar.com/v3/profiles/{identifier}`
 *   — is FREE to use; unauthenticated requests are limited to 100/hour (a
 *   429 beyond that). No key is required for the existence signal.
 * - The identifier is the SHA256 hash of the email trimmed and lowercased —
 *   the current documented convention (the legacy MD5 avatar hash is an
 *   older convention; SHA256 is what the live API keys on).
 * - 200 → a Gravatar profile exists (public subset); 404 → no profile.
 *   Absence is NOT proof no account exists, and a profile is a self-declared
 *   signal — never proof of identity.
 * - Privacy: querying discloses the hashed address to Gravatar.
 *
 * RDAP (domain/IP ownership): REUSED, not duplicated — the existing
 * `osint/networkAdapter.js` already speaks RDAP (rdap.org bootstrap). The
 * free-source layer surfaces its registrant/ownership findings by source
 * label rather than building a second RDAP client.
 *
 * ── Honesty rules this module holds itself to ──────────────────────────────
 * - OFF by construction: reached only through
 *   `osintService.configureFreeSources({ enabled: true })`. With it off, no
 *   call is ever made and nothing phones home.
 * - Never throws: every call resolves to a normalized
 *   `{ ok, source, url, status?, data? | error?, offline? }`. A fetch
 *   failure marks the call `offline: true` ("unavailable offline"); the
 *   deterministic lookups that consume this layer keep rendering.
 * - Rate-limit friendly: calls are awaited sequentially (no bursts) and at
 *   most one call per source per lookup.
 * - `fetchImpl` is injectable (the repo's standard transport-stubbing idiom,
 *   see `osint/ai/localModelClient.js`) so unit tests need no network.
 * - No fabrication: a miss is reported as a miss, an absent key is reported
 *   as an absent key, and nothing here invents names, breaches or identities.
 *
 * Strings in this module are transport-level only; no user-facing copy lives
 * here (wording happens at render time, per docs/I18N.md). The honest
 * limits/attribution/privacy notes are service-level English assembled for
 * the result shape, mirroring `osint/network.js`.
 *
 * @module osint/freeSourceAdapter
 */

import { createNetworkAdapter } from './networkAdapter.js';

/** HIBP API v3 base URL (breach-name lookup lives under it). */
export const HIBP_API_BASE_URL = 'https://haveibeenpwned.com/api/v3';

/** Gravatar Profiles API v3 base URL (free, keyless existence signal). */
export const GRAVATAR_PROFILES_URL = 'https://api.gravatar.com/v3/profiles';

/**
 * The User-Agent every free-source request sends. HIBP requires a request
 * User-Agent that accurately identifies the consuming application (a missing
 * one is a 403); Gravatar recommends one too. It names this app and links
 * its repository so the source is unambiguous on the wire.
 */
export const FREE_SOURCE_USER_AGENT =
  'gods-eye-view/0.4.0 (OSINT workbench; ' +
  'https://github.com/bilawalsidhu/gods-eye-view)';

/** The source labels carried on every normalized call. */
export const FREE_SOURCE_SOURCES = Object.freeze({
  HIBP: 'hibp',
  GRAVATAR: 'gravatar',
  RDAP: 'rdap',
});

/**
 * The honest scope note every enabled free-source result carries: opt-in
 * only, source-labelled, lead material never proof; HIBP attribution and the
 * address-disclosure privacy note; the Gravatar identity caveat; and the
 * free-source LIMIT stated plainly (phone→owner-name and social-account-
 * existence are not reliably achievable from free sources — they need paid
 * CNAM or scraping, which is out of this scope and never fabricated).
 */
export const FREE_SOURCE_NOTE =
  'Opt-in free-source lookups only — every finding is labelled by source and ' +
  'is lead material, never proof. HaveIBeenPwned results are CC BY 4.0 ' +
  '(haveibeenpwned.com); querying the breach-name endpoint discloses the ' +
  'address you looked up to HIBP, and a 404 does not prove an account never ' +
  'appeared in a breach. A Gravatar profile is a self-declared signal, never ' +
  'proof of identity. Phone-number-to-owner-name and social-account-existence ' +
  'are NOT reliably achievable from free sources (they need paid CNAM or ' +
  'scraping — out of free-source scope); nothing here fabricates them.';

/** The label a rendered HIBP finding carries (CC BY 4.0 attribution). */
export const HIBP_SOURCE_LABEL = 'HaveIBeenPwned — breach exposure';

/** The label a rendered Gravatar "profile exists" finding carries. */
export const GRAVATAR_EXISTS_LABEL =
  'Gravatar — avatar exists (not identity proof)';

/** The label a rendered Gravatar finding carries when the lookup failed. */
export const GRAVATAR_LOOKUP_LABEL = 'Gravatar — profile lookup';

/** The label a rendered Gravatar "no profile" finding carries. */
export const GRAVATAR_MISS_LABEL = 'Gravatar — no profile found';

/** The label a rendered RDAP ownership finding carries. */
export const RDAP_SOURCE_LABEL = 'RDAP — registration/ownership';

/**
 * SHA-256 hex of a string via WebCrypto (the same primitive the media
 * vertical content-keys with). Returns null when WebCrypto is unavailable —
 * an honest absence, never a guessed hash.
 * @param {string} text
 * @returns {Promise<string | null>}
 */
async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/**
 * Create the opt-in free-source adapter.
 *
 * Each method returns `{ ok, source, url, status?, data? | error?, offline? }`
 * and never throws. A 200/404 pair is a definitive answer about the account
 * (both `ok: true`, with `data.found`/`data.exists` carrying the outcome);
 * 401/403/429/5xx and transport failures are `ok: false`. `fetchImpl` is
 * injectable so tests need no network.
 *
 * @param {Object} [options]
 * @param {Function} [options.fetchImpl] - Injectable transport (tests stub
 *   it; the default is the global fetch)
 * @returns {{
 *   hibpBreachNames: (account: string, options?: { apiKey?: string }) => Promise<object>,
 *   gravatarProfile: (email: string) => Promise<object>
 * }}
 */
export function createFreeSourceAdapter({ fetchImpl } = {}) {
  const transport =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : (...args) => globalThis.fetch(...args);

  /**
   * One JSON GET, normalized. Never throws.
   * @param {string} url
   * @param {Object} [extraHeaders] - Headers beyond Accept + User-Agent
   * @returns {Promise<{ ok: boolean, status: number | null, data?: object, error?: string, offline?: boolean }>}
   */
  async function requestJson(url, extraHeaders = {}) {
    try {
      const response = await transport(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': FREE_SOURCE_USER_AGENT,
          ...extraHeaders,
        },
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
   * HIBP breach-name lookup for an account (email, username or phone).
   *
   * Requires an opt-in user-supplied API key — there is no keyless path to an
   * account's breach names (the keyless HIBP endpoint checks passwords, not
   * accounts). With no key, the honest answer is "not queried" and ZERO
   * network calls are made. A 200 carries the breach names; a 404 is the
   * definitive "no publicly disclosable breaches" (never "never breached").
   *
   * @param {string} account - Email address, username or phone number
   * @param {Object} [options]
   * @param {string} [options.apiKey] - Opt-in user-supplied HIBP API key
   * @returns {Promise<object>} `{ ok, source: 'hibp', url, status?, data? | error?, offline?, keyRequired? }`
   */
  async function hibpBreachNames(account, { apiKey } = {}) {
    const value = String(account ?? '').trim();
    if (!value) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.HIBP,
        url: null,
        error: 'No account provided for the HIBP breach lookup.',
      };
    }
    const key = String(apiKey ?? '').trim();
    if (!key) {
      // Honest absence: the breach-name endpoint needs a key, so nothing is
      // queried and nothing is invented. Zero network calls on this path.
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.HIBP,
        url: null,
        keyRequired: true,
        error:
          'HaveIBeenPwned breach-name lookup requires an opt-in API key ' +
          '(haveibeenpwned.com/API/Key) — not queried; nothing fabricated. ' +
          'The keyless HIBP endpoint (Pwned Passwords) checks passwords, ' +
          'not account breaches.',
      };
    }
    const url = `${HIBP_API_BASE_URL}/breachedAccount/${encodeURIComponent(value)}`;
    const result = await requestJson(url, { 'hibp-api-key': key });
    if (result.ok) {
      const breaches = Array.isArray(result.data)
        ? result.data.map((breach) => ({ name: breach?.Name ?? null }))
        : [];
      return {
        ok: true,
        source: FREE_SOURCE_SOURCES.HIBP,
        url,
        status: result.status,
        data: { found: true, breaches },
      };
    }
    if (result.status === 404) {
      // A definitive answer, not an error: no publicly disclosable breaches.
      return {
        ok: true,
        source: FREE_SOURCE_SOURCES.HIBP,
        url,
        status: 404,
        data: {
          found: false,
          breaches: [],
          caveat:
            'No publicly disclosable breaches found — a miss does not prove ' +
            'the account never appeared in a breach.',
        },
      };
    }
    if (result.status === 401) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.HIBP,
        url,
        status: 401,
        error:
          'HIBP rejected the API key (401 unauthorised) — check the key at ' +
          'haveibeenpwned.com/API/Key.',
      };
    }
    if (result.status === 403) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.HIBP,
        url,
        status: 403,
        error:
          'HIBP forbidden (403) — missing user agent or the key lacks access ' +
          'to this endpoint.',
      };
    }
    if (result.status === 429) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.HIBP,
        url,
        status: 429,
        error: 'HIBP rate limit exceeded (429) — wait before retrying.',
      };
    }
    return {
      ok: false,
      source: FREE_SOURCE_SOURCES.HIBP,
      url,
      status: result.status,
      error: result.error,
      ...(result.offline ? { offline: true } : {}),
    };
  }

  /**
   * Gravatar profile existence lookup for an email address.
   *
   * Free and keyless: the Profiles API answers whether a profile exists for
   * the SHA256 of the trimmed, lowercased email. 200 → a profile exists
   * (public subset); 404 → no profile (absence is not proof no account
   * exists). Neither outcome is identity proof.
   *
   * @param {string} email - Email address
   * @returns {Promise<object>} `{ ok, source: 'gravatar', url, status?, data? | error?, offline? }`
   */
  async function gravatarProfile(email) {
    const value = String(email ?? '').trim();
    if (!value) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.GRAVATAR,
        url: null,
        error: 'No email address provided for the Gravatar lookup.',
      };
    }
    const hash = await sha256Hex(value.toLowerCase());
    if (!hash) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.GRAVATAR,
        url: null,
        error:
          'Gravatar lookup needs WebCrypto (crypto.subtle) to hash the ' +
          'address — unavailable here.',
      };
    }
    const url = `${GRAVATAR_PROFILES_URL}/${hash}`;
    const result = await requestJson(url);
    if (result.ok) {
      const profile = result.data ?? {};
      const verifiedAccounts = Array.isArray(profile.verified_accounts)
        ? profile.verified_accounts.slice(0, 4).map((account) => ({
            serviceLabel: account?.service_label ?? null,
            url: account?.url ?? null,
          }))
        : [];
      return {
        ok: true,
        source: FREE_SOURCE_SOURCES.GRAVATAR,
        url,
        status: result.status,
        data: {
          exists: true,
          profile: {
            displayName: profile.display_name ?? null,
            profileUrl: profile.profile_url ?? null,
            location: profile.location ?? null,
            verifiedAccounts,
          },
        },
      };
    }
    if (result.status === 404) {
      // A definitive answer, not an error: no profile. Absence is not proof.
      return {
        ok: true,
        source: FREE_SOURCE_SOURCES.GRAVATAR,
        url,
        status: 404,
        data: {
          exists: false,
          caveat:
            'No Gravatar profile — absence is not proof no account exists.',
        },
      };
    }
    if (result.status === 429) {
      return {
        ok: false,
        source: FREE_SOURCE_SOURCES.GRAVATAR,
        url,
        status: 429,
        error:
          'Gravatar rate limit exceeded (429) — unauthenticated requests are ' +
          'limited to 100/hour.',
      };
    }
    return {
      ok: false,
      source: FREE_SOURCE_SOURCES.GRAVATAR,
      url,
      status: result.status,
      error: result.error,
      ...(result.offline ? { offline: true } : {}),
    };
  }

  return { hibpBreachNames, gravatarProfile };
}

/**
 * Derive the RDAP target (validated domain/IP) from a successful domain/IP
 * vertical result, or null when it cannot be derived honestly. A URL input's
 * host is the structural target; an IPv6 URL input carries no stored host, so
 * it yields null (an honest absence, never a guess).
 * @param {Object} result - A successful domain/IP vertical result
 * @returns {string | null}
 */
function rdapTargetFor(result) {
  if (result?.kind === 'ipv4') {
    const octets = result.structural?.octets;
    if (Array.isArray(octets) && octets.length === 4) return octets.join('.');
    return null;
  }
  if (result?.kind === 'ipv6') {
    // An IPv6 URL input's host is not stored on the result; extracting an
    // "address" from the whole URL would be fabrication, so it yields null.
    if (result.inputWasUrl === true) return null;
    const address = String(result.input ?? '').toLowerCase();
    return address || null;
  }
  if (result?.kind === 'domain') {
    const labels = result.structural?.labels;
    if (Array.isArray(labels) && labels.length) {
      return labels.join('.').toLowerCase();
    }
    return null;
  }
  return null;
}

/**
 * Attach the opt-in free-source findings to a successful vertical result, or
 * leave the result untouched when the switch is off / the kind is out of
 * scope. Mutates and returns `result`; never throws.
 *
 * Scope (one source set per kind, awaited sequentially — no bursts):
 * - `email` → HIBP breach names + Gravatar profile existence.
 * - `phone` → HIBP breach names (HIBP accepts phone numbers).
 * - `domain`/`ip` → RDAP ownership, REUSING the existing network adapter;
 *   when the domain/IP vertical already made an RDAP call (the opt-in network
 *   switch is also on) that call is reused rather than re-queried, so a
 *   lookup never duplicates an RDAP request.
 *
 * Each call carries an honest `note`: "unavailable offline" on a transport
 * failure, the definitive miss caveat on a 404, null on success.
 *
 * @param {Object} result - A successful vertical lookup result (`type` set)
 * @param {Object} [config] - `{ enabled, hibpApiKey?, fetchImpl? }` from the
 *   service. Absent or `enabled !== true` means OFF: the result is returned
 *   unchanged and ZERO network calls are made.
 * @returns {Promise<Object>} The (possibly enriched) result
 */
export async function attachFreeSources(result, config = {}) {
  if (!result || config?.enabled !== true) return result;
  const type = result?.type;
  const adapter = createFreeSourceAdapter({
    ...(typeof config.fetchImpl === 'function'
      ? { fetchImpl: config.fetchImpl }
      : {}),
  });
  const calls = [];
  const annotate = (call) => ({
    ...call,
    note: call.ok
      ? null
      : call.offline
        ? 'unavailable offline'
        : (call.error ?? 'lookup failed'),
  });

  try {
    if (type === 'email') {
      // Sequential awaits: one call per source, no bursts.
      calls.push(
        annotate(
          await adapter.hibpBreachNames(result.input, {
            apiKey: config.hibpApiKey,
          }),
        ),
      );
      calls.push(annotate(await adapter.gravatarProfile(result.input)));
    } else if (type === 'phone') {
      // The phone result carries no raw `input`; the number is in `parsed`.
      const number =
        result.parsed?.e164 || result.parsed?.national || result.input || '';
      calls.push(
        annotate(
          await adapter.hibpBreachNames(number, { apiKey: config.hibpApiKey }),
        ),
      );
    } else if (type === 'domain' || type === 'ip') {
      // Reuse the vertical's RDAP call when it already ran; otherwise make
      // exactly one via the existing adapter (never a second RDAP client).
      const existing = Array.isArray(result.network?.calls)
        ? result.network.calls.find((call) => call?.source === 'rdap')
        : null;
      if (existing) {
        calls.push(annotate(existing));
      } else {
        const target = rdapTargetFor(result);
        if (target) {
          const networkAdapter = createNetworkAdapter({
            ...(typeof config.fetchImpl === 'function'
              ? { fetchImpl: config.fetchImpl }
              : {}),
          });
          const call =
            result.kind === 'domain'
              ? await networkAdapter.rdapDomain(target)
              : await networkAdapter.rdapIp(target);
          calls.push(annotate({ ...call, source: 'rdap' }));
        }
      }
    }
  } catch {
    // The adapters never throw, but the layer must not either: an unexpected
    // failure degrades to an honest empty finding set, never a broken lookup.
  }

  if (calls.length) {
    result.freeSources = { enabled: true, calls, note: FREE_SOURCE_NOTE };
  }
  return result;
}

export default {
  createFreeSourceAdapter,
  attachFreeSources,
  HIBP_API_BASE_URL,
  GRAVATAR_PROFILES_URL,
  FREE_SOURCE_USER_AGENT,
  FREE_SOURCE_SOURCES,
  FREE_SOURCE_NOTE,
  HIBP_SOURCE_LABEL,
  GRAVATAR_EXISTS_LABEL,
  GRAVATAR_LOOKUP_LABEL,
  GRAVATAR_MISS_LABEL,
  RDAP_SOURCE_LABEL,
};
