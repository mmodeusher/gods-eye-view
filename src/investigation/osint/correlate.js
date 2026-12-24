/**
 * Entity Correlation Vertical — the glue vertical (Phase 4).
 *
 * Phase 4 of the OSINT buildout (plans/osint-ai-buildout.md §3.3f)
 * replaces the Phase 2 stub with the real module: the deterministic
 * correlation engine (`osint/entityGraph.js`) plus this facade. The
 * engine is offline-first and derives everything from the other
 * verticals' own outputs — no data files, no network, no inference
 * beyond explicit string rules.
 *
 * What `resolveCorrelationOSINT` does with free-text input:
 * - extracts the correlatable entities the text actually holds (phones,
 *   emails, handles, domains, IPs, name-like tokens),
 * - builds the deterministic graph (nodes + scored edges + ranked
 *   pivots) over that extraction,
 * - correlates against the cases' stored annotations when — and only
 *   when — case backends are injected (`context.caseStores`), reusing
 *   the Phase-3 matching discipline; without backends the case matches
 *   are honestly an empty list.
 *
 * Cache keying (osintCache.js / osintResolver.js): the resolver keys a
 * correlation lookup `correlation:<input>[:<caseId>]` and caches it for
 * the default lookup TTL (`cacheTtlForLookupType('correlation')`). The
 * graph is cheap to recompute over stored results, but a cached
 * case-integrated result can lag the cases' live state until the TTL
 * expires or `forceRefresh` is set — the caseId rides the key so
 * different cases never collide.
 *
 * Honesty rules this module holds itself to:
 * - Correlation is a HYPOTHESIS engine. Every edge carries the evidence
 *   that produced it; nothing here proves two findings describe the same
 *   person, and no account existence is ever claimed.
 * - An empty extraction is reported as an empty graph with the honest
 *   note — never a fabricated connection.
 *
 * @module osint/correlate
 */

import {
  buildEntityGraph,
  extractEntities,
  extractEntitiesFromText,
  extractEntitiesFromAnnotation,
} from './entityGraph.js';

export {
  buildEntityGraph,
  extractEntities,
  extractEntitiesFromText,
  extractEntitiesFromAnnotation,
};

/** The honest scope note every successful result carries. */
const NOTE =
  'Correlation is a hypothesis engine, not an identification engine: ' +
  'every edge carries the evidence that produced it, and a shared ' +
  'identifier suggests co-occurrence only. Nothing here proves two ' +
  'findings describe the same person, and no account existence is ever ' +
  'claimed. Case matches read the stored annotations through the ' +
  'injected case backends; with no backends they are honestly empty.';

/**
 * Correlate an input's entities through the correlation vertical.
 * @param {string} input - Free-text input or correlation request
 * @param {Object} [options]
 * @param {Object} [options.caseStores] - `{ caseManager,
 *   annotationPersistence }` from the service; absent means no case
 *   correlation (honestly empty case matches)
 * @returns {{
 *   success: boolean,
 *   type: 'correlation',
 *   input?: string,
 *   graph?: { nodes: object[], edges: object[] },
 *   pivots?: object[],
 *   caseMatches?: object[],
 *   note?: string,
 *   error?: string,
 *   timestamp: string
 * }}
 */
export function resolveCorrelationOSINT(input, options = {}) {
  const timestamp = new Date().toISOString();
  const text = String(input ?? '').trim();
  if (!text) {
    return {
      success: false,
      type: 'correlation',
      error: 'No correlation input provided.',
      timestamp,
    };
  }

  // The lookup result is fed to the engine as its own source, so the
  // extraction and the graph come from one deterministic pass.
  const lookup = {
    type: 'correlation',
    sourceId: 'input',
    input: text,
    success: true,
    timestamp,
  };
  const { nodes, edges, pivots, caseMatches } = buildEntityGraph([lookup], {
    ...(options.caseStores ? { caseStores: options.caseStores } : {}),
  });

  return {
    success: true,
    type: 'correlation',
    input: text,
    graph: { nodes, edges },
    pivots,
    caseMatches,
    note: NOTE,
    timestamp,
  };
}

export default { resolveCorrelationOSINT };
