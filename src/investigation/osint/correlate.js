/**
 * Entity Correlation Vertical — Phase 4 stub.
 *
 * The facade contract exists end-to-end: the resolver routes `correlation`
 * lookups (and every free-text investigation) here, and
 * `osintService.investigate()` renders whatever this returns. Phase 4 of the
 * OSINT buildout plan (plans/osint-ai-buildout.md §3.3f) replaces this stub
 * with the real module: `buildEntityGraph`, deterministic weighted
 * `scoreConnections` and the `narrate` step over the scored subgraph.
 *
 * Until then this module is honest by construction: it reports that
 * correlation is not implemented and fabricates nothing (no entity graph, no
 * scored connections, no case matches).
 *
 * @module osint/correlate
 */

/**
 * Correlate an input's entities through the correlation vertical.
 * @param {string} input - Free-text input or correlation request
 * @returns {{
 *   success: false,
 *   type: 'correlation',
 *   stub: true,
 *   error: string,
 *   timestamp: string
 * }} Always an honest "not yet implemented" result — never invented data.
 */
export function resolveCorrelationOSINT(input) {
  return {
    success: false,
    type: 'correlation',
    stub: true,
    error:
      'Entity correlation is not yet implemented — Phase 4 of the OSINT ' +
      'buildout adds the entity graph and deterministic connection scoring.',
    timestamp: new Date().toISOString(),
  };
}

export default { resolveCorrelationOSINT };
