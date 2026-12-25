// The local speech-to-text engine: every surface is injected, so no test
// downloads a model, opens a browser or touches the network. The mocked
// transformers pipeline stands in for @huggingface/transformers; the mocked
// audio context stands in for the browser's.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLocalWhisper,
  resampleTo16k,
  WHISPER_MODEL,
  WHISPER_SAMPLE_RATE,
} from './localWhisper.js';

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

const ASSETS = Object.freeze({ wasm: 'local.wasm', mjs: 'local.mjs' });

/** A mocked @huggingface/transformers surface. */
function fakeTransformers({ pipeline } = {}) {
  return {
    env: { backends: { onnx: { wasm: {} } } },
    pipeline:
      pipeline ??
      (async () => async () => ({
        text: 'fly to London',
      })),
  };
}

/** A mocked microphone stream with one stoppable track. */
function fakeStream() {
  const track = {
    stopped: false,
    onended: null,
    stop() {
      this.stopped = true;
    },
  };
  return {
    track,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
}

/**
 * A mocked AudioContext at a fixed rate. The constructor records the rate it
 * was asked for and hands back the rate it actually runs at (the resample
 * test runs it at 48 kHz while the engine asks for 16 kHz).
 */
function fakeAudioContextClass(rate) {
  let last = null;
  class FakeAudioContext {
    constructor(options) {
      last = this;
      this.askedRate = options?.sampleRate ?? null;
      this.sampleRate = rate;
      this.closed = false;
      this.destination = {};
      this.resume = async () => {};
      this.close = async () => {
        this.closed = true;
      };
      this.createMediaStreamSource = () => ({
        connect() {},
        disconnect() {},
      });
      this.createScriptProcessor = () => {
        this.processor = {
          onaudioprocess: null,
          connect() {},
          disconnect() {},
        };
        return this.processor;
      };
      this.createGain = () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      });
    }
  }
  FakeAudioContext.last = () => last;
  return FakeAudioContext;
}

const loud = (length) => new Float32Array(length).fill(0.5);
const quiet = (length) => new Float32Array(length);

// ── Preparing the engine ────────────────────────────────────────────────────

