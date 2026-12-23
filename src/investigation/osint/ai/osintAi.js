/**
 * OSINT AI task surface.
 *
 * One function per job. Each asks the local model first and, when the model
 * is absent or fails, runs a deterministic fallback built from the same
 * lookup data — the AI layer enhances, it never blocks. Callers never branch
 * on availability; they read `ai` (was the model used?) and `data`
 * (machine-readable facts) off the result.
 *
 * The fallback sentences are deterministic English assembled from result
 * fields, not t()/msg() literals: the i18n check scans for those calls only,
 * and final wording belongs to the render layer (docs/I18N.md).
 *
 * `classifyInput`'s deterministic path is a stopgap regex detector; the real
 * precedence table lands with `osintInputKind.js` (plan Phase 2) and this
 * module should defer to it once it exists.
 *
 * @module osintAi
 */

import { createLocalModelClient } from './localModelClient.js';
import {
  summarizeOsintResult,
  suggestNextLeads,
  correlateEntities as buildCorrelatePrompt,
  classifyInput as buildClassifyPrompt,
} from './prompts.js';

/**
 * @typedef {Object} AiTaskResult
 * @property {boolean} ai - True when the local model produced the text.
 * @property {string} text - Human-readable output (model or fallback).
 * @property {Object} data - Machine-readable facts behind the text.
 */

/**
 * Call the client, swallowing everything: a task must return a normalized
 * result even if the injected client misbehaves.
 * @param {{ chatCompletion: Function }} client
 * @param {{ system: string, user: string }} prompt
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, text?: string }>}
 */
