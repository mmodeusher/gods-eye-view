/**
 * Local model client — the AI layer's only transport.
 *
 * Speaks the OpenAI-compatible HTTP API that every mainstream local runtime
 * exposes (Ollama `http://127.0.0.1:11434/v1`, LM Studio `:1234/v1`,
 * llama.cpp server), so one client covers all of them by changing `baseUrl`.
 * Nothing here phones home: URLs are user-configured and default to loopback.
 *
 * Every call resolves to a normalized `{ ok, text, error }` result and never
 * throws — a hung or absent local model must not break the deterministic
 * lookups that consume this layer. `fetchImpl` is injectable (the repo's
 * standard transport-stubbing idiom, see `src/tools/places.js`) so unit tests
 * need no network.
 *
 * Strings in this module are transport-level only; no user-facing copy lives
 * here (wording happens at render time, per docs/I18N.md).
 *
 * This module also owns the project-level model policy filter (see
 * {@link HERETIC_MODEL_PATTERN}): decensored "-heretic" variants are excluded
 * from listings and can never be resolved or selected here.
 *
 * @module localModelClient
 */

/** Default endpoint: Ollama's OpenAI-compatible shim. */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1';

/** Default model: a regular instruction-tuned chat model on the host. */
export const DEFAULT_MODEL = 'qwen4:latest';

/**
 * Project-level policy filter — NOT an upstream convention.
 *
 * User decision (2026-12-23): this project must never list, probe, select, or
 * use the decensored "-heretic" Ollama variants the host runs. Any model name
 * matching this pattern is excluded at every boundary of the AI layer, no
 * matter what the local runtime offers or what the persisted config says. The
 * exclusion applies to this repo only; nothing outside it (the user's Ollama
 * install, global settings) is touched.
 */
export const HERETIC_MODEL_PATTERN = /heretic/i;

/**
 * Whether a model name is excluded by the project policy filter above.
 * @param {unknown} name
 * @returns {boolean}
 */
export function isExcludedModelName(name) {
  return HERETIC_MODEL_PATTERN.test(String(name ?? ''));
}

/**
 * Resolve a requested model name against the project policy filter. A name
 * matching {@link HERETIC_MODEL_PATTERN} never resolves: the default model
 * takes its place and the reason is recorded for the caller.
 * @param {unknown} name
 * @returns {{ model: string, excluded: string | null, reason: string | null }}
 */
export function resolveModelName(name) {
  const trimmed = String(name ?? '').trim();
  if (isExcludedModelName(trimmed)) {
    return {
      model: DEFAULT_MODEL,
      excluded: trimmed,
      reason:
        `Model "${trimmed}" matches the project policy filter (decensored ` +
        `"-heretic" variants are excluded by user decision, 2026-12-23); ` +
        `falling back to the default model "${DEFAULT_MODEL}".`,
    };
  }
  return { model: trimmed || DEFAULT_MODEL, excluded: null, reason: null };
}

/** One-shot completions get a generous ceiling; cold model loads are slow. */
export const DEFAULT_CHAT_TIMEOUT_MS = 60_000;

/** Model listing is a cheap, health-shaped call and stays short. */
export const DEFAULT_LIST_TIMEOUT_MS = 5_000;

/**
 * @typedef {'timeout' | 'aborted' | 'network' | 'http' | 'invalid-response'} AiErrorCode
 * @typedef {{ code: AiErrorCode, message: string, status?: number }} AiError
 * @typedef {{ ok: boolean, text: string, error: AiError | null }} ChatResult
 * @typedef {{ ok: boolean, models: string[], error: AiError | null }} ListResult
 */

/**
 * Strip trailing slashes so `{baseUrl}/models` never double-slashes.
 * @param {string} [baseUrl]
 * @returns {string}
 */
export function normalizeBaseUrl(baseUrl) {
  return String(baseUrl ?? DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, '');
}

