/**
 * AI availability probe.
 *
 * `probe()` answers one question for the UI: is a local model reachable?
 * It does so through the shared transport (`localModelClient.listModels`)
 * with a short timeout, so panels and the workbench can render a plain
 * "no local model" state instead of an error storm. Outcomes are cached
 * briefly; callers never hammer localhost.
 *
 * Model lists reported by `probe()` honor the project policy filter (see
 * `localModelClient.js`, HERETIC_MODEL_PATTERN): decensored "-heretic"
 * variants never appear here, regardless of what the runtime offers.
 *
 * Statuses:
 * - `present` — the endpoint answered with a model list (possibly empty).
 * - `absent`  — nothing answered: connection refused or timeout. The common
 *   "Ollama is not running" case.
 * - `unknown` — the endpoint answered but not as a model list (HTTP error,
 *   malformed body). Ambiguous, so it is not cached and retried sooner.
 *
 * Pure module apart from the injected transport; no user-facing copy lives
 * here (wording happens at render time, per docs/I18N.md).
 *
 * @module aiStatus
 */

import {
  createLocalModelClient,
  isExcludedModelName,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} from './localModelClient.js';

/** Probes stay short: an answer arrives locally or not at all. */
export const PROBE_TIMEOUT_MS = 4_000;

/** How long a probe outcome is reused before re-probing. */
export const PROBE_CACHE_MS = 30_000;

/**
 * @typedef {'present' | 'absent' | 'unknown'} AiPresenceStatus
 * @typedef {{ status: AiPresenceStatus, models: string[] }} AiPresence
 */

/**
 * Map a `listModels` outcome to a presence status. Pure and exported so the
 * state machine is testable without any transport.
 * @param {{ ok: boolean, models: string[], error?: { code: string } | null }} listed
 * @returns {AiPresence}
 */
export function classifyProbe(listed) {
  if (listed?.ok) {
    return {
      status: 'present',
      // Defense in depth: the transport already filters the project policy
      // exclusion (localModelClient.js, user decision 2026-12-23), but the
      // pure state machine re-filters so a raw or stubbed list can never
      // leak an excluded name into the probe's output.
      models: (listed.models ?? []).filter(
        (name) => !isExcludedModelName(name),
      ),
    };
  }
  const code = listed?.error?.code;
  if (code === 'network' || code === 'timeout' || code === 'aborted') {
    return { status: 'absent', models: [] };
  }
  return { status: 'unknown', models: [] };
}

/**
 * Create an AI-status prober.
 *
 * @param {Object} [options]
 * @param {string} [options.baseUrl] - Endpoint to probe (default Ollama).
 * @param {string} [options.model] - Default model name (unused by probing,
 *   kept so the factory mirrors the client it wraps).
 * @param {Function} [options.fetchImpl] - Injectable transport.
 * @param {number} [options.cacheMs] - Cache window for probe outcomes.
 * @param {number} [options.timeoutMs] - Per-probe ceiling.
 * @param {() => number} [options.now] - Clock, injectable for tests.
 * @returns {{
 *   probe: (request?: { force?: boolean }) => Promise<AiPresence>,
 *   reset: () => void,
 * }}
 */
export function createAiStatus({
  baseUrl = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  fetchImpl,
  cacheMs = PROBE_CACHE_MS,
  timeoutMs = PROBE_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const client = createLocalModelClient({ baseUrl, model, fetchImpl });
  /** @type {{ at: number, result: AiPresence } | null} */
  let cached = null;

  /**
   * Probe the runtime, reusing a recent answer unless `force`. Never throws.
   * @param {Object} [request]
   * @param {boolean} [request.force] - Bypass the cache.
   * @returns {Promise<AiPresence>}
   */
  async function probe({ force = false } = {}) {
    if (!force && cached && now() - cached.at < cacheMs) {
      return cached.result;
    }
    const listed = await client.listModels({ baseUrl, timeoutMs });
    const result = classifyProbe(listed);
    // `unknown` is ambiguous on purpose: do not cache it, so the next call
    // retries instead of pinning a maybe-broken endpoint for the whole window.
    if (result.status !== 'unknown') {
      cached = { at: now(), result };
    }
    return result;
  }

  /** Drop the cached outcome (e.g. after the user changes configuration). */
  function reset() {
    cached = null;
  }

  return { probe, reset };
}
