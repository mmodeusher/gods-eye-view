/**
 * Microphone input selection — which audio input the voice sessions listen
 * to, and how a selected one is asked for.
 *
 * The browser hands voice the default audio input unless a device is asked
 * for exactly, so an external USB audio interface is only used when the
 * system default happens to be it. This module keeps the selected device
 * (persisted per browser), builds the capture constraints for it, and
 * acquires the microphone with one honest fallback: when the browser says
 * the stored device is gone (an unplugged or re-enumerated interface), the
 * stale choice is cleared and the default input is asked for once, so voice
 * survives the hardware change instead of dead-ending on it.
 *
 * A permission refusal is never retried here — a second ask would only
 * prompt again; the refusal is thrown as the browser reported it, and the
 * caller words it (localSession.js, geminiSession.js).
 *
 * Every surface — enumerateDevices, getUserMedia, storage — is injectable,
 * so unit tests need no browser.
 *
 * @module micDevices
 */
import { browserStorage } from '../browserStorage.js';

/** The selected audio input device, persisted per browser. */
export const MIC_DEVICE_STORAGE_KEY = 'gev.voice.micDevice';

// The audio processing the voice sessions capture with. The constraints stay
// ideal (never exact), so an interface that does not offer them still opens;
// they used to be kept side by side in geminiSession.js and localWhisper.js.
const AUDIO_PROCESSING = Object.freeze({
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
});

/**
 * The getUserMedia constraints for one capture: an exact device when one is
 * selected, the browser's default input otherwise.
 *
 * @param {string|null|undefined} deviceId - The selected device id.
 * @returns {{ audio: Object }} The constraints.
 */
export function micAudioConstraints(deviceId) {
  const audio = { ...AUDIO_PROCESSING };
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (id) audio.deviceId = { exact: id };
  return { audio };
}

/**
 * The audio input devices the browser can see. Before a microphone
 * permission the browser answers with empty ids and labels; those are not
 * selectable, so they are left out. An environment without enumerateDevices
 * (or one that refuses) has no list to offer.
 *
 * @param {Object} [options]
 * @param {Object} [options.mediaDevices] - Injectable surface.
 * @returns {Promise<Array<{ deviceId: string, label: string, groupId: string }>>}
 */
export async function listAudioInputDevices({
  mediaDevices = globalThis.navigator?.mediaDevices,
} = {}) {
  if (typeof mediaDevices?.enumerateDevices !== 'function') return [];
  try {
    const devices = await mediaDevices.enumerateDevices();
    return (Array.isArray(devices) ? devices : [])
      .filter((device) => device?.kind === 'audioinput')
      .map((device) => ({
        deviceId: String(device.deviceId ?? ''),
        label: String(device.label ?? ''),
        groupId: String(device.groupId ?? ''),
      }))
      .filter((device) => device.deviceId !== '');
  } catch {
    return [];
  }
}

/**
 * The selected audio input device id, or null when the browser's default
 * input stands.
 *
 * @param {Object} [storage] - Config storage.
 * @returns {string|null}
 */
export function readPreferredMicDeviceId(storage = browserStorage()) {
  try {
    const raw = storage?.getItem?.(MIC_DEVICE_STORAGE_KEY);
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Remember the selected audio input device; an empty id clears the choice
 * (the browser's default input stands again).
 *
 * @param {Object} [storage] - Config storage.
 * @param {string|null} deviceId - The device id, or null/'' to clear.
 * @returns {void}
 */
export function savePreferredMicDeviceId(storage, deviceId) {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  try {
    if (id) storage?.setItem?.(MIC_DEVICE_STORAGE_KEY, id);
    else storage?.removeItem?.(MIC_DEVICE_STORAGE_KEY);
  } catch {
    /* Storage is optional; the session's own read stands. */
  }
}

/** The browser's "the device you asked for is not there" refusal names. */
function isDeviceGone(error) {
  const name = String(error?.name ?? '');
  return (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  );
}

/**
 * Acquire the microphone for one capture, honouring a selected device.
 *
 * The selected device is asked for exactly; when the browser says it is
 * gone, the stale choice is cleared and the default input is asked for once
 * (the result then says `fallback: 'device-gone'` — what was observed, not
 * a guess). A permission refusal is thrown as the browser reported it and
 * is never retried.
 *
 * @param {Object} [options]
 * @param {Function} [options.getUserMedia] - Injectable microphone surface;
 *   the browser's when absent.
 * @param {string|null} [options.deviceId] - The selected device, or null
 *   for the browser's default input.
 * @param {Object} [options.storage] - Config storage (the browser's when
 *   absent); the stale choice is cleared from it on a fallback.
 * @returns {Promise<{ stream: Object, fallback: 'device-gone'|null }>}
 */
export async function acquireMicrophone({
  getUserMedia = null,
  deviceId = null,
  storage = null,
} = {}) {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  const ask =
    typeof getUserMedia === 'function'
      ? getUserMedia
      : typeof mediaDevices?.getUserMedia === 'function'
        ? mediaDevices.getUserMedia.bind(mediaDevices)
        : null;
  if (!ask) throw new Error('No microphone surface is available to ask with.');
  const preferred = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!preferred)
    return { stream: await ask(micAudioConstraints(null)), fallback: null };
  try {
    return {
      stream: await ask(micAudioConstraints(preferred)),
      fallback: null,
    };
  } catch (error) {
    if (!isDeviceGone(error)) throw error;
    // The selected device is gone: clear the stale choice and ask the
    // browser's default input once, so voice survives the hardware change.
    savePreferredMicDeviceId(storage ?? browserStorage(), '');
    return {
      stream: await ask(micAudioConstraints(null)),
      fallback: 'device-gone',
    };
  }
}