async function safeChat(client, prompt, options = {}) {
  try {
    const outcome = await client.chatCompletion({
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      temperature: 0.2,
      maxTokens: 512,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    if (outcome?.ok && typeof outcome.text === 'string') {
      return { ok: true, text: outcome.text };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

// ── Deterministic fallbacks ──────────────────────────────────────────────────

/**
 * Rule-based summary of a phone lookup result, assembled from the fields
 * `resolvePhoneOSINT` produces.
 * @param {unknown} result
 * @returns {string}
 */
function describePhoneResult(result) {
  const parsed = result?.parsed ?? {};
  const number =
    parsed.e164 || parsed.national || result?.phoneNumber || 'the number';
  if (result?.error || parsed.isValid === false) {
    return `${number} did not validate: ${result?.error || parsed.note || 'unknown reason'}.`;
  }
  const sentences = [`${number} is a valid number.`];
  const geo = result?.geolocation;
  if (geo?.city && geo?.state) {
    sentences.push(
      `Area code ${geo.areaCode} maps to ${geo.city}, ${geo.state}.`,
    );
  } else if (parsed.location?.city && parsed.location?.state) {
    sentences.push(
      `Area code ${parsed.areaCode} maps to ${parsed.location.city}, ${parsed.location.state}.`,
    );
  }
  const carrierType = result?.carrier?.type || parsed.carrierType;
  if (carrierType) {
    sentences.push(`Estimated carrier type: ${carrierType}.`);
  }
  if (result?.tollFree) sentences.push('The number is toll-free.');
  if (result?.premiumRate) sentences.push('The number is premium-rate.');
  return sentences.join(' ');
}

/**
 * Rule-based summary for any other result: join the scalar top-level facts,
 * or fall back to a truncated JSON sketch.
 * @param {string} kind
 * @param {unknown} result
 * @returns {string}
 */
function describeGenericResult(kind, result) {
  if (result == null || typeof result !== 'object') {
    return `No structured facts were available for the ${kind} lookup.`;
  }
  const facts = Object.entries(result)
    .filter(
      ([, value]) =>
        value == null || ['string', 'number', 'boolean'].includes(typeof value),
    )
    .slice(0, 5)
    .map(([key, value]) => `${key}: ${value}`);
  if (facts.length === 0) {
    return `The ${kind} lookup produced a structured result without scalar facts.`;
  }
  return `Lookup facts — ${facts.join('; ')}.`;
}

/**
 * @param {string} kind
 * @param {unknown} result
 * @returns {string}
 */
function describeResult(kind, result) {
  if (kind === 'phone') return describePhoneResult(result);
  return describeGenericResult(kind, result);
}

/**
 * Deterministic next-step suggestions per vertical.
 * @param {string} kind
 * @param {unknown} result
 * @returns {string[]}
 */
function deterministicLeads(kind, result) {
  if (kind === 'phone') {
    const leads = [
      'Check the local time at the area-code location before acting on the number',
      'Correlate the number against annotations in the active case',
    ];
    if (result?.geolocation?.city) {
      leads.push(
        `Review nearby infrastructure and places around ${result.geolocation.city}`,
      );
    }
    if (result?.tollFree || result?.premiumRate) {
      leads.push('Treat toll-free or premium routing as a verification lead');
    }
    leads.push('Extract related indicators from case notes');
    return leads;
  }
  return [
    'Correlate the result against the active case',
    'Extract related indicators from case notes',
    'Re-run the lookup after adding more context to the case',
  ];
}

// ── Stopgap input detection (replaced by osintInputKind.js in Phase 2) ─────

const NANP_PATTERN = /^(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}$/;
const INTERNATIONAL_PATTERN = /^\+\d{7,15}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4_PATTERN = /^(\d{1,3}\.){3}\d{1,3}$/;
const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const URL_PATTERN = /^https?:\/\/\S+$/i;
const USERNAME_PATTERN = /^@[A-Za-z0-9._]{2,32}$/;

/**
 * @param {string} value
 * @returns {boolean}
 */
function isOctetRange(value) {
  const octets = value.split('.');
  return octets.every((octet) => Number(octet) <= 255);
}

/**
 * Deterministic input-kind detection, in the plan's precedence order
 * (phone → email → domain/IP → URL → bare handle). Conservative on bare
 * handles: only `@name` counts until the real detector lands.
 * @param {unknown} input
 * @returns {'phone' | 'email' | 'ip' | 'domain' | 'url' | 'username' | 'text'}
 */
export function detectInputKind(input) {
  const value = String(input ?? '').trim();
  if (!value) return 'text';
  if (NANP_PATTERN.test(value) || INTERNATIONAL_PATTERN.test(value)) {
    return 'phone';
  }
  if (EMAIL_PATTERN.test(value)) return 'email';
  if (IPV4_PATTERN.test(value) && isOctetRange(value)) return 'ip';
  if (DOMAIN_PATTERN.test(value)) return 'domain';
  if (URL_PATTERN.test(value)) return 'url';
  if (USERNAME_PATTERN.test(value)) return 'username';
  return 'text';
}

const LABEL_ALIASES = {
  'phone number': 'phone',
  'email address': 'email',
  'domain name': 'domain',
  'ip address': 'ip',
  ipv4: 'ip',
  ipv6: 'ip',
  handle: 'username',
  website: 'url',
  url: 'url',
};

/**
 * Parse a model label into a known kind, or null when unrecognized.
 * @param {string} text
 * @returns {string | null}
 */
function parseKindLabel(text) {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/```/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();
  const first = cleaned.split(/\s+/)[0] ?? '';
  const candidate = LABEL_ALIASES[cleaned] ?? LABEL_ALIASES[first] ?? first;
  const known = ['phone', 'email', 'domain', 'ip', 'url', 'username', 'text'];
  return known.includes(candidate) ? candidate : null;
}

// ── Task functions ───────────────────────────────────────────────────────────

/**
 * Create the AI task surface over a model client.
 *
 * @param {Object} [options]
 * @param {{ chatCompletion: Function }} [options.client] - Transport wrapper
 *   (default: a client on the default Ollama endpoint).
 * @returns {{
 *   summarizeHits: (request: { kind: string, result: unknown, timeoutMs?: number, signal?: AbortSignal }) => Promise<AiTaskResult>,
 *   suggestLeads: (request: { kind: string, result: unknown, investigation?: unknown, timeoutMs?: number, signal?: AbortSignal }) => Promise<AiTaskResult>,
 *   correlateEntities: (request: { entities: unknown, connections: unknown, timeoutMs?: number, signal?: AbortSignal }) => Promise<AiTaskResult>,
 *   classifyInput: (input: unknown, options?: { timeoutMs?: number, signal?: AbortSignal }) => Promise<AiTaskResult & { kind: string }>,
 * }}
 */
export function createOsintAi({ client = createLocalModelClient() } = {}) {
  /**
   * Summarize one lookup result: model brief when available, rule-based
   * summary otherwise.
   * @param {{ kind: string, result: unknown, timeoutMs?: number, signal?: AbortSignal }} request
   * @returns {Promise<AiTaskResult>}
   */
  async function summarizeHits({ kind, result, timeoutMs, signal } = {}) {
    const data = { kind };
    const fallbackText = describeResult(kind, result);
    const outcome = await safeChat(
      client,
      summarizeOsintResult({ kind, result }),
      {
        timeoutMs,
        signal,
      },
    );
    if (outcome.ok && outcome.text.trim()) {
      return { ai: true, text: outcome.text.trim(), data };
    }
    return { ai: false, text: fallbackText, data };
  }

  /**
   * Suggest next leads: model list when available, rule-based leads
   * otherwise. Leads are returned as plain strings; the UI words them.
   * @param {{ kind: string, result: unknown, investigation?: unknown, timeoutMs?: number, signal?: AbortSignal }} request
   * @returns {Promise<AiTaskResult>}
   */
  async function suggestLeads({
    kind,
    result,
    investigation,
    timeoutMs,
    signal,
  } = {}) {
    const data = { kind };
    const fallbackLeads = deterministicLeads(kind, result);
    const outcome = await safeChat(
      client,
      suggestNextLeads({ kind, result, investigation }),
      { timeoutMs, signal },
    );
    if (outcome.ok && outcome.text.trim()) {
      const leads = outcome.text
        .split('\n')
        .map((line) => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
        .filter(Boolean);
      if (leads.length > 0) {
        return {
          ai: true,
          text: outcome.text.trim(),
          data: { ...data, leads },
        };
      }
    }
    return {
      ai: false,
      text: fallbackLeads.join('\n'),
      data: { ...data, leads: fallbackLeads },
    };
  }

  /**
   * Narrate a scored entity graph: model narrative when available, a
   * structured bullet list of connection reasons otherwise.
   * @param {{ entities: unknown, connections: unknown, timeoutMs?: number, signal?: AbortSignal }} request
   * @returns {Promise<AiTaskResult>}
   */
  async function correlateEntities({
    entities,
    connections,
    timeoutMs,
    signal,
  } = {}) {
    const connectionList = Array.isArray(connections) ? connections : [];
    const bullets = connectionList.map((connection) => {
      const confidence =
        typeof connection?.confidence === 'number'
          ? ` (confidence ${connection.confidence})`
          : '';
      return `- ${connection?.from ?? '?'} ↔ ${connection?.to ?? '?'}: ${
        connection?.reason ?? 'no reason recorded'
      }${confidence}`;
    });
    const fallbackText =
      bullets.length > 0
        ? bullets.join('\n')
        : 'No scored connections were provided for this graph.';
    const outcome = await safeChat(
      client,
      buildCorrelatePrompt({ entities, connections }),
      { timeoutMs, signal },
    );
    if (outcome.ok && outcome.text.trim()) {
      return {
        ai: true,
        text: outcome.text.trim(),
        data: { connections: connectionList },
      };
    }
    return {
      ai: false,
      text: fallbackText,
      data: { connections: connectionList },
    };
  }

  /**
   * Classify an investigator input. The model refines; deterministic regex
   * detection is the floor, so a kind is always returned.
   * @param {unknown} input
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<AiTaskResult & { kind: string }>}
   */
  async function classifyInput(input, options = {}) {
    const kind = detectInputKind(input);
    const outcome = await safeChat(
      client,
      buildClassifyPrompt({ input: String(input ?? '') }),
      options,
    );
    if (outcome.ok) {
      const label = parseKindLabel(outcome.text);
      if (label) {
        return {
          ai: true,
          kind: label,
          text: label,
          data: { deterministic: kind },
        };
      }
    }
    return { ai: false, kind, text: kind, data: {} };
  }

  return { summarizeHits, suggestLeads, correlateEntities, classifyInput };
}

/**
 * Default instance bound to the global fetch on the default Ollama endpoint.
 * Tests construct their own with a stubbed client.
 */
export const osintAi = createOsintAi();
