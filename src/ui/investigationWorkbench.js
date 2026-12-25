/**
 * AI investigation workbench owner.
 *
 * Framework-free: it owns the workbench's state (input draft, detected kind,
 * investigation results, conversation turns, the AI presence chip and the
 * opt-in network switch) and publishes plain snapshots through its `publish`
 * option; the application shell connects it to the investigation store and
 * the view renders the snapshots (docs/UI-OWNERSHIP.md). It imports no Vue
 * or Pinia.
 *
 * Every investigation runs through the service facade's `investigate()` —
 * the universal six-vertical entry that detects the input's kind, routes it
 * to the matching vertical, caches the result and attaches the AI summary
 * and lead suggestions with `withAi`, the same attachment the phone-only
 * path this replaces made by hand. A bytes-input media reference
 * (`{ name, bytes }`) routes straight to the media vertical.
 *
 * Every AI affordance degrades, never fails: the OSINT service's task
 * functions answer with deterministic fallbacks when no local model is
 * running, and a probe that cannot reach the endpoint reads as `unknown`
 * rather than an error. The configured model name rides in the presence
 * block beside the heretic-filtered listing, read from the service's public
 * configuration copy. The network switch reads the service's opt-in
 * configuration and turns it through `configureNetwork`. Wording lives in
 * the view; the only text stored here is the chat's "no local model" note,
 * marked with msg() for t() at render.
 *
 * @module investigationWorkbench
 */

import { msg } from '../i18n/marker.js';
import { detectInputKind } from '../investigation/osint/ai/osintAi.js';
import { workbenchChatSystem } from '../investigation/osint/ai/prompts.js';
import {
  HIBP_SOURCE_LABEL,
  GRAVATAR_EXISTS_LABEL,
  GRAVATAR_LOOKUP_LABEL,
  GRAVATAR_MISS_LABEL,
  RDAP_SOURCE_LABEL,
} from '../investigation/osint/freeSourceAdapter.js';
import {
  PEOPLE_SEARCH_ROW_LABEL,
  SCRAPED_UNVERIFIED_LABEL,
} from '../investigation/osint/scraperAdapter.js';
import {
  FREE_SOURCE_LIMITS_LABEL,
  SCRAPER_SCOPE_LABEL,
  SCRAPER_LIMITS_LABEL,
} from '../investigation/osintService.js';

/** How many investigation results the stream keeps, newest first. */
const RESULT_LIMIT = 10;

/** How many conversation turns the chat strip keeps, oldest first. */
const CHAT_TURN_LIMIT = 20;

/**
 * How much of one result's summary the chat context carries. The prompts
 * layer caps its own context the same way (prompts.js), so a long result
 * stream stays within reasonable token limits.
 */
const CONTEXT_SUMMARY_CHARS = 2_000;

/**
 * The note the chat answers with when the local model does not answer.
 * Stored as msg() English; the view words it with t().
 */
const CHAT_UNAVAILABLE_NOTE = msg(
  'No local model is running — start Ollama, or point the AI layer at another OpenAI-compatible endpoint, and try again.',
);

/** The presence statuses the chip understands (aiStatus.js). */
const AI_STATUSES = new Set(['present', 'absent', 'unknown']);

/**
 * Read the model name the AI layer is configured with, from the service's
 * public configuration copy. The service resolves the name through the
 * project policy filter (osintService.js), so a configured "-heretic" name
 * never reaches the panel; a service that exposes no configuration — or one
 * that throws — reads as null and the panel simply omits the name.
 * @param {object|null} service
 * @returns {string|null}
 */
function readConfiguredModel(service) {
  try {
    const config = service?.getAiConfig?.();
    const model = typeof config?.model === 'string' ? config.model.trim() : '';
    return model || null;
  } catch {
    return null;
  }
}

/**
 * Read the opt-in network configuration from the service, honestly: a
 * service that exposes none — or throws — reads as off, the resting state
 * the adapter is built with (osintService.js `configureNetwork`: absent
 * storage means disabled).
 * @param {object|null} service
 * @returns {{ enabled: boolean }}
 */
