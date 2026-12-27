/**
 * OSINT Service — Unified Facade
 *
 * Provides a single entry point for all OSINT operations.
 * Coordinates between the resolver, cache, and domain modules.
 * Integrates with case management and annotation persistence.
 *
 * The opt-in search/recon engines (Brave Search, Shodan, Censys — user
 * decision, 2026-12-26) are configured through {@link configureEngines} /
 * {@link getEnginesStatus} rather than an extension of
 * {@link configureDorking}: each engine carries its own secret type and
 * honest cap story, and a single method keeps every secret's
 * preserve/clear semantics independent (documented at the method).
 *
 * @module osintService
 */

import { OSINTResolver } from './osintResolver.js';
import { createDefaultCache } from './osintCache.js';
import {
  resolvePhoneOSINT,
  parsePhoneNumber,
  formatPhoneNumber,
  getPhoneNumberLocalTime,
  findPhoneMatchesInCase,
  findPhoneMatchesAcrossCases,
  getCarrierInfo,
} from './osint/phone.js';
import {
  createLocalModelClient,
  isExcludedModelName,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} from './osint/ai/localModelClient.js';
import { createAiStatus } from './osint/ai/aiStatus.js';
import { createOsintAi } from './osint/ai/osintAi.js';
import { detectInputKind, handlerForKind } from './osint/osintInputKind.js';
import {
  buildEntityGraph as buildEntityGraphEngine,
  correlateWithCaseStores,
  extractEntitiesFromAnnotation,
} from './osint/entityGraph.js';
import {
  evaluateCaseCorrelation,
  readCorrelationGateLevel,
  writeCorrelationGateLevel,
} from './correlationGate.js';
import {
  HIBP_SOURCE_LABEL,
  GRAVATAR_EXISTS_LABEL,
  GRAVATAR_LOOKUP_LABEL,
  GRAVATAR_MISS_LABEL,
  RDAP_SOURCE_LABEL,
} from './osint/freeSourceAdapter.js';
import {
  attachScraperFindings,
  HANDLE_EXISTENCE_PLATFORMS,
  UNSUPPORTED_HANDLE_PLATFORMS,
  PEOPLE_SEARCH_AGGREGATORS,
  PEOPLE_SEARCH_ROW_LABEL,
  SCRAPED_UNVERIFIED_LABEL,
} from './osint/scraperAdapter.js';
import {
  CUSTOM_SEARCH_SOURCE_LABEL,
  CUSTOM_SEARCH_FREE_QUERIES_PER_DAY,
  CUSTOM_SEARCH_RESULTS_PER_QUERY,
  MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP,
} from './osint/customSearchAdapter.js';
import {
  BRAVE_SEARCH_SOURCE_LABEL,
  BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH,
  BRAVE_RESULTS_PER_QUERY,
  MAX_BRAVE_QUERIES_PER_LOOKUP,
} from './osint/braveSearchAdapter.js';
import {
  SHODAN_SOURCE_LABEL,
  SHODAN_RATE_LIMIT_REQUESTS_PER_SECOND,
  SHODAN_QUERY_CREDIT_RESULTS,
  MAX_SHODAN_LOOKUPS_PER_LOOKUP,
} from './osint/shodanAdapter.js';
import {
  CENSYS_SOURCE_LABEL,
  CENSYS_FREE_CREDITS_PER_MONTH,
  CENSYS_FREE_DAILY_ACTIONS,
  CENSYS_WEBPROPERTY_PORT,
  MAX_CENSYS_LOOKUPS_PER_LOOKUP,
} from './osint/censysAdapter.js';
import {
  generateDorks,
  DORKING_NOTE,
  SUGGESTED_DORK_ROW_LABEL,
  DORKING_LIMITS_ROW_LABEL,
} from './osint/dorkGenerator.js';
import { HANDLE_PLATFORMS } from './osint/data/handlePlatforms.js';

/**
 * Flatten a successful lookup result into the findings the workbench
 * renders: deterministic facts only, never invented ones. Stubs and failed
 * lookups yield no findings.
 * @param {string} kind - Detected input kind
 * @param {Object} lookup - Resolver result
 * @returns {Array<{ label: string, value: unknown }>}
 */
function describeFindings(kind, lookup) {
  if (!lookup || lookup.success !== true) return [];
  const findings = [];
  const push = (label, value) => {
    if (value != null && value !== '') findings.push({ label, value });
  };
  if (kind === 'phone') {
    push(
      'Number',
      lookup.parsed?.e164 || lookup.parsed?.national || lookup.phoneNumber,
    );
    const geo = lookup.geolocation;
    if (geo?.city && geo?.state) {
      push('Area location', `${geo.city}, ${geo.state}`);
    }
    push(
      'Carrier (estimated)',
      lookup.carrier?.type || lookup.parsed?.carrierType,
    );
    if (lookup.tollFree) push('Toll-free', true);
    if (lookup.premiumRate) push('Premium-rate', true);
  } else if (kind === 'email') {
    push('Email', lookup.normalized);
    push('Provider', lookup.provider);
    push(
      'Account type',
      lookup.accountType === 'public-mailbox-provider'
        ? 'Public mailbox provider'
        : 'Custom domain (ownership unknown offline)',
    );
    if (lookup.isRoleAccount) {
      push(
        'Role mailbox',
        `The local part "${lookup.localPart}" is a role-account convention — a shared mailbox, not necessarily a person`,
      );
    }
    if (lookup.disposableDomainHint) {
      push(
        'Disposable-domain hint',
        'The domain matches the bundled disposable-domain list (a hint, not a verdict)',
      );
    }
    if (lookup.plusTagged) {
      push(
        'Plus-tagged',
        'The local part carries a "+" tag — an indicator, not an identity change',
      );
    }
  } else if (kind === 'username') {
    push('Handle', lookup.normalized);
    push('Bundled platform templates', lookup.platformCount);
    push(
      'Plausible for this handle',
      `${lookup.plausibleCount} of ${lookup.platformCount} platforms pass the published length/charset rules`,
    );
  } else if (kind === 'domain' || kind === 'ip' || kind === 'url') {
    push('Structure', lookup.kind);
    const structural = lookup.structural;
    if (structural) {
      push('Address class', structural.addressClass);
      push('Private', structural.isPrivate);
      push('Reserved', structural.isReserved);
      if (Array.isArray(structural.labels)) {
        push('Labels', structural.labels.join('.'));
      }
    }
    const decomposition = lookup.decomposition;
    if (decomposition?.suffix) {
      push('Public suffix', decomposition.suffix);
      push('Registrable domain', decomposition.registrableDomain);
      if (decomposition.subdomain) {
        push('Subdomain', decomposition.subdomain);
      }
    }
    // Network-sourced findings are labelled by source and kept visibly
    // apart from the local structural facts above (decision §8 Q6).
    if (lookup.network?.enabled === true) {
      const calls = Array.isArray(lookup.network.calls)
        ? lookup.network.calls
        : [];
      const succeeded = calls.filter((call) => call.ok === true).length;
      push(
        'Network lookups (opt-in)',
        `${succeeded}/${calls.length} succeeded — labelled by source`,
      );
      for (const call of calls) {
        push(
          call.source === 'doh' ? 'DNS-over-HTTPS lookup' : 'RDAP lookup',
          summarizeNetworkCall(call),
        );
      }
    }
  } else if (kind === 'media') {
    push('File', lookup.reference);
    push('Format', lookup.format);
    push('EXIF present', lookup.hasExif);
    const exif = lookup.exif;
    if (exif) {
      push('Camera make', exif.make);
      push('Camera model', exif.model);
      if (exif.dateTimeOriginal) {
        push('Captured', exif.dateTimeOriginal);
      } else if (exif.dateTime) {
        push('Date/time', exif.dateTime);
      }
      push('Software', exif.software);
      if (exif.bodySerialNumber) {
        push('Camera serial', exif.bodySerialNumber);
      }
      if (exif.lensModel) push('Lens', exif.lensModel);
    }
    if (lookup.gps) {
      push('GPS', `${lookup.gps.latitude}, ${lookup.gps.longitude}`);
      push('Map hint', lookup.gps.mapsUrl);
    }
    if (lookup.serialHint) {
      push('Serial correlation', 'manual hint only — never performed');
    }
    if (lookup.locationInsight) {
      push('Location insight', lookup.locationInsight);
    }
  } else if (kind === 'text') {
    // The correlation vertical: entities, scored edges, ranked pivots and
    // case matches — every fact the deterministic engine actually produced.
    const graph = lookup.graph;
    push(
      'Correlatable entities',
      Array.isArray(graph?.nodes) ? graph.nodes.length : 0,
    );
    push(
      'Correlation edges',
      Array.isArray(graph?.edges) ? graph.edges.length : 0,
    );
    push(
      'Ranked pivots',
      Array.isArray(lookup.pivots) ? lookup.pivots.length : 0,
    );
    push(
      'Case matches',
      Array.isArray(lookup.caseMatches) ? lookup.caseMatches.length : 0,
    );
    for (const pivot of (lookup.pivots ?? []).slice(0, 3)) {
      push(
        'Pivot',
        `${pivot.label} (${pivot.kind}) — ${pivot.reasons.join('; ')}`,
      );
    }
  }

  // Opt-in free-source findings (HIBP / Gravatar / RDAP ownership) are
  // labelled by source and kept visibly apart from the deterministic facts
  // above. They render only when the adapters actually ran; the honest
  // limits row states plainly what free sources cannot deliver.
  const freeSources = lookup.freeSources;
  if (freeSources?.enabled === true && Array.isArray(freeSources.calls)) {
    for (const call of freeSources.calls) {
      const finding = describeFreeSourceCall(call);
      if (finding) push(finding.label, finding.value);
    }
    push(
      FREE_SOURCE_LIMITS_LABEL,
      'Phone-number-to-owner-name and social-account-existence are NOT ' +
        'reliably achievable from free sources (they need paid CNAM, or ' +
        'the separate opt-in scraper layer below — which is labelled ' +
        '"scraped, unverified" and is never proof). Every finding above is ' +
        'labelled by source and is lead material, never proof.',
    );
  }

  // Scoped opt-in scraper findings (Phase 2) are labelled "scraped,
  // unverified" and kept visibly apart from the deterministic facts above.
  // They render only when the scraper layer actually ran; the scope and
  // limits rows state plainly what was and was not checked and the
  // ToS/legal/privacy/fragility reality behind it.
  const scrapers = lookup.scrapers;
  if (scrapers?.enabled === true) {
    for (const check of scrapers.handleChecks ?? []) {
      const finding = describeHandleExistenceCheck(check);
      if (finding) push(finding.label, finding.value);
    }
    if (scrapers.peopleSearch) {
      const finding = describePeopleSearchCall(scrapers.peopleSearch);
      if (finding) push(finding.label, finding.value);
    }
    push(
      SCRAPER_SCOPE_LABEL,
      `${HANDLE_EXISTENCE_PLATFORMS.length} of ${HANDLE_PLATFORMS.length} ` +
        `bundled platforms have a verified existence signal and were ` +
        `checked; ${UNSUPPORTED_HANDLE_PLATFORMS.length} were probed and ` +
        'rejected (anti-bot/login-wall/soft-200 — no honest signal); the ' +
        'rest were not probed and are never queried. See ' +
        'osint/scraperAdapter.js for the verified table.',
    );
    push(
      SCRAPER_LIMITS_LABEL,
      "Requesting these pages can violate the platforms' Terms of Service; " +
        'people-search aggregators add legal and privacy weight (their data ' +
        'is third-party-sourced and frequently inaccurate). These scrapers ' +
        'are fragile: anti-bot walls and site changes break them at any ' +
        'time. A 200 is NOT proof an account exists and a 404 is NOT proof ' +
        'it does not. Every finding above is lead material, never proof; ' +
        'nothing here bypasses auth or paywalls or harvests in bulk.',
    );
  }

  // Opt-in Google Custom Search dorking findings are labelled "Google
  // Custom Search — indexed public result" and kept visibly apart from the
  // deterministic facts above. They render only when the adapter actually
  // ran; the limits row states plainly the free-tier cap, the ToS reality
  // of the programmatic web-search path, and the index-completeness caveat.
  const customSearch = lookup.customSearch;
  if (customSearch?.enabled === true) {
    for (const call of customSearch.calls ?? []) {
      const finding = describeCustomSearchCall(call);
      if (finding) push(finding.label, finding.value);
    }
    push(
      'Custom Search limits',
      `Official Google Custom Search JSON API only (~${CUSTOM_SEARCH_FREE_QUERIES_PER_DAY} ` +
        `free queries/day, ${CUSTOM_SEARCH_RESULTS_PER_QUERY} results per query; at most ` +
        `${MAX_CUSTOM_SEARCH_QUERIES_PER_LOOKUP} dork queries per lookup). Programmatic ` +
        "google.com/search is anti-bot-walled and against Google's Terms of Service — " +
        'never queried here. Dorks surface what the engine has INDEXED, which is ' +
        'incomplete and delayed and may include removed content. Every finding above ' +
        'is lead material, never proof.',
    );
  }

  // Opt-in Brave Search dorking findings are labelled "Brave Search —
  // indexed public result" and kept visibly apart from the deterministic
  // facts above. They render only when the adapter actually ran; the limits
  // row states plainly the free-tier cap (as published and as revised), the
  // official-API-only discipline, and the index-completeness caveat.
  const braveSearch = lookup.braveSearch;
  if (braveSearch?.enabled === true) {
    for (const call of braveSearch.calls ?? []) {
      const finding = describeBraveSearchCall(call);
      if (finding) push(finding.label, finding.value);
    }
    push(
      'Brave Search limits',
      `Official Brave Search API only — this app NEVER queries the ` +
        `search.brave.com HTML site programmatically. Free tier as ` +
        `published: 1 query/second, up to ${BRAVE_PUBLISHED_FREE_QUERIES_PER_MONTH} ` +
        `queries/month; third-party reporting says the free allowance has ` +
        `since been revised (1,000 queries/month from February 2026) and ` +
        `Brave has moved toward prepaid credits — the X-RateLimit-* ` +
        `response headers are authoritative. At most ${MAX_BRAVE_QUERIES_PER_LOOKUP} ` +
        `dork queries per lookup. Dorks surface what the engine has ` +
        'INDEXED, which is incomplete and delayed. Every finding above is ' +
        'lead material, never proof.',
    );
  }

  // Opt-in Shodan findings are labelled "Shodan — internet-connected
  // device data" and kept visibly apart from the deterministic facts
  // above. They render only when the adapter actually ran; the limits row
  // states plainly the credit/rate-limit reality and that these are
  // INFRASTRUCTURE facts — never people data, never identity evidence.
  const shodan = lookup.shodan;
  if (shodan?.enabled === true) {
    for (const call of shodan.calls ?? []) {
      const finding = describeShodanCall(call);
      if (finding) push(finding.label, finding.value);
    }
    push(
      'Shodan limits',
      `Official Shodan REST API only — this app NEVER queries the shodan.io ` +
        `HTML site programmatically. Shodan surfaces INFRASTRUCTURE facts ` +
        `(open ports, hostnames, certificates, organisation) about ` +
        `internet-connected devices — NEVER people data; these results are ` +
        `never identity evidence. Free API plans are credit-based ` +
        `(1 query credit downloads up to ${SHODAN_QUERY_CREDIT_RESULTS} ` +
        `results; a filtered search or page 2+ consumes one — a plain ` +
        `first-page search consumes none), the billing page does not state ` +
        `the free account's credit amount, and its help center states IP ` +
        `host lookups may require at least a Shodan Membership. All plans ` +
        `are rate-limited to ${SHODAN_RATE_LIMIT_REQUESTS_PER_SECOND} request ` +
        `per second; at most ${MAX_SHODAN_LOOKUPS_PER_LOOKUP} call runs per ` +
        'lookup. A 404 host miss is NOT proof the host does not exist. ' +
        'Every finding above is lead material, never proof.',
    );
  }

  // Opt-in Censys findings are labelled "Censys — internet-wide scan
  // data" and kept visibly apart from the deterministic facts above. They
  // render only when the adapter actually ran; the limits row states
  // plainly the credit/concurrency reality, the free-tier endpoint limits,
  // and that these are INFRASTRUCTURE facts — never people data, never
  // identity evidence.
  const censys = lookup.censys;
  if (censys?.enabled === true) {
    for (const call of censys.calls ?? []) {
      const finding = describeCensysCall(call);
      if (finding) push(finding.label, finding.value);
    }
    push(
      'Censys limits',
      `Official Censys Platform API only — this app NEVER queries the ` +
        `censys.io HTML site programmatically, and the legacy Search API ` +
        `v2 has been disabled for Free users. Censys surfaces ` +
        `INFRASTRUCTURE facts (services, ports, banners, certificates, ` +
        `hostnames, ASN) about internet-wide scan data — NEVER people ` +
        `data; these results are never identity evidence. Free accounts ` +
        `get ${CENSYS_FREE_CREDITS_PER_MONTH} credits per month (expiring) ` +
        `plus ${CENSYS_FREE_DAILY_ACTIONS} free API actions per day, one ` +
        `concurrent request, and one page of 100 results; Free users only ` +
        `have the host/web-property/certificate LOOKUP endpoints (search is ` +
        `paid-tier). At most ${MAX_CENSYS_LOOKUPS_PER_LOOKUP} lookup runs ` +
        `per lookup. Web properties are keyed by hostname:port — a domain ` +
        `is looked up on port ${CENSYS_WEBPROPERTY_PORT} only, and a 404 ` +
        'there is NOT proof the domain has no web property. Every finding ' +
        'above is lead material, never proof.',
    );
  }
  return findings;
}

