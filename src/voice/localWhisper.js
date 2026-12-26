/**
 * Local speech-to-text — the local voice provider's ears.
 *
 * Whisper (open weights, MIT, OpenAI) runs on this device through
 * @huggingface/transformers (Apache-2.0): the WebGPU execution provider when
 * the browser has it, the WASM one otherwise. The model is fetched once from
 * the HuggingFace Hub and cached in the browser's Cache Storage (the
 * transformers.js cache); after that speech-to-text runs fully offline —
 * audio never leaves the device on this path. The ONNX Runtime wasm binaries
 * ship with the app itself (localWhisperAssets.js), not from a CDN.
 *
 * The library is dynamic-imported and stays out of the main bundle until
 * voice is used. Every surface — the library loader, the asset loader,
 * getUserMedia, the audio context, the model — is injectable, so unit tests
 * need no model download and no browser.
 *
 * The heretic model policy (localModelClient.js) applies to the BRAIN, which
 * is already local; it does not apply to this speech model, and nothing here
 * weakens it.
 *
 * @module localWhisper
 */
import { acquireMicrophone } from './micDevices.js';

/**
 * The model: open-weight Whisper tiny — the smallest multilingual Whisper,
 * exported to ONNX for transformers.js (Xenova/whisper-tiny, MIT like the
 * OpenAI weights it exports).
 */
export const WHISPER_MODEL = 'Xenova/whisper-tiny';

/** Whisper listens at 16 kHz mono float samples. */
export const WHISPER_SAMPLE_RATE = 16000;

// One capture chunk, the trailing silence that ends an utterance, and the
// longest utterance one capture buffers.
const CHUNK_SAMPLES = 4096;
const SILENCE_MS = 900;
const MAX_UTTERANCE_MS = 20_000;
// The energy a chunk must reach to count as speech.
const SPEECH_RMS = 0.01;

/** Concatenate the chunks of one utterance. */
function concatSamples(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Linear-interpolate the audio to 16 kHz — enough for speech commands when
 * the browser hands an audio context a different rate.
 */
export function resampleTo16k(audio, fromRate) {
  const ratio = fromRate / WHISPER_SAMPLE_RATE;
  const length = Math.floor(audio.length / ratio);
  const out = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    const position = index * ratio;
    const left = Math.floor(position);
    const fraction = position - left;
    const a = audio[left];
    const b = audio[left + 1] ?? a;
    out[index] = a + (b - a) * fraction;
  }
  return out;
}

/**
 * Create the local speech-to-text engine.
 *
 * `ensureReady()` loads the library and the model (once; the promise is
 * kept, so a second call does not reload). WebGPU is preferred when the
 * browser has it and the WASM runtime stands behind it; only when neither
 * loads does the promise reject, and the caller degrades honestly.
 *
 * `listen()` captures the microphone and feeds each finished utterance to
 * `onFinal`; runtime failures reach `onError` with the same codes the Web
 * Speech recognition uses ('not-allowed', 'audio-capture', plus
 * 'transcription-failed'). It never rejects. `stop()` releases the
 * microphone and the audio context.
 *
 * @param {Object} [options]
 * @param {Function} [options.loadTransformers] - Library loader.
 * @param {Function} [options.loadAssets] - Local wasm asset loader.
 * @param {Function} [options.getUserMedia] - Microphone surface.
 * @param {Function} [options.AudioContextClass] - Audio context surface.
 * @param {string} [options.model] - Model id.
 * @param {Function} [options.hasWebGPU] - WebGPU presence.
 * @param {string|null} [options.deviceId] - The selected audio input device
 *   (micDevices.js); the browser's default input when null. A stored device
 *   the browser no longer sees falls back to the default once.
 * @returns {Object} The engine: ensureReady/listen/stop.
 */
