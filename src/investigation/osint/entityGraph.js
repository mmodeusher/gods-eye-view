/**
 * Entity Correlation Engine — deterministic entity extraction and linking.
 *
 * Phase 4 of the OSINT buildout (plans/osint-ai-buildout.md §3.3f) replaces
 * the correlation stub with this engine plus the `osint/correlate.js`
 * facade. Everything here is local and derived from the other verticals'
 * own outputs — no data files, no network, no inference beyond explicit
 * string rules:
 *
 * - ENTITY EXTRACTION: from a raw vertical lookup result (phone, email,
 *   username, domain/IP, media), from an opt-in free-source finding set
 *   (Gravatar display name + verified accounts — `osint/freeSourceAdapter.js`),
 *   from an opt-in scraper finding set (`osint/scraperAdapter.js` — the
 *   name a people-search aggregator echoed back), from an opt-in Google
 *   Custom Search finding set (`osint/customSearchAdapter.js` — the
 *   domains, handles and text-scanned identifiers of its indexed result
 *   links), from an opt-in Brave Search finding set
 *   (`osint/braveSearchAdapter.js` — the same indexed-link extraction),
 *   from an opt-in Shodan finding set (`osint/shodanAdapter.js` — the
 *   recorded hostnames and IP addresses: INFRASTRUCTURE entities only,
 *   never people data), from an opt-in Censys finding set
 *   (`osint/censysAdapter.js` — the looked-up IP and web-property domain:
 *   INFRASTRUCTURE entities only), or from free text / a
 *   stored case annotation, pull out the correlatable
 *   entities: phone numbers
 *   (normalized through phone.js's Phase-3 matching key), email addresses
 *   (normalized, with their local/domain parts kept as evidence), handles
 *   (case preserved — case is identity on several platforms), registrable
 *   domains (via the bundled public-suffix decomposition), IP addresses,
 *   camera serials (verbatim — serials are case-sensitive identifiers),
 *   GPS coordinates, and name-like tokens from text.
 * - ENTITY LINKING: entities are grouped by (kind, normalized key) across
 *   distinct sources. A group spanning two or more sources yields edges —
 *   exact identifier matches (high confidence), name-like co-mentions
 *   (low confidence: co-mention is NOT identity), and the cross-vertical
 *   signal of an email finding and a domain finding sharing a registrable
 *   domain (medium confidence). Every edge carries its evidence: which
 *   source, which field, which value produced it. There is no bare
 *   "probably connected" anywhere in this module.
 * - GRAPH SHAPE: plain, deterministically ordered, deep-frozen data —
 *   nodes are entities (kind + label + key + source + field), edges are
 *   correlations (kind + score + confidence + evidence + reason), plus a
 *   ranked pivot list of the next-highest-value leads. The same inputs
 *   always produce the same graph (no timestamps, no randomness, stable
 *   sorts), mirroring the frozen run-record discipline of
 *   `src/workflows/runs.js`.
 * - CASE INTEGRATION: when case backends are injected, entities are
 *   extracted from the cases' stored annotations and matched against the
 *   graph through the same Phase-3 discipline as `findPhoneMatchesInCase`
 *   (normalized keys, exact/partial scoring). Without backends the case
 *   matches are honestly an empty list.
 *
 * Honesty rules this module holds itself to:
 * - Correlation is a HYPOTHESIS engine. A shared identifier suggests
 *   co-occurrence across sources; nothing here proves two findings
 *   describe the same person, and no account existence is ever claimed.
 * - A name-like token is a convention-shaped guess (two consecutive
 *   capitalized words), never a name determination; the conservative
 *   stoplist below only suppresses obvious non-name conventions.
 * - Extraction reports what the source data actually held: an absent tag
 *   is absent, a null field yields no entity, and a failed lookup
 *   contributes nothing.
 * - Determinism over cleverness: every sort key is explicit and every
 *   score is a constant in the table below — never tuned per input.
 *
 * @module osint/entityGraph
 */

import {
  normalizePhoneNumberForMatch,
  comparePhoneMatchKeys,
} from './phone.js';
import { decomposeDomain } from './data/publicSuffixes.js';

/** The entity kinds the engine extracts and links. */
export const ENTITY_KINDS = Object.freeze([
  'phone',
  'email',
  'domain',
  'ip',
  'handle',
  'camera-serial',
  'gps',
  'person',
]);

// ── Scoring table (constants only; never tuned per input) ────────────────────

/** Exact identifier matches across distinct sources. */
const EXACT_MATCH_SCORE = 0.9;
/** Name-like co-mentions: a convention-shaped guess, never identity. */
const CO_MENTION_SCORE = 0.4;
/** An email finding and a domain finding sharing a registrable domain. */
const REGISTRABLE_SHARE_SCORE = 0.7;
/** A single-source handle with plausible platform templates. */
const SINGLE_SOURCE_HANDLE_SCORE = 0.5;
/** A cross-vertical link is worth half a source above a same-kind link. */
const CROSS_VERTICAL_BONUS = 0.5;

/** The edge kind each entity kind produces on an exact cross-source match. */
const EXACT_EDGE_KINDS = Object.freeze({
  phone: 'same-phone',
  email: 'same-email',
  domain: 'same-domain',
  ip: 'same-ip',
  handle: 'same-handle',
  'camera-serial': 'same-camera-serial',
  gps: 'same-gps',
  person: 'co-mentioned-name',
});

