/**
 * OSINT Resolver — Router/Dispatcher
 *
 * Routes OSINT lookup requests to the appropriate domain module
 * (phone, geospatial, identity, CCTV) based on lookup type.
 * Manages cache integration and fallback chains for each lookup type.
 *
 * @module osintResolver
 */

import { resolvePhoneOSINT, parsePhoneNumber } from './osint/phone.js';
import { resolveEmailOSINT } from './osint/email.js';
import { resolveUsernameOSINT } from './osint/username.js';
import { resolveDomainOrIpOSINT } from './osint/network.js';
import { resolveMediaOSINT } from './osint/media.js';
import { resolveCorrelationOSINT } from './osint/correlate.js';
import { attachFreeSources } from './osint/freeSourceAdapter.js';
import { attachScraperFindings } from './osint/scraperAdapter.js';
import { attachCustomSearchFindings } from './osint/customSearchAdapter.js';
import { attachBraveSearchFindings } from './osint/braveSearchAdapter.js';
import { attachShodanFindings } from './osint/shodanAdapter.js';
import { attachCensysFindings } from './osint/censysAdapter.js';
import {
  createDefaultCache,
  createPhoneCacheKey,
  cacheTtlForLookupType,
} from './osintCache.js';

/**
 * OSINT Resolver class
 *
 * Central dispatcher for all OSINT lookups. Manages:
 * - Routing to appropriate domain modules
 * - Cache integration (hit/miss/set)
 * - Fallback chains when primary lookup fails
 * - Result normalization across modules
 */
export class OSINTResolver {
  /**
   * Create a new OSINT resolver
   * @param {Object} [options] - Resolver options
   * @param {OSINTCache} [options.cache] - Cache instance (creates default if not provided)
   * @param {boolean} [options.enableCache=true] - Whether to enable caching
   * @param {Object} [options.apiConfig] - Optional API configuration for external lookups
   */
  constructor(options = {}) {
    this.cache = options.cache || createDefaultCache();
    this.enableCache = options.enableCache !== false;
    this.apiConfig = options.apiConfig || {};

    // Lookup handlers map
    this._handlers = new Map();
    this._registerHandlers();
  }

  /**
   * Register default lookup handlers
   * @private
   */
  _registerHandlers() {
    this._handlers.set('phone', this._resolvePhone.bind(this));
    this._handlers.set(
      'phone-correlation',
      this._resolvePhoneCorrelation.bind(this),
    );
    this._handlers.set('geolocation', this._resolveGeolocation.bind(this));
    this._handlers.set('identity', this._resolveIdentity.bind(this));
    this._handlers.set('cctv', this._resolveCCTV.bind(this));
    // The six verticals of the OSINT buildout (plans/osint-ai-buildout.md
    // §3.2). Email, username, and domain/ip ship real offline-first
    // analysis (Phase 4); the network vertical's RDAP/DNS enrichment is
    // opt-in (decision §8 Q6). Media ships the local EXIF pipeline for
    // bytes input (filename-only references stay honest stubs);
    // correlation ships the deterministic entity-correlation engine
    // (Phase 4 — osint/entityGraph.js).
    this._handlers.set('email', this._resolveEmail.bind(this));
    this._handlers.set('username', this._resolveUsername.bind(this));
    this._handlers.set('domain', this._resolveDomainOrIp.bind(this));
    this._handlers.set('ip', this._resolveDomainOrIp.bind(this));
    this._handlers.set('media', this._resolveMedia.bind(this));
    this._handlers.set('correlation', this._resolveCorrelation.bind(this));
  }

