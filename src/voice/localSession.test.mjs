// The local voice provider: the project's local AI layer as the voice brain
// and the browser's own speech as the microphone and voice. No cloud key is
// ever required, and the project policy filter (localModelClient.js) is
// consumed — never duplicated — at every boundary.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalProtocol } from './textProtocol.js';
import {
  createLocalSession,
  listLocalVoiceModels,
  readLocalVoiceConfig,
  LOCAL_VOICE_CONFIG_KEY,
} from './localSession.js';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} from '../investigation/osint/ai/localModelClient.js';
import { t } from '../i18n/index.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── The project policy filter (heretic models) ─────────────────────────────

test('the local protocol never resolves an excluded model name', () => {
  const excluded = createLocalProtocol({ model: 'qwen4-heretic:latest' });
  assert.equal(excluded.model, DEFAULT_MODEL);
  assert.equal(excluded.excludedModel, 'qwen4-heretic:latest');
  const plain = createLocalProtocol({ model: 'llama3.1:8b' });
  assert.equal(plain.model, 'llama3.1:8b');
  assert.equal(plain.excludedModel, null);
  // The default resolves to itself; nothing is excluded.
  const none = createLocalProtocol();
  assert.equal(none.model, DEFAULT_MODEL);
  assert.equal(none.excludedModel, null);
});

test('the local voice config defaults to loopback Ollama and filters the policy', () => {
  const empty = { getItem: () => null };
  const config = readLocalVoiceConfig(empty);
  assert.equal(config.baseUrl, DEFAULT_BASE_URL);
  assert.equal(config.model, DEFAULT_MODEL);
  const saved = {
    getItem: (key) =>
      key === LOCAL_VOICE_CONFIG_KEY
        ? JSON.stringify({
            baseUrl: 'http://127.0.0.1:1234/v1/',
            model: 'qwen3-heretic:8b',
          })
        : null,
  };
  const filtered = readLocalVoiceConfig(saved);
  assert.equal(filtered.baseUrl, 'http://127.0.0.1:1234/v1/');
  // The excluded persisted name never resolves: the default takes its place.
  assert.equal(filtered.model, DEFAULT_MODEL);
  // A per-caller override passes the same filter.
  const overridden = readLocalVoiceConfig(saved, { model: 'gemma4:26b' });
  assert.equal(overridden.model, 'gemma4:26b');
  const excludedOverride = readLocalVoiceConfig(empty, {
    model: 'qwen4-heretic:latest',
  });
  assert.equal(excludedOverride.model, DEFAULT_MODEL);
});

test('the local voice model list never lists an excluded model', async () => {
  const listed = await listLocalVoiceModels({
    fetchImpl: async () =>
      Response.json({
        data: [
          { id: 'qwen4:latest' },
          { id: 'qwen4-heretic:latest' },
          { id: 'qwen3-heretic:8b' },
          { id: 'llama3.1:latest' },
        ],
      }),
  });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.models, ['qwen4:latest', 'llama3.1:latest']);
});

// ── The wire ────────────────────────────────────────────────────────────────

test('the local protocol shapes the function-calling wire and drops refused patterns', () => {
  const protocol = createLocalProtocol({
    model: DEFAULT_MODEL,
    tools: [
      {
        type: 'function',
        name: 'resolve_area',
        parameters: {
          type: 'object',
          properties: {
            candidateId: {
              type: 'string',
              pattern: '^ne:(?:country|[\\p{L}]+)$',
            },
            query: { type: 'string' },
          },
        },
      },
    ],
  });
  const body = protocol.request([{ role: 'user', content: 'outline Texas' }], {
    final: false,
  });
  assert.equal(body.model, DEFAULT_MODEL);
  assert.equal(body.stream, false);
  assert.equal(body.tool_choice, undefined);
  // The nested wire shape; the Unicode-property pattern is removed (the same
  // rule the chat server applies — the property stays, the runner checks the
  // arguments against the action's own contract).
  assert.deepEqual(body.tools, [
    {
      type: 'function',
      function: {
        name: 'resolve_area',
        parameters: {
          type: 'object',
          properties: {
            candidateId: { type: 'string' },
            query: { type: 'string' },
          },
        },
      },
    },
  ]);
  // A turn's last request answers with no tools.
  const final = protocol.request([], { final: true });
  assert.equal(final.tool_choice, 'none');
  // No tools were supplied: the wire carries none.
  const bare = createLocalProtocol({ model: DEFAULT_MODEL });
  assert.equal(
    bare.request([{ role: 'user', content: 'hi' }], {}).tools,
    undefined,
  );
});