/** The deterministic reason string per exact edge kind. */
const EXACT_EDGE_REASONS = Object.freeze({
  'same-phone':
    'Identical normalized phone number across distinct sources — a shared number is evidence of co-occurrence, never of who owns it',
  'same-email':
    'Identical email address across distinct sources — a shared address is evidence of co-occurrence, never of who owns it',
  'same-domain':
    'Identical registrable domain across distinct sources — infrastructure adjacency, never ownership',
  'same-ip':
    'Identical IP address across distinct sources — addressing adjacency, never attribution',
  'same-handle':
    'Identical handle across distinct sources — a shared handle is a lead, never one identity',
  'same-camera-serial':
    'Identical camera serial across distinct sources — the same device produced these findings',
  'same-gps':
    'Identical GPS coordinates across distinct sources — the same pin behind both findings',
  'co-mentioned-name':
    'Name-like token appears across distinct sources — co-mention is not identity',
});

/** The reason a shares-registrable-domain edge carries. */
const REGISTRABLE_SHARE_REASON =
  'An email finding and a domain finding share the registrable domain — ' +
  'a mailbox on a domain is not evidence the domain belongs to its people';

// ── Free-text scanning conventions ───────────────────────────────────────────

/**
 * Conservative stoplist for name-like token extraction: month and day names
 * plus a short list of widely used capitalized conventions (geographic
 * prefixes, platform brands) that are almost never a person's name. It
 * suppresses obvious non-names only — a stoplist miss is still a co-mention
 * lead, and a stoplist hit is never proof the token is not a name. Kept as
 * an in-module convention list, not a bundled dataset.
 */
const NAME_TOKEN_STOPWORDS = Object.freeze(
  new Set(
    [
      // Month and day names.
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
      // Widely used capitalized conventions that are not people.
      'United',
      'States',
      'North',
      'South',
      'East',
      'West',
      'Central',
      'Pacific',
      'Atlantic',
      'Internet',
      'Google',
      'YouTube',
      'Instagram',
      'Facebook',
      'Twitter',
      'TikTok',
      'Reddit',
      'Telegram',
      'GitHub',
      'WhatsApp',
      'Snapchat',
      'LinkedIn',
      'Europe',
      'Asia',
      'Africa',
      'America',
      'California',
      'Texas',
      'Florida',
      'New',
      'York',
      'Los',
      'Angeles',
      'Francisco',
      'Washington',
      'Springfield',
      'Fort',
      'San',
      'Santa',
      'Saint',
      'Lord',
      'Mount',
      'Drive',
      'Street',
      'Road',
    ].map((word) => word.toLowerCase()),
  ),
);

/** Email-shaped tokens in free text. */
const EMAIL_SCAN_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Explicit @handle tokens in free text. */
const HANDLE_SCAN_PATTERN = /@[A-Za-z0-9._]{2,32}/g;
/** IPv4-shaped tokens in free text. */
const IPV4_SCAN_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
/** Domain-shaped tokens in free text (letter TLD of two or more). */
const DOMAIN_SCAN_PATTERN =
  /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/gi;
/** Phone-shaped tokens: the same convention phone.js scans case text with. */
const PHONE_SCAN_PATTERN = /\+?\d[\d\s().\-]{5,}\d/g;
/** Two consecutive capitalized words: the name-like convention. */
const NAME_SCAN_PATTERN = /\b([A-Z][a-z]{1,15})\s+([A-Z][a-z]{1,15})\b/g;

/** One DNS label, as the network vertical validates domains. */
const DOMAIN_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

// ── Small helpers ────────────────────────────────────────────────────────────

/**
 * @param {unknown} value
 * @returns {string} A trimmed string, '' for null/undefined.
 */
function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param {number} latitude
 * @param {number} longitude
 * @returns {string} The deterministic GPS comparison key (6 decimals).
 */
function gpsKey(latitude, longitude) {
  return `${Number(latitude).toFixed(6)},${Number(longitude).toFixed(6)}`;
}

/**
 * Deep-freeze plain graph data so a published graph cannot be mutated
 * downstream (the workflows' run-record discipline).
 * @param {unknown} value
 * @returns {unknown}
 */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}

/**
 * @param {string[]} a
 * @param {string[]} b
 * @returns {number} A stable lexicographic comparison.
 */
function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ── Entity construction ──────────────────────────────────────────────────────

/**
 * Build one entity record. `field` names the source-data field that
 * produced it — the evidence trail every edge later cites.
 * @param {Object} spec
 * @param {string} spec.kind
 * @param {string} spec.label
 * @param {string} spec.key
 * @param {string} spec.source
 * @param {string} spec.field
 * @param {string} [spec.value] - The verbatim stored value (defaults to label)
 * @param {Object} [spec.meta] - Kind-specific evidence (e.g. a handle's
 *   plausible platform counts, an email's domain parts)
 * @returns {Object}
 */
function entity({ kind, label, key, source, field, value, meta }) {
  return {
    kind,
    label,
    key,
    source,
    field,
    value: value ?? label,
    ...(meta ? { meta } : {}),
  };
}

/**
 * The registrable domain of an email's domain, or the domain itself when
 * the bundled suffix table cannot decompose it (an honest fallback: the
 * full domain is still a comparison key, and saying so beats guessing).
 * @param {string} domain - Lowercased email domain
 * @returns {string}
 */
function registrableOf(domain) {
  return decomposeDomain(domain).registrableDomain ?? domain;
}

// ── Extraction: one raw vertical lookup result ───────────────────────────────

/**
 * The vertical a raw result came from. The resolver stamps `type` on every
 * result it serves; a bare vertical output (e.g. `resolvePhoneOSINT`'s)
 * carries no type, so the field shapes identify it instead — the same
 * facts, read deterministically. An unrecognizable shape yields null and
 * contributes no entities (never a guess).
 * @param {Object} result - A raw vertical lookup result
 * @returns {string|null}
 */
function verticalTypeOf(result) {
  if (typeof result?.type === 'string') return result.type;
  if (
    result?.parsed &&
    (result.parsed.e164 != null || result.parsed.national != null)
  ) {
    return 'phone';
  }
  if (typeof result?.normalized === 'string') {
    return result.normalized.includes('@') ? 'email' : 'username';
  }
  if (result?.structural && typeof result?.kind === 'string') {
    return result.kind === 'domain' ? 'domain' : 'ip';
  }
  if (result?.hasExif != null || result?.gps != null) return 'media';
  if (typeof result?.input === 'string' || typeof result?.text === 'string') {
    return 'text';
  }
  return null;
}

