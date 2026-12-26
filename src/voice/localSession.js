/**
 * Local voice session — the voice provider whose brain is the project's local
 * AI layer and whose microphone and voice are the browser's own.
 *
 * An OpenAI-compatible local runtime (Ollama `http://127.0.0.1:11434/v1`,
 * LM Studio, llama.cpp server) answers the same text turn loop the cloud text
 * chat uses (`textChat.js`), so voice controls, tool rounds and the result
 * card are identical to the cloud providers' — with no API key and no cloud
 * account. Speech input is the local Whisper engine (localWhisper.js — the
 * ears are local too, and audio never leaves the device), with the browser's
 * built-in recognition (Web Speech) as the fallback ear; speech output is the
 * browser's synthesis. Where an ear is absent or fails the session says so
 * honestly and typed commands keep working. A microphone preflight runs
 * before any ear starts, so a refused microphone and a refused speech
 * service are worded apart — the mic is never blamed for the service.
 *
 * Nothing here phones home: the endpoint and model are user-configured and
 * default to loopback. The model name passes the project policy filter
 * (localModelClient.js, HERETIC_MODEL_PATTERN) like every other consumer of
 * the model list, and the presence probe inherits the same filter. Model-
 * facing wording stays English, like speech.js.
 *
 * @module localSession
 */
import { createTextChat } from './textChat.js';
import { createLocalProtocol } from './textProtocol.js';
import { createActionTools } from './actionSchemas.js';
import { createLocalWhisper } from './localWhisper.js';
import { createAiStatus } from '../investigation/osint/ai/aiStatus.js';
import {
  createLocalModelClient,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  normalizeBaseUrl,
  resolveModelName,
} from '../investigation/osint/ai/localModelClient.js';
import { browserStorage } from '../browserStorage.js';
import { getLocale, msg, t } from '../i18n/index.js';
import { acquireMicrophone, readPreferredMicDeviceId } from './micDevices.js';

/** The voice provider's own endpoint/model choice (the AI layer keeps its own). */
export const LOCAL_VOICE_CONFIG_KEY = 'gev.voice.local';

// The local status lines. Each is kept as its English catalog text, which the
// status words when it is shown, so a language change words it again
// (geminiSession.js convention).
const NO_LOCAL_MODEL = msg(
  'No local model answered at {endpoint}. Start the local runtime, then try again.',
);
const NO_SPEECH_RECOGNITION = msg(
  'This browser has no built-in speech recognition. Typed commands still work.',
);
const NO_MICROPHONE = msg(
  'No microphone was found. Connect one, or type a command.',
);
// The same catalog entry the cloud providers word for a denied microphone.
const MIC_DENIED = msg(
  'Microphone permission was denied. Allow microphone access and try again.',
);
// The microphone preflight below proved the mic fine a moment ago, so a
// speech service that then refuses is the service's failure, not the mic's:
// this message names it instead of blaming the microphone.
const SPEECH_SERVICE_UNAVAILABLE = msg(
  "This browser's speech-recognition service is unavailable. Typed commands still work.",
);
// The local ears' own honest statuses: what the engine is doing while it
// loads, what happened when it could not load, and what happened when it
// stopped listening.
const LOADING_LOCAL_MODEL = msg(
  'Loading the local speech model. The first time downloads it; after that it is cached on this device.',
);
const LOCAL_EARS_UNAVAILABLE = msg(
  'The local speech model could not load. Trying the browser speech recognition instead.',
);
const LOCAL_SPEECH_FAILED = msg(
  'The local speech model stopped listening. Typed commands still work.',
);

/**
 * The local voice configuration in use: an endpoint and a model, defaults
 * loopback Ollama. Overrides win; a persisted name matching the project
 * policy filter never resolves (the default takes its place, as in
 * localModelClient.js).
 * @param {Object} [storage]
 * @param {Object} [overrides] - `{ baseUrl, model }` from the caller.
 * @returns {{ baseUrl: string, model: string }}
 */
export function readLocalVoiceConfig(
  storage = browserStorage(),
  overrides = {},
) {
  let saved = null;
  try {
    const raw = storage?.getItem(LOCAL_VOICE_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') saved = parsed;
    }
  } catch {
    /* Storage is optional. */
  }
  const baseUrl =
    String(overrides.baseUrl ?? saved?.baseUrl ?? DEFAULT_BASE_URL).trim() ||
    DEFAULT_BASE_URL;
  return {
    baseUrl,
    model: resolveModelName(overrides.model ?? saved?.model ?? DEFAULT_MODEL)
      .model,
  };
}

/**
 * The models the local runtime lists, for status and configuration surfaces:
 * the same transport the AI layer uses, so the project policy filter (never
 * listing a decensored "-heretic" variant) is inherited, not duplicated.
 * @param {Object} [options]
 * @param {string} [options.baseUrl]
 * @param {Function} [options.fetchImpl]
 * @returns {Promise<{ ok: boolean, models: string[], error: object | null }>}
 */