export function createLocalWhisper({
  loadTransformers = () => import('@huggingface/transformers'),
  loadAssets = () => import('./localWhisperAssets.js'),
  getUserMedia = null,
  AudioContextClass = null,
  model = WHISPER_MODEL,
  hasWebGPU = () => Boolean(globalThis.navigator?.gpu),
  deviceId = null,
} = {}) {
  let ready = null;
  let capture = null;

  const mediaDevices = globalThis.navigator?.mediaDevices;
  const askMicrophone =
    typeof getUserMedia === 'function'
      ? getUserMedia
      : typeof mediaDevices?.getUserMedia === 'function'
        ? mediaDevices.getUserMedia.bind(mediaDevices)
        : null;
  const AudioContext =
    typeof AudioContextClass === 'function'
      ? AudioContextClass
      : (globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null);

  async function prepare() {
    // The wasm binaries ship with the app; the library is pointed at them
    // before any session is created, so nothing is fetched from a CDN.
    const assets = await loadAssets();
    const transformers = await loadTransformers();
    transformers.env.backends.onnx.wasm.wasmPaths = assets;
    // WebGPU first where the browser has it; the WASM runtime stands behind
    // it, and only a failure of both rejects.
    const attempts = hasWebGPU()
      ? [
          { device: 'webgpu', dtype: 'fp16' },
          { device: 'wasm', dtype: 'q8' },
        ]
      : [{ device: 'wasm', dtype: 'q8' }];
    let lastError = null;
    for (const { device, dtype } of attempts) {
      try {
        const asr = await transformers.pipeline(
          'automatic-speech-recognition',
          model,
          { device, dtype },
        );
        return { asr, device };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? Error('No speech-to-text runtime is available');
  }

  function ensureReady() {
    ready ??= prepare();
    return ready;
  }

  function stop() {
    const running = capture;
    capture = null;
    if (!running) return;
    running.stopped = true;
    try {
      running.processor.onaudioprocess = null;
      running.processor.disconnect();
      running.source.disconnect();
      running.mute.disconnect();
    } catch {
      /* The capture is best effort; the session keeps its typed path. */
    }
    try {
      for (const track of running.stream.getTracks()) track.stop();
    } catch {
      /* Releasing is best effort. */
    }
    try {
      void running.context.close();
    } catch {
      /* Closing is best effort. */
    }
  }

  async function listen({ onFinal, onError } = {}) {
    if (!askMicrophone || !AudioContext) {
      onError?.('audio-capture');
      return;
    }
    let stream;
    try {
      // The microphone constraints the cloud sessions capture with, for the
      // selected device when one is stored (micDevices.js).
      const acquired = await acquireMicrophone({
        getUserMedia: askMicrophone,
        deviceId,
      });
      stream = acquired.stream;
    } catch (error) {
      onError?.(
        String(error?.name ?? '') === 'NotAllowedError'
          ? 'not-allowed'
          : 'audio-capture',
      );
      return;
    }
    let context;
    try {
      // Whisper listens at 16 kHz: ask for that rate, and resample if the
      // browser hands a different one back.
      try {
        context = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE });
      } catch {
        context = new AudioContext();
      }
      await context.resume?.();
    } catch {
      for (const track of stream.getTracks()) track.stop();
      onError?.('audio-capture');
      return;
    }
    let source;
    let processor;
    let mute;
    try {
      source = context.createMediaStreamSource(stream);
      processor = context.createScriptProcessor(CHUNK_SAMPLES, 1, 1);
      // Keep the processor running without playing the microphone back: a
      // zero-gain node to the destination.
      mute = context.createGain();
      mute.gain.value = 0;
      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
    } catch {
      stopTracks(stream);
      try {
        void context.close();
      } catch {
        /* Closing is best effort. */
      }
      onError?.('audio-capture');
      return;
    }

    capture = { stream, context, processor, source, mute, stopped: false };
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (capture?.stopped) return;
        stop();
        onError?.('audio-capture');
      };
    }

    const chunkMs = () => (CHUNK_SAMPLES / context.sampleRate) * 1000;
    // The utterance in progress: its chunks, whether speech was heard, and
    // how many quiet chunks have followed it.
    let chunks = [];
    let speaking = false;
    let quietChunks = 0;

    const transcribe = async (utterance) => {
      let prepared;
      try {
        prepared = await ensureReady();
      } catch {
        if (capture && !capture.stopped) onError?.('transcription-failed');
        return;
      }
      if (capture?.stopped) return;
      let audio = concatSamples(utterance);
      if (context.sampleRate !== WHISPER_SAMPLE_RATE)
        audio = resampleTo16k(audio, context.sampleRate);
      try {
        const result = await prepared.asr(audio);
        if (capture?.stopped) return;
        const text = String(result?.text ?? '').trim();
        // Silence and noise transcribe to nothing: listening goes on, and
        // nothing is said.
        if (text) onFinal?.(text);
      } catch {
        if (capture && !capture.stopped) onError?.('transcription-failed');
      }
    };

    processor.onaudioprocess = (event) => {
      if (capture?.stopped) return;
      const input = event?.inputBuffer?.getChannelData(0);
      if (!input?.length) return;
      let sum = 0;
      for (let index = 0; index < input.length; index++)
        sum += input[index] * input[index];
      const loud = Math.sqrt(sum / input.length) >= SPEECH_RMS;
      if (!speaking && !loud) return; // wait for speech before buffering
      chunks.push(new Float32Array(input));
      quietChunks = loud ? 0 : quietChunks + 1;
      if (speaking) {
        const spokenMs = chunks.length * chunkMs();
        const silenceMs = quietChunks * chunkMs();
        if (!(silenceMs >= SILENCE_MS || spokenMs >= MAX_UTTERANCE_MS)) return;
      } else {
        speaking = true;
        return;
      }
      // The utterance ended: hand it to the model and keep listening.
      const utterance = chunks;
      chunks = [];
      speaking = false;
      quietChunks = 0;
      void transcribe(utterance);
    };
  }

  return { ensureReady, listen, stop };
}

/** Release a stream's tracks, whatever its shape. */
function stopTracks(stream) {
  try {
    for (const track of stream?.getTracks?.() ?? []) track.stop();
  } catch {
    /* Releasing is best effort. */
  }
}
