/**
 * Case-save correlation gate — always correlate, save only with evidence.
 *
 * The user-reported complaint this module answers: a lookup run inside a
 * case that already stored data was persisted into the case with NO
 * correlation attempt against the case's existing data. The fix lives
 * here: before an investigation is saved into a case, the engine
 * (`osint/entityGraph.js`) is run over the lookup's entities against the
 * case's stored annotations, and the finding is saved only when it has at
 * least one evidence-backed correlation to that data (the honest default),
 * or — under the raised bar — an exact identifier match.
 *
 * The gate's honesty rules (the engine's, held at the save boundary):
 * - Correlation is a HYPOTHESIS engine. Every saved match carries the
 *   engine's own evidence (kind, score, confidence, reason, the two
 *   sources it compared); nothing here invents a match or a percentage.
 * - A name-like co-mention is a low-confidence lead, never identity:
 *   "co-mention is not identity" stays true under every gate level.
 * - Scores are the engine's constants — never tuned per input. The gate
 *   only chooses between the honest confidence tiers the engine actually
 *   produces for case matches: 'high' (identical normalized identifier),
 *   'medium' (a partial phone match — trailing digits) and 'low'
 *   (name-like co-mention, a lead and never identity). The two bars sit
 *   on those tiers: `any` admits every tier, `high` admits only exact
 *   identifier matches.
 * - A case with no stored data has nothing to correlate against. The
 *   finding is then saved as the case's first data (the honest bootstrap:
 *   a case that could never receive its first finding could never start),
 *   and the result says so plainly instead of claiming a correlation.
 * - The not-saved reason is specific and honest: what the case stored,
 *   what the engine found (or did not), and which bar decided it.
 *
 * The threshold is a small persisted setting (`gev_osint_correlation_gate`)
 * with the any-evidence default, so the bar can be raised later without a
 * code change. It is never tuned per input.
 *
 * @module investigation/correlationGate
 */

import { buildEntityGraph } from './osint/entityGraph.js';

/** localStorage key holding the persisted save-gate threshold setting. */
export const CORRELATION_GATE_STORAGE_KEY = 'gev_osint_correlation_gate';

/**
 * The honest gate levels, lowest bar first. The engine's case matches
 * carry three confidence tiers — 'high' (identical normalized identifier
 * across the lookup and the case's stored data), 'medium' (a partial
 * phone match, trailing digits) and 'low' (name-like co-mention, a lead
 * and never identity) — so these two bars are the ones the data can
 * honestly support:
 * - `any`  (default): at least one evidence-backed correlation, any tier.
 * - `high`: only an exact identifier match admits the finding.
 * @type {readonly ['any', 'high']}
 */
export const CORRELATION_GATE_LEVELS = Object.freeze(['any', 'high']);

/** The default (and restored) bar: any evidence-backed correlation. */
export const DEFAULT_CORRELATION_GATE_LEVEL = 'any';

/**
 * The gate's possible verdicts. Each one maps to honest UI wording where
 * it is presented (the workbench and the case panels word them with t()):
 * - `saved-correlated`: evidence-backed correlations found; saved with them.
 * - `saved-first-finding`: the case had no stored data to correlate
 *   against; saved as the case's first data (the honest bootstrap).
 * - `not-added-no-correlation`: the case stores data, but the engine found
 *   no evidence-backed link; NOT saved.
 * - `not-added-below-threshold`: the only correlations are low-confidence
 *   co-mentions and the bar is `high`; NOT saved.
 * - `no-case`: the named case does not exist; nothing correlated, saved.
 * @type {readonly string[]}
 */
export const CASE_CORRELATION_OUTCOMES = Object.freeze([
  'saved-correlated',
  'saved-first-finding',
  'not-added-no-correlation',
  'not-added-below-threshold',
  'no-case',
]);

/**
 * Normalize a gate level: a known level rides through, anything else is
 * null (the callers fall back to the default — a bad setting never becomes
 * a stricter or looser bar than the honest one).
 * @param {unknown} value
 * @returns {'any' | 'high' | null}
 */
export function normalizeCorrelationGateLevel(value) {
  return CORRELATION_GATE_LEVELS.includes(value) ? value : null;
}

/**
 * Read the persisted gate level. Absent, unreadable or invalid storage
 * reads as the any-evidence default: the honest bar is the resting state.
 * @returns {'any' | 'high'}
 */
export function readCorrelationGateLevel() {
  try {
    const raw = localStorage.getItem(CORRELATION_GATE_STORAGE_KEY);
    if (!raw) return DEFAULT_CORRELATION_GATE_LEVEL;
    const parsed = JSON.parse(raw);
    const level =
      parsed && typeof parsed === 'object'
        ? normalizeCorrelationGateLevel(parsed.level)
        : null;
    return level ?? DEFAULT_CORRELATION_GATE_LEVEL;
  } catch {
    return DEFAULT_CORRELATION_GATE_LEVEL;
  }
}