/**
 * One labelled finding row for a handle-existence check, or null when the
 * check is unrecognizable. Never embellished: a soft-200 reports what the
 * page said with the honesty caveat; a 404 reports the miss with its
 * caveat; a blocked or offline call reports its own note. Nothing is
 * invented — no "account confirmed", no "identity confirmed", ever.
 * @param {Object} check - Normalised handle-existence call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describeHandleExistenceCheck(check) {
  if (!check || typeof check !== 'object') return null;
  const name = check.name || check.platform || 'Platform';
  const label = `${name} — ${SCRAPED_UNVERIFIED_LABEL}`;
  if (check.notQueried === true) {
    return { label, value: check.note || check.error || 'not queried' };
  }
  if (check.ok !== true) {
    return {
      label,
      value: check.note || check.error || 'lookup failed',
    };
  }
  if (check.data?.served === false) {
    return {
      label,
      value:
        check.data.caveat ||
        'No page served — NOT proof no account exists. Scraped, unverified.',
    };
  }
  if (check.data?.served === true) {
    return {
      label,
      value:
        check.data.caveat ||
        'A page was served — NOT proof an account exists. Scraped, ' +
          'unverified.',
    };
  }
  return { label, value: 'No reading recorded — nothing fabricated.' };
}

/**
 * One labelled finding row for a people-search call, or null when the call
 * is unrecognizable. Never embellished: a blocked call reports its own
 * note; a hit reports exactly the page-level facts the aggregator returned,
 * source-labelled. Nothing is invented — a name the source did not echo is
 * never rendered.
 * @param {Object} call - Normalised people-search call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describePeopleSearchCall(call) {
  if (!call || typeof call !== 'object') return null;
  const label = PEOPLE_SEARCH_ROW_LABEL;
  if (call.notQueried === true) {
    return { label, value: call.note || call.error || 'not queried' };
  }
  if (call.ok !== true) {
    return {
      label,
      value: call.note || call.error || 'lookup failed',
    };
  }
  const bits = [];
  if (call.data?.queryEcho) bits.push(`echoed name "${call.data.queryEcho}"`);
  if (call.data?.matchCount != null) {
    bits.push(`${call.data.matchCount} match(es) reported`);
  }
  if (Array.isArray(call.data?.schemaTypes) && call.data.schemaTypes.length) {
    bits.push(`schema types: ${call.data.schemaTypes.join(', ')}`);
  }
  return {
    label,
    value: bits.length
      ? `${bits.join('; ')}. ${call.data?.caveat || ''}`.trim()
      : 'The aggregator served a page — page-level facts only. Scraped, ' +
        'unverified.',
  };
}

/**
 * One labelled finding row for a Google Custom Search call, or null when
 * the call is unrecognizable. Never embellished: a failed call reports its
 * own note ("unavailable offline", a rejected key, a quota wall, an HTTP
 * status); a hit reports exactly the indexed pages the API returned,
 * source-labelled. Nothing is invented — no "account confirmed", no
 * "identity confirmed", ever; an indexed page is a lead, not proof.
 * @param {Object} call - Normalised Custom Search call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describeCustomSearchCall(call) {
  if (!call || typeof call !== 'object') return null;
  const label = CUSTOM_SEARCH_SOURCE_LABEL;
  if (call.ok !== true) {
    return {
      label,
      value: call.note || call.error || 'lookup failed',
    };
  }
  const items = Array.isArray(call.data?.items) ? call.data.items : [];
  if (!items.length) {
    return {
      label,
      value:
        'No indexed results returned for this dork — a miss is NOT proof ' +
        'nothing exists; indexing is incomplete and delayed.',
    };
  }
  const links = items
    .map((item) => item?.link)
    .filter(Boolean)
    .slice(0, 5);
  return {
    label,
    value:
      `${items.length} indexed result(s): ${links.join(', ')}` +
      (items.length > links.length ? ', …' : '') +
      ' — indexed public pages, leads not proof.',
  };
}

/**
 * One labelled finding row for a Brave Search call, or null when the call
 * is unrecognizable. Never embellished: a failed call reports its own note
 * ("unavailable offline", a rejected key, a quota wall, an HTTP status); a
 * hit reports exactly the indexed pages the API returned, source-labelled.
 * Nothing is invented — no "account confirmed", no "identity confirmed",
 * ever; an indexed page is a lead, not proof.
 * @param {Object} call - Normalized Brave Search call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describeBraveSearchCall(call) {
  if (!call || typeof call !== 'object') return null;
  const label = BRAVE_SEARCH_SOURCE_LABEL;
  if (call.ok !== true) {
    return {
      label,
      value: call.note || call.error || 'lookup failed',
    };
  }
  const items = Array.isArray(call.data?.items) ? call.data.items : [];
  if (!items.length) {
    return {
      label,
      value:
        'No indexed results returned for this dork — a miss is NOT proof ' +
        'nothing exists; indexing is incomplete and delayed.',
    };
  }
  const links = items
    .map((item) => item?.link)
    .filter(Boolean)
    .slice(0, 5);
  return {
    label,
    value:
      `${items.length} indexed result(s): ${links.join(', ')}` +
      (items.length > links.length ? ', …' : '') +
      ' — indexed public pages, leads not proof.',
  };
}

/**
 * One labelled finding row for a Shodan call, or null when the call is
 * unrecognizable. Never embellished: a failed call reports its own note; a
 * hit reports exactly the infrastructure facts Shodan recorded (ports,
 * hostnames, organisation), source-labelled — these are internet-connected
 * device data, NEVER people data and never identity evidence. Nothing is
 * invented; no "owner of" claim beyond what the response actually said.
 * @param {Object} call - Normalized Shodan call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describeShodanCall(call) {
  if (!call || typeof call !== 'object') return null;
  const label = SHODAN_SOURCE_LABEL;
  if (call.ok !== true) {
    return {
      label,
      value: call.note || call.error || 'lookup failed',
    };
  }
  const host = call.data?.host;
  if (host) {
    const bits = [];
    if (Array.isArray(host.ports) && host.ports.length) {
      bits.push(
        `${host.ports.length} port(s) recorded: ${host.ports.join(', ')}`,
      );
    } else {
      bits.push('no ports recorded');
    }
    if (Array.isArray(host.hostnames) && host.hostnames.length) {
      bits.push(`hostnames: ${host.hostnames.join(', ')}`);
    }
    if (host.org) bits.push(`org "${host.org}"`);
    if (host.asn) bits.push(`ASN ${host.asn}`);
    return {
      label,
      value: `${bits.join('; ')} — infrastructure facts, never people data; leads not proof.`,
    };
  }
  const matches = Array.isArray(call.data?.matches) ? call.data.matches : [];
  const total = call.data?.total;
  if (matches.length) {
    return {
      label,
      value:
        `${matches.length} of ${total ?? '?'} recorded banner(s): ` +
        matches
          .slice(0, 5)
          .map((match) => `${match?.ip ?? '?'}:${match?.port ?? '?'}`)
          .join(', ') +
        (matches.length > 5 ? ', …' : '') +
        ' — infrastructure facts, never people data; leads not proof.',
    };
  }
  return {
    label,
    value:
      'No banners matched this query — a miss is NOT proof nothing exists; ' +
      "Shodan's index is incomplete. Infrastructure facts only.",
  };
}

/**
 * One labelled finding row for a Censys call, or null when the call is
 * unrecognizable. Never embellished: a failed call reports its own note; a
 * hit reports exactly the infrastructure facts Censys recorded (services,
 * ports, the web-property key), source-labelled — these are internet-wide
 * scan data, NEVER people data and never identity evidence. Nothing is
 * invented; no "owner of" claim beyond what the response actually said.
 * @param {Object} call - Normalized Censys call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describeCensysCall(call) {
  if (!call || typeof call !== 'object') return null;
  const label = CENSYS_SOURCE_LABEL;
  if (call.ok !== true) {
    return {
      label,
      value: call.note || call.error || 'lookup failed',
    };
  }
  const host = call.data?.host;
  if (host) {
    const services = Array.isArray(host.services) ? host.services : [];
    return {
      label,
      value: services.length
        ? `${services.length} service(s) recorded: ` +
          services
            .slice(0, 5)
            .map(
              (service) =>
                `${service?.port ?? '?'}${service?.service_name ? `/${service.service_name}` : ''}`,
            )
            .join(', ') +
          (services.length > 5 ? ', …' : '') +
          ' — infrastructure facts, never people data; leads not proof.'
        : 'No services recorded for this host — infrastructure facts only.',
    };
  }
  const webProperty = call.data?.webProperty;
  if (webProperty?.hostname) {
    return {
      label,
      value:
        `A web property record exists for ${webProperty.hostname}:${webProperty.port ?? '?'} ` +
        '— infrastructure facts, never people data; leads not proof.',
    };
  }
  return { label, value: 'No reading recorded — nothing fabricated.' };
}

/**
 * One-line, faithful summary of a network call for the findings list —
 * never embellished: a failed call reports its own note ("unavailable
 * offline", an HTTP status), a successful one counts what the response
 * actually contained.
 * @param {Object} call - Normalised adapter call result
 * @returns {string}
 */
function summarizeNetworkCall(call) {
  if (call.ok !== true) {
    return call.note || call.error || 'lookup failed';
  }
  if (call.source === 'doh') {
    const records = call.data?.records;
    return Array.isArray(records) && records.length
      ? `${records.length} A record(s)`
      : 'no records';
  }
  const bits = [];
  if (call.data?.handle) bits.push(`handle ${call.data.handle}`);
  if (Array.isArray(call.data?.events) && call.data.events.length) {
    bits.push(`${call.data.events.length} event(s)`);
  }
  return bits.length ? bits.join(', ') : 'no registration detail';
}

/**
 * One labelled finding row for a free-source call, or null when the call is
 * unrecognizable. Never embellished: a failed call reports its own note
 * ("unavailable offline", a rejected key, an HTTP status); a definitive miss
 * (HIBP/Gravatar 404) reports the miss with its honesty caveat; a hit reports
 * exactly what the source returned, source-labelled. Nothing is invented.
 * @param {Object} call - Normalised free-source call result
 * @returns {{ label: string, value: unknown } | null}
 */