/**
 * @param {Object} result - A raw vertical lookup result (`type` + fields)
 * @param {string} source
 * @returns {Object[]} Entities, in a deterministic field order.
 */
function extractFromResult(result, source) {
  const entities = [];
  const type = verticalTypeOf(result);

  if (type === 'phone') {
    const e164 = asText(result.parsed?.e164);
    const raw = e164 || asText(result.phoneNumber) || asText(result.input);
    const key = normalizePhoneNumberForMatch(raw);
    if (key) {
      entities.push(
        entity({
          kind: 'phone',
          label: e164 || raw,
          key,
          source,
          field: e164 ? 'parsed.e164' : 'phoneNumber',
          value: raw,
        }),
      );
    }
    return entities;
  }

  if (type === 'email') {
    const normalized = asText(result.normalized).toLowerCase();
    if (!normalized.includes('@')) return entities;
    const localPart = asText(result.localPart);
    const domain = asText(result.domain).toLowerCase();
    entities.push(
      entity({
        kind: 'email',
        label: normalized,
        key: normalized,
        source,
        field: 'normalized',
        value: normalized,
        meta: {
          localPart,
          domain,
          registrableDomain: registrableOf(domain),
        },
      }),
    );
    if (domain) {
      entities.push(
        entity({
          kind: 'domain',
          label: registrableOf(domain),
          key: registrableOf(domain),
          source,
          field: 'domain',
          value: domain,
        }),
      );
    }
    return entities;
  }

  if (type === 'username') {
    const normalized = asText(result.normalized);
    if (!normalized) return entities;
    entities.push(
      entity({
        kind: 'handle',
        label: normalized,
        key: normalized,
        source,
        field: 'normalized',
        value: normalized,
        meta: {
          plausibleCount:
            typeof result.plausibleCount === 'number'
              ? result.plausibleCount
              : null,
          platformCount:
            typeof result.platformCount === 'number'
              ? result.platformCount
              : null,
        },
      }),
    );
    return entities;
  }

  if (type === 'domain') {
    if (result.kind !== 'domain') return entities;
    const hostname = Array.isArray(result.structural?.labels)
      ? result.structural.labels.join('.').toLowerCase()
      : asText(result.input).toLowerCase();
    if (!hostname) return entities;
    const registrable = asText(result.decomposition?.registrableDomain);
    entities.push(
      entity({
        kind: 'domain',
        label: registrable || hostname,
        key: registrable || hostname,
        source,
        field: registrable ? 'decomposition.registrableDomain' : 'structural',
        value: hostname,
      }),
    );
    return entities;
  }

  if (type === 'ip') {
    if (result.kind === 'ipv4') {
      const octets = result.structural?.octets;
      if (Array.isArray(octets) && octets.length === 4) {
        const address = octets.join('.');
        entities.push(
          entity({
            kind: 'ip',
            label: address,
            key: address,
            source,
            field: 'structural.octets',
            value: address,
          }),
        );
      }
      return entities;
    }
    if (result.kind === 'ipv6') {
      // An IPv6 URL input's host is not stored on the result; extracting an
      // "address" from the whole URL would be fabrication, so URL inputs
      // yield no IP entity (an honest absence, not a guess).
      if (result.inputWasUrl === true) return entities;
      const address = asText(result.input).toLowerCase();
      if (!address) return entities;
      entities.push(
        entity({
          kind: 'ip',
          label: address,
          key: address,
          source,
          field: 'input',
          value: address,
        }),
      );
      return entities;
    }
    return entities;
  }

  if (type === 'media') {
    const exif = result.exif;
    if (exif) {
      const serials = [
        ['exif.bodySerialNumber', exif.bodySerialNumber],
        ['exif.lensSerialNumber', exif.lensSerialNumber],
      ];
      for (const [field, serial] of serials) {
        const value = asText(serial);
        if (value) {
          entities.push(
            entity({
              kind: 'camera-serial',
              label: value,
              key: value,
              source,
              field,
              value,
            }),
          );
        }
      }
    }
    const gps = result.gps;
    if (
      gps &&
      typeof gps.latitude === 'number' &&
      typeof gps.longitude === 'number'
    ) {
      entities.push(
        entity({
          kind: 'gps',
          label: `${gps.latitude}, ${gps.longitude}`,
          key: gpsKey(gps.latitude, gps.longitude),
          source,
          field: 'gps',
          value: `${gps.latitude}, ${gps.longitude}`,
        }),
      );
    }
    return entities;
  }

  // Free-source findings (osint/freeSourceAdapter.js) join the graph so the
  // opt-in HIBP/Gravatar/RDAP results correlate with the vertical findings.
  // Only Gravatar carries correlatable identifiers: a self-declared display
  // name is a person co-mention lead (the engine's honest "co-mention is not
  // identity" treatment), and verified-account URLs yield their registrable
  // domain and first path segment as a handle. HIBP breach names and RDAP
  // ownership are findings, not identifiers, so they contribute no entities —
  // a miss or an absent field yields nothing, never a guess.
  if (type === 'free-source') {
    const calls = Array.isArray(result.calls) ? result.calls : [];
    for (const call of calls) {
      if (call?.source !== 'gravatar' || call.ok !== true) continue;
      const profile = call.data?.profile;
      if (!profile) continue;
      const displayName = asText(profile.displayName);
      if (displayName) {
        entities.push(
          entity({
            kind: 'person',
            label: displayName,
            key: displayName.toLowerCase(),
            source,
            field: 'gravatar.displayName',
            value: displayName,
          }),
        );
      }
      const verified = Array.isArray(profile.verifiedAccounts)
        ? profile.verifiedAccounts
        : [];
      for (const account of verified) {
        const url = asText(account?.url);
        if (!url) continue;
        let parsed;
        try {
          parsed = new URL(url);
        } catch {
          continue;
        }
        const host = parsed.hostname.toLowerCase();
        if (host) {
          const registrable = registrableOf(host);
          entities.push(
            entity({
              kind: 'domain',
              label: registrable,
              key: registrable,
              source,
              field: 'gravatar.verifiedAccounts.domain',
              value: host,
            }),
          );
        }
        const segment = parsed.pathname.split('/').filter(Boolean)[0];
        if (segment) {
          entities.push(
            entity({
              kind: 'handle',
              label: segment,
              key: segment,
              source,
              field: 'gravatar.verifiedAccounts.handle',
              value: segment,
            }),
          );
        }
      }
    }
    return entities;
  }

  // Scraper findings (osint/scraperAdapter.js) join the graph so the opt-in
  // people-search results correlate with the vertical findings. Only
  // people-search carries correlatable identifiers: the name the aggregator
  // echoed back is a person co-mention lead (the engine's honest
  // "co-mention is not identity" treatment), with its provenance field
  // making the evidence trail explicit. Handle-existence findings are
  // findings about the SAME handle the vertical already extracted — they
  // contribute no new identifier, so they yield no entities; a miss, a
  // block or an absent field yields nothing, never a guess.
  if (type === 'scraper') {
    const calls = Array.isArray(result.calls) ? result.calls : [];
    for (const call of calls) {
      if (call?.source !== 'people-search' || call.ok !== true) continue;
      const echo = asText(call.data?.queryEcho);
      if (!echo) continue;
      entities.push(
        entity({
          kind: 'person',
          label: echo,
          key: echo.toLowerCase(),
          source,
          field: 'peopleSearch.queryEcho',
          value: echo,
        }),
      );
    }
    return entities;
  }

  // Custom Search findings (osint/customSearchAdapter.js) join the graph so
  // the opt-in indexed-result links correlate with the vertical findings.
  // Each result link yields its registrable domain and first path segment
  // as a handle; the title/snippet text is scanned with the free-text
  // extractor for emails, handles, domains, phones and name-like
  // co-mentions. A miss, an offline call or an absent field yields nothing,
  // never a guess — an indexed page is a lead, not an identity.
  if (type === 'custom-search') {
    const calls = Array.isArray(result.calls) ? result.calls : [];
    for (const call of calls) {
      if (call?.source !== 'google-custom-search' || call.ok !== true) {
        continue;
      }
      const items = Array.isArray(call.data?.items) ? call.data.items : [];
      for (const item of items) {
        const link = asText(item?.link);
        if (link) {
          let parsed;
          try {
            parsed = new URL(link);
          } catch {
            continue;
          }
          const host = parsed.hostname.toLowerCase();
          if (host) {
            const registrable = registrableOf(host);
            entities.push(
              entity({
                kind: 'domain',
                label: registrable,
                key: registrable,
                source,
                field: 'customSearch.items.domain',
                value: host,
              }),
            );
          }
          const segment = parsed.pathname.split('/').filter(Boolean)[0];
          if (segment) {
            entities.push(
              entity({
                kind: 'handle',
                label: segment,
                key: segment,
                source,
                field: 'customSearch.items.handle',
                value: segment,
              }),
            );
          }
        }
        const scanned = extractEntitiesFromText(
          `${asText(item?.title)} ${asText(item?.snippet)}`,
          source,
        );
        for (const found of scanned) {
          entities.push({
            ...found,
            field: `customSearch.items.text:${found.field.split(':')[1]}`,
          });
        }
      }
    }
    return entities;
  }

  // Brave Search findings (osint/braveSearchAdapter.js) join the graph the
  // same way Custom Search findings do: each indexed result link yields its
  // registrable domain and first path segment as a handle; the title/snippet
  // text is scanned with the free-text extractor. A miss, an offline call or
  // an absent field yields nothing, never a guess — an indexed page is a
  // lead, not an identity.
  if (type === 'brave-search') {
    const calls = Array.isArray(result.calls) ? result.calls : [];
    for (const call of calls) {
      if (call?.source !== 'brave-search' || call.ok !== true) continue;
      const items = Array.isArray(call.data?.items) ? call.data.items : [];
      for (const item of items) {
        const link = asText(item?.link);
        if (link) {
          let parsed;
          try {
            parsed = new URL(link);
          } catch {
            continue;
          }
          const host = parsed.hostname.toLowerCase();
          if (host) {
            const registrable = registrableOf(host);
            entities.push(
              entity({
                kind: 'domain',
                label: registrable,
                key: registrable,
                source,
                field: 'braveSearch.items.domain',
                value: host,
              }),
            );
          }
          const segment = parsed.pathname.split('/').filter(Boolean)[0];
          if (segment) {
            entities.push(
              entity({
                kind: 'handle',
                label: segment,
                key: segment,
                source,
                field: 'braveSearch.items.handle',
                value: segment,
              }),
            );
          }
        }
        const scanned = extractEntitiesFromText(
          `${asText(item?.title)} ${asText(item?.snippet)}`,
          source,
        );
        for (const found of scanned) {
          entities.push({
            ...found,
            field: `braveSearch.items.text:${found.field.split(':')[1]}`,
          });
        }
      }
    }
    return entities;
  }

  // Shodan findings (osint/shodanAdapter.js) join the graph as INFRASTRUCTURE
  // entities only: the hostnames Shodan recorded yield registrable domains,
  // and the recorded IP addresses yield IP entities. These are internet-
  // connected-device facts — never people data, never identity evidence; the
  // engine's reasons already say "never attribution". A miss, an offline
  // call or an absent field yields nothing, never a guess.
  if (type === 'shodan') {
    const calls = Array.isArray(result.calls) ? result.calls : [];
    for (const call of calls) {
      if (call?.source !== 'shodan' || call.ok !== true) continue;
      const host = call.data?.host;
      if (host) {
        const ip = asText(host.ip);
        if (ip) {
          entities.push(
            entity({
              kind: 'ip',
              label: ip,
              key: ip,
              source,
              field: 'shodan.host.ip',
              value: ip,
            }),
          );
        }
        for (const hostname of Array.isArray(host.hostnames)
          ? host.hostnames
          : []) {
          const value = asText(hostname);
          if (!value) continue;
          const registrable = registrableOf(value.toLowerCase());
          entities.push(
            entity({
              kind: 'domain',
              label: registrable,
              key: registrable,
              source,
              field: 'shodan.host.hostnames',
              value,
            }),
          );
        }
      }
      for (const match of Array.isArray(call.data?.matches)
        ? call.data.matches
        : []) {
        const ip = asText(match?.ip);
        if (ip) {
          entities.push(
            entity({
              kind: 'ip',
              label: ip,
              key: ip,
              source,
              field: 'shodan.search.matches.ip',
              value: ip,
            }),
          );
        }
        for (const hostname of Array.isArray(match?.hostnames)
          ? match.hostnames
          : []) {
          const value = asText(hostname);
          if (!value) continue;
          const registrable = registrableOf(value.toLowerCase());
          entities.push(
            entity({
              kind: 'domain',
              label: registrable,
              key: registrable,
              source,
              field: 'shodan.search.matches.domain',
              value,
            }),
          );
        }
      }
    }
    return entities;
  }

  // Censys findings (osint/censysAdapter.js) join the graph as
  // INFRASTRUCTURE entities only: a host lookup yields its IP entity, a
  // web-property lookup yields its registrable domain. These are
  // internet-wide-scan facts — never people data, never identity evidence.
  // A miss, an offline call or an absent field yields nothing, never a guess.
  if (type === 'censys') {
    const calls = Array.isArray(result.calls) ? result.calls : [];
    for (const call of calls) {
      if (call?.source !== 'censys' || call.ok !== true) continue;
      const ip = asText(call.data?.host?.ip);
      if (ip) {
        entities.push(
          entity({
            kind: 'ip',
            label: ip,
            key: ip,
            source,
            field: 'censys.host.ip',
            value: ip,
          }),
        );
      }
      const hostname = asText(call.data?.webProperty?.hostname);
      if (hostname) {
        const registrable = registrableOf(hostname.toLowerCase());
        entities.push(
          entity({
            kind: 'domain',
            label: registrable,
            key: registrable,
            source,
            field: 'censys.webproperty.domain',
            value: hostname,
          }),
        );
      }
    }
    return entities;
  }

  if (type === 'text' || type === 'correlation') {
    return extractEntitiesFromText(
      asText(result.input) || asText(result.text),
      source,
    );
  }

  return entities;
}