/**
 * Persist a gate level. An invalid level changes nothing and reports the
 * level actually in force; a storage that refuses the write keeps the
 * in-memory answer honest (the level in force is re-read, never assumed).
 * @param {unknown} level
 * @returns {{ ok: boolean, level: 'any' | 'high' }}
 */
export function writeCorrelationGateLevel(level) {
  const normalized = normalizeCorrelationGateLevel(level);
  if (!normalized) {
    return { ok: false, level: readCorrelationGateLevel() };
  }
  try {
    localStorage.setItem(
      CORRELATION_GATE_STORAGE_KEY,
      JSON.stringify({ level: normalized }),
    );
    return { ok: true, level: normalized };
  } catch {
    return { ok: false, level: readCorrelationGateLevel() };
  }
}

/**
 * Attempt the correlation a save would need and decide the gate. The
 * engine runs over the lookup's entities against the case's stored
 * annotations (the Phase-3 matching discipline through
 * `buildEntityGraph`'s case integration); the verdict follows the
 * persisted bar.
 *
 * @param {Object} request
 * @param {Object} request.lookup - The raw resolver result of the run that
 *   wants to save (the engine's own input shape)
 * @param {string} request.caseId - The case the finding would save into
 * @param {import('./caseManager.js').CaseManager} request.caseManager
 * @param {import('./annotationPersistence.js').AnnotationPersistence} request.annotationPersistence
 * @returns {{
 *   attempted: boolean,
 *   threshold: 'any' | 'high',
 *   caseHasData: boolean,
 *   outcome: string,
 *   persisted: boolean,
 *   matches: object[],
 *   reason: string
 * }}
 */
export function evaluateCaseCorrelation({
  lookup,
  caseId,
  caseManager,
  annotationPersistence,
}) {
  const threshold = readCorrelationGateLevel();
  const investigationCase = caseManager?.getCase?.(caseId);
  if (!investigationCase) {
    return {
      attempted: false,
      threshold,
      caseHasData: false,
      outcome: 'no-case',
      persisted: false,
      matches: [],
      reason:
        'The case was not found, so no correlation could be attempted ' +
        'and nothing was saved.',
    };
  }

  const annotationIds = Array.isArray(investigationCase.annotationIds)
    ? investigationCase.annotationIds
    : [];
  const caseHasData = annotationIds.length > 0;

  // The honest bootstrap: a case with no stored data has nothing to
  // correlate against. The finding saves as the case's first data, and
  // the verdict says so plainly — a correlation is never claimed here.
  if (!caseHasData) {
    return {
      attempted: true,
      threshold,
      caseHasData: false,
      outcome: 'saved-first-finding',
      persisted: true,
      matches: [],
      reason:
        'The case had no stored data to correlate against — this finding ' +
        "saved as the case's first data.",
    };
  }

  // The engine's case integration: entities extracted from the lookup,
  // matched against the case's stored annotations through the injected
  // backends, scoped to this case. Without backends the honest answer is
  // an empty list — and the gate then withholds the save, because a
  // finding cannot be evidence-backed against data nobody read.
  const graph = buildEntityGraph([lookup], {
    caseStores:
      caseManager && annotationPersistence
        ? { caseManager, annotationPersistence }
        : null,
    caseId,
  });
  const matches = Array.isArray(graph.caseMatches) ? graph.caseMatches : [];

  if (!matches.length) {
    return {
      attempted: true,
      threshold,
      caseHasData: true,
      outcome: 'not-added-no-correlation',
      persisted: false,
      matches: [],
      reason:
        "The case's stored data shares no correlatable identifier with " +
        'this finding — the hypothesis engine found no evidence-backed ' +
        'link, so the finding was not added to the case.',
    };
  }

  const hasHighConfidence = matches.some(
    (match) => match?.confidence === 'high',
  );
  if (threshold === 'high' && !hasHighConfidence) {
    // The honest tier the engine actually reached: a partial phone match
    // is medium, a name-like co-mention is low. Never a dressed-up claim.
    const strongest = matches.some((match) => match?.confidence === 'medium')
      ? 'medium (a partial phone match)'
      : 'low (a name-like co-mention, which is not identity)';
    return {
      attempted: true,
      threshold,
      caseHasData: true,
      outcome: 'not-added-below-threshold',
      persisted: false,
      matches,
      reason:
        `The strongest correlation found is ${strongest}; the save gate ` +
        'is set to exact identifier matches, so the finding was not ' +
        'added to the case.',
    };
  }

  return {
    attempted: true,
    threshold,
    caseHasData: true,
    outcome: 'saved-correlated',
    persisted: true,
    matches,
    reason:
      "The engine found an evidence-backed correlation with the case's " +
      'stored data — the finding saved with its evidence.',
  };
}

export default {
  CORRELATION_GATE_STORAGE_KEY,
  CORRELATION_GATE_LEVELS,
  DEFAULT_CORRELATION_GATE_LEVEL,
  CASE_CORRELATION_OUTCOMES,
  normalizeCorrelationGateLevel,
  readCorrelationGateLevel,
  writeCorrelationGateLevel,
  evaluateCaseCorrelation,
};
