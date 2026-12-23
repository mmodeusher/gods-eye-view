/**
 * Prompt builders for the local-model AI layer.
 *
 * Pure functions: `{ kind, result, ... }` in, `{ system, user }` out. They
 * hold no state, touch no transport, and word nothing for the UI — the text
 * they produce is sent to the local model, not shown to an investigator, so
 * none of it goes through t()/msg() (docs/I18N.md). Every prompt demands
 * grounding: the model may only restate what the lookup produced, never
 * invent facts.
 *
 * @module prompts
 */

/** Labels the classifier may answer with (kept in sync with osintAi.js). */
export const INPUT_KINDS = Object.freeze([
  'phone',
  'email',
  'domain',
  'ip',
  'url',
  'username',
  'text',
]);

/** Cap on how much result data a single prompt carries. */
const MAX_RESULT_CHARS = 6_000;

/**
 * @param {unknown} value
 * @returns {string}
 */
function stringify(value) {
  try {
    return JSON.stringify(value ?? null, null, 2) ?? 'null';
  } catch {
    return String(value);
  }
}

/**
 * @param {string} text
 * @param {number} [max]
 * @returns {string}
 */
function truncate(text, max = MAX_RESULT_CHARS) {
  return text.length > max ? `${text.slice(0, max)}\n… (truncated)` : text;
}

/**
 * Summarize one OSINT lookup result as a 2–3 sentence brief.
 *
 * @param {Object} request
 * @param {string} request.kind - Vertical kind ('phone', 'email', …).
 * @param {unknown} request.result - The deterministic lookup result.
 * @returns {{ system: string, user: string }}
 */
export function summarizeOsintResult({ kind, result } = {}) {
  return {
    system:
      'You are an offline OSINT analyst assistant. Summarize the given ' +
      'lookup result for an investigator in 2-3 sentences. Use only facts ' +
      'present in the result; never invent details. Reply with the summary ' +
      'text only: no markdown, no headings, no preamble.',
    user:
      `Lookup kind: ${kind ?? 'unknown'}\n` +
      `Result (JSON):\n${truncate(stringify(result))}\n\n` +
      'Write the 2-3 sentence summary now.',
  };
}

/**
 * Suggest concrete next investigation steps for a result.
 *
 * @param {Object} request
 * @param {string} request.kind - Vertical kind of the result.
 * @param {unknown} request.result - The deterministic lookup result.
 * @param {unknown} [request.investigation] - Active case context, if any.
 * @returns {{ system: string, user: string }}
 */
export function suggestNextLeads({ kind, result, investigation } = {}) {
  return {
    system:
      'You are an offline OSINT analyst assistant. Suggest at most 4 ' +
      'concrete next investigation steps for the given result, as a numbered ' +
      'list with one short line per step. Base every step on the facts in ' +
      'the result or case context; never invent details. No preamble.',
    user:
      `Lookup kind: ${kind ?? 'unknown'}\n` +
      `Result (JSON):\n${truncate(stringify(result))}\n` +
      (investigation != null
        ? `Case context (JSON):\n${truncate(stringify(investigation), 2_000)}\n`
        : '') +
      'List the next steps now.',
  };
}

/**
 * Narrate how entities connect, given a scored connection list.
 *
 * @param {Object} request
 * @param {unknown} request.entities - Entity nodes of the graph.
 * @param {unknown} request.connections - Scored connections (with reasons).
 * @returns {{ system: string, user: string }}
 */
export function correlateEntities({ entities, connections } = {}) {
  return {
    system:
      'You are an offline OSINT analyst assistant. Narrate how the given ' +
      'entities connect in 2-4 sentences, using only the provided ' +
      'connections and their reasons. If the evidence is weak or sparse, ' +
      'say so plainly. Never invent relationships. Reply with the narrative ' +
      'text only.',
    user:
      `Entities (JSON):\n${truncate(stringify(entities), 3_000)}\n` +
      `Scored connections (JSON):\n${truncate(stringify(connections), 3_000)}\n\n` +
      'Write the narrative now.',
  };
}

/**
 * Ask the model to classify an investigator input into one kind label.
 * Deterministic detection normally covers this; the model is the enhancement.
 *
 * @param {Object} request
 * @param {string} request.input - Raw investigator input.
 * @returns {{ system: string, user: string }}
 */
export function classifyInput({ input } = {}) {
  return {
    system:
      'Classify the investigator input into exactly one label from this ' +
      `list: ${INPUT_KINDS.join(', ')}. Reply with the single label only: ` +
      'lowercase, no punctuation, no explanation.',
    user: `Input:\n${truncate(String(input ?? ''), 2_000)}`,
  };
}

/**
 * The standing instruction for the workbench's conversation strip: the model
 * stays an offline OSINT assistant and restates only what the investigator
 * and the local lookups have on the table. Sent to the model, never shown.
 *
 * @returns {string}
 */
export function workbenchChatSystem() {
  return (
    'You are an offline OSINT analyst assistant in an investigation ' +
    'workbench. Answer concisely, using only what the investigator and the ' +
    'local lookups have provided; never invent facts. If you do not know, ' +
    'say so plainly.'
  );
}
