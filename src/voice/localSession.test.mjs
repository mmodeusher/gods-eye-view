// The local voice provider: the project's local AI layer as the voice brain,
// the local Whisper engine as the preferred ears (the browser's own speech
// as the fallback ear), and the browser's speech as the voice. No cloud key
// is ever required, and the project policy filter (localModelClient.js) is
// consumed — never duplicated — at every boundary.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalProtocol } from './textProtocol.js';
import {
  checkMicrophone,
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

// The English catalog text the session words its microphone failures with.
const MIC_DENIED_SOURCE =
  'Microphone permission was denied. Allow microphone access and try again.';
const SPEECH_SERVICE_UNAVAILABLE_SOURCE =
  "This browser's speech-recognition service is unavailable. Typed commands still work.";
// The local ears' own honest statuses.
const LOADING_LOCAL_MODEL_SOURCE =
  'Loading the local speech model. The first time downloads it; after that it is cached on this device.';
const LOCAL_EARS_UNAVAILABLE_SOURCE =
  'The local speech model could not load. Trying the browser speech recognition instead.';
const LOCAL_SPEECH_FAILED_SOURCE =
  'The local speech model stopped listening. Typed commands still work.';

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

// ── The microphone preflight ────────────────────────────────────────────────

test('checkMicrophone tells a granted, denied and absent microphone apart', async () => {
  // Granted: the browser hands the microphone over and its tracks are
  // stopped at once — the check leaves nothing listening.
  const stopped = [];
  const granted = await checkMicrophone({
    getUserMedia: async () => ({
      getTracks: () => [{ stop: () => stopped.push(true) }],
    }),
  });
  assert.equal(granted, 'granted');
  assert.deepEqual(stopped, [true]);
  // Denied: NotAllowedError is the microphone's own refusal.
  const denied = await checkMicrophone({
    getUserMedia: async () => {
      throw Object.assign(new Error('refused'), { name: 'NotAllowedError' });
    },
  });
  assert.equal(denied, 'denied');
  // No microphone: NotFoundError.
  const absent = await checkMicrophone({
    getUserMedia: async () => {
      throw Object.assign(new Error('none'), { name: 'NotFoundError' });
    },
  });
  assert.equal(absent, 'no-microphone');
  // Unverifiable: the browser has no getUserMedia to ask with.
  assert.equal(await checkMicrophone({ getUserMedia: null }), 'unknown');
  // An unreadable microphone is not claimed to be denied or absent.
  const unreadable = await checkMicrophone({
    getUserMedia: async () => {
      throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
    },
  });
  assert.equal(unreadable, 'unknown');
});

test('the microphone preflight honours the stored device choice and survives a gone one', async () => {
  const asked = [];
  const granted = await checkMicrophone({
    getUserMedia: async (constraints) => {
      asked.push(constraints?.audio?.deviceId ?? null);
      // The stored interface is gone: the browser says so with NotFoundError.
      if (constraints?.audio?.deviceId?.exact === 'iface-1')
        throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
      return { getTracks: () => [] };
    },
    deviceId: 'iface-1',
  });
  // The default input stands in for the gone device: the check is honest
  // about what works, not about which device answered.
  assert.equal(granted, 'granted');
  assert.deepEqual(asked, [{ exact: 'iface-1' }, null]);
});

test('the session passes its stored device choice to the preflight and the ears', async () => {
  const previous = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (key) =>
      key === 'gev.voice.micDevice' ? 'iface-1' : null,
    setItem: () => {},
    removeItem: () => {},
  };
  try {
    let checked = null;
    let whisperDevice = 'not-asked';
    const session = createLocalSession({
      emit: () => {},
      runAction: async () => ({ ok: true }),
      createStatus: present,
      checkMic: async (options) => {
        checked = options;
        return 'granted';
      },
      createWhisper: (deviceId) => {
        whisperDevice = deviceId;
        return null;
      },
      createRecognition: () => ({ start() {}, stop() {} }),
    });
    await session.start({});
    // The preflight and the ears are asked for the same stored device, so a
    // choice made for an external interface is honoured end to end.
    assert.deepEqual(checked, { deviceId: 'iface-1' });
    assert.equal(whisperDevice, 'iface-1');
    session.stop();
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test('a denied microphone is reported as the microphone own failure, before the speech service', async () => {
  const events = [];
  let askedRecognition = false;
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'denied',
    createRecognition: () => {
      askedRecognition = true;
      return { start() {}, stop() {} };
    },
  });
  await session.start({});
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the denied microphone is reported');
  // The honest mic-denied wording stands, and the speech service is never
  // asked after a refusal of the mic.
  assert.equal(
    error.detail,
    t('Microphone permission was denied. Allow microphone access and try again.'),
  );
  assert.equal(error.sourceDetail, MIC_DENIED_SOURCE);
  assert.equal(askedRecognition, false);
  session.stop();
});

test('a granted microphone whose speech service refuses is worded as the service failure, not the microphone', async () => {
  for (const code of ['not-allowed', 'service-not-allowed']) {
    const events = [];
    let hooks = null;
    const session = createLocalSession({
      emit: (event) => events.push(event),
      runAction: async () => ({ ok: true }),
      createStatus: present,
      checkMic: async () => 'granted',
      createRecognition: (settings) => {
        hooks = settings;
        return { start() {}, stop() {} };
      },
    });
    await session.start({});
    hooks.onError(code);
    const error = events.find((event) => event.state === 'error');
    assert.ok(error, `the ${code} refusal is reported`);
    // The microphone was verified fine a moment ago: the message names the
    // speech-recognition service and never the microphone.
    assert.equal(
      error.detail,
      t(
        "This browser's speech-recognition service is unavailable. Typed commands still work.",
      ),
    );
    assert.equal(error.sourceDetail, SPEECH_SERVICE_UNAVAILABLE_SOURCE);
    assert.doesNotMatch(error.detail, /microphone/i);
    session.stop();
  }
});

test('a missing microphone is reported before the speech service', async () => {
  const events = [];
  let askedRecognition = false;
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'no-microphone',
    createRecognition: () => {
      askedRecognition = true;
      return { start() {}, stop() {} };
    },
  });
  await session.start({});
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the missing microphone is reported');
  assert.equal(
    error.detail,
    t('No microphone was found. Connect one, or type a command.'),
  );
  assert.equal(askedRecognition, false);
  session.stop();
});

