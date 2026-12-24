/**
 * AI investigation workbench owner.
 *
 * Framework-free: it owns the workbench's state (input draft, detected kind,
 * investigation results, conversation turns and the AI presence chip) and
 * publishes plain snapshots through its `publish` option; the application
 * shell connects it to the investigation store and the view renders the
 * snapshots (docs/UI-OWNERSHIP.md). It imports no Vue or Pinia.
 *
 * Every AI affordance degrades, never fails: the OSINT service's task
 * functions answer with deterministic fallbacks when no local model is
 * running, and a probe that cannot reach the endpoint reads as `unknown`
 * rather than an error. The configured model name rides in the presence
 * block beside the heretic-filtered listing, read from the service's public
 * configuration copy. Wording lives in the view; the only text stored here
 * is the chat's "no local model" note, marked with msg() for t() at render.
 *
 * @module investigationWorkbench
 */

import { msg } from '../i18n/marker.js';
import { detectInputKind } from '../investigation/osint/ai/osintAi.js';
import { workbenchChatSystem } from '../investigation/osint/ai/prompts.js';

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
   * Run one investigation: classify the input, run the phone lookup when the
   * kind supports it, and attach a summary and lead suggestions. A newer
   * request supersedes an older one; the superseded one publishes nothing.
   * @param {string} [input] - What to investigate; defaults to the draft.
   * @returns {Promise<object|null>} The result entry, or null when the
   *   request was superseded or nothing could run.
   */
  async investigate(input) {
    const value = String(input ?? '').trim() || this._state.draft.trim();
    if (!value || !this._service) return null;
    const epoch = ++this._investigationEpoch;
    this._state.investigating = true;
    this._publishNow();
    try {
      const kind = detectInputKind(value);
      const entry = {
        id: this._nextId++,
        input: value,
        kind,
        at: new Date().toISOString(),
        lookup: null,
        summary: null,
        leads: [],
      };
      if (kind === 'phone') {
        const lookup = await this._service.lookupPhoneNumber(value);
        if (epoch !== this._investigationEpoch) return null;
        entry.lookup = lookup ?? null;
        const summary = await this._service.summarizeHits({
          kind: 'phone',
          result: lookup,
        });
        if (epoch !== this._investigationEpoch) return null;
        entry.summary = summary ?? null;
        if (lookup?.success) {
          const leads = await this._service.suggestLeads({
            kind: 'phone',
            result: lookup,
          });
          if (epoch !== this._investigationEpoch) return null;
          entry.leads = Array.isArray(leads?.data?.leads)
            ? leads.data.leads
            : [];
        }
      }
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
      typeof latest?.summary?.text === 'string'
        ? latest.summary.text.trim()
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
