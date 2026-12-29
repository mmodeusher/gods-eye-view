import { resolveModelName } from '../investigation/osint/ai/localModelClient.js';

// The OpenAI-style tool wire: each result is a tool message paired by the
// call's id. The local provider speaks the same wire (decoded raw), so both
// entries share these helpers.
const openAiResults = (pairs) =>
  pairs.map(({ call, result }) => ({
    role: 'tool',
    tool_call_id: call.id,
    content: JSON.stringify(result),
  }));
const compactOpenAiResult = (item, maxBytes) => {
  if (item.role !== 'tool') return item;
  let result;
  try {
    result = JSON.parse(item.content);
  } catch {
    result = { ok: false, error: 'Tool result could not be read' };
  }
  return {
    ...item,
    content: JSON.stringify(boundedToolResult(result, maxBytes)),
  };
};

/** Only the wire format differs; the UI and action lifetime use one text loop. */
export const textProtocols = {
  gemini: {
    endpoint: '/api/gemini/chat',
    keyEnv: 'GEMINI_API_KEY',
    user: (text) => ({ role: 'user', parts: [{ text }] }),
    note: (text) => ({ role: 'model', parts: [{ text }] }),
    isUser: (item) =>
      item.role === 'user' &&
      item.parts.some((part) => typeof part.text === 'string'),
    request: (contents, { final } = {}) => ({
      contents,
      ...(final ? { final: true } : {}),
    }),
    decode(data) {
      const content = data?.content;
      if (
        content?.role !== 'model' ||
        !Array.isArray(content.parts) ||
        !content.parts.length ||
        content.parts.length > 32
      )
        throw Error('Invalid response');
      return {
        content,
        text: content.parts
          .filter((part) => typeof part.text === 'string' && !part.thought)
          .map((part) => part.text)
          .join(''),
        calls: content.parts
          .filter((part) => part.functionCall)
          .map((part) => part.functionCall),
        finished: data.finishReason === 'STOP',
      };
    },
    results: (pairs) => [
      {
        role: 'user',
        parts: pairs.map(({ call, result }) => ({
          functionResponse: {
            name: call.name,
            ...(call.id ? { id: call.id } : {}),
            response: result,
          },
        })),
      },
    ],
    compactResult: (item, maxBytes) =>
      item.role === 'user' && item.parts.some((part) => part.functionResponse)
        ? {
            ...item,
            parts: item.parts.map((part) =>
              part.functionResponse
                ? {
                    ...part,
                    functionResponse: {
                      ...part.functionResponse,
                      response: boundedToolResult(
                        part.functionResponse.response,
                        maxBytes,
                      ),
                    },
                  }
                : part,
            ),
          }
        : item,
  },
  openai: {
    endpoint: '/api/openai/chat',
    keyEnv: 'OPENAI_API_KEY',
    user: (content) => ({ role: 'user', content }),
    note: (content) => ({ role: 'assistant', content }),
    isUser: (item) => item.role === 'user',
    request: (messages, { final } = {}) => ({
      messages,
      ...(final ? { final: true } : {}),
    }),
    decode(data) {
      const content = data?.content;
      if (
        content?.role !== 'assistant' ||
        (content.content != null && typeof content.content !== 'string') ||
        (content.tool_calls !== undefined && !Array.isArray(content.tool_calls))
      )
        throw Error('Invalid response');
      return {
        content,
        text: content.content || '',
        calls: (content.tool_calls || []).map((call) => {
          let args;
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            /* Server supplies the paired validation error. */
          }
          return { id: call.id, name: call.function.name, args };
        }),
        finished: data.finishReason === 'stop',
      };
    },
    results: openAiResults,
    compactResult: compactOpenAiResult,
  },
};

export const emptyTextUsage = () => ({
  requests: 0,
  reportedRequests: 0,
  unknownRequests: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  reasoningTokens: 0,
  cachedInputTokens: 0,
});
export function addTextUsage(total, usage) {
  total.requests++;
  if (
    !usage ||
    !['inputTokens', 'outputTokens', 'totalTokens'].every(
      (key) => Number.isSafeInteger(usage[key]) && usage[key] >= 0,
    )
  ) {
    total.unknownRequests++;
    return;
  }
  total.reportedRequests++;
  for (const key of [
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'reasoningTokens',
    'cachedInputTokens',
  ]) {
    if (Number.isSafeInteger(usage[key]) && usage[key] >= 0)
      total[key] += usage[key];
  }
}

/** A value's size as UTF-8 JSON. */
export const jsonBytes = (value) =>
  new TextEncoder().encode(JSON.stringify(value)).length;