test('the engine prefers WebGPU and points the runtime at the local wasm assets', async () => {
  const calls = [];
  const transformers = fakeTransformers({
    pipeline: async (task, model, options) => {
      calls.push({ task, model, options });
      return async () => ({ text: '' });
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    hasWebGPU: () => true,
  });
  const prepared = await engine.ensureReady();
  assert.equal(prepared.device, 'webgpu');
  assert.deepEqual(calls, [
    {
      task: 'automatic-speech-recognition',
      model: WHISPER_MODEL,
      options: { device: 'webgpu', dtype: 'fp16' },
    },
  ]);
  // The runtime is pointed at the app's own wasm binaries, never a CDN.
  assert.equal(transformers.env.backends.onnx.wasm.wasmPaths, ASSETS);
});

test('the engine runs on WASM where the browser has no WebGPU', async () => {
  const calls = [];
  const transformers = fakeTransformers({
    pipeline: async (task, model, options) => {
      calls.push(options);
      return async () => ({ text: '' });
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    hasWebGPU: () => false,
  });
  const prepared = await engine.ensureReady();
  assert.equal(prepared.device, 'wasm');
  assert.deepEqual(calls, [{ device: 'wasm', dtype: 'q8' }]);
});

test('the WASM runtime stands behind a WebGPU that fails to load', async () => {
  const devices = [];
  const transformers = fakeTransformers({
    pipeline: async (task, model, options) => {
      devices.push(options.device);
      if (options.device === 'webgpu') throw Error('no adapter');
      return async () => ({ text: '' });
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    hasWebGPU: () => true,
  });
  const prepared = await engine.ensureReady();
  assert.deepEqual(devices, ['webgpu', 'wasm']);
  assert.equal(prepared.device, 'wasm');
});

test('the engine rejects honestly when no runtime loads', async () => {
  const transformers = fakeTransformers({
    pipeline: async () => {
      throw Error('no runtime');
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    hasWebGPU: () => true,
  });
  await assert.rejects(engine.ensureReady(), /no runtime/);
});

test('ensuring readiness twice loads the engine once', async () => {
  let loads = 0;
  const transformers = fakeTransformers({
    pipeline: async () => {
      loads++;
      return async () => ({ text: '' });
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    hasWebGPU: () => false,
  });
  const first = await engine.ensureReady();
  const second = await engine.ensureReady();
  assert.equal(loads, 1);
  assert.equal(first.asr, second.asr);
});

// ── Listening ───────────────────────────────────────────────────────────────

test('an utterance ends on trailing silence and its transcript reaches onFinal', async () => {
  const heard = [];
  const finals = [];
  const errors = [];
  const Context = fakeAudioContextClass(WHISPER_SAMPLE_RATE);
  const transformers = fakeTransformers({
    pipeline: async () => async (audio) => {
      heard.push(audio);
      return { text: ' fly to London ' };
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    getUserMedia: async () => fakeStream(),
    AudioContextClass: Context,
    hasWebGPU: () => false,
  });
  await engine.ensureReady();
  await engine.listen({
    onFinal: (text) => finals.push(text),
    onError: (code) => errors.push(code),
  });
  const processor = Context.last().processor;
  // Silence before speech is not buffered; speech starts the utterance;
  // 900 ms of trailing silence (4 chunks at 256 ms) ends it.
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => quiet(4096) },
  });
  assert.deepEqual(heard, [], 'silence alone transcribes nothing');
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => loud(4096) },
  });
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => loud(4096) },
  });
  for (let index = 0; index < 3; index++)
    processor.onaudioprocess({
      inputBuffer: { getChannelData: () => quiet(4096) },
    });
  assert.deepEqual(heard, [], 'the utterance is not ended yet');
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => quiet(4096) },
  });
  await settle();
  // The transcript arrives trimmed, as the session's command path expects.
  assert.deepEqual(finals, ['fly to London']);
  assert.deepEqual(errors, []);
  // The model heard the utterance's samples at 16 kHz: the two loud chunks
  // and the four quiet ones that ended it.
  assert.equal(heard.length, 1);
  assert.ok(heard[0] instanceof Float32Array);
  assert.equal(heard[0].length, 6 * 4096);
});

test('a microphone refused at capture time is the microphone own refusal', async () => {
  const errors = [];
  const engine = createLocalWhisper({
    loadTransformers: async () => fakeTransformers(),
    loadAssets: async () => ASSETS,
    getUserMedia: async () => {
      throw Object.assign(new Error('refused'), { name: 'NotAllowedError' });
    },
    AudioContextClass: fakeAudioContextClass(WHISPER_SAMPLE_RATE),
    hasWebGPU: () => false,
  });
  await engine.listen({ onError: (code) => errors.push(code) });
  assert.deepEqual(errors, ['not-allowed']);
});

test('a dropped microphone track ends the ears with an audio-capture error', async () => {
  const errors = [];
  const stream = fakeStream();
  const Context = fakeAudioContextClass(WHISPER_SAMPLE_RATE);
  const engine = createLocalWhisper({
    loadTransformers: async () => fakeTransformers(),
    loadAssets: async () => ASSETS,
    getUserMedia: async () => stream,
    AudioContextClass: Context,
    hasWebGPU: () => false,
  });
  await engine.ensureReady();
  await engine.listen({ onError: (code) => errors.push(code) });
  stream.track.onended();
  assert.deepEqual(errors, ['audio-capture']);
  // The dropped ears release their microphone and audio context.
  assert.equal(stream.track.stopped, true);
  assert.equal(Context.last().closed, true);
});

