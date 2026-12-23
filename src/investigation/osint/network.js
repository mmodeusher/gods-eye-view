/**
 * Domain/IP Vertical — Phase 4 stub with honest structural validation.
 *
 * The facade contract exists end-to-end: the resolver routes `domain` and
 * `ip` lookups (and URLs, whose host is a domain) here, and
 * `osintService.investigate()` renders whatever this returns.
 *
 * This phase ships the one part of the vertical that is trivially local —
 * structural validation of domains, IPv4 and IPv6, including the private/
 * reserved-range facts computed from the addressing standards themselves
 * (RFC 1918, loopback, link-local, multicast, IPv6 unique-local). Those are
 * deterministic facts about the input, not lookups, so they are reported as
 * findings. Everything else is honestly deferred to Phase 4 of the OSINT
 * buildout plan (plans/osint-ai-buildout.md §3.3d): datacenter/cable
 * infrastructure proximity, hostname decomposition against a bundled public
 * suffix list, and the opt-in WHOIS/DNS adapter the user decision addendum
 * (§8 Q6) sanctions.
 *
 * @module osint/network
 */

import { detectInputKind } from './osintInputKind.js';

const STUB_NOTE =
  'Structural validation only — infrastructure enrichment (datacenter and ' +
  'cable proximity, public-suffix decomposition) and the opt-in WHOIS/DNS ' +
  'adapter land in Phase 4 of the OSINT buildout.';

// ── IPv4 structural facts ────────────────────────────────────────────────────

/**
 * Classify an IPv4 address by its addressing-standard range.
 * @param {number[]} octets - Four octets, each 0–255
 * @returns {'this-network' | 'private' | 'loopback' | 'link-local' | 'carrier-grade-nat' | 'multicast' | 'reserved' | 'public'}
 */
function classifyIpv4([a, b]) {
  if (a === 0) return 'this-network';
  if (a === 10) return 'private';
  if (a === 127) return 'loopback';
  if (a === 100 && b >= 64 && b <= 127) return 'carrier-grade-nat';
  if (a === 169 && b === 254) return 'link-local';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return 'public';
}

/**
 * @param {string} value
 * @returns {number[] | null}
 */
function parseIpv4(value) {
  const octets = value.split('.').map(Number);
  if (
    octets.length !== 4 ||
    !octets.every(
      (octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255,
    )
  ) {
    return null;
  }
  return octets;
}

/**
 * @param {number[]} octets
 * @returns {object} Structural facts for an IPv4 address.
 */
function ipv4Structural(octets) {
  const addressClass = classifyIpv4(octets);
  return {
    octets,
    addressClass,
    isPrivate: [
      'private',
      'loopback',
      'link-local',
      'carrier-grade-nat',
    ].includes(addressClass),
    isReserved: ['this-network', 'multicast', 'reserved'].includes(
      addressClass,
    ),
  };
}

// ── IPv6 structural facts ────────────────────────────────────────────────────

/**
 * @param {string} value
 * @returns {object | null} Structural facts for an IPv6 address, or null
 *   when the value is not one.
 */
function ipv6Structural(value) {
  const first = value.toLowerCase().replace(/^::/, '0');
  const head = first.split(':')[0];
  const isLoopback = value === '::1' || value === '0:0:0:0:0:0:0:1';
  const isUniqueLocal = /^f[cd][0-9a-f]{2}:/.test(first);
  const isLinkLocal = /^fe[89ab][0-9a-f]:/.test(first);
  if (head.length === 0) return null;
  return {
    addressClass: isLoopback
      ? 'loopback'
      : isUniqueLocal
        ? 'unique-local'
        : isLinkLocal
          ? 'link-local'
          : 'global',
    isPrivate: isLoopback || isUniqueLocal || isLinkLocal,
    isReserved: isLoopback,
  };
}

// ── Domain structural facts ──────────────────────────────────────────────────

const LABEL_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/i;

/**
 * @param {string} value
 * @returns {object | null} Structural facts for a domain name, or null when
 *   the value is not a structurally valid domain.
 */
function domainStructural(value) {
  if (value.length > 253) return null;
  const labels = value.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((label) => LABEL_PATTERN.test(label))) return null;
  return {
    labels,
    labelCount: labels.length,
    isPrivate: false,
    isReserved: false,
  };
}

// ── Public surface ───────────────────────────────────────────────────────────

/**
 * Resolve a domain, IP address or URL through the domain/IP vertical.
 *
 * Returns deterministic structural facts when the input parses (this phase's
 * honest, trivially-local work) and always flags itself as a stub: no
 * infrastructure, registration or network data is produced until Phase 4.
 *
 * @param {string} value - Domain, IPv4/IPv6 address or http(s) URL
 * @returns {{
 *   success: boolean,
 *   type: 'domain' | 'ip',
 *   kind?: 'domain' | 'ipv4' | 'ipv6',
 *   input: string,
 *   stub: true,
 *   structural?: object,
 *   inputWasUrl?: boolean,
 *   note?: string,
 *   error?: string,
 *   timestamp: string
 * }}
 */
export function resolveDomainOrIpOSINT(value) {
  const input = String(value ?? '').trim();
  const timestamp = new Date().toISOString();
  if (!input) {
    return {
      success: false,
      type: 'domain',
      input,
      stub: true,
      error: 'No domain or IP address provided.',
      timestamp,
    };
  }

  const kind = detectInputKind(input);
  const inputWasUrl = kind === 'url';
  // A URL is validated through its host (port stripped, IPv6 literals
  // unwrapped); everything else is the value itself.
  let target = input;
  if (inputWasUrl) {
    target = input.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
    target = target.replace(/:\d+$/, '');
    if (target.startsWith('[') && target.endsWith(']')) {
      target = target.slice(1, -1);
    }
  }

  const octets = parseIpv4(target);
  if (octets) {
    return {
      success: true,
      type: 'ip',
      kind: 'ipv4',
      input,
      stub: true,
      structural: ipv4Structural(octets),
      ...(inputWasUrl ? { inputWasUrl } : {}),
      note: STUB_NOTE,
      timestamp,
    };
  }

  if (detectInputKind(target) === 'ip') {
    // IPv6 (or an IPv4 shape the octet parse rejected): report what is known.
    const structural = ipv6Structural(target);
    if (structural) {
      return {
        success: true,
        type: 'ip',
        kind: 'ipv6',
        input,
        stub: true,
        structural,
        ...(inputWasUrl ? { inputWasUrl } : {}),
        note: STUB_NOTE,
        timestamp,
      };
    }
  }

  const structural = domainStructural(target);
  if (structural) {
    return {
      success: true,
      type: 'domain',
      kind: 'domain',
      input,
      stub: true,
      structural,
      ...(inputWasUrl ? { inputWasUrl } : {}),
      note: STUB_NOTE,
      timestamp,
    };
  }

  return {
    success: false,
    type: inputWasUrl ? 'domain' : kind === 'ip' ? 'ip' : 'domain',
    input,
    stub: true,
    error: `Could not parse ${inputWasUrl ? 'the URL host' : 'the value'} as a domain, IPv4 or IPv6 address.`,
    ...(inputWasUrl ? { inputWasUrl } : {}),
    timestamp,
  };
}

export default { resolveDomainOrIpOSINT };
