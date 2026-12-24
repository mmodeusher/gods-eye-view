/**
 * Bundled email-domain reference data — Phase 4 of the OSINT buildout
 * (plans/osint-ai-buildout.md §3.3b), consumed by the email vertical's
 * offline-first analysis.
 *
 * Three short, factual lists:
 *
 * 1. `EMAIL_PROVIDER_DOMAINS` — public mailbox-provider domains, each
 *    naming the provider brand, its service and whether a free mailbox tier
 *    exists. These are facts about widely used public services, stated
 *    plainly; the list is deliberately short (a curated table, not a
 *    registry export).
 * 2. `ROLE_ACCOUNT_LOCAL_PARTS` — the conventional role-mailbox local parts
 *    (info@, admin@, support@ …). Several are named by RFC 2142; the rest
 *    are long-standing business and automated-mail conventions.
 * 3. `DISPOSABLE_DOMAIN_HINTS` — a short list of the most widely known
 *    disposable-email service domains. Deliberately small and honest about
 *    its limits: a miss proves nothing (a full disposable list is a
 *    network-refreshable dataset, not a bundled one), and a hit is a hint,
 *    never a verdict.
 *
 * Licensing: domain names, provider brand names and mailbox-name
 * conventions are facts, not copyrightable expression; the lists are kept
 * short and factual by design, and nothing here is copied from a licensed
 * dataset.
 *
 * @module osint/data/emailDomains
 */

/**
 * Public mailbox-provider domains.
 * `category`: 'free' when the provider offers a free mailbox tier, 'paid'
 * when the service is paid. Keys are lowercase domains.
 * @type {Readonly<Record<string, { provider: string, service: string, category: 'free' | 'paid' }>>}
 */
export const EMAIL_PROVIDER_DOMAINS = Object.freeze({
  // Google — Gmail (googlemail.com is a long-standing Gmail alias).
  'gmail.com': { provider: 'Google', service: 'Gmail', category: 'free' },
  'googlemail.com': {
    provider: 'Google',
    service: 'Gmail',
    category: 'free',
  },
  // Microsoft — the Outlook.com family.
  'outlook.com': {
    provider: 'Microsoft',
    service: 'Outlook.com',
    category: 'free',
  },
  'hotmail.com': {
    provider: 'Microsoft',
    service: 'Hotmail',
    category: 'free',
  },
  'live.com': {
    provider: 'Microsoft',
    service: 'Microsoft Account',
    category: 'free',
  },
  'msn.com': {
    provider: 'Microsoft',
    service: 'Microsoft Account',
    category: 'free',
  },
  // Yahoo.
  'yahoo.com': { provider: 'Yahoo', service: 'Yahoo Mail', category: 'free' },
  'ymail.com': { provider: 'Yahoo', service: 'Yahoo Mail', category: 'free' },
  'rocketmail.com': {
    provider: 'Yahoo',
    service: 'Yahoo Mail',
    category: 'free',
  },
  // Apple — iCloud Mail.
  'icloud.com': { provider: 'Apple', service: 'iCloud Mail', category: 'free' },
  'me.com': { provider: 'Apple', service: 'iCloud Mail', category: 'free' },
  'mac.com': { provider: 'Apple', service: 'iCloud Mail', category: 'free' },
  // Proton.
  'proton.me': { provider: 'Proton', service: 'Proton Mail', category: 'free' },
  'protonmail.com': {
    provider: 'Proton',
    service: 'Proton Mail',
    category: 'free',
  },
  'pm.me': { provider: 'Proton', service: 'Proton Mail', category: 'free' },
  // AOL.
  'aol.com': { provider: 'AOL', service: 'AOL Mail', category: 'free' },
  // mail.com.
  'mail.com': { provider: 'mail.com', service: 'mail.com', category: 'free' },
  // GMX.
  'gmx.com': { provider: 'GMX', service: 'GMX Mail', category: 'free' },
  'gmx.net': { provider: 'GMX', service: 'GMX Mail', category: 'free' },
  'gmx.us': { provider: 'GMX', service: 'GMX Mail', category: 'free' },
  // Fastmail — a paid personal mailbox service.
  'fastmail.com': {
    provider: 'Fastmail',
    service: 'Fastmail',
    category: 'paid',
  },
  // Yandex Mail.
  'yandex.com': {
    provider: 'Yandex',
    service: 'Yandex Mail',
    category: 'free',
  },
  // Tencent — QQ Mail.
  'qq.com': { provider: 'Tencent', service: 'QQ Mail', category: 'free' },
  // NetEase — 163 Mail.
  '163.com': { provider: 'NetEase', service: '163 Mail', category: 'free' },
});

/**
 * Conventional role-mailbox local parts (the part before the @).
 * Sorted alphabetically for reviewability.
 * @type {ReadonlyArray<string>}
 */
export const ROLE_ACCOUNT_LOCAL_PARTS = Object.freeze([
  'abuse',
  'accounting',
  'accounts',
  'admin',
  'administrator',
  'automated',
  'billing',
  'careers',
  'contact',
  'daemon',
  'donotreply',
  'do-not-reply',
  'feedback',
  'finance',
  'hello',
  'help',
  'hostmaster',
  'hr',
  'info',
  'legal',
  'list',
  'mail',
  'mailing',
  'mailer-daemon',
  'marketing',
  'media',
  'newsletter',
  'news',
  'noc',
  'noreply',
  'no-reply',
  'office',
  'ops',
  'operator',
  'orders',
  'owner',
  'payroll',
  'postmaster',
  'press',
  'privacy',
  'publications',
  'recruiter',
  'returns',
  'root',
  'sales',
  'security',
  'service',
  'shipping',
  'support',
  'sysadmin',
  'sysop',
  'team',
  'unsubscribe',
  'webmaster',
]);

/**
 * Widely known disposable-email service domains — a hint list, not a
 * verdict list (see the module header). Sorted alphabetically.
 * @type {ReadonlyArray<string>}
 */
export const DISPOSABLE_DOMAIN_HINTS = Object.freeze([
  '10minutemail.com',
  'dispostable.com',
  'fakeinbox.com',
  'getnada.com',
  'guerrillamail.com',
  'maildrop.cc',
  'mailinator.com',
  'mailnesia.com',
  'sharklasers.com',
  'temp-mail.org',
  'tempinbox.com',
  'trashmail.com',
  'yopmail.com',
]);

/**
 * Look up a provider entry for a domain.
 * @param {string} domain - Domain to look up (case is folded here)
 * @returns {{ provider: string, service: string, category: 'free' | 'paid' } | null}
 *   The bundled entry, or null when the domain is not a bundled provider.
 */
export function getProviderInfo(domain) {
  const key = String(domain ?? '').toLowerCase();
  return Object.hasOwn(EMAIL_PROVIDER_DOMAINS, key)
    ? EMAIL_PROVIDER_DOMAINS[key]
    : null;
}