function readNetworkStatus(service) {
  try {
    const status = service?.getNetworkStatus?.();
    return { enabled: status?.enabled === true };
  } catch {
    return { enabled: false };
  }
}

/**
 * The name a bytes-input result entry shows: the file's name when it has
 * one, otherwise the content key the facade keyed the analysis by — the
 * honest name of an unnamed byte blob.
 * @param {{ name?: string }} input - The bytes input the investigator picked
 * @param {object|null} result - The facade's investigation result
 * @returns {string|null}
 */
function mediaEntryName(input, result) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  return name || (typeof result?.input === 'string' ? result.input : null);
}

// The source-labelled finding rows the service produces (osintService.js
// describeFindings + the adapters' exported labels). This owner sits in the
// same boundary group as the service, so it may read the labels; the view
// may not (docs/UI-OWNERSHIP.md). The owner groups the findings by the
// layer that produced them and publishes the groups — the labels are the
// single source of truth, imported rather than re-derived — so the
// free-source and scraper rows read apart from the deterministic facts,
// and the honest limits and scope rows stay visible inside their group.
const FREE_SOURCE_FINDING_LABELS = new Set([
  HIBP_SOURCE_LABEL,
  GRAVATAR_EXISTS_LABEL,
  GRAVATAR_LOOKUP_LABEL,
  GRAVATAR_MISS_LABEL,
  RDAP_SOURCE_LABEL,
  FREE_SOURCE_LIMITS_LABEL,
]);

const SCRAPER_FINDING_LABELS = new Set([
  PEOPLE_SEARCH_ROW_LABEL,
  SCRAPER_SCOPE_LABEL,
  SCRAPER_LIMITS_LABEL,
]);

/**
 * The findings as the published groups carry them: the deterministic facts
 * first (no heading — they are the vertical's own rows), then the opt-in
 * free-source rows, then the scoped scraper rows, each under its heading
 * stored as msg() English (the view words it with t() at render,
 * docs/I18N.md). A row whose label belongs to a layer only leaves the core
 * group when that layer actually ran — a result without free sources or
 * scrapers renders every row as before. Only what the run actually
 * produced is grouped; nothing is invented or re-worded here.
 * @param {object|null} result - The facade's investigation result
 * @returns {Array<{ origin: string|null, heading: string|null, findings: object[] }>}
 */
export function findingSectionsOf(result) {
  const core = [];
  const freeSource = [];
  const scraper = [];
  for (const finding of result?.findings ?? []) {
    const label = typeof finding?.label === 'string' ? finding.label : '';
    if (
      result?.freeSources?.enabled === true &&
      FREE_SOURCE_FINDING_LABELS.has(label)
    ) {
      freeSource.push(finding);
    } else if (
      result?.scrapers?.enabled === true &&
      (SCRAPER_FINDING_LABELS.has(label) ||
        label.endsWith(`— ${SCRAPED_UNVERIFIED_LABEL}`))
    ) {
      scraper.push(finding);
    } else {
      core.push(finding);
    }
  }
  const sections = [];
  if (core.length) {
    sections.push({ origin: null, heading: null, findings: core });
  }
  if (freeSource.length) {
    sections.push({
      origin: 'free-source',
      heading: msg('Free-source findings'),
      findings: freeSource,
    });
  }
  if (scraper.length) {
    sections.push({
      origin: 'scraper',
      heading: msg('Scraper findings'),
      findings: scraper,
    });
  }
  return sections;
}

export class InvestigationWorkbench {
  /**
   * @param {Object} options
   * @param {object} [options.osintService] - The OSINT service facade whose
   *   lookup and AI task functions this workbench drives.
   * @param {(view: object) => void} [options.publish] - Receives each
   *   published snapshot; the store connects it.
   */
  constructor({ osintService = null, publish } = {}) {
    this._service = osintService;
    this._publish = typeof publish === 'function' ? publish : () => {};
    this._investigationEpoch = 0;
    this._chatEpoch = 0;
    this._nextId = 1;
    this._state = {
      draft: '',
      kind: null,
      investigating: false,
      results: [],
      turns: [],
      chatting: false,
      network: readNetworkStatus(osintService),
      aiStatus: {
        status: 'unknown',
        models: [],
        model: readConfiguredModel(osintService),
      },
    };
    this._publishNow();
    // Probe on connect so the chip shows a state at once. The probe is total
    // (it never throws) and its outcome is cached, so this cannot stall the
    // page or hammer localhost.
    this.refreshAiStatus();
  }