  /**
   * Resolve an OSINT lookup
   *
   * Routes to the appropriate handler based on lookup type.
   * Checks cache first, falls back to live resolution if cache miss.
   *
   * @param {Object} params - Lookup parameters
   * @param {'phone' | 'phone-correlation' | 'geolocation' | 'identity' | 'cctv' | 'email' | 'username' | 'domain' | 'ip' | 'media' | 'correlation'} params.type - Lookup type
   * @param {string} params.value - Primary lookup value (e.g., phone number)
   * @param {Object} [params.context] - Additional context (e.g., caseId, location)
   * @returns {Promise<OSINTLookupResult>}
   */
  async resolve(params) {
    console.log('[OSINTResolver] resolve called with:', params);

    if (!params || !params.type || !params.value) {
      console.warn('[OSINTResolver] Missing required parameters:', params);
      return {
        success: false,
        type: params?.type || 'unknown',
        error: 'Missing required parameters: type, value',
      };
    }

    const handler = this._handlers.get(params.type);
    console.log(
      '[OSINTResolver] Handler for type "' + params.type + '":',
      handler,
    );

    if (!handler) {
      console.error(
        '[OSINTResolver] No handler registered for type:',
        params.type,
      );
      console.error(
        '[OSINTResolver] Available handlers:',
        Array.from(this._handlers.keys()),
      );
      return {
        success: false,
        type: params.type,
        error: `No handler registered for lookup type: ${params.type}`,
      };
    }

    // Build cache key
    const cacheKey = this._buildCacheKey(params);
    console.log('[OSINTResolver] Cache key:', cacheKey);

    // Check cache first
    if (this.enableCache) {
      const cached = this.cache.get(cacheKey);
      console.log('[OSINTResolver] Cache lookup result:', cached);
      if (cached) {
        return {
          success: true,
          type: params.type,
          source: 'cache',
          ...cached,
        };
      }
    }

    // Resolve via handler
    try {
      console.log('[OSINTResolver] Calling handler for type:', params.type);
      const result = await handler(params);
      console.log('[OSINTResolver] Handler returned:', result);

      // Cache successful results, with the TTL the lookup type deserves.
      if (result.success && this.enableCache) {
        console.log('[OSINTResolver] Caching result for key:', cacheKey);
        this.cache.set(cacheKey, result, {
          tags: [params.type, params.value],
          ttl: cacheTtlForLookupType(params.type),
        });
      }

      return result;
    } catch (error) {
      console.error(
        `[OSINTResolver] Lookup failed for type ${params.type}:`,
        error,
      );
      return {
        success: false,
        type: params.type,
        error: error.message || 'Lookup failed',
      };
    }
  }

