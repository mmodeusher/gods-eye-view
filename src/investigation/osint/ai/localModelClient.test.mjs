import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createLocalModelClient,
  normalizeBaseUrl,
  isExcludedModelName,
  resolveModelName,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} from './localModelClient.js';

function chatResponse(content, { finishReason = 'stop' } = {}) {
  return Response.json({
    choices: [{ message: { role: 'assistant', content }, finish_reason: finishReason }],
  });
}

/** A fetch stub that hangs until its signal aborts, like a stalled model. */
function hangUntilAborted() {
  return (url, { signal }) =>
    new Promise((resolve, reject) => {
      const fail = () =>
        reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      if (signal?.aborted) return fail();
      signal?.addEventListener('abort', fail, { once: true });
    });
}

test('chat completion posts to the default Ollama endpoint with the default model', async () => {
  const seen = [];
  const client = createLocalModelClient({
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return chatResponse('Austin is the city.');
    },
  });
  const result = await client.chatCompletion({
    messages: [{ role: 'user', content: 'Summarize this.' }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'Austin is the city.');
  assert.equal(result.error, null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, DEFAULT_MODEL);
  assert.equal(body.model, 'qwen4:latest');
  assert.equal(body.stream, false);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Summarize this.' }]);
});

test('per-call baseUrl and model overrides reach the request (LM Studio shape)', async () => {
  const seen = [];
  const client = createLocalModelClient({
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return chatResponse('ok');
    },
  });
  const result = await client.chatCompletion({
    messages: [{ role: 'user', content: 'hi' }],
    baseUrl: 'http://127.0.0.1:1234/v1/',
    model: 'llama3.1:8b',
    temperature: 0.2,
    maxTokens: 256,
  });
  assert.equal(result.ok, true);
  assert.equal(seen[0].url, 'http://127.0.0.1:1234/v1/chat/completions');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, 'llama3.1:8b');
  assert.equal(body.temperature, 0.2);
  assert.equal(body.max_tokens, 256);
});

test('normalizeBaseUrl strips trailing slashes and defaults to loopback', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:11434/v1///'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeBaseUrl(), 'http://127.0.0.1:11434/v1');
});

test('HTTP failures are normalized, not thrown', async () => {
  const client = createLocalModelClient({
    fetchImpl: async () => new Response('model not found', { status: 404 }),
  });
  const result = await client.chatCompletion({ messages: [] });
  assert.equal(result.ok, false);
  assert.equal(result.text, '');
  assert.equal(result.error.code, 'http');
  assert.equal(result.error.status, 404);
  assert.match(result.error.message, /HTTP 404/);
});

test('a stalled model times out and is classified as such', async () => {
  const client = createLocalModelClient({
    timeoutMs: 1, // clamped up to the 1s floor; the timer still fires
    fetchImpl: hangUntilAborted(),
  });
  const result = await client.chatCompletion({ messages: [] });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'timeout');
});

