/**
 * Domain/IP Vertical — real structural analysis plus an opt-in network
 * adapter.
 *
 * Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md §3.3d)
 * replaces the Phase 2 stub with the real module: structural validation of
 * domains, IPv4 and IPv6 (addressing classes, RFC 1918, loopback,
 * link-local, multicast, IPv6 unique-local — deterministic facts computed
 * from the addressing standards themselves), hostname decomposition against
 * the bundled public-suffix table (`osint/data/publicSuffixes.js`), and —
 * only when the user has opted in — RDAP / DNS-over-HTTPS lookups through
 * `osint/networkAdapter.js` (user decision §8 Q6).
 *
 * Honesty rules this module holds itself to:
 * - The opt-in switch gates ALL network calls. With it off, results are
 *   purely local and say so plainly; nothing here phones home by default.
 * - Network-sourced findings are labelled by source (rdap/doh) and kept
 *   apart from local structural facts in the result data.
 * - Offline degradation is graceful: a fetch failure marks the call
 *   "unavailable offline" and the local parts still render.
 * - Rate-limit discipline: calls are awaited sequentially (no bursts) and
 *   at most one call per lookup type is made per lookup.
 * - RDAP/DNS data is lead material, never proof; nothing is inferred from
 *   a miss.
 *
 * @module osint/network
 */

import { detectInputKind } from './osintInputKind.js';
import { decomposeDomain } from './data/publicSuffixes.js';
import { createNetworkAdapter } from './networkAdapter.js';

/** The honest scope note when the opt-in switch is off. */
const NETWORK_DISABLED_NOTE =
  'Local analysis only — network lookups (RDAP / DNS-over-HTTPS) are ' +
  'disabled. The opt-in switch is osintService.configureNetwork(' +
  '{ enabled: true }) (user decision, plans/osint-ai-buildout.md §8 Q6); ' +
  'nothing here reaches the network until it is turned on.';

/** The honest scope note when the opt-in switch is on. */
const NETWORK_ENABLED_NOTE =
  'Local structural analysis plus opt-in network lookups (RDAP / ' +
  'DNS-over-HTTPS), each labelled by source. Network data is lead ' +
  'material, never proof; a miss proves nothing.';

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

// ── Opt-in network enrichment ────────────────────────────────────────────────

/**
 * Run the opt-in network lookups for a validated target, sequentially (no
 * bursts): a domain gets one RDAP call and one DNS-over-HTTPS call; an IP
 * gets one RDAP call. Each call is labelled by source and carries an
 * "unavailable offline" note on transport failure — the local parts of the
 * result render regardless.
 *
 * @param {'domain' | 'ip'} kind
 * @param {string} target - Validated domain or IP (case-folded)
 * @param {Object} network - `{ enabled: true, fetchImpl? }` from the service
 * @returns {Promise<Array<object>>} One normalised call result per lookup
 */
async function networkCallsFor(kind, target, network) {
  const adapter = createNetworkAdapter({
    ...(typeof network.fetchImpl === 'function'
      ? { fetchImpl: network.fetchImpl }
      : {}),
  });
  const calls = [];
  if (kind === 'domain') {
    // Sequential awaits: one call per lookup type, no bursts.
    calls.push(await adapter.rdapDomain(target));
    calls.push(await adapter.dohA(target));
  } else {
    calls.push(await adapter.rdapIp(target));
  }
  return calls.map((call) => ({
    ...call,
    note: call.ok
      ? null
      : call.offline
        ? 'unavailable offline'
        : (call.error ?? 'lookup failed'),
  }));
}

// ── Public surface ───────────────────────────────────────────────────────────

/**
 * Resolve a domain, IP address or URL through the domain/IP vertical.
 *
 * Returns deterministic structural facts and (for domains) bundled
 * public-suffix decomposition. When — and only when — the caller reports
 * the opt-in network switch is on, RDAP / DNS-over-HTTPS lookups are
 * attached, labelled by source; offline failures degrade gracefully and
 * never suppress the local parts.
 *
 * @param {string} value - Domain, IPv4/IPv6 address or http(s) URL
 * @param {Object} [options]
 * @param {Object} [options.network] - Opt-in switch state from the service:
 *   `{ enabled: boolean, fetchImpl?: Function }`. Absent means disabled.
 * @returns {Promise<{
 *   success: boolean,
 *   type: 'domain' | 'ip',
 *   kind?: 'domain' | 'ipv4' | 'ipv6',
 *   input: string,
 *   structural?: object,
 *   decomposition?: object,
 *   network?: { enabled: boolean, calls?: object[] },
 *   inputWasUrl?: boolean,
 *   note?: string,
 *   error?: string,
 *   timestamp: string
 * }>}
 */
export async function resolveDomainOrIpOSINT(value, options = {}) {
  const input = String(value ?? '').trim();
  const timestamp = new Date().toISOString();
  if (!input) {
    return {
      success: false,
      type: 'domain',
      input,
      network: { enabled: options.network?.enabled === true },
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

  const networkEnabled = options.network?.enabled === true;
  const urlFlag = inputWasUrl ? { inputWasUrl } : {};

  const octets = parseIpv4(target);
  if (octets) {
    const result = {
      success: true,
      type: 'ip',
      kind: 'ipv4',
      input,
      structural: ipv4Structural(octets),
      ...urlFlag,
      network: { enabled: networkEnabled },
      note: networkEnabled ? NETWORK_ENABLED_NOTE : NETWORK_DISABLED_NOTE,
      timestamp,
    };
    if (networkEnabled) {
      result.network.calls = await networkCallsFor(
        'ip',
        target,
        options.network,
      );
    }
    return result;
  }

  if (detectInputKind(target) === 'ip') {
    // IPv6 (or an IPv4 shape the octet parse rejected): report what is known.
    const structural = ipv6Structural(target);
    if (structural) {
      const result = {
        success: true,
        type: 'ip',
        kind: 'ipv6',
        input,
        structural,
        ...urlFlag,
        network: { enabled: networkEnabled },
        note: networkEnabled ? NETWORK_ENABLED_NOTE : NETWORK_DISABLED_NOTE,
        timestamp,
      };
      if (networkEnabled) {
        result.network.calls = await networkCallsFor(
          'ip',
          target,
          options.network,
        );
      }
      return result;
    }
  }

  const structural = domainStructural(target);
  if (structural) {
    const result = {
      success: true,
      type: 'domain',
      kind: 'domain',
      input,
      structural,
      decomposition: decomposeDomain(target),
      ...urlFlag,
      network: { enabled: networkEnabled },
      note: networkEnabled ? NETWORK_ENABLED_NOTE : NETWORK_DISABLED_NOTE,
      timestamp,
    };
    if (networkEnabled) {
      result.network.calls = await networkCallsFor(
        'domain',
        target.toLowerCase(),
        options.network,
      );
    }
    return result;
  }

  return {
    success: false,
    type: inputWasUrl ? 'domain' : kind === 'ip' ? 'ip' : 'domain',
    input,
    network: { enabled: networkEnabled },
    error: `Could not parse ${inputWasUrl ? 'the URL host' : 'the value'} as a domain, IPv4 or IPv6 address.`,
    ...urlFlag,
    timestamp,
  };
}

export default { resolveDomainOrIpOSINT };