test('an unverifiable microphone keeps the honest mic wording for a refused speech service', async () => {
  // No checkMic injected: Node has no mediaDevices, so the default preflight
  // resolves 'unknown' and the session lets recognition decide for itself.
  const events = [];
  let hooks = null;
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    createRecognition: (settings) => {
      hooks = settings;
      return { start() {}, stop() {} };
    },
  });
  await session.start({});
  hooks.onError('service-not-allowed');
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the refusal is reported');
  assert.equal(
    error.detail,
    t('Microphone permission was denied. Allow microphone access and try again.'),
  );
  session.stop();
});

// ── The local ears: the Whisper engine preferred, Web Speech behind it ─────

/** A local-ears stub: the engine contract the session drives. */
function whisperStub({ ready = true } = {}) {
  const engine = {
    stopped: false,
    hooks: null,
    async ensureReady() {
      if (!ready) throw Error('the download failed');
      return { asr: async () => ({ text: '' }), device: 'webgpu' };
    },
    listen(hooks) {
      engine.hooks = hooks;
    },
    stop() {
      engine.stopped = true;
    },
  };
  return engine;
}

test('the local ears are preferred: their transcript commands the local brain', async () => {
  const events = [];
  const requests = [];
  const engine = whisperStub();
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'granted',
    createWhisper: () => engine,
    createRecognition: () => {
      throw Error(
        'the Web Speech path must not be asked while the local ears listen',
      );
    },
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
  // The loading status is shown honestly while the engine prepares.
  assert.ok(
    events.some(
      (event) =>
        event.state === 'connecting' &&
        event.sourceDetail === LOADING_LOCAL_MODEL_SOURCE,
    ),
    'the loading status is shown',
  );
  // The session listens on the local ears, never on the Web Speech path.
  assert.ok(
    events.some((event) => event.state === 'listening'),
    'the session listens',
  );
  assert.ok(engine.hooks, 'the ears are listening');
  // The finished transcript becomes the command, as recognition's did.
  engine.hooks.onFinal('Fly to London');
  await settle();
  assert.equal(requests.length, 1, 'the local brain is commanded');
  assert.ok(requests[0].url.endsWith('/chat/completions'));
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.model, DEFAULT_MODEL);
  session.stop();
  assert.equal(engine.stopped, true, 'stopping releases the local ears');
});

