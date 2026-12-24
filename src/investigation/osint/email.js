/**
 * Email Vertical — offline-first analysis.
 *
 * Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md §3.3b)
 * replaces the Phase 2 stub with the real module: RFC 5322-lite structural
 * validation, normalization, provider detection, role-account detection and
 * disposable-domain hints — all from bundled static data
 * (`osint/data/emailDomains.js`). Everything that would need the network
 * (MX lookup, SMTP verification, breach checks) stays an honest opt-in
 * hint in `nextSteps`: never performed, never fabricated.
 *
 * Honesty rules this module holds itself to:
 * - A domain outside the bundled provider list is reported as a custom
 *   domain; its ownership (corporate, personal, educational) is NOT
 *   determined offline and is never guessed.
 * - The disposable list is a hint: a hit suggests a throwaway service, a
 *   miss proves nothing.
 * - A `+tag` local part is reported as an indicator, never stripped as an
 *   identity change.
 * - Structural validity is not deliverability: nothing here proves the
 *   mailbox exists, and no SMTP conversation is ever attempted.
 * - The structural check is deliberately strict where the standards are
 *   ambiguous: the domain needs at least two labels, so a single-label
 *   hostname (`a@localhost`) fails by design, and punycode/IDN domains are
 *   out of scope for this lite check.
 *
 * @module osint/email
 */

import {
  ROLE_ACCOUNT_LOCAL_PARTS,
  DISPOSABLE_DOMAIN_HINTS,
  getProviderInfo,
} from './data/emailDomains.js';

/**
 * RFC 5322-lite local-part rule (dot-atom): atoms of allowed characters
 * joined by single dots — no leading, trailing or doubled dots, no quoting.
 */
const LOCAL_PART_PATTERN =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;

/** One DNS label: alphanumerics and hyphens, not at either end. */
const DOMAIN_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/**
 * A final (TLD) label of two or more letters. Punycode/IDN domains are
 * outside this lite check's scope, by design.
 */
const TLD_PATTERN = /^[A-Za-z]{2,63}$/;

/** The honest scope note every successful result carries. */
const NOTE =
  'Offline analysis only: structural validation plus bundled provider, ' +
  'role-account and disposable-domain data. No MX lookup, SMTP ' +
  'verification or breach check was performed — those are opt-in hints ' +
  'in nextSteps, never automatic.';

/**
 * Split and structurally validate an address (RFC 5322-lite).
 * @param {string} value - Trimmed address
 * @returns {{ localPart: string, domain: string } | null} null when the
 *   address is not structurally valid
 */
function parseEmail(value) {
  if (!value || /\s/.test(value)) return null;
  const at = value.indexOf('@');
  // Exactly one @: no quoting, no double separators.
  if (at < 0 || value.indexOf('@', at + 1) >= 0) return null;
  const localPart = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!localPart || localPart.length > 64) return null;
  if (!LOCAL_PART_PATTERN.test(localPart)) return null;
  if (!domain || domain.length > 253) return null;
  const labels = domain.split('.');
  if (labels.length < 2) return null;
  if (
    !labels.every(
      (label) => label.length <= 63 && DOMAIN_LABEL_PATTERN.test(label),
    )
  ) {
    return null;
  }
  if (!TLD_PATTERN.test(labels.at(-1))) return null;
  return { localPart, domain };
}

/**
 * Resolve an email address through the email vertical.
 *
 * Offline-first: structural facts, bundled provider/role/disposable data,
 * and honest next-step hints. Never performs a network operation and never
 * claims the mailbox exists.
 *
 * @param {string} email - Raw email address
 * @returns {{
 *   success: boolean,
 *   type: 'email',
 *   input?: string,
 *   normalized?: string,
 *   localPart?: string,
 *   domain?: string,
 *   provider?: string | null,
 *   providerCategory?: 'free' | 'paid' | null,
 *   accountType?: 'public-mailbox-provider' | 'custom-domain',
 *   isRoleAccount?: boolean,
 *   disposableDomainHint?: boolean,
 *   plusTagged?: boolean,
 *   nextSteps?: string[],
 *   note?: string,
 *   error?: string,
 *   timestamp: string
 * }}
 */
export function resolveEmailOSINT(email) {
  const input = String(email ?? '').trim();
  const timestamp = new Date().toISOString();
  if (!input) {
    return {
      success: false,
      type: 'email',
      error: 'No email address provided.',
      timestamp,
    };
  }

  const parsed = parseEmail(input);
  if (!parsed) {
    return {
      success: false,
      type: 'email',
      input,
      error:
        'Not a structurally valid email address (RFC 5322-lite check: one ' +
        '@, a dot-atom local part, and a dotted domain with a letter TLD).',
      timestamp,
    };
  }

  // Normalization: trim + lowercase. The local part is case-sensitive in
  // principle, but folding case is the matching convention every major
  // provider follows; the raw input is preserved alongside.
  const normalized = input.toLowerCase();
  const at = normalized.indexOf('@');
  const localPart = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);

  const providerInfo = getProviderInfo(domain);
  const nextSteps = [];
  if (!providerInfo) {
    nextSteps.push(
      `Look up registration data for ${domain} (WHOIS/RDAP — an opt-in network step, not performed here)`,
    );
  }
  nextSteps.push(
    "Breach-exposure check at haveibeenpwned.com (Troy Hunt's service; an opt-in network step — querying it discloses the address to the service, so it is never performed automatically)",
  );
  nextSteps.push(
    'MX lookup and SMTP verification (opt-in network steps, not performed — deliverability is not verified)',
  );

  return {
    success: true,
    type: 'email',
    input,
    normalized,
    localPart,
    domain,
    provider: providerInfo
      ? `${providerInfo.provider} (${providerInfo.service})`
      : null,
    providerCategory: providerInfo ? providerInfo.category : null,
    accountType: providerInfo ? 'public-mailbox-provider' : 'custom-domain',
    isRoleAccount: ROLE_ACCOUNT_LOCAL_PARTS.includes(localPart),
    disposableDomainHint: DISPOSABLE_DOMAIN_HINTS.includes(domain),
    plusTagged: localPart.includes('+'),
    nextSteps,
    note: NOTE,
    timestamp,
  };
}

export default { resolveEmailOSINT };