  /**
   * The presented snapshot: plain data, safe to hand to a store.
   * @returns {object}
   */
  snapshot() {
    return {
      draft: this._state.draft,
      kind: this._state.kind,
      investigating: this._state.investigating,
      results: this._state.results,
      turns: this._state.turns,
      chatting: this._state.chatting,
      network: { enabled: this._state.network.enabled === true },
      aiStatus: {
        status: this._state.aiStatus.status,
        models: [...this._state.aiStatus.models],
        model: this._state.aiStatus.model ?? null,
      },
    };
  }

  _publishNow() {
    this._publish(this.snapshot());
  }

  /**
   * The investigator's draft input; the detected kind rides along so the
   * view can badge it before anything runs.
   * @param {string} value
   */
  setDraft(value) {
    this._state.draft = String(value ?? '');
    this._state.kind = this._state.draft.trim()
      ? detectInputKind(this._state.draft)
      : null;
    this._publishNow();
  }

  /**
   * Refresh the presence chip from the service's probe, and re-read the
   * configured model name beside it. A probe that throws reads as `unknown`;
   * the chip never errors.
   * @returns {Promise<object>} The published presence, for tests.
   */
  async refreshAiStatus() {
    if (this._service?.getAiStatus) {
      try {
        const presence = await this._service.getAiStatus();
        if (presence && typeof presence === 'object') {
          this._state.aiStatus = {
            status: AI_STATUSES.has(presence.status)
              ? presence.status
              : 'unknown',
            models: Array.isArray(presence.models) ? presence.models : [],
            model: readConfiguredModel(this._service),
          };
        }
      } catch {
        this._state.aiStatus = {
          status: 'unknown',
          models: [],
          model: readConfiguredModel(this._service),
        };
      }
    }
    this._publishNow();
    return this._state.aiStatus;
  }

  /**
   * Run one investigation through the service facade: the facade detects
   * the input's kind, routes it to the matching vertical, caches the result
   * and — with `withAi` — attaches the AI summary and lead suggestions, the
   * attachment the phone-only path this replaces made by hand. A bytes-input
   * media reference (`{ name, bytes }`) routes straight to the media
   * vertical. A newer request supersedes an older one; the superseded one
   * publishes nothing.
   * @param {string | { name?: string, bytes: ArrayBuffer | Uint8Array }} [input] -
   *   What to investigate; defaults to the draft.
   * @returns {Promise<object|null>} The result entry, or null when the
   *   request was superseded or nothing could run.
   */
  async investigate(input) {
    // A bytes-input media reference is an object ({ name, bytes }); the
    // string classifier cannot see it, so the facade routes it to media.
    const bytesInput = input != null && typeof input === 'object';
    const value = bytesInput
      ? input
      : String(input ?? '').trim() || this._state.draft.trim();
    if (!value || !this._service?.investigate) return null;
    const epoch = ++this._investigationEpoch;
    this._state.investigating = true;
    this._publishNow();
    try {
      const result = await this._service.investigate(value, { withAi: true });
      if (epoch !== this._investigationEpoch) return null;
      const entry = {
        id: this._nextId++,
        input: bytesInput ? mediaEntryName(input, result) : value,
        kind: result?.kind ?? null,
        at: new Date().toISOString(),
        result: result ?? null,
        // The findings grouped by the layer that produced them (this owner
        // reads the service's source labels; the view may not), published
        // so the view renders source-labelled rows apart from the
        // deterministic facts without importing the service itself.
        findingGroups: result ? findingSectionsOf(result) : [],
      };
      this._state.results = [entry, ...this._state.results].slice(
        0,
        RESULT_LIMIT,
      );
      return entry;
    } finally {
      if (epoch === this._investigationEpoch) {
        this._state.investigating = false;
        this._publishNow();
      }
    }
  }