// ── Extraction: free text ────────────────────────────────────────────────────

/**
 * Scan free text for correlatable entities. Deterministic and
 * conservative: each scanner reports only what its pattern actually
 * matched, and earlier scanners mask their spans so a later scanner never
 * re-reads an email's interior as a domain or a handle.
 * @param {string} text - Free text (case notes, investigator notes)
 * @param {string} source - The source id the entities belong to
 * @returns {Object[]} Entities, in scanner order, deduplicated by
 *   (kind, key)
 */
export function extractEntitiesFromText(text, source) {
  const raw = String(text ?? '');
  const entities = [];
  const seen = new Set();
  const push = (candidate) => {
    const id = `${candidate.kind}:${candidate.key}`;
    if (seen.has(id)) return;
    seen.add(id);
    entities.push(candidate);
  };

  // 1. Emails first — their spans are masked so nothing inside an address
  //    is ever re-read as a domain, handle or phone.
  let masked = raw;
  for (const match of raw.matchAll(EMAIL_SCAN_PATTERN)) {
    const value = match[0];
    const normalized = value.toLowerCase();
    const at = normalized.indexOf('@');
    const domain = normalized.slice(at + 1);
    push(
      entity({
        kind: 'email',
        label: normalized,
        key: normalized,
        source,
        field: 'text:email',
        value,
        meta: {
          localPart: normalized.slice(0, at),
          domain,
          registrableDomain: registrableOf(domain),
        },
      }),
    );
  }
  masked = masked.replace(EMAIL_SCAN_PATTERN, ' ');

  // 2. Explicit @handles.
  for (const match of masked.matchAll(HANDLE_SCAN_PATTERN)) {
    const value = match[0];
    const normalized = value.startsWith('@') ? value.slice(1) : value;
    if (!normalized || /[\s@]/.test(normalized)) continue;
    push(
      entity({
        kind: 'handle',
        label: normalized,
        key: normalized,
        source,
        field: 'text:handle',
        value,
      }),
    );
  }
  masked = masked.replace(HANDLE_SCAN_PATTERN, ' ');

  // 3. IPv4-shaped tokens with in-range octets.
  const ipv4Spans = [];
  for (const match of masked.matchAll(IPV4_SCAN_PATTERN)) {
    const value = match[0];
    if (
      !value
        .split('.')
        .every((octet) => Number(octet) >= 0 && Number(octet) <= 255)
    ) {
      continue;
    }
    push(
      entity({
        kind: 'ip',
        label: value,
        key: value,
        source,
        field: 'text:ipv4',
        value,
      }),
    );
    ipv4Spans.push(value);
  }
  for (const span of ipv4Spans) {
    masked = masked.replace(span, ' ');
  }

  // 4. Domain-shaped tokens (letter TLD), structurally validated.
  for (const match of masked.matchAll(DOMAIN_SCAN_PATTERN)) {
    const value = match[0];
    const labels = value.split('.');
    if (labels.length < 2) continue;
    if (!labels.every((label) => DOMAIN_LABEL_PATTERN.test(label))) continue;
    if (!/^[A-Za-z]{2,}$/.test(labels.at(-1))) continue;
    const registrable = registrableOf(value.toLowerCase());
    push(
      entity({
        kind: 'domain',
        label: registrable,
        key: registrable,
        source,
        field: 'text:domain',
        value,
      }),
    );
  }

  // 5. Phone-shaped tokens with at least 7 digits, keyed through the
  //    Phase-3 matching normalization.
  for (const match of masked.matchAll(PHONE_SCAN_PATTERN)) {
    const value = match[0].trim();
    const key = normalizePhoneNumberForMatch(value);
    if (!key) continue;
    push(
      entity({
        kind: 'phone',
        label: value,
        key,
        source,
        field: 'text:phone',
        value,
      }),
    );
  }

  // 6. Name-like tokens: two consecutive capitalized words, minus the
  //    conservative stoplist. A co-mention lead, never a name claim.
  for (const match of masked.matchAll(NAME_SCAN_PATTERN)) {
    const first = match[1];
    const second = match[2];
    if (
      NAME_TOKEN_STOPWORDS.has(first.toLowerCase()) ||
      NAME_TOKEN_STOPWORDS.has(second.toLowerCase())
    ) {
      continue;
    }
    const label = `${first} ${second}`;
    push(
      entity({
        kind: 'person',
        label,
        key: label.toLowerCase(),
        source,
        field: 'text:person',
        value: label,
      }),
    );
  }

  return entities;
}