export function listLocalVoiceModels({ baseUrl, fetchImpl } = {}) {
  return createLocalModelClient({ baseUrl, fetchImpl }).listModels();
}

/** The browser's built-in speech recognition constructor, or null. */
function browserSpeechRecognition() {
  return (
    globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition ?? null
  );
}

/**
 * The microphone preflight (the discipline geminiSession.js keeps): ask the
 * browser for the microphone and release its tracks at once, so a failure
 * names the thing that actually failed. A speech recognition that then
 * refuses is a different failure from a microphone that refuses, and the
 * wording must not confuse them.
 *
 * Resolves 'granted' when the browser hands the microphone over, 'denied'
 * when the user or policy refuses it, 'no-microphone' when none exists, and
 * 'unknown' when the browser has no getUserMedia to ask with (or the check
 * fails some other way) — the caller then lets recognition decide for itself.
 *
 * A stored device choice (micDevices.js) is honoured: the check asks the
 * same device the ears will, so a stored device the browser no longer sees
 * falls back to the default input inside the check rather than failing the
 * preflight the ears would have survived.
 *
 * @param {Object} [options]
 * @param {Function} [options.getUserMedia] - Injectable surface.
 * @param {string|null} [options.deviceId] - The selected audio input
 *   device, or null for the browser's default input.
 * @returns {Promise<'granted' | 'denied' | 'no-microphone' | 'unknown'>}
 */
export async function checkMicrophone({ getUserMedia, deviceId = null } = {}) {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  const ask =
    typeof getUserMedia === 'function'
      ? getUserMedia
      : typeof mediaDevices?.getUserMedia === 'function'
        ? mediaDevices.getUserMedia.bind(mediaDevices)
        : null;
  if (!ask) return 'unknown';
  let stream;
  try {
    const acquired = await acquireMicrophone({ getUserMedia: ask, deviceId });
    stream = acquired.stream;
  } catch (error) {
    const name = String(error?.name ?? '');
    if (name === 'NotAllowedError') return 'denied';
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError')
      return 'no-microphone';
    return 'unknown';
  }
  // The check is over: release the microphone at once.
  try {
    for (const track of stream?.getTracks?.() ?? []) track.stop();
  } catch {
    /* Releasing is best effort; the answer already stands. */
  }
  return 'granted';
}

/**
 * The local ears are a browser feature: they capture through the browser's
 * microphone surface, so an environment without it has none, and the session
 * goes straight to the Web Speech path below.
 * @param {string|null} [deviceId] - The selected audio input device
 *   (micDevices.js), or null for the browser's default input.
 * @returns {Object|null} The engine, or null where this is no browser.
 */
function createBrowserWhisper(deviceId = null) {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (typeof mediaDevices?.getUserMedia !== 'function') return null;
  return createLocalWhisper({ deviceId });
}

/**
 * One browser recognition session. `onFinal` receives each finished
 * transcript; `onEnd` fires whenever recognition stops (browser policy, a
 * dropped service), so the owner can keep listening while the session lives.
 */
function createBrowserRecognition({
  lang,
  onFinal,
  onError,
  onEnd,
  Recognition = browserSpeechRecognition(),
}) {
  if (typeof Recognition !== 'function') return null;
  const recognition = new Recognition();
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.lang = lang;
  recognition.onresult = (event) => {
    const results = event?.results ?? [];
    for (let index = event?.resultIndex ?? 0; index < results.length; index++) {
      const result = results[index];
      if (!result?.isFinal) continue;
      const text = String(result[0]?.transcript ?? '').trim();
      if (text) onFinal(text);
    }
  };
  recognition.onerror = (event) => onError(String(event?.error ?? 'error'));
  recognition.onend = () => onEnd();
  return recognition;
}

/** One spoken reply, worded in the active language. */
function defaultUtterance(text) {
  return new globalThis.SpeechSynthesisUtterance(text);
}

/**
 * Create the local voice adapter: the common session's contract
 * (start/stop/sendText/sendMapEvent) over the local text brain and the
 * browser's speech.
 *
 * @param {Object} options
 * @param {Function} options.emit - Session event emitter (session.js hooks).
 * @param {Function} options.runAction - Action runner (session.js hooks).
 * @param {AbortSignal} [options.signal] - Session lifetime signal.
 * @param {string} [options.baseUrl] - Endpoint override.
 * @param {string} [options.model] - Model override (policy-filtered).
 * @param {Object} [options.storage] - Config storage.
 * @param {Function} [options.fetchImpl] - Injectable transport.
 * @param {Function} [options.createRecognition] - Recognition factory.
 * @param {Function} [options.createUtterance] - Utterance factory.
 * @param {Object} [options.synthesis] - speechSynthesis-like surface.
 * @param {Function} [options.createStatus] - Presence prober factory.
 * @param {Function} [options.checkMic] - Microphone preflight
 *   (checkMicrophone by default), asked with `{ deviceId }` for the stored
 *   device choice: resolves what the microphone check found.
 * @param {Function} [options.createWhisper] - Local-ears factory
 *   (createBrowserWhisper by default), given the stored device choice: the
 *   engine, or null where this is no browser; the Web Speech recognition
 *   path stands behind it.
 * @returns {Object} The voice adapter.
 */