  /**
   * Resolve phone number OSINT data
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  async _resolvePhone(params) {
    const phoneNumber = params.value;
    const context = params.context || {};

    // Parse and validate first
    const parsed = parsePhoneNumber(phoneNumber);

    if (!parsed.isValid) {
      return {
        success: false,
        type: 'phone',
        parsed,
        error: `Invalid phone number: ${parsed.note || 'Unknown format'}`,
      };
    }

    // Resolve full OSINT data
    const osintData = resolvePhoneOSINT(phoneNumber, {
      caseId: context.caseId,
    });

    const result = {
      success: true,
      type: 'phone',
      parsed,
      geolocation: osintData.geolocation,
      carrier: osintData.carrier,
      tollFree: osintData.tollFree || false,
      premiumRate: osintData.premiumRate || false,
      timestamp: osintData.timestamp,
    };

    // Opt-in free-source enrichment (HIBP breach names for the number) rides
    // the cached result: it runs only when the service reports the switch is
    // on, so the deterministic phone facts are untouched and offline
    // degradation never suppresses them.
    await attachFreeSources(result, context.freeSources);
    // Opt-in Google Custom Search dorking rides the cached result too: it
    // runs only when the service reports its switch is on, and never
    // touches google.com/search (the official Custom Search API only).
    await attachCustomSearchFindings(result, context.customSearch);
    // Opt-in Brave Search dorking rides the cached result too: it runs only
    // when the service reports its switch is on, and never touches the
    // search.brave.com HTML site (the official Brave Search API only).
    await attachBraveSearchFindings(result, context.braveSearch);
    return result;
  }

  /**
   * Resolve enhanced phone correlation with case data
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  async _resolvePhoneCorrelation(params) {
    // This would be a more complex resolution that includes case correlation
    return this._resolvePhone(params);
  }

  /**
   * Resolve geolocation data from coordinates or address
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  _resolveGeolocation(params) {
    // For now, delegate to phone area code lookup
    // Future: add address geocoding, reverse geocoding

    // If value is an area code, look it up directly
    if (/^\d{3}$/.test(params.value)) {
      const osintData = resolvePhoneOSINT(`+1${params.value}000000`);

      if (osintData.geolocation) {
        return {
          success: true,
          type: 'geolocation',
          areaCode: params.value,
          geolocation: osintData.geolocation,
          timestamp: new Date().toISOString(),
        };
      }
    }

    return {
      success: false,
      type: 'geolocation',
      error: 'Unsupported geolocation input. Use 3-digit area code.',
    };
  }

  /**
   * Resolve identity correlation data
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  _resolveIdentity(params) {
    // Identity correlation is done via case annotations
    // This handler prepares the correlation structure
    return {
      success: true,
      type: 'identity',
      status: 'pending',
      note: 'Identity correlation lives in the correlation vertical (src/investigation/osint/correlate.js, Phase 4). Use osintService.investigate() with case context.',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Resolve CCTV camera data near a location
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  _resolveCCTV(params) {
    // CCTV camera discovery is done via geospatial module
    // This handler prepares the query structure
    return {
      success: true,
      type: 'cctv',
      status: 'pending',
      note: 'CCTV discovery is not yet wired: osintService.discoverCamerasNear() returns location context only. The CCTV enrichment rides the phone and correlation verticals (Phase 4).',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Resolve an email address through the email vertical (offline-first
   * analysis, Phase 4). Opt-in free-source enrichment (HIBP breach names +
   * Gravatar profile existence) rides the cached result via
   * `context.freeSources`; the offline-first facts are untouched.
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  async _resolveEmail(params) {
    const data = resolveEmailOSINT(params.value);
    if (data.success === true) {
      await attachFreeSources(data, params.context?.freeSources);
      await attachCustomSearchFindings(data, params.context?.customSearch);
      await attachBraveSearchFindings(data, params.context?.braveSearch);
    }
    return { ...data, type: params.type };
  }

  /**
   * Resolve a username/handle through the username vertical
   * (offline-first platform templates, Phase 4). The scoped opt-in scraper
   * layer (Phase 2 — handle-existence checks over the platforms with a
   * verified existence signal) rides the cached result via
   * `context.scrapers`; the offline-first facts are untouched.
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  async _resolveUsername(params) {
    const data = resolveUsernameOSINT(params.value);
    if (data.success === true) {
      await attachScraperFindings(data, params.context?.scrapers);
      await attachCustomSearchFindings(data, params.context?.customSearch);
      await attachBraveSearchFindings(data, params.context?.braveSearch);
    }
    return { ...data, type: params.type };
  }

  /**
   * Resolve a domain, IP address or URL through the domain/IP vertical.
   * Structural validation and bundled public-suffix decomposition are real
   * and local; RDAP/DNS-over-HTTPS enrichment rides along only when the
   * service reports the opt-in network switch is on (`context.network`). The
   * opt-in free-source switch (`context.freeSources`) surfaces RDAP
   * ownership findings by reusing the existing adapter — when the network
   * vertical already made the RDAP call it is reused, never duplicated.
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  async _resolveDomainOrIp(params) {
    const data = await resolveDomainOrIpOSINT(params.value, {
      ...(params.context?.network ? { network: params.context.network } : {}),
    });
    if (data.success === true) {
      await attachFreeSources(data, params.context?.freeSources);
      await attachCustomSearchFindings(data, params.context?.customSearch);
      await attachBraveSearchFindings(data, params.context?.braveSearch);
      // Opt-in Shodan/Censys recon rides the domain/IP vertical only, and
      // only when the service reports each switch is on: both speak their
      // official JSON APIs (never HTML) and surface INFRASTRUCTURE facts —
      // never people data, never identity evidence.
      await attachShodanFindings(data, params.context?.shodan);
      await attachCensysFindings(data, params.context?.censys);
    }
    return { ...data, type: params.type };
  }

  /**
   * Resolve media through the media vertical. Bytes-input references
   * (context.media) run the local EXIF pipeline; a bare filename
   * reference is an honest stub.
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  _resolveMedia(params) {
    const media = params.context?.media;
    const data = resolveMediaOSINT(params.value, {
      ...(media ? { bytes: media.bytes, name: media.name } : {}),
    });
    return { ...data, type: params.type };
  }

  /**
   * Resolve free-text entity correlation through the correlation vertical
   * (Phase 4 — real deterministic engine). The injected case backends ride
   * `context.caseStores` so the graph can correlate against the cases'
   * stored annotations; absent backends mean honestly empty case matches.
   * The scoped opt-in scraper layer (Phase 2 — ONE people-search lookup for
   * the first name-like token, never bulk) rides the cached result via
   * `context.scrapers`.
   * @param {Object} params - Lookup parameters
   * @returns {Promise<OSINTLookupResult>}
   * @private
   */
  async _resolveCorrelation(params) {
    const data = resolveCorrelationOSINT(params.value, {
      ...(params.context?.caseStores
        ? { caseStores: params.context.caseStores }
        : {}),
    });
    if (data.success === true) {
      await attachScraperFindings(data, params.context?.scrapers);
      await attachCustomSearchFindings(data, params.context?.customSearch);
      await attachBraveSearchFindings(data, params.context?.braveSearch);
    }
    return { ...data, type: params.type };
  }