// ── Extraction: stored case annotations ──────────────────────────────────────

/**
 * Collect the correlatable entities stored in a persisted annotation
 * extension: the structured phone field first, then phone/email/handle/
 * domain/IP/name tokens scanned from the free-text fields and the stored
 * raw input, then the entity graph the annotation itself saved — the same
 * candidate discipline `collectPhoneCandidates` established in Phase 3,
 * generalized across the identifier kinds. Every candidate is reported
 * verbatim; nothing is invented.
 *
 * A stored investigation annotation (`osint_investigation`) carries its
 * raw `input` and — when a graph rode the save — the engine's own
 * `correlation.nodes`. Scanning both keeps a previously saved finding
 * correlatable against a later one (an email saved yesterday shares its
 * identifier with the same email looked up today); candidates are
 * deduplicated by (kind, key), the first spelling winning, the same
 * discipline the text scanner holds. A phone annotation's structured
 * phone fields are never touched by this.
 * @param {import('../types.js').OSINTAnnotationExtension} extension
 * @param {string} source - The annotation's source id
 * @returns {Object[]}
 */
export function extractEntitiesFromAnnotation(extension, source) {
  const metadata = extension?.metadata;
  if (!metadata || typeof metadata !== 'object') return [];
  const entities = [];
  const push = (candidate) => entities.push(candidate);

  const phoneFields = [
    ['metadata.phoneNumber', metadata.phoneNumber],
    ['metadata.parsed.e164', metadata.parsed?.e164],
    ['metadata.parsed.national', metadata.parsed?.national],
  ];
  for (const [field, value] of phoneFields) {
    const raw = asText(value);
    if (!raw) continue;
    const key = normalizePhoneNumberForMatch(raw);
    if (!key) continue;
    push(
      entity({
        kind: 'phone',
        label: raw,
        key,
        source,
        field,
        value: raw,
      }),
    );
  }

  // Everything below is deduplicated by (kind, key) against what the
  // structured fields and the earlier scanners already produced.
  const seen = new Set(
    entities.map((candidate) => `${candidate.kind}:${candidate.key}`),
  );
  const pushDeduped = (candidate) => {
    const id = `${candidate.kind}:${candidate.key}`;
    if (seen.has(id)) return;
    seen.add(id);
    push(candidate);
  };

  for (const field of ['input', 'text', 'note', 'raw', 'label']) {
    const value = metadata[field];
    if (typeof value !== 'string') continue;
    for (const scanned of extractEntitiesFromText(value, source)) {
      pushDeduped({
        ...scanned,
        field: `${field}:${scanned.field.split(':')[1]}`,
      });
    }
  }

  // The graph the annotation saved: its nodes are the engine's own
  // entities, reported verbatim and re-tagged with this annotation's
  // source (the node's internal source id is not the case's evidence).
  const storedNodes = Array.isArray(metadata.correlation?.nodes)
    ? metadata.correlation.nodes
    : [];
  for (const node of storedNodes) {
    if (
      !node ||
      typeof node.kind !== 'string' ||
      typeof node.key !== 'string' ||
      !node.key
    ) {
      continue;
    }
    pushDeduped(
      entity({
        kind: node.kind,
        label: asText(node.label) || asText(node.value) || node.key,
        key: node.key,
        source,
        field:
          typeof node.field === 'string'
            ? `correlation.nodes:${node.field}`
            : 'correlation.nodes',
        value: asText(node.value) || asText(node.label) || node.key,
      }),
    );
  }

  return entities;
}

