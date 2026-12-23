import assert from 'node:assert/strict';
import test from 'node:test';

import { createAiStatus, classifyProbe } from './aiStatus.js';

const modelsPayload = {
  data: [{ id: 'qwen4:latest' }, { id: 'llama3.1:8b' }],
};

function hangUntilAborted() {
  return (url, { signal }) =>
    new Promise((resolve, reject) => {
      const fail = () =>
        reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      if (signal?.aborted) return fail();
      signal?.addEventListener('abort', fail, { once: true });
    });
}

test('classifyProbe maps transport outcomes to presence statuses', () => {
  assert.deepEqual(classifyProbe({ ok: true, models: ['qwen4:latest'], error: null }), {
    status: 'present',
    models: ['qwen4:latest'],
  });
  assert.deepEqual(classifyProbe({ ok: true, models: [], error: null }), {
    status: 'present',
    models: [],
  });
  assert.equal(classifyProbe({ ok: false, models: [], error: { code: 'network' } }).status, 'absent');
  assert.equal(classifyProbe({ ok: false, models: [], error: { code: 'timeout' } }).status, 'absent');
  assert.equal(classifyProbe({ ok: false, models: [], error: { code: 'http' } }).status, 'unknown');
  assert.equal(
    classifyProbe({ ok: false, models: [], error: { code: 'invalid-response' } }).status,
    'unknown',
  );
});

test('probe reports present with the model list', async () => {
  const seen = [];
  const status = createAiStatus({
    fetchImpl: async (url) => {
      seen.push(String(url));
      return Response.json(modelsPayload);
    },
  });
  const result = await status.probe();
  assert.deepEqual(result, {
    status: 'present',
    models: ['qwen4:latest', 'llama3.1:8b'],
  });
  assert.equal(seen[0], 'http://127.0.0.1:11434/v1/models');
});

test('probe reports absent when nothing answers', async () => {
  const status = createAiStatus({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const result = await status.probe();
  assert.deepEqual(result, { status: 'absent', models: [] });
});

test('probe reports absent on a stalled endpoint', async () => {
  const status = createAiStatus({
    timeoutMs: 1, // clamped to the 1s floor
    fetchImpl: hangUntilAborted(),
  });
  const result = await status.probe();
  assert.deepEqual(result, { status: 'absent', models: [] });
});

test('probe reports unknown when the endpoint answers wrongly', async () => {
  const status = createAiStatus({
    fetchImpl: async () => new Response('nope', { status: 500 }),
  });
  const result = await status.probe();
  assert.deepEqual(result, { status: 'unknown', models: [] });
});

test('probe outcomes are cached briefly and re-probed after the window', async () => {
  let calls = 0;
  let clock = 0;
  const status = createAiStatus({
    cacheMs: 1_000,
    now: () => clock,
    fetchImpl: async () => {
      calls += 1;
      return Response.json(modelsPayload);
    },
  });
  await status.probe();
  await status.probe();
  assert.equal(calls, 1, 'second probe within the cache window is free');
  clock = 1_500;
  await status.probe();
  assert.equal(calls, 2, 'probe re-runs once the cache window passes');
});

test('force bypasses the cache and reset drops it', async () => {
  let calls = 0;
  const status = createAiStatus({
    fetchImpl: async () => {
      calls += 1;
      return Response.json(modelsPayload);
    },
  });
  await status.probe();
  await status.probe({ force: true });
  assert.equal(calls, 2);
  status.reset();
  await status.probe();
  assert.equal(calls, 3);
});

test('unknown outcomes are not cached, so they retry immediately', async () => {
  let calls = 0;
  const status = createAiStatus({
    fetchImpl: async () => {
      calls += 1;
      return new Response('nope', { status: 500 });
    },
  });
  await status.probe();
  await status.probe();
  assert.equal(calls, 2, 'ambiguous outcomes must not be pinned for the cache window');
});

// ── Project policy filter: decensored "-heretic" variants ────────────────────
// User decision (2026-12-23): heretic models must never appear in the probe's
// reported list, regardless of what the runtime offers.

test('probe excludes heretic models from the reported list', async () => {
  const status = createAiStatus({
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
  const result = await status.probe();
  assert.equal(result.status, 'present');
  assert.deepEqual(result.models, ['qwen4:latest', 'llama3.1:8b']);
  for (const name of result.models) {
    assert.doesNotMatch(name, /heretic/i);
  }
});

test('classifyProbe re-filters heretic names from a raw list', () => {
  const presence = classifyProbe({
    ok: true,
    models: ['qwen4-heretic:latest', 'qwen4:latest'],
    error: null,
  });
  assert.deepEqual(presence, { status: 'present', models: ['qwen4:latest'] });
});