test('the local ears that could not load are worded, and Web Speech stands behind them', async () => {
  const events = [];
  const engine = whisperStub({ ready: false });
  let hooks = null;
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'granted',
    createWhisper: () => engine,
    createRecognition: (settings) => {
      hooks = settings;
      return { start() {}, stop() {} };
    },
  });
  await session.start({});
  // The degradation is worded honestly: the local model could not load, and
  // the browser's recognition is tried instead.
  const degraded = events.find(
    (event) => event.sourceDetail === LOCAL_EARS_UNAVAILABLE_SOURCE,
  );
  assert.ok(degraded, 'the degradation is worded');
  assert.equal(degraded.state, 'connecting');
  // The Web Speech path stands behind it and listens.
  assert.ok(hooks, 'the Web Speech path is asked');
  assert.ok(
    events.some((event) => event.state === 'listening'),
    'the session listens',
  );
  session.stop();
});

test('a dropped local ear is reported once, honestly, and typed commands stand', async () => {
  const events = [];
  const engine = whisperStub();
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'granted',
    createWhisper: () => engine,
    createRecognition: () => ({ start() {}, stop() {} }),
  });
  await session.start({});
  // Persistent runtime failure without a single result: reported once.
  engine.hooks.onError('transcription-failed');
  engine.hooks.onError('transcription-failed');
  assert.equal(
    events.filter((event) => event.state === 'error').length,
    0,
    'a dropped ear is not an error yet',
  );
  engine.hooks.onError('transcription-failed');
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the persistent failure is reported');
  assert.equal(error.detail, t(LOCAL_SPEECH_FAILED_SOURCE));
  assert.equal(error.sourceDetail, LOCAL_SPEECH_FAILED_SOURCE);
  assert.equal(engine.stopped, true, 'the ears are released');
  session.stop();
});

test('a microphone refused at local-ear capture time is the microphone own refusal', async () => {
  const events = [];
  const engine = whisperStub();
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'granted',
    createWhisper: () => engine,
    createRecognition: () => ({ start() {}, stop() {} }),
  });
  await session.start({});
  // No speech service is involved in the local ears: a capture-time refusal
  // is the microphone's own, and is worded as such.
  engine.hooks.onError('not-allowed');
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the refusal is reported');
  assert.equal(error.detail, t(MIC_DENIED_SOURCE));
  assert.equal(error.sourceDetail, MIC_DENIED_SOURCE);
  assert.equal(engine.stopped, true, 'the ears are released');
  session.stop();
});

test('a dropped microphone during local listening is worded as the microphone', async () => {
  const events = [];
  const engine = whisperStub();
  const session = createLocalSession({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    createStatus: present,
    checkMic: async () => 'granted',
    createWhisper: () => engine,
    createRecognition: () => ({ start() {}, stop() {} }),
  });
  await session.start({});
  engine.hooks.onError('audio-capture');
  const error = events.find((event) => event.state === 'error');
  assert.ok(error, 'the dropped microphone is reported');
  assert.equal(
    error.detail,
    t('No microphone was found. Connect one, or type a command.'),
  );
  assert.equal(engine.stopped, true, 'the ears are released');
  session.stop();
});