  /**
   * Build a cache key for a lookup
   * @param {Object} params - Lookup parameters
   * @returns {string} Cache key
   * @private
   */
  _buildCacheKey(params) {
    const context = params.context || {};
    const contextStr = context.caseId ? `:${context.caseId}` : '';
    return `${params.type}:${params.value}${contextStr}`;
  }

  /**
   * Clear the cache
   */
  clearCache() {
    this.cache.clear();
  }

  /**
   * Get cache statistics
   * @returns {Object} Cache stats
   */
  getCacheStats() {
    return this.cache.stats();
  }

  /**
   * Register a custom lookup handler
   * @param {string} type - Lookup type
   * @param {Function} handler - Handler function (params) => Promise<OSINTLookupResult>
   */
  registerHandler(type, handler) {
    this._handlers.set(type, handler);
  }

  /**
   * Remove a lookup handler
   * @param {string} type - Lookup type to remove
   */
  unregisterHandler(type) {
    this._handlers.delete(type);
  }
}

/**
 * @typedef {Object} OSINTLookupResult
 * @property {boolean} success - Whether the lookup succeeded
 * @property {string} type - Lookup type
 * @property {string} [source] - Result source ('cache' | 'live' | 'partial')
 * @property {string} [error] - Error message if failed
 * @property {PhoneParseResult} [parsed] - Phone parsing result
 * @property {GeolocationInfo} [geolocation] - Geolocation data
 * @property {CarrierInfo} [carrier] - Carrier info
 * @property {boolean} [tollFree] - If number is toll-free
 * @property {boolean} [premiumRate] - If number is premium rate
 * @property {string} [timestamp] - ISO timestamp of result
 */

/**
 * Create a default OSINT resolver instance
 * @param {Object} [options] - Options to pass to constructor
 * @returns {OSINTResolver}
 */
export function createDefaultResolver(options = {}) {
  return new OSINTResolver(options);
}

export default {
  OSINTResolver,
  createDefaultResolver,
};