test('a caller abort is classified as aborted, winning over the timeout', async () => {
  const controller = new AbortController();
  controller.abort();
  const client = createLocalModelClient({
    fetchImpl: (url, init) =>
      init.signal?.aborted
        ? Promise.reject(
            Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
          )
        : chatResponse('never'),
  });
  const result = await client.chatCompletion({ messages: [], signal: controller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'aborted');
});

test('connection failures are classified as network errors', async () => {
  const client = createLocalModelClient({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const result = await client.chatCompletion({ messages: [] });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'network');
  assert.match(result.error.message, /Failed to fetch/);
});

test('malformed and empty responses are invalid-response, never thrown', async () => {
  const notJson = createLocalModelClient({
    fetchImpl: async () => new Response('<html>nope</html>', { status: 200 }),
  });
  const first = await notJson.chatCompletion({ messages: [] });
  assert.equal(first.error.code, 'invalid-response');

  const noChoices = createLocalModelClient({
    fetchImpl: async () => Response.json({ choices: [] }),
  });
  const second = await noChoices.chatCompletion({ messages: [] });
  assert.equal(second.error.code, 'invalid-response');
});

test('listModels reads the OpenAI shape and a bare array', async () => {
  const seen = [];
  const client = createLocalModelClient({
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      if (seen.length === 1) {
        return Response.json({ data: [{ id: 'qwen4:latest' }, { id: 'llama3.1:8b' }] });
      }
      return Response.json(['qwen4:latest']);
    },
  });
  const openAiShape = await client.listModels();
  assert.equal(openAiShape.ok, true);
  assert.deepEqual(openAiShape.models, ['qwen4:latest', 'llama3.1:8b']);
  assert.equal(openAiShape.error, null);
  assert.equal(seen[0].url, `${DEFAULT_BASE_URL}/models`);

  const bareArray = await client.listModels({ baseUrl: 'http://127.0.0.1:1234/v1' });
  assert.deepEqual(bareArray.models, ['qwen4:latest']);
});

test('listModels failures are normalized', async () => {
  const refused = createLocalModelClient({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const first = await refused.listModels();
  assert.equal(first.ok, false);
  assert.deepEqual(first.models, []);
  assert.equal(first.error.code, 'network');

  const httpError = createLocalModelClient({
    fetchImpl: async () => new Response('nope', { status: 500 }),
  });
  const second = await httpError.listModels();
  assert.equal(second.error.code, 'http');
  assert.equal(second.error.status, 500);
});

// ── Project policy filter: decensored "-heretic" variants ────────────────────
// User decision (2026-12-23): the app must never list, probe, select, or use
// a heretic model, regardless of what the local runtime offers or what the
// config says. These tests pin that boundary.

test('the policy filter matches heretic names case-insensitively', () => {
  assert.equal(isExcludedModelName('qwen4-heretic:latest'), true);
  assert.equal(isExcludedModelName('QWEN3-HERETIC:8b'), true);
  assert.equal(isExcludedModelName('qwen4:latest'), false);
  assert.equal(isExcludedModelName('llama3.1:8b'), false);
  assert.equal(isExcludedModelName(''), false);

  const excluded = resolveModelName('qwen3-heretic:8b');
  assert.equal(excluded.model, DEFAULT_MODEL);
  assert.equal(excluded.excluded, 'qwen3-heretic:8b');
  assert.match(excluded.reason, /heretic/i);

  const kept = resolveModelName('llama3.1:8b');
  assert.equal(kept.model, 'llama3.1:8b');
  assert.equal(kept.excluded, null);
  assert.equal(kept.reason, null);
});

test('listModels excludes heretic models from the OpenAI shape', async () => {
  const client = createLocalModelClient({
    fetchImpl: async () =>
      Response.json({
        data: [
          { id: 'qwen4:latest' },
          { id: 'qwen4-heretic:latest' },
          { id: 'llama3.1:8b' },
          { id: 'QWEN3-HERETIC:8b' },
        ],
      }),
  });
  const listed = await client.listModels();
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.models, ['qwen4:latest', 'llama3.1:8b']);
  for (const name of listed.models) {
    assert.doesNotMatch(name, /heretic/i);
  }
});

test('listModels excludes heretic models from a bare array too', async () => {
  const client = createLocalModelClient({
    fetchImpl: async () => Response.json(['qwen3-heretic:8b', 'qwen4:latest']),
  });
  const listed = await client.listModels();
  assert.deepEqual(listed.models, ['qwen4:latest']);
});

test('a configured heretic model name falls back to the default and records why', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const seen = [];
    const client = createLocalModelClient({
      model: 'qwen4-heretic:latest',
      fetchImpl: async (url, init) => {
        seen.push(JSON.parse(init.body));
        return chatResponse('ok');
      },
    });
    assert.equal(client.model, DEFAULT_MODEL);
    assert.equal(client.excludedModel, 'qwen4-heretic:latest');
    const result = await client.chatCompletion({
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(result.ok, true);
    assert.equal(seen[0].model, DEFAULT_MODEL);
    assert.ok(
      warnings.some((w) => /heretic/i.test(w)),
      'the exclusion reason is recorded',
    );
  } finally {
    console.warn = original;
  }
});

test('a per-call heretic model override falls back to the default', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const seen = [];
    const client = createLocalModelClient({
      fetchImpl: async (url, init) => {
        seen.push(JSON.parse(init.body));
        return chatResponse('ok');
      },
    });
    const result = await client.chatCompletion({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'qwen3-heretic:8b',
    });
    assert.equal(result.ok, true);
    assert.equal(seen[0].model, DEFAULT_MODEL);
    assert.ok(
      warnings.some((w) => /heretic/i.test(w)),
      'the exclusion reason is recorded',
    );
  } finally {
    console.warn = original;
  }
});
