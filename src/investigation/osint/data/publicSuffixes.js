/**
 * Bundled public-suffix reference data — Phase 4 of the OSINT buildout
 * (plans/osint-ai-buildout.md §3.3d), consumed by the domain/IP vertical's
 * offline-first host decomposition.
 *
 * `PUBLIC_SUFFIXES` is a compact, curated subset of the public-suffix
 * conventions investigators meet most often: the widely used generic
 * top-level domains, the common plain country-code top-level domains, and
 * the country-code second-level domains (co.uk, com.au …) plus one
 * user-content suffix. It is deliberately short — a curated table of facts
 * about widely used domain-naming conventions, not a registry export and
 * not a copy of the licensed Public Suffix List dataset.
 *
 * Honesty rules this data holds itself to:
 * - A miss proves nothing: an unlisted suffix simply means decomposition
 *   is unavailable, never that the domain is malformed. The full PSL is a
 *   network-refreshable dataset, not a bundled one.
 * - Decomposition is structural only: knowing the registrable domain says
 *   nothing about who owns it (that is the opt-in RDAP adapter's job).
 *
 * Licensing: domain-naming conventions are facts, not copyrightable
 * expression; the list is kept short and factual by design, and nothing
 * here is copied from a licensed dataset.
 *
 * @module osint/data/publicSuffixes
 */

/**
 * Compact public-suffix table (lowercase, dot-separated). Keys are plain
 * suffix strings; the registrable domain of a host is one label more than
 * the longest listed suffix its trailing labels match.
 * @type {ReadonlyArray<string>}
 */
export const PUBLIC_SUFFIXES = Object.freeze([
  // Widely used generic top-level domains.
  'app',
  'at',
  'biz',
  'br',
  'ca',
  'cc',
  'ch',
  'cn',
  'com',
  'de',
  'dev',
  'edu',
  'es',
  'eu',
  'fr',
  'gov',
  'hk',
  'in',
  'info',
  'int',
  'io',
  'it',
  'jp',
  'kr',
  'me',
  'mil',
  'mx',
  'my',
  'name',
  'net',
  'nl',
  'no',
  'org',
  'pl',
  'ru',
  'se',
  'sg',
  'sh',
  'tr',
  'tw',
  'tv',
  'us',
  // Country-code second-level domains.
  'ac.uk',
  'co.in',
  'co.il',
  'co.jp',
  'co.kr',
  'co.nz',
  'co.uk',
  'co.za',
  'com.ar',
  'com.au',
  'com.br',
  'com.cn',
  'com.hk',
  'com.mx',
  'com.my',
  'com.sg',
  'com.tr',
  'com.tw',
  'gov.au',
  'net.au',
  'org.au',
  'org.uk',
  // User-content suffixes (a registrable domain here is the account's).
  'github.io',
]);

/** Fast membership check for the table above. */
const SUFFIX_SET = new Set(PUBLIC_SUFFIXES);

/**
 * Whether a dot-separated candidate is in the bundled table.
 * @param {string} candidate - Lowercase suffix candidate (e.g. 'co.uk')
 * @returns {boolean}
 */
export function isPublicSuffix(candidate) {
  return SUFFIX_SET.has(String(candidate ?? '').toLowerCase());
}

/**
 * Decompose a domain into its public suffix, registrable domain and
 * subdomain, using the bundled table (longest suffix match wins).
 *
 * `sub.domain.example.co.uk` → suffix 'co.uk', registrable
 * 'example.co.uk', subdomain 'sub.domain'. When no listed suffix matches,
 * every derived field is null — decomposition is unavailable, which is an
 * honest "unknown", never a verdict.
 *
 * @param {string} value - Domain name (case folded)
 * @returns {{
 *   labels: string[],
 *   suffix: string | null,
 *   registrableDomain: string | null,
 *   subdomain: string | null,
 *   subdomainLabels: string[] | null
 * }}
 */
export function decomposeDomain(value) {
  const labels = String(value ?? '')
    .trim()
    .toLowerCase()
    .split('.')
    .filter((label) => label.length > 0);
  if (labels.length < 2) {
    return {
      labels,
      suffix: null,
      registrableDomain: null,
      subdomain: null,
      subdomainLabels: null,
    };
  }
  // Longest listed suffix wins; the registrable domain needs at least one
  // label of its own, so the suffix never consumes the whole host.
  let suffix = null;
  let suffixLabels = 0;
  for (let len = 1; len <= labels.length - 1; len++) {
    const candidate = labels.slice(-len).join('.');
    if (SUFFIX_SET.has(candidate)) {
      suffix = candidate;
      suffixLabels = len;
    }
  }
  if (!suffix) {
    return {
      labels,
      suffix: null,
      registrableDomain: null,
      subdomain: null,
      subdomainLabels: null,
    };
  }
  const registrableDomain = labels.slice(-suffixLabels - 1).join('.');
  const subdomainLabels = labels.slice(0, labels.length - suffixLabels - 1);
  return {
    labels,
    suffix,
    registrableDomain,
    subdomain: subdomainLabels.length ? subdomainLabels.join('.') : null,
    subdomainLabels: subdomainLabels.length ? subdomainLabels : null,
  };
}

export default { PUBLIC_SUFFIXES, isPublicSuffix, decomposeDomain };