/**
 * Combine signals so one caller abort and the internal timeout both cancel
 * the request. Falls back to manual forwarding where `AbortSignal.any` is
 * missing (older WebViews); behaviour is identical.
 * @param {Array<AbortSignal | undefined | null>} signals
 * @returns {AbortSignal | undefined}
 */
function combineSignals(signals) {
  const usable = signals.filter(Boolean);
  if (usable.length === 0) return undefined;
  if (usable.length === 1) return usable[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(usable);
  const controller = new AbortController();
  for (const source of usable) {
    if (source.aborted) {
      controller.abort(source.reason);
      break;
    }
    source.addEventListener('abort', () => controller.abort(source.reason), {
      once: true,
    });
  }
  return controller.signal;
}

/**
 * Classify a transport failure. Caller aborts win over timeouts: if the
 * caller gave up, that is the reason, whatever else fired.
 * @param {unknown} error
 * @param {{ signal?: AbortSignal, timedOut: boolean }} context
 * @returns {AiError}
 */
function classifyFailure(error, context) {
  if (context.signal?.aborted) {
    return { code: 'aborted', message: 'Request cancelled by caller' };
  }
  if (context.timedOut) {
    return { code: 'timeout', message: 'Local model did not answer in time' };
  }
  const message =
    error instanceof Error ? error.message : String(error ?? 'unknown');
  return { code: 'network', message };
}

/**
 * Create a local-model client.
 *
 * @param {Object} [options]
 * @param {string} [options.baseUrl] - OpenAI-compatible endpoint (default
 *   Ollama). Per-call overrides win.
 * @param {string} [options.model] - Default model name.
 * @param {Function} [options.fetchImpl] - Injectable transport
 *   (`(...args) => globalThis.fetch(...args)` by default).
 * @param {number} [options.timeoutMs] - Default per-call ceiling.
 * @returns {{
 *   chatCompletion: (request: {
 *     messages: Array<{ role: string, content: string }>,
 *     model?: string,
 *     baseUrl?: string,
 *     signal?: AbortSignal,
 *     fetchImpl?: Function,
 *     temperature?: number,
 *     maxTokens?: number,
 *     timeoutMs?: number,
 *   }) => Promise<ChatResult>,
 *   listModels: (request?: {
 *     baseUrl?: string,
 *     signal?: AbortSignal,
 *     fetchImpl?: Function,
 *     timeoutMs?: number,
 *   }) => Promise<ListResult>,
 *   model: string,
 *   excludedModel: string | null,
 * }}
 */
export function createLocalModelClient({
  baseUrl = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
} = {}) {
  // Project policy filter (user decision, 2026-12-23): a configured model
  // name matching /heretic/i never resolves — the default takes its place and
  // the reason is recorded (console warning + exposed on the client).
  const policy = resolveModelName(model);
  if (policy.excluded) {
    console.warn(`[localModelClient] ${policy.reason}`);
  }
  /**
   * One-shot chat completion. Never throws; every outcome is normalized.
   * @param {Object} request
   * @param {Array<{ role: string, content: string }>} request.messages
   * @param {string} [request.model]
   * @param {string} [request.baseUrl]
   * @param {AbortSignal} [request.signal] - Caller cancellation.
   * @param {Function} [request.fetchImpl]
   * @param {number} [request.temperature]
   * @param {number} [request.maxTokens]
   * @param {number} [request.timeoutMs]
   * @returns {Promise<ChatResult>}
   */
  async function chatCompletion({
    messages,
    model: requestModel,
    baseUrl: requestBaseUrl,
    signal,
    fetchImpl: requestFetchImpl,
    temperature,
    maxTokens,
    timeoutMs: requestTimeoutMs,
  } = {}) {
    // Project policy filter: per-call overrides pass through the same
    // resolution as the configured model, so a heretic name can never be
    // selected here either — the resolved (filtered) name is used instead.
    const resolved = resolveModelName(requestModel ?? policy.model);
    if (resolved.excluded) {
      console.warn(`[localModelClient] ${resolved.reason}`);
    }
    const usedModel = resolved.model;
    const url = `${normalizeBaseUrl(requestBaseUrl ?? baseUrl)}/chat/completions`;
    const deadline = Math.max(1_000, requestTimeoutMs ?? timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadline);
    try {
      const response = await (requestFetchImpl ?? fetchImpl)(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: usedModel,
          messages: Array.isArray(messages) ? messages : [],
          ...(temperature != null ? { temperature } : {}),
          ...(maxTokens != null ? { max_tokens: maxTokens } : {}),
          stream: false,
        }),
        signal: combineSignals([signal, controller.signal]),
      });
      if (!response.ok) {
        let detail = '';
        try {
          detail = (await response.text()).slice(0, 300);
        } catch {
          /* body unreadable; status alone is enough */
        }
        return {
          ok: false,
          text: '',
          error: {
            code: 'http',
            status: response.status,
            message: `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
          },
        };
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        return {
          ok: false,
          text: '',
          error: {
            code: 'invalid-response',
            message: 'Response body was not JSON',
          },
        };
      }
      const choice = payload?.choices?.[0];
      const text = choice?.message?.content;
      if (typeof text !== 'string') {
        return {
          ok: false,
          text: '',
          error: {
            code: 'invalid-response',
            message: 'Response had no choices[0].message.content',
          },
        };
      }
      return {
        ok: true,
        text,
        model: usedModel,
        finishReason: choice?.finish_reason ?? null,
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        text: '',
        error: classifyFailure(error, {
          signal,
          timedOut: controller.signal.aborted,
        }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * List models the runtime has loaded or installed. Never throws.
   * @param {Object} [request]
   * @param {string} [request.baseUrl]
   * @param {AbortSignal} [request.signal]
   * @param {Function} [request.fetchImpl]
   * @param {number} [request.timeoutMs]
   * @returns {Promise<ListResult>}
   */
  async function listModels({
    baseUrl: requestBaseUrl,
    signal,
    fetchImpl: requestFetchImpl,
    timeoutMs: requestTimeoutMs,
  } = {}) {
    const url = `${normalizeBaseUrl(requestBaseUrl ?? baseUrl)}/models`;
    const deadline = Math.max(
      1_000,
      requestTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadline);
    try {
      const response = await (requestFetchImpl ?? fetchImpl)(url, {
        signal: combineSignals([signal, controller.signal]),
      });
      if (!response.ok) {
        return {
          ok: false,
          models: [],
          error: {
            code: 'http',
            status: response.status,
            message: `HTTP ${response.status}`,
          },
        };
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        return {
          ok: false,
          models: [],
          error: {
            code: 'invalid-response',
            message: 'Response body was not JSON',
          },
        };
      }
      // OpenAI shape ({ data: [{ id }] }) or a bare array of names.
      const entries = Array.isArray(payload) ? payload : payload?.data;
      if (!Array.isArray(entries)) {
        return {
          ok: false,
          models: [],
          error: {
            code: 'invalid-response',
            message: 'Response had no data[] array',
          },
        };
      }
      const models = entries
        .map((entry) =>
          typeof entry === 'string' ? entry : (entry?.id ?? entry?.name),
        )
        .filter((name) => typeof name === 'string' && name.length > 0)
        // Project policy filter (user decision, 2026-12-23): decensored
        // "-heretic" variants are never listed — this is the primary boundary
        // every consumer (probe, workbench chip, settings) inherits from.
        .filter((name) => !isExcludedModelName(name));
      return { ok: true, models, error: null };
    } catch (error) {
      return {
        ok: false,
        models: [],
        error: classifyFailure(error, {
          signal,
          timedOut: controller.signal.aborted,
        }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    chatCompletion,
    listModels,
    /** The model name actually in use after the project policy filter. */
    model: policy.model,
    /** The excluded configured name, when policy rejected it (else null). */
    excludedModel: policy.excluded,
  };
}
