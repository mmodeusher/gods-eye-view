/**
 * Dork-query generator — pure local Google-dork (search-operator) query
 * composition for every input kind.
 *
 * Grounded in the transcript-verified technique catalog in
 * `plans/osint-ai-video-findings.md` (T1, "Google dorks with concrete
 * operator patterns", V1 [TR] 1:22–3:08; T20 self-audit, V2 [TR] 11:54–
 * 12:18): exact-phrase + `site:` operators (V1 [TR] 2:09–2:22), exclusion
 * dorks with `-site:` to surface third-party mentions (V1 [TR] 2:22–2:37),
 * `filetype:pdf` resume dorks (V1 [TR] 2:37–2:53), and multi-engine
 * variants — Bing, Yandex, DuckDuckGo (V1 [TR] 2:53–3:08). Every emitted
 * dork carries a short "what this surfaces" rationale and the transcript
 * provenance behind it.
 *
 * ── The reality this module is built under (stated plainly, never hidden) ──
 *
 * - Dorks are LEAD MATERIAL, never proof. A dork hit is a page Google (or
 *   another engine) has INDEXED that matches the query; indexing is
 *   incomplete and delayed, and indexed snippets may include content that
 *   has since been removed. Nothing here confirms an account, an identity,
 *   or ownership — ever.
 * - Programmatic `google.com/search` is anti-bot-walled and against Google's
 *   Terms of Service; this module NEVER queries it. The only legitimate
 *   official programmatic path is the Google Custom Search JSON API with
 *   the user's own API key + search-engine (cx) id (see
 *   `osint/customSearchAdapter.js`): free tier ~100 queries/day, 10 results
 *   per query. The dorks below are written to run there.
 * - The manual multi-engine URLs this module composes are for the HUMAN
 *   investigator to open in their own browser — the app never fetches them.
 *
 * Pure logic: no imports beyond nothing, no network, no i18n strings, no
 * state. The same `{ kind, value }` always yields the same dork list
 * (deterministic order, stable strings).
 *
 * @module osint/dorkGenerator
 */

/**
 * The honest limits note carried with every generated dork set: leads not
 * proof, index completeness, and the ToS/cap reality of the official path.
 */
export const DORKING_NOTE =
  'Dorks are lead material, never proof: they surface what a search engine ' +
  'has INDEXED, which is incomplete and delayed and may include content that ' +
  'has since been removed. Programmatic google.com/search is anti-bot-walled ' +
  "and against Google's Terms of Service — this app never queries it. The " +
  'only official programmatic path is the Google Custom Search JSON API ' +
  "with the user's own API key + search-engine id (free tier ~100 " +
  'queries/day, 10 results per query). The manual engine URLs below are for ' +
  'the investigator to open in their own browser; the app never fetches them.';

/**
 * The manual search engines a dork can be run on, per the multi-engine
 * technique (V1 [TR] 2:53–3:08: "not limited to Google… Bing, Yandex, and
 * DuckDuckGo… may give you results that Google doesn't"). These are
 * BROWSER HINTS for the human investigator — the app never fetches them,
 * and Google is deliberately represented by the Custom Search API note
 * above rather than a scrapable search URL.
 */
export const MANUAL_SEARCH_ENGINES = Object.freeze([
  Object.freeze({
    id: 'bing',
    name: 'Bing',
    urlBase: 'https://www.bing.com/search?q=',
  }),
  Object.freeze({
    id: 'yandex',
    name: 'Yandex',
    urlBase: 'https://yandex.com/search/?text=',
  }),
  Object.freeze({
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    urlBase: 'https://duckduckgo.com/?q=',
  }),
]);

/**
 * The label the pure-local suggested-dork findings row carries. Exported so
 * the service can render the row without re-deriving the wording
 * (docs/I18N.md: the finding rows are data, rendered as they are).
 */
export const SUGGESTED_DORK_ROW_LABEL =
  'Suggested dork (manual — lead, not proof)';

/** The label the dorking honesty note row carries (see above). */
export const DORKING_LIMITS_ROW_LABEL = 'Dorking limits';

/**
 * Compose the manual browser-search URLs for a dork, one per engine in
 * {@link MANUAL_SEARCH_ENGINES}. Pure string composition; the returned
 * URLs are hints for the human to open, never app-fetched.
 * @param {string} query - A dork query
 * @returns {Array<{ id: string, name: string, url: string }>}
 */
export function manualSearchUrls(query) {
  const q = encodeURIComponent(String(query ?? ''));
  return MANUAL_SEARCH_ENGINES.map((engine) => ({
    id: engine.id,
    name: engine.name,
    url: `${engine.urlBase}${q}`,
  }));
}

/**
 * @param {unknown} value
 * @returns {string} A trimmed string ('' for null/undefined).
 */