// Adapted from Darren Dignam's GEV COMMAND (#976): reduce values, never cut JSON.
// Byte limits also cover multibyte strings; success/failure and the say line survive.
export const TEXT_TOOL_MAX_BYTES = 12_000;
export function boundedToolResult(result, maxBytes = TEXT_TOOL_MAX_BYTES) {
  let value;
  try {
    value = JSON.parse(JSON.stringify(result ?? { ok: false }));
  } catch {
    return { ok: false, error: 'Tool result could not be serialized' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    value = { ok: false, value };
  if (jsonBytes(value) <= maxBytes) return value;
  const essential = new Set([
    'ok',
    'action',
    'error',
    'say',
    'partial',
    'scopeLabel',
    'count',
    'reason',
    'responseGuidance',
  ]);
  value.truncated = true;
  const fitted = fitRows(value, maxBytes);
  if (fitted) return fitted;
  for (const key of Object.keys(value)
    .filter((key) => !essential.has(key) && key !== 'truncated')
    .sort((a, b) => jsonBytes(value[b]) - jsonBytes(value[a]))) {
    value[key] = '[omitted oversized field]';
    if (jsonBytes(value) <= maxBytes) return value;
  }
  // Preserve the action outcome while explicitly omitting oversized details.
  return {
    ok: value.ok === true,
    truncated: true,
    partial: true,
    error: 'Detailed tool result exceeded the response limit',
  };
}

// The function-calling wire's nested tool shape. A schema `pattern` using a
// Unicode property class (`\p{L}`) is removed — the same rule the chat server
// applies (server/providers/openai/chat.js): every argument is still checked
// against the action's own contract before the tool runs, so the model loses
// a hint, not a rule.
function openAiTools(tools) {
  const withoutPatterns = (schema) => {
    if (Array.isArray(schema)) return schema.map(withoutPatterns);
    if (!schema || typeof schema !== 'object') return schema;
    return Object.fromEntries(
      Object.entries(schema)
        .filter(
          ([key, value]) =>
            !(
              key === 'pattern' &&
              typeof value === 'string' &&
              /\\[pP]\{/.test(value)
            ),
        )
        .map(([key, value]) => [key, withoutPatterns(value)]),
    );
  };
  return (Array.isArray(tools) ? tools : []).map(
    ({ name, description, parameters }) => ({
      type: 'function',
      function: {
        name,
        ...(typeof description === 'string' && description
          ? { description }
          : {}),
        parameters: withoutPatterns(parameters),
      },
    }),
  );
}

/**
 * The local provider's protocol: the OpenAI-compatible wire a local runtime
 * speaks (Ollama `/v1`, LM Studio, llama.cpp server), decoded raw — no cloud
 * server sits between the browser and the runtime, and no API key is needed.
 *
 * The model name passes the project policy filter (localModelClient.js,
 * HERETIC_MODEL_PATTERN) like every other consumer of the model list: an
 * excluded name never resolves, the default takes its place and the reason is
 * recorded (console warning + `excludedModel`), so the voice brain can never
 * select a decensored variant the project excludes.
 *
 * `tools` arrive prebuilt (createActionTools()); they are shaped for the
 * function-calling wire here. Model-facing text stays English, like speech.js.
 *
 * @param {Object} [options]
 * @param {string} [options.model] - Configured model name (policy-filtered).
 * @param {Array} [options.tools] - Function tools from createActionTools().
 * @returns {Object} A textChat protocol: request/decode/results plus the
 *   resolved `model` and `excludedModel`.
 */
export function createLocalProtocol({ model, tools = [] } = {}) {
  const policy = resolveModelName(model);
  if (policy.excluded) {
    console.warn(`[localProtocol] ${policy.reason}`);
  }
  const wireTools = openAiTools(tools);
  return {
    // The local runtime needs no credential; the API-key error branches never
    // name an env var for this protocol.
    keyEnv: null,
    user: (content) => ({ role: 'user', content }),
    note: (content) => ({ role: 'assistant', content }),
    isUser: (item) => item.role === 'user',
    request: (messages, { final } = {}) => ({
      model: policy.model,
      messages,
      stream: false,
      ...(wireTools.length ? { tools: wireTools } : {}),
      // A turn's last request, past its tool limit, answers with no tools.
      ...(final ? { tool_choice: 'none' } : {}),
    }),
    decode(data) {
      const choice = data?.choices?.[0];
      const content = choice?.message;
      if (
        content?.role !== 'assistant' ||
        (content.content != null && typeof content.content !== 'string') ||
        (content.tool_calls !== undefined &&
          !Array.isArray(content.tool_calls)) ||
        (content.tool_calls ?? []).some(
          (call) => typeof call?.function?.name !== 'string',
        )
      )
        throw Error('Invalid response');
      return {
        content,
        text: content.content || '',
        // A runtime that omits the call id still gets one, so every result
        // the turn answers is paired (tool_call_id) like the cloud wire's.
        calls: (content.tool_calls || []).map((call, index) => {
          let args;
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            /* The runner validates the paired arguments. */
          }
          return {
            id:
              typeof call.id === 'string' && call.id
                ? call.id
                : `gev-local-${index}`,
            name: call.function.name,
            args,
          };
        }),
        // A runtime that reports no finish reason still finished the reply.
        finished:
          choice.finish_reason === 'stop' || choice.finish_reason == null,
      };
    },
    results: openAiResults,
    compactResult: compactOpenAiResult,
    // The runtime's token report, in the usage shape addTextUsage reads.
    readUsage(data) {
      const usage = data?.usage;
      if (!usage || typeof usage !== 'object') return null;
      return {
        inputTokens: usage.prompt_tokens,
        outputTokens: usage.completion_tokens,
        totalTokens: usage.total_tokens,
      };
    },
    /** The model name actually in use after the project policy filter. */
    model: policy.model,
    /** The excluded configured name, when policy rejected it (else null). */
    excludedModel: policy.excluded,
  };
}

/**
 * A list result (`data.rows`, as capRows builds it) with the most rows from
 * the start that fit, saying so in `data.truncated` and `data.returned`, so the
 * rest of `data` (the total, the view) is not lost to the list's size. Null
 * when there are no rows, or the result is over the limit even without them.
 */
function fitRows(value, maxBytes) {
  const { data } = value;
  if (!data || typeof data !== 'object' || !Array.isArray(data.rows))
    return null;
  const keeping = (count) => ({
    ...value,
    data: {
      ...data,
      ...(data.returned === undefined ? {} : { returned: count }),
      truncated: true,
      rows: data.rows.slice(0, count),
    },
  });
  // All of them is over the limit: that is why the result is being reduced.
  let kept = -1;
  for (let low = 0, high = data.rows.length - 1; low <= high;) {
    const middle = (low + high) >> 1;
    if (jsonBytes(keeping(middle)) <= maxBytes) {
      kept = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return kept < 0 ? null : keeping(kept);
}