// ── Public surface: extraction ───────────────────────────────────────────────

/**
 * Extract the correlatable entities from one raw vertical lookup result
 * (a phone/email/username/domain/IP/media lookup, or free text). An
 * absent field yields no entity — extraction never guesses.
 * @param {Object} result - A raw lookup result (`type` + fields)
 * @param {string} [source] - The source id; defaults to 'source'
 * @returns {Object[]} Entities in a deterministic order
 */
export function extractEntities(result, source = 'source') {
  return extractFromResult(result, source);
}

// ── Public surface: graph building ───────────────────────────────────────────

/**
 * Build the deterministic correlation graph over a set of raw vertical
 * results, optionally correlated against the injected case backends.
 *
 * Nodes are entities (kind + label + key + source + field), edges are
 * correlations (kind + score + confidence + evidence + reason), and the
 * pivot list ranks the next-highest-value leads. The graph is plain,
 * deterministically ordered and deep-frozen: the same inputs always
 * produce the same graph.
 *
 * Honesty: this is a hypothesis engine. Exact matches are high-confidence
 * co-occurrence evidence, never identity claims; name-like co-mentions
 * are low-confidence leads; registrable-domain shares are medium. With no
 * case backends the case matches are honestly an empty list.
 *
 * @param {Object[]} results - Raw vertical lookup results
 * @param {Object} [options]
 * @param {string} [options.caseId] - Correlate against this case only
 * @param {Object} [options.caseStores] - `{ caseManager,
 *   annotationPersistence }`; absent means no case correlation (honestly
 *   empty case matches)
 * @returns {{
 *   nodes: Object[],
 *   edges: Object[],
 *   pivots: Object[],
 *   caseMatches: Object[]
 * }}
 */