export function createLocalSession({
  emit,
  runAction,
  signal,
  baseUrl = null,
  model = null,
  storage = null,
  fetchImpl,
  createRecognition = createBrowserRecognition,
  createUtterance = defaultUtterance,
  synthesis = globalThis.speechSynthesis,
  createStatus = createAiStatus,
  checkMic = checkMicrophone,
  createWhisper = createBrowserWhisper,
  ...options
} = {}) {
  const config = readLocalVoiceConfig(storage, { baseUrl, model });
  const protocol = createLocalProtocol({
    model: config.model,
    tools: createActionTools(),
  });
  const probe = createStatus({
    baseUrl: config.baseUrl,
    model: config.model,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  let textOnly = false;
  let stopped = false;
  let recognition = null;
  let whisperEars = null;
  let lastAnswer = '';
  const cancelSpeech = () => {
    try {
      synthesis?.cancel?.();
    } catch {
      /* Speech is best effort; the reply stays on the card. */
    }
  };
  const speak = (text) => {
    const trimmed = String(text ?? '').trim();
    if (!synthesis || !trimmed) return;
    try {
      const utterance = createUtterance(trimmed);
      utterance.lang = getLocale();
      synthesis.speak(utterance);
    } catch {
      /* Speech is best effort; the reply stays on the card. */
    }
  };
  const stopRecognition = () => {
    const running = recognition;
    recognition = null;
    if (!running) return;
    running.onresult = running.onerror = running.onend = null;
    try {
      running.stop();
    } catch {
      /* Already stopped. */
    }
  };
  const stopWhisper = () => {
    const running = whisperEars;
    whisperEars = null;
    if (!running) return;
    try {
      running.stop();
    } catch {
      /* The ears are best effort; typed commands keep working. */
    }
  };
  // A provider status the session words itself: the English catalog text
  // rides as sourceDetail so a view words it again after a language change.
  const sayStatus = (text, params) => {
    emit({
      type: 'state',
      state: 'error',
      detail: params ? t(text, params) : t(text),
      sourceDetail: text,
      ...(params ? { sourceParams: params } : {}),
      // "Check microphone permission" is wrong advice for a local-runtime
      // status; the detail already says what to do.
      localVoice: true,
    });
  };
  const chat = createTextChat({
    ...options,
    emit: (event) => {
      if (
        event?.type === 'transcript' &&
        event.role === 'assistant' &&
        event.final
      )
        lastAnswer = String(event.text ?? '');
      if (event?.type === 'completion' && event.status === 'completed') {
        // The browser's own voice reads the reply; the card keeps it.
        speak(lastAnswer);
        lastAnswer = '';
      }
      if (event?.type === 'interruption') cancelSpeech();
      emit(event);
    },
    runAction,
    signal,
    provider: 'local',
    protocol,
    chatEndpoint: `${normalizeBaseUrl(config.baseUrl)}/chat/completions`,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  return {
    capabilities: { costControls: false, pushToTalk: false },
    async start(settings = {}) {
      if (signal?.aborted) return;
      textOnly = Boolean(settings?.textOnly);
      stopped = false;
      // A retry after a failed turn starts the conversation fresh, as stop
      // does for the cloud providers.
      chat.stop({ preserveStatus: true });
      // The probe is instant when the runtime refuses the connection (the
      // common "Ollama is not running" case) and short when it answers.
      const presence = await probe.probe();
      if (signal?.aborted || stopped) return;
      if (presence.status === 'absent') {
        sayStatus(NO_LOCAL_MODEL, {
          endpoint: normalizeBaseUrl(config.baseUrl),
        });
        return;
      }
      if (textOnly) {
        chat.start();
        return;
      }
      // The microphone preflight runs before the speech service is asked: a
      // refusal of the microphone and a refusal of the speech service are
      // different failures, and the wording must name the one that happened.
      // The stored device choice (an external interface the person picked)
      // is honoured by the check and by the ears alike.
      const preferredMic = readPreferredMicDeviceId(storage ?? undefined);
      let mic = 'unknown';
      try {
        mic = await checkMic({ deviceId: preferredMic });
      } catch {
        /* The check is best effort; recognition decides for itself. */
      }
      if (signal?.aborted || stopped) return;
      if (mic === 'denied') {
        emit({
          type: 'state',
          state: 'error',
          detail: t(MIC_DENIED),
          sourceDetail: MIC_DENIED,
        });
        return;
      }
      if (mic === 'no-microphone') {
        sayStatus(NO_MICROPHONE);
        return;
      }
      let errorsSinceFinal = 0;
      // The local ears first: local voice is local ears and a local brain.
      // The engine is a browser feature; where this environment has none the
      // session goes straight to the Web Speech path below.
      const whisper = createWhisper(preferredMic);
      if (whisper) {
        emit({
          type: 'state',
          state: 'connecting',
          detail: t(LOADING_LOCAL_MODEL),
          sourceDetail: LOADING_LOCAL_MODEL,
          localVoice: true,
        });
        let prepared = null;
        try {
          prepared = await whisper.ensureReady();
        } catch {
          /* The load failed; the session words it and degrades below. */
        }
        if (signal?.aborted || stopped) {
          try {
            whisper.stop();
          } catch {
            /* Releasing is best effort. */
          }
          return;
        }
        if (prepared) {
          whisperEars = whisper;
          whisper.listen({
            onFinal: (text) => {
              errorsSinceFinal = 0;
              // New user input owns the speaker, as the cloud providers' do.
              cancelSpeech();
              chat.sendText(text);
            },
            onError: (code) => {
              if (code === 'audio-capture') {
                stopWhisper();
                sayStatus(NO_MICROPHONE);
                return;
              }
              if (code === 'not-allowed') {
                // The preflight granted the microphone a moment ago; a
                // capture-time refusal is the microphone's own (revoked
                // since), not any service's.
                stopWhisper();
                emit({
                  type: 'state',
                  state: 'error',
                  detail: t(MIC_DENIED),
                  sourceDetail: MIC_DENIED,
                });
                return;
              }
              // A dropped ear keeps the session alive on typed commands and
              // is reported once, honestly.
              if (++errorsSinceFinal >= 3) {
                stopWhisper();
                sayStatus(LOCAL_SPEECH_FAILED);
              }
            },
          });
          chat.start();
          return;
        }
        // The local ears could not load (the first-time download failed, or
        // no runtime is available): say so, then try the Web Speech path.
        emit({
          type: 'state',
          state: 'connecting',
          detail: t(LOCAL_EARS_UNAVAILABLE),
          sourceDetail: LOCAL_EARS_UNAVAILABLE,
          localVoice: true,
        });
      }
      recognition = createRecognition({
        lang: getLocale(),
        onFinal: (text) => {
          errorsSinceFinal = 0;
          // New user input owns the speaker, as the cloud providers' do.
          cancelSpeech();
          chat.sendText(text);
        },
        onError: (code) => {
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            stopRecognition();
            if (mic === 'granted') {
              // The preflight proved the microphone fine a moment ago: the
              // refusal is the speech-recognition service's, not the mic's.
              sayStatus(SPEECH_SERVICE_UNAVAILABLE);
            } else {
              // The microphone could not be verified (the browser has no
              // getUserMedia to ask with): keep the honest mic wording.
              emit({
                type: 'state',
                state: 'error',
                detail: t(MIC_DENIED),
                sourceDetail: MIC_DENIED,
              });
            }
            return;
          }
          if (code === 'audio-capture') {
            stopRecognition();
            sayStatus(NO_MICROPHONE);
            return;
          }
          // Silence and a dropped recognition service end recognition;
          // onEnd restarts it. Persistent failure without a single result
          // is reported once, as unavailable speech input.
          if (++errorsSinceFinal >= 3) {
            stopRecognition();
            sayStatus(NO_SPEECH_RECOGNITION);
          }
        },
        onEnd: () => {
          // Continuous recognition ends on browser policy; keep listening
          // while the session is live.
          if (stopped || signal?.aborted || !recognition) return;
          try {
            recognition.start();
          } catch {
            /* Ending again. */
          }
        },
      });
      if (!recognition) {
        sayStatus(NO_SPEECH_RECOGNITION);
        return;
      }
      try {
        recognition.start();
      } catch {
        stopRecognition();
        sayStatus(NO_SPEECH_RECOGNITION);
        return;
      }
      chat.start();
    },
    stop(settings = {}) {
      stopped = true;
      stopRecognition();
      stopWhisper();
      cancelSpeech();
      chat.stop(settings);
    },
    sendText(text) {
      cancelSpeech();
      return chat.sendText(text);
    },
    sendMapEvent: (event) => chat.sendMapEvent(event),
    // Chat Stop: abort the reply in progress, keep the conversation.
    cancelTurn: () => {
      cancelSpeech();
      return chat.cancelTurn();
    },
    getStartOptions: () => ({
      ...(textOnly ? { textOnly: true } : {}),
    }),
  };
}