function describeFreeSourceCall(call) {
  if (!call || typeof call !== 'object') return null;
  if (call.source === 'hibp') {
    if (call.ok !== true) {
      return {
        label: HIBP_SOURCE_LABEL,
        value: call.note || call.error || 'lookup failed',
      };
    }
    if (call.data?.found === false) {
      return {
        label: HIBP_SOURCE_LABEL,
        value:
          'No publicly disclosable breaches found — a miss does not prove ' +
          'the account never appeared in a breach.',
      };
    }
    const names = (call.data?.breaches ?? [])
      .map((breach) => breach?.name)
      .filter(Boolean);
    return {
      label: HIBP_SOURCE_LABEL,
      value: names.length
        ? `${names.length} breach(es): ${names.join(', ')}`
        : 'No breach names returned.',
    };
  }
  if (call.source === 'gravatar') {
    if (call.ok !== true) {
      return {
        label: GRAVATAR_LOOKUP_LABEL,
        value: call.note || call.error || 'lookup failed',
      };
    }
    if (call.data?.exists === false) {
      return {
        label: GRAVATAR_MISS_LABEL,
        value: 'No Gravatar profile — absence is not proof no account exists.',
      };
    }
    const displayName = call.data?.profile?.displayName;
    return {
      label: GRAVATAR_EXISTS_LABEL,
      value: displayName
        ? `A Gravatar profile exists — self-declared name "${displayName}", ` +
          'a signal, never proof of identity.'
        : 'A Gravatar profile exists — a signal, never proof of identity.',
    };
  }
  if (call.source === 'rdap') {
    if (call.ok !== true) {
      return {
        label: RDAP_SOURCE_LABEL,
        value: call.note || call.error || 'lookup failed',
      };
    }
    const bits = [];
    if (call.data?.registrant) bits.push(`registrant ${call.data.registrant}`);
    if (call.data?.registrar) bits.push(`registrar ${call.data.registrar}`);
    if (call.data?.handle) bits.push(`handle ${call.data.handle}`);
    if (Array.isArray(call.data?.events) && call.data.events.length) {
      bits.push(`${call.data.events.length} event(s)`);
    }
    return {
      label: RDAP_SOURCE_LABEL,
      value: bits.length ? bits.join(', ') : 'no registration detail',
    };
  }
  return null;
}

/**
 * The label the honest free-source limits row carries. Exported so the UI
 * can group the source-labelled findings without re-deriving the wording
 * (docs/I18N.md: the finding rows are data, rendered as they are).
 */
export const FREE_SOURCE_LIMITS_LABEL = 'Free-source limits';

/** The label the honest scraper scope row carries (see above). */
export const SCRAPER_SCOPE_LABEL = 'Scraper scope';

/** The label the honest scraper limits row carries (see above). */
export const SCRAPER_LIMITS_LABEL = 'Scraper limits';

/**
 * localStorage key holding the AI configuration (`{ baseUrl, model }`),
 * separate from the result cache (`gev_osint_cache`).
 */
export const AI_CONFIG_STORAGE_KEY = 'gev_osint_ai';

/**
 * localStorage key holding the opt-in network configuration
 * (`{ enabled }`). The network adapter (RDAP / DNS-over-HTTPS) is OFF by
 * default — user decision §8 Q6 of plans/osint-ai-buildout.md — and only
 * an explicit `{ enabled: true }` persisted here turns it on.
 */
export const NETWORK_CONFIG_STORAGE_KEY = 'gev_osint_network';

/**
 * localStorage key holding the opt-in free-source configuration
 * (`{ enabled, hibpApiKey? }`). The free-source adapters (HaveIBeenPwned /
 * Gravatar / RDAP ownership) are OFF by default — Phase 1 of the free-source
 * build — and only an explicit `{ enabled: true }` persisted here turns them
 * on. The HIBP API key is an opt-in, user-supplied setting (the breach-name
 * endpoint has no keyless path); it is stored here and never returned by
 * {@link OSINTService.getFreeSourcesStatus}.
 */
export const FREE_SOURCES_CONFIG_STORAGE_KEY = 'gev_osint_free_sources';

/**
 * localStorage key holding the opt-in scraper configuration
 * (`{ enabled }`). The scoped opt-in scrapers (handle-existence checks over
 * the platforms with a verified existence signal + one people-search
 * lookup) are OFF by default — Phase 2 of the free-source build — and only
 * an explicit `{ enabled: true }` persisted here turns them on. The design
 * decision (a single switch for both scraper families, mirroring
 * {@link configureFreeSources} rather than per-platform toggles) and the
 * ToS/legal/privacy/fragility reality are documented in
 * `osint/scraperAdapter.js`.
 */
export const SCRAPERS_CONFIG_STORAGE_KEY = 'gev_osint_scrapers';

/**
 * localStorage key holding the opt-in Google dorking configuration
 * (`{ enabled, apiKey?, cx? }`). The Google Custom Search JSON API adapter
 * is OFF by default — user decision, 2026-12-25 — and only an explicit
 * `{ enabled: true }` persisted here turns it on. The API key and the
 * search-engine (cx) id are opt-in, user-supplied settings (the official
 * path has no keyless mode); they are stored here and never returned by
 * {@link OSINTService.getDorkingStatus}. Programmatic google.com/search is
 * NEVER an option here — it is anti-bot-walled and against Google's Terms
 * of Service; the Custom Search JSON API is the only official path.
 */
export const DORKING_CONFIG_STORAGE_KEY = 'gev_osint_dorking';

/**
 * localStorage key holding the opt-in Brave Search configuration
 * (`{ enabled, apiKey? }`). The Brave Search API adapter is OFF by default
 * — user decision, 2026-12-26 — and only an explicit `{ enabled: true }`
 * persisted here turns it on. The API key is an opt-in, user-supplied
 * setting (the official path has no keyless mode); it is stored here and
 * never returned by {@link OSINTService.getEnginesStatus}. Programmatic
 * search.brave.com HTML is NEVER an option here — the Brave Search API is
 * the only official path.
 */
export const BRAVE_CONFIG_STORAGE_KEY = 'gev_osint_brave';

/**
 * localStorage key holding the opt-in Shodan configuration
 * (`{ enabled, apiKey? }`). The Shodan adapter is OFF by default — user
 * decision, 2026-12-26 — and only an explicit `{ enabled: true }` persisted
 * here turns it on. The API key is an opt-in, user-supplied setting; it is
 * stored here and never returned by {@link OSINTService.getEnginesStatus}.
 * Programmatic shodan.io HTML is NEVER an option here — the Shodan REST
 * API is the only official path.
 */
export const SHODAN_CONFIG_STORAGE_KEY = 'gev_osint_shodan';

/**
 * localStorage key holding the opt-in Censys configuration
 * (`{ enabled, pat? }`). The Censys adapter is OFF by default — user
 * decision, 2026-12-26 — and only an explicit `{ enabled: true }` persisted
 * here turns it on. The Personal Access Token is an opt-in, user-supplied
 * setting; it is stored here and never returned by
 * {@link OSINTService.getEnginesStatus}. Programmatic censys.io HTML is
 * NEVER an option here — the Censys Platform API is the only official path.
 */
export const CENSYS_CONFIG_STORAGE_KEY = 'gev_osint_censys';

/**
 * The resolver handlers the scoped opt-in scrapers may enrich: username
 * (handle-existence checks) and correlation (one people-search lookup for
 * the first name-like token, never bulk).
 */
const SCRAPER_HANDLERS = Object.freeze(new Set(['username', 'correlation']));

/**
 * The resolver handlers the free-source adapters may enrich: email (HIBP +
 * Gravatar), phone (HIBP), domain/IP (RDAP ownership, reused adapter).
 */
const FREE_SOURCE_HANDLERS = Object.freeze(
  new Set(['email', 'phone', 'domain', 'ip']),
);

/**
 * The resolver handlers the Google dorking layer may enrich: every vertical
 * with a dorkable identifier. `media` is deliberately absent — a filename
 * reveals nothing queryable, and guessing would be fabrication.
 */
const DORKING_HANDLERS = Object.freeze(
  new Set(['phone', 'email', 'username', 'domain', 'ip', 'correlation']),
);

/**
 * The resolver handlers the Shodan/Censys recon adapters may enrich: the
 * domain/IP vertical ONLY (`domain` and `ip` — `url` rides the domain
 * handler but its inputs are URLs, which the adapters honestly decline) —
 * both speak host/domain/IP queries, and any other vertical would be a
 * guess.
 */
const RECON_HANDLERS = Object.freeze(new Set(['domain', 'ip']));

/**
 * Read the persisted AI configuration, or null when absent/unreadable.
 * A blocked or malformed store simply means "defaults".
 * @returns {{ baseUrl?: string, model?: string } | null}
 */