test('the local protocol decodes the raw runtime reply, pairing id-less calls', () => {
  const protocol = createLocalProtocol({ model: DEFAULT_MODEL });
  const reply = protocol.decode({
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              type: 'function',
              function: {
                name: 'fly_to_location',
                arguments: '{"query":"London"}',
              },
            },
            {
              id: 'c2',
              type: 'function',
              function: { name: 'zoom_to_globe', arguments: '{}' },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
  });
  assert.equal(reply.text, '');
  // A runtime that omits the call id still gets one, so results pair.
  assert.deepEqual(
    reply.calls.map((call) => call.id),
    ['gev-local-0', 'c2'],
  );
  assert.deepEqual(reply.calls[0].args, { query: 'London' });
  assert.equal(reply.finished, false);
  // A malformed call is refused, like the cloud wire's.
  assert.throws(() =>
    protocol.decode({
      choices: [
        {
          message: { role: 'assistant', tool_calls: [{ type: 'function' }] },
          finish_reason: 'stop',
        },
      ],
    }),
  );
  // A runtime that reports no finish reason still finished the reply.
  const quiet = protocol.decode({
    choices: [
      {
        message: { role: 'assistant', content: 'Done.' },
        finish_reason: null,
      },
    ],
  });
  assert.equal(quiet.finished, true);
  assert.equal(quiet.text, 'Done.');
});

test('the local protocol reads the runtime token report', () => {
  const protocol = createLocalProtocol({ model: DEFAULT_MODEL });
  assert.deepEqual(
    protocol.readUsage({
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    }),
    { inputTokens: 12, outputTokens: 3, totalTokens: 15 },
  );
  assert.equal(protocol.readUsage({}), null);
  assert.equal(protocol.readUsage(null), null);
});

// ── Graceful degradation ────────────────────────────────────────────────────

const absent = () => ({ probe: async () => ({ status: 'absent', models: [] }) });
const present = () => ({
  probe: async () => ({ status: 'present', models: [DEFAULT_MODEL] }),
});

test('a voice start with no local model answers an honest status, never a crash or a key demand', async () => {
  const events = [];
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: absent,
  });
  await session.start({});
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the absent runtime is reported');
  assert.equal(error.localVoice, true);
  // The status names the local runtime, never a cloud key.
  assert.equal(
    error.detail,
    t('No local model answered at {endpoint}. Start the local runtime, then try again.', {
      endpoint: DEFAULT_BASE_URL,
    }),
  );
  assert.equal(
    error.sourceDetail,
    'No local model answered at {endpoint}. Start the local runtime, then try again.',
  );
  assert.deepEqual(error.sourceParams, { endpoint: DEFAULT_BASE_URL });
  assert.doesNotMatch(error.detail, /API key|API_KEY/i);
  // Stopping the failed start is quiet and leaves nothing running.
  session.stop();
  await settle();
  assert.equal(events.at(-1).state, 'idle');
});

test('a browser without speech recognition falls back to typed commands', async () => {
  const events = [];
  const requests = [];
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    createRecognition: () => null,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return Response.json({
        choices: [
          {
            message: { role: 'assistant', content: 'Done.' },
            finish_reason: 'stop',
          },
        ],
      });
    },
  });
  await session.start({});
  const error = events.find((event) => event.state === 'error');
  assert.equal(error.localVoice, true);
  assert.equal(
    error.detail,
    t('This browser has no built-in speech recognition. Typed commands still work.'),
  );
  assert.doesNotMatch(error.detail, /API key|API_KEY/i);
  // The typed path still works on the same session: no key, no crash.
  session.stop();
  await session.start({ textOnly: true });
  assert.equal(session.sendText('Fly to London'), true);
  await settle();
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith('/chat/completions'));
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.model, DEFAULT_MODEL);
  session.stop();
});

test('a voice turn listens, commands the local brain, and speaks the reply', async () => {
  const events = [];
  const requests = [];
  const spoken = [];
  let runs = 0;
  let hooks = null;
  let started = false;
  let stopped = false;
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async (name) => {
      runs++;
      return { ok: true, action: name };
    },
    createStatus: present,
    createRecognition: (settings) => {
      hooks = settings;
      return {
        start() {
          started = true;
        },
        stop() {
          stopped = true;
        },
      };
    },
    synthesis: {
      speak: (utterance) => spoken.push(utterance),
      cancel() {},
    },
    createUtterance: (text) => ({ text }),
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      const body = JSON.parse(init.body);
      if (!body.messages.some((message) => message.role === 'tool'))
        return Response.json({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'c1',
                    type: 'function',
                    function: {
                      name: 'fly_to_location',
                      arguments: '{"query":"London"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
      return Response.json({
        choices: [
          {
            message: { role: 'assistant', content: 'Flying to London.' },
            finish_reason: 'stop',
          },
        ],
      });
    },
  });
  await session.start({});
  assert.equal(started, true, 'the browser microphone is listening');
  assert.ok(
    events.some((event) => event.state === 'listening'),
    'the session listens',
  );
  // The browser's finished transcript becomes the command.
  hooks.onFinal('Fly to London');
  await settle();
  assert.equal(requests.length, 2, 'the tool round and its answer');
  assert.ok(
    requests.every(({ url }) => url === `${DEFAULT_BASE_URL}/chat/completions`),
  );
  // No credential ever rides the request.
  assert.equal(requests[0].init.headers.Authorization, undefined);
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.model, DEFAULT_MODEL);
  assert.ok(Array.isArray(body.tools) && body.tools.length > 0);
  // The deterministic action ran (its result rode back in the second turn).
  assert.equal(runs, 1, 'the action ran once');
  // The browser's own voice reads the reply.
  assert.deepEqual(
    spoken.map((utterance) => utterance.text),
    ['Flying to London.'],
  );
  session.stop();
  assert.equal(stopped, true, 'stopping releases the microphone');
});