export function buildEntityGraph(results, options = {}) {
  const list = Array.isArray(results) ? results : [];
  const caseStores = options.caseStores ?? null;

  // 1. Extract every entity, one deterministic pass over the results.
  const nodes = [];
  const seenNodeIds = new Set();
  list.forEach((result, index) => {
    const source =
      typeof result?.sourceId === 'string' && result.sourceId.trim()
        ? result.sourceId.trim()
        : `source-${index}`;
    for (const candidate of extractFromResult(result, source)) {
      const id = `${candidate.kind}:${candidate.key}:${source}`;
      if (seenNodeIds.has(id)) continue;
      seenNodeIds.add(id);
      nodes.push(candidate);
    }
  });

  // 2. Deterministic node order + stable ids (the same inputs always
  //    produce the same graph).
  nodes.sort(
    (a, b) =>
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.key, b.key) ||
      compareStrings(a.source, b.source) ||
      compareStrings(a.field, b.field),
  );
  const graphNodes = nodes.map((node, index) => ({
    id: `n${index + 1}`,
    kind: node.kind,
    label: node.label,
    key: node.key,
    source: node.source,
    field: node.field,
    value: node.value,
    ...(node.meta ? { meta: node.meta } : {}),
  }));
  const nodeById = new Map(graphNodes.map((node) => [node.id, node]));

  // 3. Exact-match edges: groups of the same (kind, key) spanning two or
  //    more distinct sources, linked pairwise (small graphs by
  //    construction; a group of one source produces no edge).
  const groups = new Map();
  for (const node of graphNodes) {
    const id = `${node.kind}:${node.key}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(node);
  }
  const edges = [];
  for (const group of [...groups.values()].sort((a, b) =>
    compareStrings(`${a[0].kind}:${a[0].key}`, `${b[0].kind}:${b[0].key}`),
  )) {
    const sources = new Set(group.map((node) => node.source));
    if (sources.size < 2) continue;
    const kind = group[0].kind;
    const edgeKind = EXACT_EDGE_KINDS[kind];
    const score = kind === 'person' ? CO_MENTION_SCORE : EXACT_MATCH_SCORE;
    const confidence = kind === 'person' ? 'low' : 'high';
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        edges.push({
          from: group[i].id,
          to: group[j].id,
          kind: edgeKind,
          score,
          confidence,
          reason: EXACT_EDGE_REASONS[edgeKind],
          evidence: [group[i], group[j]].map((node) => ({
            source: node.source,
            field: node.field,
            value: node.value,
          })),
        });
      }
    }
  }

  // 4. Cross-vertical edges: an email finding and a domain finding whose
  //    registrable domain is the same. Medium confidence — a mailbox on a
  //    domain is not evidence the domain belongs to its people.
  const emailNodes = graphNodes.filter((node) => node.kind === 'email');
  const domainNodes = graphNodes.filter((node) => node.kind === 'domain');
  for (const email of emailNodes) {
    const registrable = email.meta?.registrableDomain;
    if (!registrable) continue;
    for (const domain of domainNodes) {
      if (domain.source === email.source) continue;
      if (domain.key !== registrable) continue;
      edges.push({
        from: email.id,
        to: domain.id,
        kind: 'shares-registrable-domain',
        score: REGISTRABLE_SHARE_SCORE,
        confidence: 'medium',
        reason: REGISTRABLE_SHARE_REASON,
        evidence: [
          { source: email.source, field: email.field, value: email.value },
          { source: domain.source, field: domain.field, value: domain.value },
        ],
      });
    }
  }

  // 5. Deterministic edge order (edges reference stable node ids).
  edges.sort(
    (a, b) =>
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.from, b.from) ||
      compareStrings(a.to, b.to),
  );

  // 6. Ranked pivots: the next-highest-value leads. Linked groups rank by
  //    distinct-source count (a cross-vertical registrable-domain link
  //    earns a bonus); a single-source handle with plausible platform
  //    templates ranks on its own.
  const pivots = [];
  const linkedKeys = new Set(
    edges
      .filter((edge) => edge.kind !== 'shares-registrable-domain')
      .map((edge) => {
        const from = nodeById.get(edge.from);
        const to = nodeById.get(edge.to);
        return from ? `${from.kind}:${from.key}` : '';
      })
      .filter(Boolean),
  );
  for (const [groupKey, group] of groups) {
    const sources = [...new Set(group.map((node) => node.source))].sort(
      compareStrings,
    );
    if (sources.length < 2) continue;
    const head = group[0];
    const reasons = [`Identified in ${sources.length} distinct sources`];
    const meta = group.find((node) => node.meta)?.meta;
    if (head.kind === 'handle' && meta?.plausibleCount != null) {
      reasons.push(
        `Plausible on ${meta.plausibleCount} of ${meta.platformCount} bundled platform templates`,
      );
    }
    pivots.push({
      kind: head.kind,
      label: head.label,
      key: head.key,
      score: sources.length,
      sources,
      reasons,
    });
  }
  // Cross-vertical registrable-domain pivots (email + domain findings).
  const crossKindSeen = new Set();
  for (const edge of edges) {
    if (edge.kind !== 'shares-registrable-domain') continue;
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    const pivotKey = `domain:${to.key}`;
    if (crossKindSeen.has(pivotKey)) continue;
    crossKindSeen.add(pivotKey);
    const sources = [from.source, to.source].sort(compareStrings);
    pivots.push({
      kind: 'domain',
      label: to.label,
      key: to.key,
      score: sources.length + CROSS_VERTICAL_BONUS,
      sources,
      reasons: [
        `Shared by an email finding and a domain finding (${sources.length} distinct sources)`,
      ],
    });
  }
  // Single-source handles: a lead on their own (plausible templates).
  for (const node of graphNodes) {
    if (node.kind !== 'handle') continue;
    if (linkedKeys.has(`${node.kind}:${node.key}`)) continue;
    if (node.meta?.plausibleCount == null || node.meta.plausibleCount === 0) {
      continue;
    }
    pivots.push({
      kind: node.kind,
      label: node.label,
      key: node.key,
      score: SINGLE_SOURCE_HANDLE_SCORE,
      sources: [node.source],
      reasons: [
        `Plausible on ${node.meta.plausibleCount} of ${node.meta.platformCount} bundled platform templates`,
      ],
    });
  }
  pivots.sort(
    (a, b) =>
      b.score - a.score ||
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.label, b.label),
  );

  // 7. Case integration: correlate against the cases' stored annotations
  //    through the injected backends (the Phase-3 matching discipline).
  //    Without backends the honest answer is an empty list.
  const caseMatches = correlateWithCaseStores(graphNodes, caseStores, {
    ...(typeof options.caseId === 'string' && options.caseId.trim()
      ? { caseId: options.caseId.trim() }
      : {}),
  });

  return deepFreeze({
    nodes: graphNodes,
    edges,
    pivots,
    caseMatches,
  });
}

// ── Case integration ─────────────────────────────────────────────────────────

/**
 * Match graph entities against the entities stored in case annotations.
 * Real matching against the injected CaseManager/AnnotationPersistence
 * backends, reusing the Phase-3 discipline: stored phone candidates are
 * normalized and compared key-by-key (exact/partial via
 * `comparePhoneMatchKeys`); every other kind matches on an identical
 * normalized key only. Without backends the honest answer is [].
 *
 * `options.excludeAnnotationId` skips one stored annotation on the case's
 * side: re-checking a saved finding against its own stored row is a match
 * against itself, not a correlation with the case's data, so a manual
 * re-check passes the finding's own annotation id here.
 * @param {Object[]} nodes - The graph's entity nodes
 * @param {Object|null} caseStores - `{ caseManager, annotationPersistence }`
 * @param {Object} [options]
 * @param {string} [options.caseId] - Correlate against this case only
 * @param {string} [options.excludeAnnotationId] - Skip this stored annotation
 * @returns {Object[]} Scored matches, deterministic order
 */
export function correlateWithCaseStores(nodes, caseStores, options = {}) {
  if (
    !caseStores ||
    typeof caseStores.caseManager?.getCase !== 'function' ||
    typeof caseStores.caseManager?.listCases !== 'function' ||
    typeof caseStores.annotationPersistence?.get !== 'function'
  ) {
    return [];
  }

  const cases = options.caseId
    ? [caseStores.caseManager.getCase(options.caseId)].filter(Boolean)
    : caseStores.caseManager.listCases();

  const matches = [];
  for (const investigationCase of cases) {
    for (const annotationId of investigationCase.annotationIds ?? []) {
      if (
        typeof options.excludeAnnotationId === 'string' &&
        annotationId === options.excludeAnnotationId
      ) {
        continue;
      }
      const extension = caseStores.annotationPersistence.get(annotationId);
      if (!extension) continue;
      const source = `${investigationCase.id}:${annotationId}`;
      const stored = extractEntitiesFromAnnotation(extension, source);
      if (!stored.length) continue;
      for (const node of nodes) {
        for (const candidate of stored) {
          if (candidate.kind !== node.kind) continue;
          let comparison = null;
          if (node.kind === 'phone') {
            comparison = comparePhoneMatchKeys(node.key, candidate.key);
          } else if (node.key === candidate.key) {
            comparison = {
              matchType: 'exact',
              score:
                node.kind === 'person' ? CO_MENTION_SCORE : EXACT_MATCH_SCORE,
              confidence: node.kind === 'person' ? 'low' : 'high',
              reason:
                node.kind === 'person'
                  ? 'Name-like token co-occurs in the case annotation — co-mention is not identity'
                  : `Identical ${node.kind} in the case annotation`,
            };
          }
          if (!comparison) continue;
          matches.push({
            caseId: investigationCase.id,
            caseName: investigationCase.name,
            annotationId,
            kind: node.kind,
            label: node.label,
            matchField: candidate.field,
            matchedValue: candidate.value,
            matchType: comparison.matchType,
            score: comparison.score,
            confidence: comparison.confidence,
            reason: comparison.reason,
            evidence: [
              {
                source: node.source,
                field: node.field,
                value: node.value,
              },
              {
                source,
                field: candidate.field,
                value: candidate.value,
              },
            ],
          });
          // One match per (node, annotation): the first candidate that
          // hits, the same discipline as the phone matching.
          break;
        }
      }
    }
  }

  matches.sort(
    (a, b) =>
      b.score - a.score ||
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.caseId, b.caseId) ||
      compareStrings(a.annotationId, b.annotationId) ||
      compareStrings(a.matchField, b.matchField),
  );
  return matches;
}

export default {
  ENTITY_KINDS,
  extractEntities,
  extractEntitiesFromText,
  extractEntitiesFromAnnotation,
  buildEntityGraph,
  correlateWithCaseStores,
};