function readAiConfig() {
  try {
    const saved = localStorage.getItem(AI_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = {};
    if (typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim())
      config.baseUrl = parsed.baseUrl.trim();
    if (typeof parsed.model === 'string' && parsed.model.trim())
      config.model = parsed.model.trim();
    return Object.keys(config).length ? config : null;
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in network configuration, or null when absent/
 * unreadable. Absent means OFF: the default is honest by construction —
 * no network call is ever made until the user opts in.
 * @returns {{ enabled: boolean } | null}
 */
function readNetworkConfig() {
  try {
    const saved = localStorage.getItem(NETWORK_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    return { enabled: parsed.enabled === true };
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in free-source configuration, or null when absent/
 * unreadable. Absent means OFF: the default is honest by construction — no
 * free-source call is ever made until the user opts in. The HIBP API key is
 * kept as-is (trimmed) when present; it is a secret and is never surfaced by
 * the status accessor.
 * @returns {{ enabled: boolean, hibpApiKey?: string } | null}
 */
function readFreeSourcesConfig() {
  try {
    const saved = localStorage.getItem(FREE_SOURCES_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = { enabled: parsed.enabled === true };
    if (typeof parsed.hibpApiKey === 'string' && parsed.hibpApiKey.trim()) {
      config.hibpApiKey = parsed.hibpApiKey.trim();
    }
    return config;
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in scraper configuration, or null when absent/
 * unreadable. Absent means OFF: the default is honest by construction — no
 * scraper call is ever made until the user opts in.
 * @returns {{ enabled: boolean } | null}
 */
function readScrapersConfig() {
  try {
    const saved = localStorage.getItem(SCRAPERS_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    return { enabled: parsed.enabled === true };
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in Google dorking configuration, or null when
 * absent/unreadable. Absent means OFF: the default is honest by construction
 * — no Custom Search call is ever made until the user opts in. The API key
 * and search-engine (cx) id are secrets and are kept as-is (trimmed) when
 * present; they are never surfaced by the status accessor.
 * @returns {{ enabled: boolean, apiKey?: string, cx?: string } | null}
 */
function readDorkingConfig() {
  try {
    const saved = localStorage.getItem(DORKING_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = { enabled: parsed.enabled === true };
    if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
      config.apiKey = parsed.apiKey.trim();
    }
    if (typeof parsed.cx === 'string' && parsed.cx.trim()) {
      config.cx = parsed.cx.trim();
    }
    return config;
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in Brave Search configuration, or null when
 * absent/unreadable. Absent means OFF: the default is honest by construction
 * — no Brave Search call is ever made until the user opts in. The API key
 * is a secret and is kept as-is (trimmed) when present; it is never
 * surfaced by the status accessor.
 * @returns {{ enabled: boolean, apiKey?: string } | null}
 */
function readBraveConfig() {
  try {
    const saved = localStorage.getItem(BRAVE_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = { enabled: parsed.enabled === true };
    if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
      config.apiKey = parsed.apiKey.trim();
    }
    return config;
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in Shodan configuration, or null when
 * absent/unreadable. Absent means OFF: the default is honest by construction
 * — no Shodan call is ever made until the user opts in. The API key is a
 * secret and is kept as-is (trimmed) when present; it is never surfaced by
 * the status accessor.
 * @returns {{ enabled: boolean, apiKey?: string } | null}
 */
function readShodanConfig() {
  try {
    const saved = localStorage.getItem(SHODAN_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = { enabled: parsed.enabled === true };
    if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
      config.apiKey = parsed.apiKey.trim();
    }
    return config;
  } catch {
    return null;
  }
}

/**
 * Read the persisted opt-in Censys configuration, or null when
 * absent/unreadable. Absent means OFF: the default is honest by construction
 * — no Censys call is ever made until the user opts in. The Personal Access
 * Token is a secret and is kept as-is (trimmed) when present; it is never
 * surfaced by the status accessor.
 * @returns {{ enabled: boolean, pat?: string } | null}
 */
function readCensysConfig() {
  try {
    const saved = localStorage.getItem(CENSYS_CONFIG_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = { enabled: parsed.enabled === true };
    if (typeof parsed.pat === 'string' && parsed.pat.trim()) {
      config.pat = parsed.pat.trim();
    }
    return config;
  } catch {
    return null;
  }
}

/**
 * Whether an input carries media bytes: an ArrayBuffer, a typed-array
 * view, or `{ name, bytes }`. Bytes-input media references route straight
 * to the media vertical — `detectInputKind` is a string classifier and
 * cannot see an object's payload.
 * @param {unknown} input
 * @returns {boolean}
 */
function isMediaBytesInput(input) {
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) return true;
  return input != null && typeof input === 'object' && input.bytes != null;
}

/**
 * Normalize a bytes-input media reference to `{ name, bytes }`.
 * @param {unknown} input
 * @returns {{ name: string | null, bytes: Uint8Array | null }}
 */
function normalizeMediaBytesInput(input) {
  const normalize = (candidate) => {
    if (candidate instanceof Uint8Array) return candidate;
    if (candidate instanceof ArrayBuffer) return new Uint8Array(candidate);
    if (ArrayBuffer.isView(candidate)) {
      return new Uint8Array(
        candidate.buffer,
        candidate.byteOffset,
        candidate.byteLength,
      );
    }
    return null;
  };
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return { name: null, bytes: normalize(input) };
  }
  const { name, bytes } = input ?? {};
  return {
    name: typeof name === 'string' && name.trim() ? name.trim() : null,
    bytes: normalize(bytes),
  };
}

/**
 * The cache key value for a bytes-input media lookup: SHA-256 of the
 * content. The same bytes always key the same cached analysis (media TTL
 * is 24 h, osintCache.js), and the bytes themselves never enter the cache
 * key or the result.
 * @param {Uint8Array} bytes
 * @returns {Promise<string>} `sha256:<hex>`
 */
async function mediaContentKey(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Media content keying requires WebCrypto (crypto.subtle).');
  }
  const digest = await subtle.digest('SHA-256', bytes);
  return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')}`;
}

/**
 * OSINT Service class
 *
 * Main facade for OSINT operations. Provides:
 * - Universal investigation: kind detection + six-vertical routing
 *   (`investigate()`, plan Phase 2)
 * - Phone number OSINT lookups
 * - Geolocation correlation
 * - Identity correlation with cases
 * - CCTV camera discovery (future)
 * - Cache management
 * - Enhanced phone correlation features
 * - Local-model AI tasks (summarize, leads, correlation, classification)
 *   with deterministic fallbacks (`osint/ai/`)
 */
export class OSINTService {
  /**
   * Create a new OSINT service
   * @param {Object} [options] - Service options
   * @param {OSINTResolver} [options.resolver] - Resolver instance (creates default if not provided)
   * @param {OSINTCache} [options.cache] - Cache instance (creates default if not provided)
   * @param {CaseManager} [options.caseManager] - Case manager for correlation
   * @param {AnnotationPersistence} [options.annotationPersistence] - Annotation persistence
   * @param {Object} [options.apiConfig] - Optional API configuration
   * @param {Function} [options.fetchImpl] - Injectable transport for the local
   *   model AI layer (tests stub it; the default is the global fetch)
   */
  constructor(options = {}) {
    this.resolver =
      options.resolver || new OSINTResolver({ cache: options.cache });
    this.cache = this.resolver.cache || createDefaultCache();
    this.caseManager = options.caseManager || null;
    this.annotationPersistence = options.annotationPersistence || null;
    this.apiConfig = options.apiConfig || {};

    // Local-model AI layer: configured endpoint + model, lazily built so a
    // service that never asks for AI never constructs a client.
    this._aiConfig = {
      baseUrl: DEFAULT_BASE_URL,
      model: DEFAULT_MODEL,
      ...readAiConfig(),
    };
    // Project policy filter (user decision, 2026-12-23): a persisted model
    // name matching /heretic/i is never selected — fall back to the default
    // and record why. Storage is normalized too, so the excluded name does
    // not linger for the next load.
    if (isExcludedModelName(this._aiConfig.model)) {
      console.warn(
        `[OSINTService] Configured model "${this._aiConfig.model}" is excluded ` +
          `by project policy (decensored "-heretic" variants); falling back ` +
          `to the default model "${DEFAULT_MODEL}".`,
      );
      this._aiConfig.model = DEFAULT_MODEL;
      try {
        localStorage.setItem(
          AI_CONFIG_STORAGE_KEY,
          JSON.stringify(this._aiConfig),
        );
      } catch {
        /* best effort; the in-memory fallback still holds */
      }
    }
    this._aiFetchImpl =
      typeof options.fetchImpl === 'function' ? options.fetchImpl : null;
    /** @type {{ client: object, status: object, ai: object } | null} */
    this._ai = null;

    // Opt-in network adapter (decision §8 Q6): OFF by construction. The
    // persisted choice decides whether the domain/IP vertical may make
    // RDAP/DNS-over-HTTPS calls; absent storage means disabled. The same
    // injected `fetchImpl` transport serves both the AI layer and, when
    // opted in, the network adapter — tests stub one transport.
    this._networkConfig = readNetworkConfig() || { enabled: false };

    // Opt-in free-source adapters (Phase 1 of the free-source build): OFF by
    // construction. The persisted choice decides whether the email/phone/
    // domain/IP verticals may make HaveIBeenPwned / Gravatar / RDAP-ownership
    // calls; absent storage means disabled. The HIBP API key is an opt-in,
    // user-supplied setting kept here and never surfaced by the status.
    this._freeSourcesConfig = readFreeSourcesConfig() || { enabled: false };

    // Scoped opt-in scrapers (Phase 2 of the free-source build): OFF by
    // construction. The persisted choice decides whether the username/
    // correlation verticals may make handle-existence and people-search
    // calls; absent storage means disabled. A single switch covers both
    // scraper families (documented in osint/scraperAdapter.js).
    this._scrapersConfig = readScrapersConfig() || { enabled: false };

    // Opt-in Google dorking (user decision, 2026-12-25): OFF by
    // construction. The persisted choice decides whether the verticals may
    // run dork queries through the official Google Custom Search JSON API;
    // absent storage means disabled. The API key and search-engine (cx) id
    // are opt-in, user-supplied settings kept here and never surfaced by the
    // status. Programmatic google.com/search is never an option (anti-bot-
    // walled + against Google's Terms of Service).
    this._dorkingConfig = readDorkingConfig() || { enabled: false };

    // Opt-in search/recon engines (user decision, 2026-12-26): OFF by
    // construction. Each engine has its own persisted switch and secret:
    // Brave Search (dork queries through the official Brave Search API),
    // Shodan and Censys (domain/IP vertical infrastructure recon through
    // their official APIs). Absent storage means disabled for every engine.
    this._braveConfig = readBraveConfig() || { enabled: false };
    this._shodanConfig = readShodanConfig() || { enabled: false };
    this._censysConfig = readCensysConfig() || { enabled: false };

    // Lookup statistics
    this._stats = {
      totalLookups: 0,
      successfulLookups: 0,
      failedLookups: 0,
      cacheHits: 0,
    };
  }

  // ── Local-model AI layer ───────────────────────────────────────────────────

  /**
   * Build (once per configuration) the client, prober and task surface the
   * AI methods delegate to.
   * @private
   */
  _ensureAi() {
    if (!this._ai) {
      const transport = this._aiFetchImpl
        ? { fetchImpl: this._aiFetchImpl }
        : {};
      const client = createLocalModelClient({
        baseUrl: this._aiConfig.baseUrl,
        model: this._aiConfig.model,
        ...transport,
      });
      this._ai = {
        client,
        status: createAiStatus({
          baseUrl: this._aiConfig.baseUrl,
          model: this._aiConfig.model,
          ...transport,
        }),
        ai: createOsintAi({ client }),
      };
    }
    return this._ai;
  }

  /**
   * The AI configuration in use (a copy; mutating it changes nothing).
   * @returns {{ baseUrl: string, model: string }}
   */
  getAiConfig() {
    return { ...this._aiConfig };
  }

  /**
   * Point the AI layer at another OpenAI-compatible endpoint and/or model,
   * persisting the choice in `gev_osint_ai`. The next AI call builds a fresh
   * client and re-probes; the deterministic lookups never consult it.
   * @param {Object} [config]
   * @param {string} [config.baseUrl] - OpenAI-compatible endpoint
   * @param {string} [config.model] - Model name
   * @returns {{ baseUrl: string, model: string }} The configuration in use
   */
  configureAi(config = {}) {
    if (typeof config.baseUrl === 'string' && config.baseUrl.trim())
      this._aiConfig.baseUrl = config.baseUrl.trim();
    if (typeof config.model === 'string' && config.model.trim()) {
      // Project policy filter (user decision, 2026-12-23): an explicitly
      // configured heretic model name is never selected — fall back to the
      // default and record why. The excluded name is not persisted.
      if (isExcludedModelName(config.model.trim())) {
        console.warn(
          `[OSINTService] Requested model "${config.model.trim()}" is excluded ` +
            `by project policy (decensored "-heretic" variants); using the ` +
            `default model "${DEFAULT_MODEL}" instead.`,
        );
        this._aiConfig.model = DEFAULT_MODEL;
      } else {
        this._aiConfig.model = config.model.trim();
      }
    }
    this._ai = null;
    try {
      localStorage.setItem(
        AI_CONFIG_STORAGE_KEY,
        JSON.stringify(this._aiConfig),
      );
    } catch (error) {
      console.warn('[OSINTService] Failed to persist AI configuration:', error);
    }
    return this.getAiConfig();
  }

  /**
   * Probe whether a local model answers at the configured endpoint.
   * @returns {Promise<{ status: 'present' | 'absent' | 'unknown', models: string[] }>}
   */
  async getAiStatus() {
    return this._ensureAi().status.probe();
  }

  /**
   * Turn the opt-in network adapter on or off, persisting the choice in
   * `gev_osint_network`. Mirrors {@link configureAi}'s shape: the next
   * domain/IP lookup builds its network calls from this state, and every
   * network-sourced result is labelled by source. OFF is the default and
   * the honest resting state — nothing phones home unless this says so.
   * @param {Object} [config]
   * @param {boolean} [config.enabled=false] - Allow RDAP/DNS lookups
   * @returns {{ enabled: boolean }} The configuration in use
   */
  configureNetwork(config = {}) {
    this._networkConfig = { enabled: config.enabled === true };
    try {
      localStorage.setItem(
        NETWORK_CONFIG_STORAGE_KEY,
        JSON.stringify(this._networkConfig),
      );
    } catch (error) {
      console.warn(
        '[OSINTService] Failed to persist network configuration:',
        error,
      );
    }
    return this.getNetworkStatus();
  }

  /**
   * The opt-in network configuration in use (a copy; mutating it changes
   * nothing). `enabled: false` means the domain/IP vertical is purely
   * local.
   * @returns {{ enabled: boolean }}
   */
  getNetworkStatus() {
    return { ...this._networkConfig };
  }

  /**
   * Turn the opt-in free-source adapters on or off, persisting the choice in
   * `gev_osint_free_sources`. Mirrors {@link configureNetwork}'s shape: the
   * next email/phone/domain/IP lookup builds its free-source calls from this
   * state, and every free-source result is labelled by source. OFF is the
   * default and the honest resting state — nothing phones home unless this
   * says so.
   *
   * The HIBP API key is an opt-in, user-supplied setting (the breach-name
   * endpoint has no keyless path — see `osint/freeSourceAdapter.js`). It is
   * preserved across an `enabled` toggle unless `hibpApiKey` is supplied; an
   * explicit empty/whitespace string clears it. The key is never returned by
   * {@link getFreeSourcesStatus}.
   *
   * @param {Object} [config]
   * @param {boolean} [config.enabled=false] - Allow free-source lookups
   * @param {string} [config.hibpApiKey] - Opt-in HIBP API key ('' clears it)
   * @returns {{ enabled: boolean, hibpKeyConfigured: boolean }} The configuration in use
   */
  configureFreeSources(config = {}) {
    const enabled = config.enabled === true;
    let hibpApiKey;
    if (typeof config.hibpApiKey === 'string') {
      const key = config.hibpApiKey.trim();
      if (key) hibpApiKey = key;
      // An explicitly empty/whitespace key clears it.
    } else {
      hibpApiKey = this._freeSourcesConfig.hibpApiKey;
    }
    this._freeSourcesConfig = {
      enabled,
      ...(hibpApiKey ? { hibpApiKey } : {}),
    };
    try {
      localStorage.setItem(
        FREE_SOURCES_CONFIG_STORAGE_KEY,
        JSON.stringify(this._freeSourcesConfig),
      );
    } catch (error) {
      console.warn(
        '[OSINTService] Failed to persist free-source configuration:',
        error,
      );
    }
    return this.getFreeSourcesStatus();
  }

  /**
   * The opt-in free-source configuration in use (a copy; mutating it changes
   * nothing). `enabled: false` means the email/phone/domain/IP verticals are
   * purely local. `hibpKeyConfigured` reports whether an HIBP API key is set
   * WITHOUT revealing it — the key is a secret and is never surfaced here.
   * @returns {{ enabled: boolean, hibpKeyConfigured: boolean }}
   */
  getFreeSourcesStatus() {
    return {
      enabled: this._freeSourcesConfig.enabled === true,
      hibpKeyConfigured: Boolean(this._freeSourcesConfig.hibpApiKey),
    };
  }

  /**
   * Turn the scoped opt-in scrapers on or off, persisting the choice in
   * `gev_osint_scrapers`. Mirrors {@link configureFreeSources}'s shape: the
   * next username/correlation lookup builds its scraper calls from this
   * state, and every scraper result is labelled "scraped, unverified". OFF
   * is the default and the honest resting state — nothing phones home
   * unless this says so.
   *
   * Design decision (documented in `osint/scraperAdapter.js`): a single
   * switch covers BOTH scraper families (handle-existence checks and
   * people-search lookups) rather than per-platform toggles — the
   * ToS/legal/privacy/fragility caveat is the same for both, and per-
   * platform toggles would multiply the config surface without making the
   * honesty any clearer.
   *
   * @param {Object} [config]
   * @param {boolean} [config.enabled=false] - Allow scoped scraper lookups
   * @returns {{ enabled: boolean }} The configuration in use
   */
  configureScrapers(config = {}) {
    this._scrapersConfig = { enabled: config.enabled === true };
    try {
      localStorage.setItem(
        SCRAPERS_CONFIG_STORAGE_KEY,
        JSON.stringify(this._scrapersConfig),
      );
    } catch (error) {
      console.warn(
        '[OSINTService] Failed to persist scraper configuration:',
        error,
      );
    }
    return this.getScrapersStatus();
  }

  /**
   * The opt-in scraper configuration in use (a copy; mutating it changes
   * nothing). `enabled: false` means the username/correlation verticals are
   * purely local.
   * @returns {{ enabled: boolean }}
   */
  getScrapersStatus() {
    return { enabled: this._scrapersConfig.enabled === true };
  }

  /**
   * Turn the opt-in Google dorking layer on or off, persisting the choice in
   * `gev_osint_dorking`. Mirrors {@link configureFreeSources}'s shape: the
   * next lookup builds its Custom Search dork queries from this state, and
   * every dorking result is labelled "Google Custom Search — indexed public
   * result". OFF is the default and the honest resting state — nothing phones
   * home unless this says so.
   *
   * The Google API key and the search-engine (cx) id are opt-in,
   * user-supplied settings (the official Custom Search JSON API has no
   * keyless mode). Each is preserved across an `enabled` toggle unless a
   * value is supplied; an explicit empty/whitespace string clears it.
   * Neither is ever returned by {@link getDorkingStatus}.
   *
   * @param {Object} [config]
   * @param {boolean} [config.enabled=false] - Allow Custom Search dork queries
   * @param {string} [config.apiKey] - Opt-in Google API key ('' clears it)
   * @param {string} [config.cx] - Opt-in search-engine (cx) id ('' clears it)
   * @returns {{ enabled: boolean, apiKeyConfigured: boolean, cxConfigured: boolean }} The configuration in use
   */
  configureDorking(config = {}) {
    const enabled = config.enabled === true;
    let apiKey;
    if (typeof config.apiKey === 'string') {
      const key = config.apiKey.trim();
      if (key) apiKey = key;
      // An explicitly empty/whitespace key clears it.
    } else {
      apiKey = this._dorkingConfig.apiKey;
    }
    let cx;
    if (typeof config.cx === 'string') {
      const id = config.cx.trim();
      if (id) cx = id;
      // An explicitly empty/whitespace id clears it.
    } else {
      cx = this._dorkingConfig.cx;
    }
    this._dorkingConfig = {
      enabled,
      ...(apiKey ? { apiKey } : {}),
      ...(cx ? { cx } : {}),
    };
    try {
      localStorage.setItem(
        DORKING_CONFIG_STORAGE_KEY,
        JSON.stringify(this._dorkingConfig),
      );
    } catch (error) {
      console.warn(
        '[OSINTService] Failed to persist dorking configuration:',
        error,
      );
    }
    return this.getDorkingStatus();
  }

  /**
   * The opt-in dorking configuration in use (a copy; mutating it changes
   * nothing). `enabled: false` means the verticals run no Custom Search
   * queries. `apiKeyConfigured`/`cxConfigured` report whether each secret
   * is set WITHOUT revealing it — they are never surfaced here.
   * @returns {{ enabled: boolean, apiKeyConfigured: boolean, cxConfigured: boolean }}
   */
  getDorkingStatus() {
    return {
      enabled: this._dorkingConfig.enabled === true,
      apiKeyConfigured: Boolean(this._dorkingConfig.apiKey),
      cxConfigured: Boolean(this._dorkingConfig.cx),
    };
  }

  /**
   * Turn the opt-in search/recon engines on or off, persisting each choice
   * in its own localStorage key (`gev_osint_brave`, `gev_osint_shodan`,
   * `gev_osint_censys`). Design decision (documented here and in each
   * adapter's module header): a SINGLE `configureEngines` method covers the
   * three engines rather than extending `configureDorking` — the Google
   * dorking config carries Google-specific `apiKey`+`cx` semantics, while
   * each engine here has its own key type (Brave/Shodan API keys, Censys
   * Personal Access Token) and its own honest cap story; folding them into
   * one method keeps every secret's preserve/clear semantics independent
   * and mirrors the existing per-concern `configure*` pattern.
   *
   * Each engine is OFF by default and the honest resting state — nothing
   * phones home unless this says so. Each secret is preserved across an
   * `enabled` toggle unless a value is supplied; an explicit
   * empty/whitespace string clears it. No secret is ever returned by
   * {@link getEnginesStatus}.
   *
   * @param {Object} [config]
   * @param {Object} [config.brave] - `{ enabled?, apiKey? }` ('' clears it)
   * @param {Object} [config.shodan] - `{ enabled?, apiKey? }` ('' clears it)
   * @param {Object} [config.censys] - `{ enabled?, pat? }` ('' clears it)
   * @returns {{ brave: object, shodan: object, censys: object }} The configuration in use
   */
  configureEngines(config = {}) {
    const merge = (current, next, secretKey) => {
      // An engine not mentioned in this call is preserved as-is — the
      // toggle is only restated when the caller says so.
      if (!next || typeof next !== 'object') return { ...current };
      const enabled = next.enabled === true;
      let secret;
      if (typeof next[secretKey] === 'string') {
        const value = next[secretKey].trim();
        if (value) secret = value;
        // An explicitly empty/whitespace secret clears it.
      } else {
        secret = current[secretKey];
      }
      return { enabled, ...(secret ? { [secretKey]: secret } : {}) };
    };
    this._braveConfig = merge(this._braveConfig, config.brave, 'apiKey');
    this._shodanConfig = merge(this._shodanConfig, config.shodan, 'apiKey');
    this._censysConfig = merge(this._censysConfig, config.censys, 'pat');
    const persist = (key, value) => {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (error) {
        console.warn(
          '[OSINTService] Failed to persist engine configuration:',
          error,
        );
      }
    };
    persist(BRAVE_CONFIG_STORAGE_KEY, this._braveConfig);
    persist(SHODAN_CONFIG_STORAGE_KEY, this._shodanConfig);
    persist(CENSYS_CONFIG_STORAGE_KEY, this._censysConfig);
    return this.getEnginesStatus();
  }

  /**
   * The opt-in engine configuration in use (a copy; mutating it changes
   * nothing). `enabled: false` means the engine makes zero calls. Each
   * `*Configured` flag reports whether the secret is set WITHOUT revealing
   * it — secrets are never surfaced here.
   * @returns {{ brave: { enabled: boolean, apiKeyConfigured: boolean }, shodan: { enabled: boolean, apiKeyConfigured: boolean }, censys: { enabled: boolean, patConfigured: boolean } }}
   */
  getEnginesStatus() {
    return {
      brave: {
        enabled: this._braveConfig.enabled === true,
        apiKeyConfigured: Boolean(this._braveConfig.apiKey),
      },
      shodan: {
        enabled: this._shodanConfig.enabled === true,
        apiKeyConfigured: Boolean(this._shodanConfig.apiKey),
      },
      censys: {
        enabled: this._censysConfig.enabled === true,
        patConfigured: Boolean(this._censysConfig.pat),
      },
    };
  }

  /**
   * Summarize one lookup result (model brief when a model answers,
   * deterministic rule summary otherwise).
   * @param {{ kind: string, result: unknown, timeoutMs?: number, signal?: AbortSignal }} request
   * @returns {Promise<{ ai: boolean, text: string, data: Object }>}
   */
  async summarizeHits(request) {
    return this._ensureAi().ai.summarizeHits(request);
  }

  /**
   * Suggest concrete next investigation steps for a result.
   * @param {{ kind: string, result: unknown, investigation?: unknown, timeoutMs?: number, signal?: AbortSignal }} request
   * @returns {Promise<{ ai: boolean, text: string, data: Object }>}
   */
  async suggestLeads(request) {
    return this._ensureAi().ai.suggestLeads(request);
  }

  /**
   * Narrate how scored entity connections relate.
   * @param {{ entities: unknown, connections: unknown, timeoutMs?: number, signal?: AbortSignal }} request
   * @returns {Promise<{ ai: boolean, text: string, data: Object }>}
   */
  async correlateEntities(request) {
    return this._ensureAi().ai.correlateEntities(request);
  }

  /**
   * Build the deterministic entity-correlation graph over a set of raw
   * vertical lookup results (the correlation engine,
   * `osint/entityGraph.js`): extracted entities as nodes, scored
   * correlations as edges (each with its evidence), ranked pivots, and —
   * when the case backends are injected — matches against the cases'
   * stored annotations. Offline-first and deterministic: the same inputs
   * always produce the same graph, and correlation is a hypothesis engine
   * (never identity or account-existence claims).
   * @param {Object[]} results - Raw vertical lookup results
   * @param {Object} [options]
   * @param {string} [options.caseId] - Correlate against this case only
   * @returns {{ nodes: object[], edges: object[], pivots: object[], caseMatches: object[] }}
   */
  buildEntityGraph(results, options = {}) {
    return buildEntityGraphEngine(results, {
      caseStores:
        this.caseManager && this.annotationPersistence
          ? {
              caseManager: this.caseManager,
              annotationPersistence: this.annotationPersistence,
            }
          : null,
      ...(typeof options.caseId === 'string' && options.caseId.trim()
        ? { caseId: options.caseId.trim() }
        : {}),
    });
  }

  /**
   * Classify an investigator input into a known kind (deterministic floor,
   * model refinement when one answers).
   * @param {unknown} input
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<{ ai: boolean, kind: string, text: string, data: Object }>}
   */
  async classifyInput(input, options) {
    return this._ensureAi().ai.classifyInput(input, options);
  }

  /**
   * One-shot chat with the local model — the workbench conversation strip's
   * transport. Never throws; a normalized `{ ok, text, error }` answers.
   * @param {Object} [request]
   * @param {Array<{ role: string, content: string }>} [request.messages]
   * @param {number} [request.timeoutMs]
   * @returns {Promise<import('./osint/ai/localModelClient.js').ChatResult>}
   */
  async chat({ messages, timeoutMs } = {}) {
    return this._ensureAi().client.chatCompletion({
      messages: Array.isArray(messages) ? messages : [],
      temperature: 0.2,
      maxTokens: 512,
      ...(timeoutMs != null ? { timeoutMs } : {}),
    });
  }

  // ── Universal investigation entry (six verticals) ──────────────────────────

  /**
   * Investigate any input: detect its kind, route it to the matching
   * vertical handler through the resolver, and return a structured result
   * the workbench can render. Deterministic by default — no AI call is made
   * unless `options.withAi` is set, in which case the AI summary and lead
   * suggestions are attached on top of the deterministic facts.
   *
   * @param {unknown} input - Raw investigator input (phone, email, handle,
   *   domain, IP, URL, media reference or free text)
   * @param {Object} [options]
   * @param {string} [options.caseId] - Associate results with a case; with
   *   the case backends injected, a successful run's findings and
   *   correlation graph persist into this case (else the active one) as
   *   `osint_investigation` annotations the case re-displays on selection
   * @param {boolean} [options.saveToCase=true] - Persist nothing when false
   * @param {boolean} [options.forceRefresh=false] - Bypass cache
   * @param {boolean} [options.withAi=false] - Attach AI summary + leads
   * @param {number} [options.timeoutMs] - AI timeout when withAi
   * @param {AbortSignal} [options.signal] - AI abort signal when withAi
   * @returns {Promise<InvestigationResult>}
   */
  async investigate(input, options = {}) {
    return this._investigateAs({
      // Bytes-input media references route to the media vertical directly;
      // the string classifier cannot see an object's payload.
      kind: isMediaBytesInput(input) ? 'media' : detectInputKind(input),
      input,
      options,
    });
  }

  /**
   * Look up an email address (email vertical — offline-first analysis).
   * @param {string} email
   * @param {Object} [options] - Same options as {@link investigate}
   * @returns {Promise<InvestigationResult>}
   */
  async lookupEmail(email, options = {}) {
    return this._investigateAs({ kind: 'email', input: email, options });
  }

  /**
   * Look up a username/handle (username vertical — offline-first platform
   * templates).
   * @param {string} handle
   * @param {Object} [options] - Same options as {@link investigate}
   * @returns {Promise<InvestigationResult>}
   */
  async lookupUsername(handle, options = {}) {
    return this._investigateAs({ kind: 'username', input: handle, options });
  }

  /**
   * Look up a domain or IP address (domain/IP vertical). Structural
   * validation and bundled public-suffix decomposition are real and local;
   * RDAP/DNS-over-HTTPS enrichment rides along only when the opt-in
   * network switch is on ({@link configureNetwork}), labelled by source.
   * @param {string} value - Domain, IPv4/IPv6 address or URL
   * @param {Object} [options] - Same options as {@link investigate}
   * @returns {Promise<InvestigationResult>}
   */
  async lookupDomainOrIp(value, options = {}) {
    const detected = detectInputKind(value);
    return this._investigateAs({
      kind: detected === 'ip' ? 'ip' : 'domain',
      input: value,
      options,
    });
  }

  /**
   * Analyze media through the media vertical. Accepts a filename
   * reference (an honest stub — a filename reveals nothing) or the file's
   * bytes: an ArrayBuffer, a typed-array view, or `{ name, bytes }`,
   * which run the local EXIF pipeline. Bytes-input lookups are cached
   * under a SHA-256 content key (media TTL 24 h).
   * @param {string | ArrayBuffer | Uint8Array | { name?: string, bytes: ArrayBuffer | Uint8Array }} input
   * @param {Object} [options] - Same options as {@link investigate}
   * @returns {Promise<InvestigationResult>}
   */
  async analyzeMedia(input, options = {}) {
    return this._investigateAs({ kind: 'media', input, options });
  }

  /**
   * Shared investigate path: force a kind, route through the resolver,
   * count stats, and shape the workbench result.
   * @param {{ kind: string, input: unknown, options: Object }} request
   * @returns {Promise<InvestigationResult>}
   * @private
   */
  async _investigateAs({ kind, input, options }) {
    const handler = handlerForKind(kind);
    const context = {
      caseId: options.caseId,
      forceRefresh: options.forceRefresh,
    };
    let value;
    if (kind === 'media' && isMediaBytesInput(input)) {
      const media = normalizeMediaBytesInput(input);
      if (media.bytes) {
        context.media = media;
        // Content-hash keying: the same bytes always key the same cached
        // analysis (media TTL 24 h); the bytes never enter the key.
        value = await mediaContentKey(media.bytes);
      } else {
        value = String(input ?? '');
      }
    } else {
      value = typeof input === 'string' ? input : String(input ?? '');
    }

    // The opt-in network switch gates every network call the domain/IP
    // vertical may make (decision §8 Q6). Absent storage means disabled,
    // so context.network is only ever set when the user opted in.
    if (handler === 'domain' && this._networkConfig.enabled === true) {
      context.network = {
        enabled: true,
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }

    // The opt-in free-source switch gates the HIBP/Gravatar/RDAP-ownership
    // enrichment the email/phone/domain/IP verticals may make. Absent storage
    // means disabled, so context.freeSources is only ever set when the user
    // opted in; the same injected transport serves it.
    if (
      this._freeSourcesConfig.enabled === true &&
      FREE_SOURCE_HANDLERS.has(handler)
    ) {
      context.freeSources = {
        enabled: true,
        ...(this._freeSourcesConfig.hibpApiKey
          ? { hibpApiKey: this._freeSourcesConfig.hibpApiKey }
          : {}),
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }

    // The opt-in scraper switch gates the scoped handle-existence and
    // people-search calls the username/correlation verticals may make.
    // Absent storage means disabled, so context.scrapers is only ever set
    // when the user opted in; the same injected transport serves it.
    if (
      this._scrapersConfig.enabled === true &&
      SCRAPER_HANDLERS.has(handler)
    ) {
      context.scrapers = {
        enabled: true,
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }

    // The opt-in dorking switch gates the Google Custom Search dork queries
    // the verticals may run. Absent storage means disabled, so
    // context.customSearch is only ever set when the user opted in; the same
    // injected transport serves it. The API key and search-engine (cx) id
    // ride along when configured — with either absent, the adapter reports
    // an honest "not queried" and makes zero network calls.
    if (this._dorkingConfig.enabled === true && DORKING_HANDLERS.has(handler)) {
      context.customSearch = {
        enabled: true,
        ...(this._dorkingConfig.apiKey
          ? { apiKey: this._dorkingConfig.apiKey }
          : {}),
        ...(this._dorkingConfig.cx ? { cx: this._dorkingConfig.cx } : {}),
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }

    // The opt-in Brave Search switch gates the dork queries the verticals
    // may run through the official Brave Search API. Absent storage means
    // disabled, so context.braveSearch is only ever set when the user opted
    // in; the same injected transport serves it. With the key absent, the
    // adapter reports an honest "not queried" and makes zero network calls.
    if (this._braveConfig.enabled === true && DORKING_HANDLERS.has(handler)) {
      context.braveSearch = {
        enabled: true,
        ...(this._braveConfig.apiKey
          ? { apiKey: this._braveConfig.apiKey }
          : {}),
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }

    // The opt-in Shodan/Censys switches gate the infrastructure recon the
    // domain/IP vertical alone may run through their official APIs (never
    // HTML). Absent storage means disabled, so context.shodan/context.censys
    // are only ever set when the user opted in; the same injected transport
    // serves them. With the key/token absent, the adapters report an honest
    // "not queried" and make zero network calls.
    if (this._shodanConfig.enabled === true && RECON_HANDLERS.has(handler)) {
      context.shodan = {
        enabled: true,
        ...(this._shodanConfig.apiKey
          ? { apiKey: this._shodanConfig.apiKey }
          : {}),
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }
    if (this._censysConfig.enabled === true && RECON_HANDLERS.has(handler)) {
      context.censys = {
        enabled: true,
        ...(this._censysConfig.pat ? { pat: this._censysConfig.pat } : {}),
        ...(this._aiFetchImpl ? { fetchImpl: this._aiFetchImpl } : {}),
      };
    }

    // The correlation vertical reads the cases' stored annotations through
    // the injected backends (the Phase-3 discipline) — but only when a
    // case is named and the backends exist. Without them the engine's case
    // matches are honestly empty, and the cache key carries no caseId.
    if (
      handler === 'correlation' &&
      options.caseId &&
      this.caseManager &&
      this.annotationPersistence
    ) {
      context.caseStores = {
        caseManager: this.caseManager,
        annotationPersistence: this.annotationPersistence,
      };
    }

    this._stats.totalLookups++;
    const lookup = await this.resolver.resolve({
      type: handler,
      value,
      context,
    });

    if (lookup.success) {
      // Only a result actually served from cache counts as a cache hit.
      if (lookup.source === 'cache') {
        this._stats.cacheHits++;
      }
      this._stats.successfulLookups++;
    } else {
      this._stats.failedLookups++;
    }

    /** @type {InvestigationResult} */
    const investigation = {
      kind,
      handler,
      input: value,
      success: lookup.success === true,
      source: lookup.source || 'live',
      stub: lookup.stub === true,
      findings: describeFindings(kind, lookup),
      leads: [],
      note: lookup.error || lookup.note || null,
      timestamp: lookup.timestamp || new Date().toISOString(),
    };

    // Two verticals carry a payload the flat findings rows cannot render:
    // the username vertical's bundled platform templates, and the
    // correlation vertical's scored graph. The exposure is additive and
    // UI-consumption-only — routing, caching and the AI attachment above
    // are identical for every kind; a result that lacks the payload simply
    // omits the field.
    if (lookup.success === true) {
      if (handler === 'username' && Array.isArray(lookup.platforms)) {
        investigation.platforms = lookup.platforms;
      }
      if (handler === 'correlation') {
        investigation.correlation = {
          nodes: Array.isArray(lookup.graph?.nodes) ? lookup.graph.nodes : [],
          edges: Array.isArray(lookup.graph?.edges) ? lookup.graph.edges : [],
          pivots: Array.isArray(lookup.pivots) ? lookup.pivots : [],
          caseMatches: Array.isArray(lookup.caseMatches)
            ? lookup.caseMatches
            : [],
        };
      }
    }

    // Pure-local dork suggestions ride every successful result: the dork
    // generator is string composition with zero network, so the suggested
    // dorks render as labelled findings rows (lead material, never proof)
    // whether or not the opt-in Custom Search adapter is on.
    if (lookup.success === true) {
      const dorks = generateDorks({ kind, value });
      if (dorks.length) {
        investigation.suggestedDorks = dorks;
        for (const dorkRecord of dorks) {
          investigation.findings.push({
            label: SUGGESTED_DORK_ROW_LABEL,
            value: `${dorkRecord.query} — ${dorkRecord.rationale}`,
          });
        }
        investigation.findings.push({
          label: DORKING_LIMITS_ROW_LABEL,
          value: DORKING_NOTE,
        });
      }
    }

    // Opt-in free-source findings ride the result, labelled by source, and
    // the existing entity engine correlates them against the vertical
    // findings (Phase 1 of the free-source build). The correlation graph is
    // deterministic and local, so it is always built when the adapters ran;
    // the local-model narration rides `withAi` like every other AI attachment
    // (heretic-policy-respecting via the AI client). Additive: a result
    // without free sources simply omits the field.
    if (
      lookup.success === true &&
      lookup.freeSources?.enabled === true &&
      Array.isArray(lookup.freeSources.calls)
    ) {
      const freeSourceResult = {
        type: 'free-source',
        input: value,
        sourceId: 'free-source',
        calls: lookup.freeSources.calls,
        timestamp: lookup.timestamp || new Date().toISOString(),
      };
      const graph = this.buildEntityGraph([lookup, freeSourceResult], {
        ...(typeof options.caseId === 'string' && options.caseId.trim()
          ? { caseId: options.caseId.trim() }
          : {}),
      });
      investigation.freeSources = {
        ...lookup.freeSources,
        correlation: {
          nodes: graph.nodes,
          edges: graph.edges,
          pivots: graph.pivots,
          caseMatches: graph.caseMatches,
        },
      };
      if (options.withAi === true) {
        const narrative = await this.correlateEntities({
          entities: graph.nodes,
          connections: graph.edges,
          ...(options.timeoutMs != null
            ? { timeoutMs: options.timeoutMs }
            : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        investigation.freeSources.narrative = {
          ai: narrative.ai,
          text: narrative.text,
        };
      }
    }

    // Scoped opt-in scraper findings ride the result, labelled "scraped,
    // unverified", and the existing entity engine correlates them against
    // the vertical findings (Phase 2 of the free-source build): the entity
    // graph's additive scraper branch extracts the name a people-search
    // aggregator echoed back, so it co-occurs (never proves) with the
    // names in the vertical and case findings. The graph is deterministic
    // and local, so it is always built when the scrapers ran; the local-
    // model narration rides `withAi` like every other AI attachment
    // (heretic-policy-respecting via the AI client). Additive: a result
    // without scrapers simply omits the field.
    if (
      lookup.success === true &&
      lookup.scrapers?.enabled === true &&
      (Array.isArray(lookup.scrapers.handleChecks) ||
        lookup.scrapers.peopleSearch)
    ) {
      const scraperCalls = [
        ...(Array.isArray(lookup.scrapers.handleChecks)
          ? lookup.scrapers.handleChecks
          : []),
        ...(lookup.scrapers.peopleSearch ? [lookup.scrapers.peopleSearch] : []),
      ];
      const scraperResult = {
        type: 'scraper',
        input: value,
        sourceId: 'scraper',
        calls: scraperCalls,
        timestamp: lookup.timestamp || new Date().toISOString(),
      };
      const graph = this.buildEntityGraph([lookup, scraperResult], {
        ...(typeof options.caseId === 'string' && options.caseId.trim()
          ? { caseId: options.caseId.trim() }
          : {}),
      });
      investigation.scrapers = {
        ...lookup.scrapers,
        correlation: {
          nodes: graph.nodes,
          edges: graph.edges,
          pivots: graph.pivots,
          caseMatches: graph.caseMatches,
        },
      };
      if (options.withAi === true) {
        const narrative = await this.correlateEntities({
          entities: graph.nodes,
          connections: graph.edges,
          ...(options.timeoutMs != null
            ? { timeoutMs: options.timeoutMs }
            : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        investigation.scrapers.narrative = {
          ai: narrative.ai,
          text: narrative.text,
        };
      }
    }

    // Opt-in Custom Search dorking findings ride the result, labelled
    // "Google Custom Search — indexed public result", and the existing
    // entity engine correlates them against the vertical findings: the
    // entity graph's additive custom-search branch extracts the domains,
    // handles and text-scanned identifiers of the indexed result links, so
    // they co-occurrence-link (never prove) with the identifiers in the
    // vertical and case findings. The graph is deterministic and local, so
    // it is always built when the adapter ran; the local-model narration
    // rides `withAi` like every other AI attachment (heretic-policy-
    // respecting via the AI client). Additive: a result without dorking
    // simply omits the field.
    if (
      lookup.success === true &&
      lookup.customSearch?.enabled === true &&
      Array.isArray(lookup.customSearch.calls)
    ) {
      const customSearchResult = {
        type: 'custom-search',
        input: value,
        sourceId: 'custom-search',
        calls: lookup.customSearch.calls,
        timestamp: lookup.timestamp || new Date().toISOString(),
      };
      const graph = this.buildEntityGraph([lookup, customSearchResult], {
        ...(typeof options.caseId === 'string' && options.caseId.trim()
          ? { caseId: options.caseId.trim() }
          : {}),
      });
      investigation.customSearch = {
        ...lookup.customSearch,
        correlation: {
          nodes: graph.nodes,
          edges: graph.edges,
          pivots: graph.pivots,
          caseMatches: graph.caseMatches,
        },
      };
      if (options.withAi === true) {
        const narrative = await this.correlateEntities({
          entities: graph.nodes,
          connections: graph.edges,
          ...(options.timeoutMs != null
            ? { timeoutMs: options.timeoutMs }
            : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        investigation.customSearch.narrative = {
          ai: narrative.ai,
          text: narrative.text,
        };
      }
    }

    // Opt-in Brave Search dorking findings ride the result, labelled
    // "Brave Search — indexed public result", and the existing entity
    // engine correlates them the same way the Custom Search branch does:
    // the additive brave-search branch extracts the domains, handles and
    // text-scanned identifiers of the indexed result links, so they
    // co-occurrence-link (never prove) with the identifiers in the vertical
    // and case findings. The graph is deterministic and local, so it is
    // always built when the adapter ran; the local-model narration rides
    // `withAi` like every other AI attachment (heretic-policy-respecting
    // via the AI client). Additive: a result without dorking simply omits
    // the field.
    if (
      lookup.success === true &&
      lookup.braveSearch?.enabled === true &&
      Array.isArray(lookup.braveSearch.calls)
    ) {
      const braveSearchResult = {
        type: 'brave-search',
        input: value,
        sourceId: 'brave-search',
        calls: lookup.braveSearch.calls,
        timestamp: lookup.timestamp || new Date().toISOString(),
      };
      const graph = this.buildEntityGraph([lookup, braveSearchResult], {
        ...(typeof options.caseId === 'string' && options.caseId.trim()
          ? { caseId: options.caseId.trim() }
          : {}),
      });
      investigation.braveSearch = {
        ...lookup.braveSearch,
        correlation: {
          nodes: graph.nodes,
          edges: graph.edges,
          pivots: graph.pivots,
          caseMatches: graph.caseMatches,
        },
      };
      if (options.withAi === true) {
        const narrative = await this.correlateEntities({
          entities: graph.nodes,
          connections: graph.edges,
          ...(options.timeoutMs != null
            ? { timeoutMs: options.timeoutMs }
            : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        investigation.braveSearch.narrative = {
          ai: narrative.ai,
          text: narrative.text,
        };
      }
    }

    // Opt-in Shodan/Censys recon findings ride the result, labelled
    // "Shodan — internet-connected device data" / "Censys — internet-wide
    // scan data", and the existing entity engine correlates them through
    // the additive infrastructure branches: the recorded hostnames and IP
    // addresses become correlatable entities (infrastructure adjacency,
    // never attribution). The graph is deterministic and local, so it is
    // always built when the adapters ran. DELIBERATELY NO AI NARRATION:
    // these are infrastructure facts about internet-connected devices —
    // never people data — and a model narrative over them could drift into
    // identity language the honesty rules forbid; the deterministic graph
    // (whose reasons already say "never attribution") is the whole story.
    // Additive: a result without recon simply omits the field.
    if (
      lookup.success === true &&
      lookup.shodan?.enabled === true &&
      Array.isArray(lookup.shodan.calls)
    ) {
      const shodanResult = {
        type: 'shodan',
        input: value,
        sourceId: 'shodan',
        calls: lookup.shodan.calls,
        timestamp: lookup.timestamp || new Date().toISOString(),
      };
      const graph = this.buildEntityGraph([lookup, shodanResult], {
        ...(typeof options.caseId === 'string' && options.caseId.trim()
          ? { caseId: options.caseId.trim() }
          : {}),
      });
      investigation.shodan = {
        ...lookup.shodan,
        correlation: {
          nodes: graph.nodes,
          edges: graph.edges,
          pivots: graph.pivots,
          caseMatches: graph.caseMatches,
        },
      };
    }
    if (
      lookup.success === true &&
      lookup.censys?.enabled === true &&
      Array.isArray(lookup.censys.calls)
    ) {
      const censysResult = {
        type: 'censys',
        input: value,
        sourceId: 'censys',
        calls: lookup.censys.calls,
        timestamp: lookup.timestamp || new Date().toISOString(),
      };
      const graph = this.buildEntityGraph([lookup, censysResult], {
        ...(typeof options.caseId === 'string' && options.caseId.trim()
          ? { caseId: options.caseId.trim() }
          : {}),
      });
      investigation.censys = {
        ...lookup.censys,
        correlation: {
          nodes: graph.nodes,
          edges: graph.edges,
          pivots: graph.pivots,
          caseMatches: graph.caseMatches,
        },
      };
    }

    // The investigation's own findings and correlation graph persist into
    // the case they ran under — the _savePhoneOSINTToCase discipline from
    // b7d4fe5df — so a reload re-displays them when the case is selected
    // again. The case is the one the caller named, else the ACTIVE case;
    // with no case backends or no case, nothing is persisted (honestly).
    // Only what was actually found is stored: the findings exactly as they
    // were labelled and the graph exactly as the engine built it — one
    // case's annotation never stands under another's.
    //
    // The save is gated on correlation (correlationGate.js): before the
    // annotation is written, the engine correlates the run's entities
    // against the case's EXISTING stored data, and the verdict rides the
    // result (`investigation.caseCorrelation`) — the workbench surfaces
    // the possible correlations, or the honest not-added reason. A finding
    // with no evidence-backed correlation to the case's data is NOT added
    // to the case; the result still carries its findings and the honest
    // note. The bar is the persisted gate setting (any-evidence default).
    if (
      investigation.success === true &&
      options.saveToCase !== false &&
      this.annotationPersistence &&
      this.caseManager
    ) {
      const caseId =
        (typeof options.caseId === 'string' && options.caseId.trim()) ||
        this.caseManager.getActiveCaseId?.() ||
        null;
      if (caseId && this.caseManager.getCase(caseId)) {
        const caseCorrelation = evaluateCaseCorrelation({
          lookup,
          caseId,
          caseManager: this.caseManager,
          annotationPersistence: this.annotationPersistence,
        });
        investigation.caseCorrelation = caseCorrelation;
        if (caseCorrelation.persisted) {
          await this._saveInvestigationToCase(
            caseId,
            investigation,
            caseCorrelation,
          );
        }
      }
    }

    if (options.withAi === true) {
      const aiOptions = {
        ...(options.timeoutMs != null ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      };
      const summary = await this.summarizeHits({
        kind,
        result: lookup,
        ...aiOptions,
      });
      investigation.summary = { ai: summary.ai, text: summary.text };
      const leads = await this.suggestLeads({
        kind,
        result: lookup,
        ...aiOptions,
      });
      investigation.leads = Array.isArray(leads.data?.leads)
        ? leads.data.leads
        : [];
    }

    return investigation;
  }

  /**
   * Perform a complete phone number OSINT lookup
   *
   * This is the primary method for phone number investigation.
   * It performs parsing, validation, geolocation, and optional
   * case correlation in a single call.
   *
   * @param {string} phoneNumber - Phone number to investigate
   * @param {Object} [options] - Lookup options
   * @param {string} [options.caseId] - Associate results with a case
   * @param {boolean} [options.saveToCase=true] - Save results to case annotations
   * @param {boolean} [options.forceRefresh=false] - Bypass cache and force fresh lookup
   * @returns {Promise<PhoneOSINTResult>}
   */
  async lookupPhoneNumber(phoneNumber, options = {}) {
    console.log(
      '[OSINTService] lookupPhoneNumber called with:',
      phoneNumber,
      options,
    );
    console.log('[OSINTService] this.resolver:', this.resolver);
    console.log(
      '[OSINTService] this.annotationPersistence:',
      this.annotationPersistence,
    );

    this._stats.totalLookups++;

    const result = await this.resolver.resolve({
      type: 'phone',
      value: phoneNumber,
      context: {
        caseId: options.caseId,
        forceRefresh: options.forceRefresh,
      },
    });

    console.log('[OSINTService] resolver.resolve returned:', result);

    if (result.success) {
      // Only a result actually served from cache counts as a cache hit;
      // every successful lookup is counted separately in successfulLookups.
      if (result.source === 'cache') {
        this._stats.cacheHits++;
      }
      this._stats.successfulLookups++;

      // Save to case if requested
      if (
        options.caseId &&
        options.saveToCase !== false &&
        this.annotationPersistence
      ) {
        console.log(
          '[OSINTService] Saving phone OSINT to case:',
          options.caseId,
        );
        await this._savePhoneOSINTToCase(options.caseId, phoneNumber, result);
      }
    } else {
      this._stats.failedLookups++;
    }

    console.log('[OSINTService] lookupPhoneNumber returning:', result);
    return result;
  }

  /**
   * Save phone OSINT results to a case as annotation metadata
   * @param {string} caseId - Case ID
   * @param {string} phoneNumber - Phone number that was looked up
   * @param {Object} osintResult - OSINT lookup result
   * @returns {Promise<void>}
   * @private
   */
  async _savePhoneOSINTToCase(caseId, phoneNumber, osintResult) {
    try {
      const annotationId = `osint_phone_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

      // Build OSINT metadata for storage
      const metadata = {
        type: 'phone_osint',
        phoneNumber: phoneNumber,
        parsed: osintResult.parsed,
        geolocation: osintResult.geolocation,
        carrier: osintResult.carrier,
        timestamp: osintResult.timestamp || new Date().toISOString(),
      };

      // Build extension with OSINT annotation type
      const extension = {
        caseId,
        source: 'osint',
        metadata,
        isPersistent: true,
      };

      // Persist the annotation
      if (this.annotationPersistence) {
        await this.annotationPersistence.persist(annotationId, extension);

        // Add to case if case manager available
        if (this.caseManager) {
          this.caseManager.addAnnotationToCase(caseId, annotationId);
        }
      } else {
        console.warn(
          '[OSINTService] annotationPersistence not available, skipping annotation save',
        );
      }
    } catch (error) {
      console.error(
        '[OSINTService] Failed to save phone OSINT to case:',
        error,
      );
    }
  }

  /**
   * Save one investigation's findings and correlation graph to a case as
   * annotation metadata — the same discipline as {@link
   * _savePhoneOSINTToCase}: persist the annotation, then link it to the
   * case. Only what the investigation actually produced is stored (the
   * findings exactly as they were labelled, the graph exactly as the
   * engine built it); nothing is dressed up or invented here, and a run
   * that found nothing stores nothing.
   *
   * The caller gates the save on correlation ({@link
   * evaluateCaseCorrelation}): a persisted annotation carries the gate's
   * verdict and the engine's case matches (`metadata.caseCorrelation`) as
   * its correlation evidence, so the case's re-display can inspect every
   * match's kind, confidence tier, evidence and reason.
   * @param {string} caseId - Case ID
   * @param {InvestigationResult} investigation - The facade's result
   * @param {Object} [caseCorrelation] - The gate verdict for this save
   *   ({@link evaluateCaseCorrelation}'s answer), when the save was gated
   * @returns {Promise<void>}
   * @private
   */
  async _saveInvestigationToCase(caseId, investigation, caseCorrelation) {
    try {
      const correlation =
        investigation.correlation ??
        investigation.freeSources?.correlation ??
        investigation.scrapers?.correlation ??
        null;
      const hasFindings =
        Array.isArray(investigation.findings) &&
        investigation.findings.length > 0;
      if (!hasFindings && !correlation) return;

      const annotationId = `osint_investigation_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

      // Build the investigation metadata for storage.
      const metadata = {
        type: 'osint_investigation',
        kind: investigation.kind,
        handler: investigation.handler,
        input: investigation.input,
        timestamp: investigation.timestamp || new Date().toISOString(),
        findings: Array.isArray(investigation.findings)
          ? investigation.findings
          : [],
        ...(correlation ? { correlation } : {}),
        ...(caseCorrelation
          ? {
              caseCorrelation: {
                threshold: caseCorrelation.threshold,
                outcome: caseCorrelation.outcome,
                caseHasData: caseCorrelation.caseHasData === true,
                reason: caseCorrelation.reason,
                matches: Array.isArray(caseCorrelation.matches)
                  ? caseCorrelation.matches
                  : [],
              },
            }
          : {}),
        ...(investigation.freeSources?.enabled === true
          ? { freeSource: true }
          : {}),
        ...(investigation.scrapers?.enabled === true ? { scraper: true } : {}),
      };

      // Build extension with the OSINT annotation type.
      const extension = {
        caseId,
        source: 'osint',
        metadata,
        isPersistent: true,
      };

      // Persist the annotation.
      if (this.annotationPersistence) {
        await this.annotationPersistence.persist(annotationId, extension);

        // Add to case if case manager available
        if (this.caseManager) {
          this.caseManager.addAnnotationToCase(caseId, annotationId);
        }
      } else {
        console.warn(
          '[OSINTService] annotationPersistence not available, skipping investigation save',
        );
      }
    } catch (error) {
      console.error(
        '[OSINTService] Failed to save investigation findings to case:',
        error,
      );
    }
  }

  /**
   * Correlate a phone number with existing case data
   *
   * Checks if the phone number's geolocation matches any addresses
   * or locations already in the case.
   *
   * @param {string} phoneNumber - Phone number to correlate
   * @param {string} caseId - Case ID to correlate against
   * @returns {Promise<CorrelationResult>}
   */
  async correlateWithCase(phoneNumber, caseId) {
    // Get phone OSINT data
    const phoneResult = await this.lookupPhoneNumber(phoneNumber, { caseId });

    if (!phoneResult.success || !phoneResult.geolocation) {
      return {
        success: false,
        phoneNumber,
        caseId,
        correlations: [],
        error: 'Phone lookup failed or no geolocation data',
      };
    }

    // Get case data for correlation
    const caseData = this.caseManager?.getCase(caseId);
    if (!caseData) {
      return {
        success: false,
        phoneNumber,
        caseId,
        correlations: [],
        error: 'Case not found',
      };
    }

    const correlations = [];

    // Correlate with the case's annotations that have location data. Case
    // membership is the schema's annotationIds list; the old code read a
    // nonexistent caseData.annotations, so this loop never ran and
    // correlations was always empty (audit G6).
    if (caseData.annotationIds) {
      for (const annotationId of caseData.annotationIds) {
        const annotation = this.annotationPersistence?.get(annotationId);
        if (annotation?.metadata?.geolocation) {
          const annotationLocation = annotation.metadata.geolocation;

          // Check if states match
          if (annotationLocation.state === phoneResult.geolocation.state) {
            correlations.push({
              type: 'state_match',
              annotationId,
              confidence: 'medium',
              description: `Phone number's area code is in ${phoneResult.geolocation.state}, matching this annotation's location`,
            });
          }

          // Check if cities match
          if (
            annotationLocation.city?.toLowerCase() ===
            phoneResult.geolocation.city?.toLowerCase()
          ) {
            correlations.push({
              type: 'city_match',
              annotationId,
              confidence: 'high',
              description: `Phone number is associated with ${phoneResult.geolocation.city}, matching this annotation`,
            });
          }
        }
      }
    }

    return {
      success: true,
      phoneNumber,
      caseId,
      phoneLocation: phoneResult.geolocation,
      correlations,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Discover CCTV cameras near a phone number's location
   *
   * Future implementation: Query camera database for devices
   * within a specified radius of the geolocated coordinates.
   *
   * @param {string} phoneNumber - Phone number to find cameras near
   * @param {number} [radiusMiles=5] - Search radius in miles
   * @returns {Promise<CCTVCameraResult>}
   */
  async discoverCamerasNear(phoneNumber, radiusMiles = 5) {
    const phoneResult = await this.lookupPhoneNumber(phoneNumber);

    if (!phoneResult.success || !phoneResult.geolocation) {
      return {
        success: false,
        phoneNumber,
        cameras: [],
        error: 'Phone lookup failed or no geolocation data',
      };
    }

    // Future: Query camera database
    // For now, return empty result with location info
    return {
      success: true,
      phoneNumber,
      searchLocation: {
        city: phoneResult.geolocation.city,
        state: phoneResult.geolocation.state,
        latitude: phoneResult.geolocation.latitude,
        longitude: phoneResult.geolocation.longitude,
      },
      searchRadiusMiles: radiusMiles,
      cameras: [],
      note: 'CCTV camera discovery module not yet implemented',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Format a phone number for display
   * @param {string} phoneNumber - Phone number to format
   * @param {'e164' | 'national' | 'international' | 'raw'} [format='national'] - Desired format
   * @returns {string} Formatted phone number
   */
  formatPhoneNumber(phoneNumber, format = 'national') {
    return formatPhoneNumber(phoneNumber, format);
  }

  /**
   * Get the local time for a phone number's location
   * @param {string} phoneNumber - Phone number
   * @param {Date} [date=new Date()] - Reference date
   * @returns {{ localTime: Date, timezone: string, utcOffset: number, abbreviation: string } | null}
   */
  getPhoneNumberLocalTime(phoneNumber, date = new Date()) {
    return getPhoneNumberLocalTime(phoneNumber, date);
  }

  /**
   * Find annotations that match a phone number in a case. Real matching
   * against the injected AnnotationPersistence/CaseManager backends
   * (plan Phase 3): normalized number comparisons across formats, scored
   * matches. Without backends the honest answer is an empty list.
   * @param {string} phoneNumber - Phone number to search for
   * @param {string} caseId - Case ID to search in
   * @returns {Promise<import('./osint/phone.js').PhoneMatchResult[]>}
   */
  async findPhoneMatchesInCase(phoneNumber, caseId) {
    return await findPhoneMatchesInCase(phoneNumber, caseId, {
      caseManager: this.caseManager,
      annotationPersistence: this.annotationPersistence,
    });
  }

  /**
   * Match a phone number against every case in the workspace, ranked by
   * best match score. Deterministic local matching; no matches → [].
   * @param {string} phoneNumber - Phone number to search for
   * @returns {Promise<import('./osint/phone.js').PhoneCaseMatch[]>}
   */
  async findPhoneMatchesAcrossCases(phoneNumber) {
    return await findPhoneMatchesAcrossCases(phoneNumber, {
      caseManager: this.caseManager,
      annotationPersistence: this.annotationPersistence,
    });
  }

  /**
   * Get detailed carrier information for a phone number
   * @param {string} phoneNumber - Phone number to get carrier info for
   * @returns {Promise<CarrierInfo>}
   */
  async getCarrierInfo(phoneNumber) {
    return await getCarrierInfo(phoneNumber);
  }

  /**
   * Enhanced phone number correlation with case data
   * @param {string} phoneNumber - Phone number to correlate
   * @param {string} caseId - Case ID for correlation
   * @returns {Promise<PhoneCorrelationResult>}
   */
  async correlatePhoneWithCase(phoneNumber, caseId) {
    // This would integrate with the phone module's enhanced correlation function
    // For now, returning basic implementation
    const result = await this.lookupPhoneNumber(phoneNumber, { caseId });

    if (result.success && result.parsed.isValid) {
      // Get carrier info
      const carrierInfo = await getCarrierInfo(phoneNumber);
      result.carrier = carrierInfo;

      // Find matches in case (real matching against the injected backends)
      const matches = await this.findPhoneMatchesInCase(phoneNumber, caseId);
      result.annotationMatches = matches;
    }

    return result;
  }

  /**
   * Get all annotations for a case (including phone OSINT)
   * @param {string} caseId - Case ID to query
   * @returns {Promise<Object[]>} Array of annotation data
   */
  async getAnnotationsForCase(caseId) {
    if (!this.annotationPersistence) {
      console.warn('[OSINTService] Annotation persistence not available');
      return [];
    }

    try {
      // Get all annotations from storage
      const allAnnotations = this.annotationPersistence.getAll();
      const caseAnnotations = [];

      for (const [annotationId, extension] of allAnnotations.entries()) {
        if (extension.caseId === caseId) {
          caseAnnotations.push({
            annotationId,
            ...extension,
          });
        }
      }

      return caseAnnotations;
    } catch (error) {
      console.error(
        '[OSINTService] Failed to get annotations for case:',
        error,
      );
      return [];
    }
  }

  /**
   * Get lookup statistics
   * @returns {Object} Lookup stats
   */
  getStats() {
    return {
      ...this._stats,
      cacheSize: this.cache.size(),
      cacheStats: this.cache.stats(),
    };
  }

  /**
   * Get all phone OSINT annotations for a case
   * @param {string} caseId - Case ID to query
   * @returns {Promise<Object[]>} Array of phone OSINT annotation data
   */
  async getPhoneOSINTForCase(caseId) {
    if (!this.annotationPersistence) {
      console.warn('[OSINTService] Annotation persistence not available');
      return [];
    }

    try {
      // Get all annotations from storage
      const allAnnotations = this.annotationPersistence.getAll();
      const phoneAnnotations = [];

      for (const [annotationId, extension] of allAnnotations.entries()) {
        if (
          extension.caseId === caseId &&
          extension.metadata?.type === 'phone_osint'
        ) {
          phoneAnnotations.push({
            annotationId,
            ...extension,
          });
        }
      }

      return phoneAnnotations;
    } catch (error) {
      console.error(
        '[OSINTService] Failed to get phone OSINT for case:',
        error,
      );
      return [];
    }
  }

  /**
   * Get a case's saved investigation annotations — the free-source,
   * scraper and entity-graph findings {@link investigate} persisted under
   * it (the counterpart of {@link getPhoneOSINTForCase} for the
   * correlation results). One case's findings never stand under another's:
   * the rows are filtered by the stored caseId.
   * @param {string} caseId - Case ID to query
   * @returns {Promise<Object[]>} Array of saved investigation annotations
   */
  async getInvestigationsForCase(caseId) {
    if (!this.annotationPersistence) {
      console.warn('[OSINTService] Annotation persistence not available');
      return [];
    }

    try {
      // Get all annotations from storage
      const allAnnotations = this.annotationPersistence.getAll();
      const investigationAnnotations = [];

      for (const [annotationId, extension] of allAnnotations.entries()) {
        if (
          extension.caseId === caseId &&
          extension.metadata?.type === 'osint_investigation'
        ) {
          investigationAnnotations.push({
            annotationId,
            ...extension,
          });
        }
      }

      return investigationAnnotations;
    } catch (error) {
      console.error(
        '[OSINTService] Failed to get saved investigations for case:',
        error,
      );
      return [];
    }
  }

  // ── Case-save correlation gate ──────────────────────────────────────────────

  /**
   * The persisted save-gate threshold in force: the bar an investigation's
   * correlation must reach before its finding is saved into a case. The
   * honest default is `any` — at least one evidence-backed correlation,
   * any confidence tier; `high` admits only exact identifier matches.
   * @returns {{ level: 'any' | 'high' }}
   */
  getCorrelationGate() {
    return { level: readCorrelationGateLevel() };
  }

  /**
   * Set the persisted save-gate threshold ({@link
   * getCorrelationGate}). An unknown level changes nothing and reports the
   * level actually in force (`ok: false`) — the bar is never loosened or
   * tightened by a bad write, and the answer is honest about which level
   * the next save will use.
   * @param {Object} [config]
   * @param {'any' | 'high'} [config.level]
   * @returns {{ ok: boolean, level: 'any' | 'high' }}
   */
  setCorrelationGate(config = {}) {
    const written = writeCorrelationGateLevel(config.level);
    if (!written.ok) {
      console.warn(
        `[OSINTService] Unknown correlation gate level "${String(config.level)}"; ` +
          `keeping "${written.level}".`,
      );
    }
    return written;
  }

  /**
   * Manually re-check one saved finding's correlations against its case's
   * OTHER stored data — the engine re-run on demand, never a cached claim.
   * The finding's own stored annotation is excluded: a match against
   * itself is not a correlation with the case's data. Deterministic and
   * local; a finding that is not stored in the case (or no backends)
   * reports honestly rather than inventing matches.
   * @param {string} caseId - The case the finding belongs to
   * @param {string} annotationId - The saved finding's annotation id
   * @returns {Promise<{
   *   success: boolean,
   *   caseId: string,
   *   annotationId: string,
   *   matches: object[],
   *   threshold: 'any' | 'high',
   *   error?: string,
   *   timestamp: string
   * }>}
   */
  async checkSavedFindingCorrelations(caseId, annotationId) {
    const timestamp = new Date().toISOString();
    const extension = this.annotationPersistence?.get?.(annotationId);
    if (
      !this.caseManager ||
      !this.annotationPersistence ||
      !extension ||
      extension.caseId !== caseId
    ) {
      return {
        success: false,
        caseId,
        annotationId,
        matches: [],
        threshold: readCorrelationGateLevel(),
        error: 'Saved finding not found in this case.',
        timestamp,
      };
    }
    const source = `${caseId}:${annotationId}`;
    const nodes = extractEntitiesFromAnnotation(extension, source);
    if (!nodes.length) {
      return {
        success: true,
        caseId,
        annotationId,
        matches: [],
        threshold: readCorrelationGateLevel(),
        error:
          'This finding stores no correlatable entities, so there is ' +
          "nothing to re-check against the case's data.",
        timestamp,
      };
    }
    const matches = correlateWithCaseStores(
      nodes,
      {
        caseManager: this.caseManager,
        annotationPersistence: this.annotationPersistence,
      },
      { caseId, excludeAnnotationId: annotationId },
    );
    return {
      success: true,
      caseId,
      annotationId,
      matches,
      threshold: readCorrelationGateLevel(),
      timestamp,
    };
  }

  /**
   * Clear all cached data
   */
  clearCache() {
    this.resolver.clearCache();
  }

  /**
   * Update API configuration
   * @param {Object} config - New API configuration
   */
  updateAPIConfig(config) {
    this.apiConfig = { ...this.apiConfig, ...config };
  }
}

/**
 * @typedef {Object} InvestigationFinding
 * @property {string} label - Human-readable fact name
 * @property {unknown} value - The deterministic fact itself
 */

/**
 * @typedef {Object} InvestigationResult
 * @property {'phone' | 'email' | 'ip' | 'media' | 'domain' | 'url' | 'username' | 'text'} kind - Detected input kind
 * @property {string} handler - Resolver handler the kind routed to
 * @property {string} input - The raw input as investigated (for bytes-input media, the `sha256:<hex>` content key)
 * @property {boolean} success - Whether the vertical produced a result
 * @property {'cache' | 'live'} source - Where the result came from
 * @property {boolean} stub - True when the vertical could not run the lookup (honest stub)
 * @property {InvestigationFinding[]} findings - Deterministic facts to render
 * @property {string[]} leads - Next-step hints (empty unless withAi)
 * @property {string | null} note - Honest status/error message, if any
 * @property {{ ai: boolean, text: string }} [summary] - AI summary (withAi only)
 * @property {Array<{ id: string, name: string, url: string, plausible: boolean }>} [platforms] - The bundled platform templates (username kind only): display-only URL hints, never checked
 * @property {{ nodes: object[], edges: object[], pivots: object[], caseMatches: object[] }} [correlation] - The correlation graph the engine produced (text kind only): entities, scored edges with evidence, ranked pivots and case matches
 * @property {{ enabled: true, calls: object[], note: string, correlation?: { nodes: object[], edges: object[], pivots: object[], caseMatches: object[] }, narrative?: { ai: boolean, text: string } }} [freeSources] - Opt-in free-source findings (HIBP / Gravatar / RDAP ownership), each labelled by source, with the entity graph correlating them against the vertical findings; the local-model narrative rides `withAi` (free-source kinds only, when the opt-in switch is on)
 * @property {{ enabled: true, handleChecks?: object[], peopleSearch?: object, note: string, correlation?: { nodes: object[], edges: object[], pivots: object[], caseMatches: object[] }, narrative?: { ai: boolean, text: string } }} [scrapers] - Scoped opt-in scraper findings (Phase 2): handle-existence checks ("scraped, unverified") for username kinds and/or one people-search lookup for correlation kinds, with the entity graph correlating them and the local-model narrative riding `withAi` (scraper kinds only, when the opt-in switch is on)
 * @property {Array<{ query: string, rationale: string, provenance: string }>} [suggestedDorks] - Pure-local dork suggestions for the investigated input (lead material, never proof); rendered as labelled findings rows whether or not the opt-in Custom Search adapter is on
 * @property {{ attempted: boolean, threshold: 'any' | 'high', caseHasData: boolean, outcome: string, persisted: boolean, matches: object[], reason: string }} [caseCorrelation] - The case-save gate's verdict for this run (correlationGate.js): whether correlation against the case's existing stored data was attempted, the persisted bar in force, the engine's evidence-backed case matches, and the honest reason the finding was saved or withheld
 * @property {{ enabled: true, dorks: object[], calls: object[], note: string, correlation?: { nodes: object[], edges: object[], pivots: object[], caseMatches: object[] }, narrative?: { ai: boolean, text: string } }} [customSearch] - Opt-in Google Custom Search dorking findings ("Google Custom Search — indexed public result"): the dork set, the capped Custom Search API calls, the entity graph correlating the indexed result links, and the local-model narrative riding `withAi` (when the opt-in switch is on; never google.com/search)
 * @property {{ enabled: true, dorks: object[], calls: object[], note: string, correlation?: { nodes: object[], edges: object[], pivots: object[], caseMatches: object[] }, narrative?: { ai: boolean, text: string } }} [braveSearch] - Opt-in Brave Search dorking findings ("Brave Search — indexed public result"): the dork set, the capped Brave Search API calls, the entity graph correlating the indexed result links, and the local-model narrative riding `withAi` (when the opt-in switch is on; never search.brave.com HTML)
 * @property {{ enabled: true, calls: object[], note: string, correlation?: { nodes: object[], edges: object[], pivots: object[], caseMatches: object[] } }} [shodan] - Opt-in Shodan recon findings ("Shodan — internet-connected device data"): the capped official-API call(s), the entity graph correlating the recorded hostnames/IPs as INFRASTRUCTURE entities, and no AI narration by design (infrastructure facts are never narrated as identity evidence); when the opt-in switch is on (domain/IP vertical only; never shodan.io HTML)
 * @property {{ enabled: true, calls: object[], note: string, correlation?: { nodes: object[], edges: object[], pivots: object[], caseMatches: object[] } }} [censys] - Opt-in Censys recon findings ("Censys — internet-wide scan data"): the capped official-API lookup(s), the entity graph correlating the looked-up IP/web-property domain as INFRASTRUCTURE entities, and no AI narration by design (infrastructure facts are never narrated as identity evidence); when the opt-in switch is on (domain/IP vertical only; never censys.io HTML)
 * @property {string} timestamp - ISO timestamp of the investigation
 */

/**
 * @typedef {Object} CorrelationResult
 * @property {boolean} success - Whether correlation succeeded
 * @property {string} phoneNumber - Phone number that was correlated
 * @property {string} caseId - Case ID
 * @property {GeolocationInfo} [phoneLocation] - Phone geolocation data
 * @property {Correlation[]} correlations - List of correlations found
 * @property {string} [error] - Error message if failed
 * @property {string} timestamp - ISO timestamp
 */

/**
 * @typedef {Object} Correlation
 * @property {'state_match' | 'city_match'} type - Correlation type
 * @property {string} annotationId - Related annotation ID
 * @property {'low' | 'medium' | 'high'} confidence - Confidence level
 * @property {string} description - Human-readable description
 */

/**
 * @typedef {Object} CCTVCameraResult
 * @property {boolean} success - Whether the lookup succeeded
 * @property {string} phoneNumber - Phone number searched
 * @property {GeolocationInfo} searchLocation - Location that was searched
 * @property {number} searchRadiusMiles - Search radius
 * @property {CCTVCamera[]} cameras - Found cameras
 * @property {string} [error] - Error message if failed
 * @property {string} timestamp - ISO timestamp
 */

/**
 * @typedef {Object} CCTVCamera
 * @property {string} id - Camera ID
 * @property {string} name - Camera name/description
 * @property {number} latitude - Camera latitude
 * @property {number} longitude - Camera longitude
 * @property {number} distanceMiles - Distance from search center
 * @property {'public' | 'private' | 'unknown'} accessType - Camera access type
 */

/**
 * Create a default OSINT service instance
 * @param {Object} [options] - Options to pass to constructor
 * @returns {OSINTService}
 */
export function createDefaultOSINTService(options = {}) {
  return new OSINTService(options);
}

export default {
  OSINTService,
  createDefaultOSINTService,
};