  /**
   * Turn the opt-in network adapter on or off through the service
   * (`configureNetwork`), then publish the state the service reports. A
   * service that cannot record the choice keeps the state it already has —
   * the switch never shows a change that was not applied.
   * @param {boolean} enabled
   * @returns {Promise<{ enabled: boolean }>} The published state, for tests.
   */
  async setNetworkEnabled(enabled) {
    if (this._service?.configureNetwork) {
      try {
        const status = await this._service.configureNetwork({
          enabled: enabled === true,
        });
        this._state.network = { enabled: status?.enabled === true };
      } catch {
        /* the service keeps its own state; the published one follows it */
      }
    }
    this._publishNow();
    return this._state.network;
  }

  /**
   * The investigation context one chat turn carries: the investigator's
   * draft, the detected kind, and the latest result's summary — the facts
   * already on the table, so the local model knows what is being
   * investigated instead of answering that it has no context. The summary
   * rides capped at CONTEXT_SUMMARY_CHARS, the same cap the prompts layer
   * puts on its own context. This only adds what the panel already knows; it
   * never instructs invention, so the no-fabrication contract in the
   * standing instruction (workbenchChatSystem) and prompts.js stands.
   * @returns {string} '' when there is no context yet
   */
  _investigationContext() {
    const lines = [];
    const draft = this._state.draft.trim();
    if (draft) {
      lines.push(`Investigator input: ${draft}`);
      if (this._state.kind) lines.push(`Detected kind: ${this._state.kind}`);
    }
    const latest = this._state.results[0];
    const summary =
      typeof latest?.result?.summary?.text === 'string'
        ? latest.result.summary.text.trim()
        : '';
    if (summary) {
      const capped =
        summary.length > CONTEXT_SUMMARY_CHARS
          ? `${summary.slice(0, CONTEXT_SUMMARY_CHARS)}\n… (truncated)`
          : summary;
      lines.push(`Latest result summary:\n${capped}`);
    }
    if (!lines.length) return '';
    return `Current investigation context:\n${lines.join('\n')}`;
  }

  /**
   * One bounded conversation turn with the local model. Fallback notes stay
   * out of what the model is sent, so it never reads its own unavailability
   * back as conversation. The turn also carries the current investigation
   * context (see _investigationContext) beside the standing instruction.
   * @param {string} message
   * @returns {Promise<object|null>} The assistant turn, or null when the
   *   request was superseded or nothing could run.
   */
  async sendChat(message) {
    const text = String(message ?? '').trim();
    if (!text || !this._service?.chat) return null;
    const epoch = ++this._chatEpoch;
    this._state.turns = [
      ...this._state.turns,
      { id: this._nextId++, role: 'user', text },
    ].slice(-CHAT_TURN_LIMIT);
    this._state.chatting = true;
    this._publishNow();
    try {
      const standing = workbenchChatSystem();
      const context = this._investigationContext();
      const messages = [
        {
          role: 'system',
          content: context ? `${standing}\n\n${context}` : standing,
        },
        ...this._state.turns
          .filter((turn) => turn.role === 'user' || turn.ai !== false)
          .map(({ role, text: content }) => ({ role, content })),
      ];
      const outcome = await this._service.chat({ messages });
      if (epoch !== this._chatEpoch) return null;
      const answered =
        outcome?.ok && typeof outcome.text === 'string'
          ? outcome.text.trim()
          : '';
      const turn = answered
        ? { id: this._nextId++, role: 'assistant', text: answered, ai: true }
        : {
            id: this._nextId++,
            role: 'assistant',
            text: CHAT_UNAVAILABLE_NOTE,
            ai: false,
          };
      this._state.turns = [...this._state.turns, turn].slice(-CHAT_TURN_LIMIT);
      return turn;
    } finally {
      if (epoch === this._chatEpoch) {
        this._state.chatting = false;
        this._publishNow();
      }
    }
  }
}