test('a runtime failure during transcription is reported, and the ears keep listening', async () => {
  const errors = [];
  let loads = 0;
  const Context = fakeAudioContextClass(WHISPER_SAMPLE_RATE);
  const transformers = fakeTransformers({
    pipeline: async () => {
      loads++;
      return async () => {
        throw Error('ort broke');
      };
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    getUserMedia: async () => fakeStream(),
    AudioContextClass: Context,
    hasWebGPU: () => false,
  });
  await engine.ensureReady();
  await engine.listen({ onError: (code) => errors.push(code) });
  const processor = Context.last().processor;
  const utterance = async () => {
    processor.onaudioprocess({
      inputBuffer: { getChannelData: () => loud(4096) },
    });
    for (let index = 0; index < 4; index++)
      processor.onaudioprocess({
        inputBuffer: { getChannelData: () => quiet(4096) },
      });
    await settle();
  };
  await utterance();
  assert.deepEqual(errors, ['transcription-failed']);
  // The ears are still live: a second utterance is captured and offered to
  // the same prepared pipeline — no reload happens for a runtime failure.
  await utterance();
  assert.deepEqual(errors, ['transcription-failed', 'transcription-failed']);
  assert.equal(loads, 1, 'the prepared pipeline is kept; no second load');
});

test('an audio context at another rate is resampled to 16 kHz', async () => {
  const heard = [];
  const Context = fakeAudioContextClass(48000);
  const transformers = fakeTransformers({
    pipeline: async () => async (audio) => {
      heard.push(audio);
      return { text: '' };
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    getUserMedia: async () => fakeStream(),
    AudioContextClass: Context,
    hasWebGPU: () => false,
  });
  await engine.ensureReady();
  await engine.listen({});
  const processor = Context.last().processor;
  // At 48 kHz a chunk is ~85 ms: one loud chunk plus 11 quiet ones end the
  // utterance (11 × 85.3 ms ≥ 900 ms).
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => loud(4096) },
  });
  for (let index = 0; index < 11; index++)
    processor.onaudioprocess({
      inputBuffer: { getChannelData: () => quiet(4096) },
    });
  await settle();
  assert.equal(heard.length, 1);
  // 12 chunks × 4096 samples at 48 kHz → 16 kHz: exactly a third of them.
  assert.equal(heard[0].length, Math.floor((12 * 4096) / 3));
  assert.equal(Context.last().askedRate, WHISPER_SAMPLE_RATE);
});

test('an utterance never runs longer than its cap', async () => {
  const heard = [];
  const Context = fakeAudioContextClass(WHISPER_SAMPLE_RATE);
  const transformers = fakeTransformers({
    pipeline: async () => async (audio) => {
      heard.push(audio);
      return { text: '' };
    },
  });
  const engine = createLocalWhisper({
    loadTransformers: async () => transformers,
    loadAssets: async () => ASSETS,
    getUserMedia: async () => fakeStream(),
    AudioContextClass: Context,
    hasWebGPU: () => false,
  });
  await engine.ensureReady();
  await engine.listen({});
  const processor = Context.last().processor;
  // 20 s at 256 ms per chunk: the 79th loud chunk ends the utterance.
  for (let index = 0; index < 78; index++)
    processor.onaudioprocess({
      inputBuffer: { getChannelData: () => loud(4096) },
    });
  assert.deepEqual(heard, [], 'the cap is not reached yet');
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => loud(4096) },
  });
  await settle();
  assert.equal(heard.length, 1);
  assert.equal(heard[0].length, 79 * 4096);
});

test('stopping releases the microphone and the audio context', async () => {
  const stream = fakeStream();
  const Context = fakeAudioContextClass(WHISPER_SAMPLE_RATE);
  const engine = createLocalWhisper({
    loadTransformers: async () => fakeTransformers(),
    loadAssets: async () => ASSETS,
    getUserMedia: async () => stream,
    AudioContextClass: Context,
    hasWebGPU: () => false,
  });
  await engine.ensureReady();
  await engine.listen({});
  const processor = Context.last().processor;
  engine.stop();
  assert.equal(stream.track.stopped, true);
  assert.equal(Context.last().closed, true);
  assert.equal(processor.onaudioprocess, null);
  // A second stop is quiet.
  engine.stop();
});

test('resampling a 48 kHz utterance to 16 kHz keeps its length and shape', () => {
  const audio = new Float32Array(4800);
  for (let index = 0; index < audio.length; index++)
    audio[index] = Math.sin(index / 10);
  const out = resampleTo16k(audio, 48000);
  assert.equal(out.length, 1600);
  assert.ok(out instanceof Float32Array);
  // A linear interpolation of a sine stays within its bounds.
  assert.ok(
    [...out].every((value) => value >= -1.0001 && value <= 1.0001),
    'the resampled audio stays in range',
  );
});