function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Strip a URL down to its registrable-ish hostname, or '' when it cannot be
 * parsed honestly (never a guessed domain).
 * @param {string} url
 * @returns {string}
 */
function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * The domain part of an email address, or '' when absent.
 * @param {string} email
 * @returns {string}
 */
function domainOfEmail(email) {
  const at = email.lastIndexOf('@');
  return at >= 0 ? email.slice(at + 1).toLowerCase() : '';
}

/**
 * The provenance tag carried on every dork, citing the transcript-verified
 * technique in plans/osint-ai-video-findings.md.
 */
const PROVENANCE_EXACT_PHRASE =
  'video-findings T1 — exact-phrase operator (V1 [TR] 2:09–2:22)';
const PROVENANCE_SITE =
  'video-findings T1 — exact-phrase + site: operator (V1 [TR] 2:09–2:22)';
const PROVENANCE_EXCLUSION =
  'video-findings T1 — exclusion dork -site: (V1 [TR] 2:22–2:37)';
const PROVENANCE_FILETYPE =
  'video-findings T1 — filetype:pdf resume dork (V1 [TR] 2:37–2:53)';
const PROVENANCE_SELF_AUDIT =
  'video-findings T20 — self-audit "Google yourself" (V2 [TR] 11:54–12:18)';

/**
 * Build one dork record. Deterministic: same inputs, same object shape.
 * @param {string} query
 * @param {string} rationale - What this query surfaces (the "why")
 * @param {string} provenance - The transcript-verified technique behind it
 * @returns {{ query: string, rationale: string, provenance: string }}
 */
function dork(query, rationale, provenance) {
  return { query, rationale, provenance };
}

// ── Per-kind dork composition ────────────────────────────────────────────────

/**
 * Phone-number dorks: exact-phrase mentions, the platform-scoped variants
 * from the task examples, and a document variant.
 * @param {string} number
 * @returns {Object[]}
 */
function phoneDorks(number) {
  return [
    dork(
      `"${number}"`,
      'Any indexed page that mentions the number exactly — the broadest first sweep.',
      PROVENANCE_EXACT_PHRASE,
    ),
    dork(
      `"${number}" site:instagram.com`,
      'Instagram pages indexed with the number — public bios and posts where numbers get pasted.',
      PROVENANCE_SITE,
    ),
    dork(
      `site:facebook.com ${number}`,
      'Facebook pages indexed with the number — the same paste habit, other platform.',
      PROVENANCE_SITE,
    ),
    dork(
      `"${number}" filetype:pdf`,
      'PDF documents carrying the number — lead sheets, filings, or resumes that leaked it.',
      PROVENANCE_FILETYPE,
    ),
  ];
}

/**
 * Email dorks: exact-phrase mentions, document variants, and the exclusion
 * dork that surfaces THIRD-PARTY mentions of the address (the owner's own
 * domain excluded).
 * @param {string} email
 * @returns {Object[]}
 */
function emailDorks(email) {
  const dorks = [
    dork(
      `"${email}"`,
      'Any indexed page that mentions the address exactly — signups, listings, pastes.',
      PROVENANCE_EXACT_PHRASE,
    ),
    dork(
      `"${email}" filetype:pdf`,
      'PDF documents carrying the address — resumes and filings are the classic leak.',
      PROVENANCE_FILETYPE,
    ),
  ];
  const domain = domainOfEmail(email);
  if (domain) {
    dorks.push(
      dork(
        `"${email}" -site:${domain}`,
        "Third-party mentions of the address — the owner's own domain excluded, so hits are other sites.",
        PROVENANCE_EXCLUSION,
      ),
    );
  }
  return dorks;
}

/**
 * Handle/username dorks: platform-scoped mentions and the title operator.
 * @param {string} handle
 * @returns {Object[]}
 */
function usernameDorks(handle) {
  const bare = handle.startsWith('@') ? handle.slice(1) : handle;
  return [
    dork(
      `site:github.com "${bare}"`,
      'GitHub pages indexed under the handle — repos, profiles, and code comments.',
      PROVENANCE_SITE,
    ),
    dork(
      `"@${bare}" intitle:`,
      'Pages whose TITLE carries the @handle — profile-style pages name themselves.',
      'video-findings T1 — intitle: operator (task example, V1 [TR] 2:09–2:22 technique family)',
    ),
    dork(
      `site:reddit.com "${bare}"`,
      'Reddit pages indexed under the handle — comment history is where handles get reused in the open.',
      PROVENANCE_SITE,
    ),
  ];
}

/**
 * Domain dorks: the site sweep, secret-file-type variants, and public
 * documents.
 * @param {string} domain
 * @returns {Object[]}
 */
