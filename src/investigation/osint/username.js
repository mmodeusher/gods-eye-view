/**
 * Username/Handle Vertical — offline-first platform templates.
 *
 * Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md §3.3c)
 * replaces the Phase 2 stub with the real module: handle normalization plus
 * a bundled platform table (`osint/data/handlePlatforms.js`) whose URL
 * templates are DISPLAY-ONLY hints — "check manually at …". This vertical
 * never requests any of these URLs and never claims whether an account
 * exists. (Phase 2 of the free-source build added a SEPARATE, scoped,
 * opt-in scraper layer — `osint/scraperAdapter.js`, off by default — that
 * may check a verified subset of these URLs when the user opts in; its
 * findings are labelled "scraped, unverified" and are never proof.)
 *
 * Honesty rules this module holds itself to:
 * - Every platform template is unverified by construction; the result says
 *   so plainly instead of implying a check was run.
 * - `plausible` asserts only what the bundled data actually knows: a
 *   platform with no published length/charset rules is always plausible
 *   (there is nothing to violate), which is not the same as "likely".
 * - The same handle on several platforms is a lead for the correlation
 *   vertical, never a claim that one person owns them all.
 * - Case is preserved: handles are case-sensitive on several major
 *   platforms, so folding case would be an identity change, not cleanup.
 *
 * @module osint/username
 */

import { HANDLE_PLATFORMS } from './data/handlePlatforms.js';

/** The honest scope note every successful result carries. */
const NOTE =
  'Bundled platform templates are unverified — check manually. This ' +
  'vertical never requests these URLs or claims whether an account ' +
  'exists; a separate, opt-in scraper layer (osint/scraperAdapter.js, off ' +
  'by default) may check a scoped subset of them when the user opts in, ' +
  'and every such finding is labelled "scraped, unverified". The same ' +
  'handle across several platforms is a lead, not a finding.';

/**
 * Whether a handle satisfies a platform's published length/charset rules.
 * A platform that publishes none is always plausible — nothing to violate.
 * @param {string} handle - Normalized handle (case preserved)
 * @param {{ minLen: number | null, maxLen: number | null, charset: string | null }} platform
 * @returns {boolean}
 */
function isPlausible(handle, platform) {
  if (platform.minLen != null && handle.length < platform.minLen) {
    return false;
  }
  if (platform.maxLen != null && handle.length > platform.maxLen) {
    return false;
  }
  if (
    platform.charset != null &&
    !new RegExp(`^[${platform.charset}]+$`).test(handle)
  ) {
    return false;
  }
  return true;
}

/**
 * Normalize a raw handle: trim and strip one leading '@'; case is kept.
 * @param {string} value - Raw handle, with or without a leading @
 * @returns {string | null} null when the value is not a handle
 */
function normalizeHandle(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
  // A handle carries no spaces and at most one leading @.
  if (!normalized || /[\s@]/.test(normalized)) return null;
  return normalized;
}

/**
 * Resolve a username/handle through the username vertical.
 *
 * Offline-first: normalization plus bundled, display-only platform URL
 * templates. Never performs a network operation and never claims account
 * existence.
 *
 * @param {string} handle - Raw handle (with or without a leading @)
 * @returns {{
 *   success: boolean,
 *   type: 'username',
 *   input?: string,
 *   normalized?: string,
 *   platforms?: Array<{ id: string, name: string, url: string, plausible: boolean }>,
 *   platformCount?: number,
 *   plausibleCount?: number,
 *   nextSteps?: string[],
 *   note?: string,
 *   error?: string,
 *   timestamp: string
 * }}
 */
export function resolveUsernameOSINT(handle) {
  const input = String(handle ?? '').trim();
  const timestamp = new Date().toISOString();
  if (!input) {
    return {
      success: false,
      type: 'username',
      error: 'No handle provided.',
      timestamp,
    };
  }

  const normalized = normalizeHandle(input);
  if (!normalized) {
    return {
      success: false,
      type: 'username',
      input,
      error:
        'Not a handle: a handle carries no spaces and at most one leading @.',
      timestamp,
    };
  }

  const platforms = HANDLE_PLATFORMS.map((platform) => ({
    id: platform.id,
    name: platform.name,
    url: platform.urlTemplate.split('{handle}').join(normalized),
    plausible: isPlausible(normalized, platform),
  }));
  const plausibleCount = platforms.filter((entry) => entry.plausible).length;

  return {
    success: true,
    type: 'username',
    input,
    normalized,
    platforms,
    platformCount: platforms.length,
    plausibleCount,
    nextSteps: [
      'Open the plausible template URLs in a browser to check for an account — this vertical never performs these checks; the opt-in scraper layer may check a scoped subset, labelled "scraped, unverified"',
      'Treat a same-handle match across platforms as a lead for the correlation vertical, not as one identity',
    ],
    note: NOTE,
    timestamp,
  };
}

export default { resolveUsernameOSINT };