function domainDorks(domain) {
  return [
    dork(
      `site:${domain}`,
      'Everything the engine has indexed from the domain — the full public footprint sweep.',
      PROVENANCE_SITE,
    ),
    dork(
      `"${domain}" filetype:env OR filetype:pem`,
      'Accidentally-published environment or key files naming the domain — the classic misconfiguration leak.',
      'video-findings T1 — filetype dork family (task example; V1 [TR] 2:37–2:53 technique family)',
    ),
    dork(
      `site:${domain} filetype:pdf`,
      'Public documents on the domain — filings, brochures, and resumes that name people.',
      PROVENANCE_FILETYPE,
    ),
  ];
}

/**
 * IP dorks: exact-phrase mentions of the address.
 * @param {string} ip
 * @returns {Object[]}
 */
function ipDorks(ip) {
  return [
    dork(
      `"${ip}"`,
      'Any indexed page that mentions the address exactly — logs, paste sites, forum posts.',
      PROVENANCE_EXACT_PHRASE,
    ),
    dork(
      `ip ${ip}`,
      'Pages discussing the address in an "ip <address>" context — hosting and reputation writeups.',
      PROVENANCE_EXACT_PHRASE,
    ),
  ];
}

/**
 * URL dorks: the exact URL plus its domain's sweep.
 * @param {string} url
 * @returns {Object[]}
 */
function urlDorks(url) {
  const dorks = [
    dork(
      `"${url}"`,
      'Any indexed page that links or mentions the exact URL — referrers, listings, pastes.',
      PROVENANCE_EXACT_PHRASE,
    ),
  ];
  const host = hostnameOf(url);
  if (host) dorks.push(...domainDorks(host).slice(0, 1));
  return dorks;
}

/**
 * Free-text / name dorks: the self-audit sweep, the title operator, the
 * professional-network variant, and the resume-document variant.
 * @param {string} text
 * @returns {Object[]}
 */
function textDorks(text) {
  return [
    dork(
      `"${text}" intitle:`,
      'Pages whose TITLE carries the phrase — profile-style pages name themselves.',
      'video-findings T1 — intitle: operator (task example, V1 [TR] 2:09–2:22 technique family)',
    ),
    dork(
      `"${text}" site:linkedin.com`,
      'LinkedIn pages indexed with the phrase — the professional-network sweep.',
      PROVENANCE_SITE,
    ),
    dork(
      `"${text}" filetype:pdf (CV OR "curriculum vitae")`,
      'Resume PDFs carrying the name — education and work experience in the open.',
      PROVENANCE_FILETYPE,
    ),
    dork(
      `"${text}"`,
      'The self-audit sweep: what the engine has indexed for the exact phrase, including the results you may not like.',
      PROVENANCE_SELF_AUDIT,
    ),
  ];
}

// ── Public surface ───────────────────────────────────────────────────────────

/**
 * Generate ready-to-run dork queries for one input, grounded in the
 * transcript-verified technique catalog. Pure and deterministic: the same
 * `{ kind, value }` always yields the same list, in the same order, with
 * the same rationales and provenance tags.
 *
 * Kinds and their dork sets:
 * - `phone`    → exact-phrase + `site:` platform variants + `filetype:pdf`.
 * - `email`    → exact-phrase + `filetype:pdf` + `-site:<own-domain>` exclusion.
 * - `username` → `site:github.com` + `"@handle" intitle:` + `site:reddit.com`.
 * - `domain`   → `site:<domain>` + secret-filetype + public-document variants.
 * - `ip`       → exact-phrase + `ip <address>` context queries.
 * - `url`      → exact-URL phrase + the host's `site:` sweep.
 * - `text`     → `intitle:` + `site:linkedin.com` + resume PDF + self-audit sweep.
 * - `media`    → honestly EMPTY: a filename reveals nothing queryable, and
 *   guessing would be fabrication.
 *
 * @param {Object} request
 * @param {string} request.kind - An input kind (see `osint/osintInputKind.js`)
 * @param {string} request.value - The raw input value
 * @returns {Object[]} Dork records `{ query, rationale, provenance }`; empty
 *   for `media` and for empty values (an honest absence, never a guess)
 */
export function generateDorks({ kind, value } = {}) {
  const text = asText(value);
  if (!text) return [];
  switch (kind) {
    case 'phone':
      return phoneDorks(text);
    case 'email':
      return emailDorks(text);
    case 'username':
      return usernameDorks(text);
    case 'domain':
      return domainDorks(text);
    case 'ip':
      return ipDorks(text);
    case 'url':
      return urlDorks(text);
    case 'text':
    case 'correlation':
      return textDorks(text);
    default:
      // Unknown kinds and media references yield nothing: a filename or an
      // unclassifiable input is not a dorkable identifier (honest absence).
      return [];
  }
}

export default {
  generateDorks,
  manualSearchUrls,
  DORKING_NOTE,
  MANUAL_SEARCH_ENGINES,
  SUGGESTED_DORK_ROW_LABEL,
  DORKING_LIMITS_ROW_LABEL,
};
