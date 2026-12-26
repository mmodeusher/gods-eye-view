// The microphone input selection: every surface (enumerateDevices,
// getUserMedia, storage) is injected, so no test opens a browser or touches
// the network. The mocked getUserMedia records the constraints it was asked
// with, which is how the device choice and its honest fallback are observed.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acquireMicrophone,
  listAudioInputDevices,
  micAudioConstraints,
  readPreferredMicDeviceId,
  savePreferredMicDeviceId,
  MIC_DEVICE_STORAGE_KEY,
} from './micDevices.js';

/** A recording storage double. */
function fakeStorage({ saved = null } = {}) {
  const writes = [];
  let value = saved;
  return {
    writes,
    getItem: (key) => (key === MIC_DEVICE_STORAGE_KEY ? value : null),
    setItem: (key, next) => {
      writes.push([key, next]);
      value = next;
    },
    removeItem: (key) => {
      writes.push([key, null]);
      if (key === MIC_DEVICE_STORAGE_KEY) value = null;
    },
  };
}

/** A DOMException-shaped error. */
function micError(name) {
  return Object.assign(new Error(name), { name });
}

test('the constraints name the selected device exactly and keep the processing ideal', () => {
  const selected = micAudioConstraints('iface-1');
  assert.deepEqual(selected.audio.deviceId, { exact: 'iface-1' });
  // The processing constraints stay ideal: an interface that does not offer
  // them still opens.
  assert.equal(selected.audio.echoCancellation, true);
  assert.equal(selected.audio.channelCount, 1);
  const plain = micAudioConstraints(null);
  assert.equal('deviceId' in plain.audio, false);
  assert.equal('deviceId' in micAudioConstraints('  ').audio, false);
});

test('listAudioInputDevices keeps audio inputs the browser can name', async () => {
  const mediaDevices = {
    enumerateDevices: async () => [
      { kind: 'audioinput', deviceId: 'iface-1', label: 'USB Interface', groupId: 'g1' },
      { kind: 'audioinput', deviceId: '', label: '' }, // before permission: not selectable
      { kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers', groupId: 'g1' },
      { kind: 'videoinput', deviceId: 'cam-1', label: 'Camera', groupId: 'g2' },
    ],
  };
  assert.deepEqual(await listAudioInputDevices({ mediaDevices }), [
    { deviceId: 'iface-1', label: 'USB Interface', groupId: 'g1' },
  ]);
  // An environment without enumerateDevices, and one that refuses, have no
  // list to offer.
  assert.deepEqual(await listAudioInputDevices({}), []);
  assert.deepEqual(
    await listAudioInputDevices({
      mediaDevices: { enumerateDevices: async () => { throw micError('x'); } },
    }),
    [],
  );
});

test('the stored device choice survives writes and clears', () => {
  const storage = fakeStorage();
  assert.equal(readPreferredMicDeviceId(storage), null);
  savePreferredMicDeviceId(storage, 'iface-1');
  assert.equal(readPreferredMicDeviceId(storage), 'iface-1');
  assert.deepEqual(storage.writes.at(-1), [MIC_DEVICE_STORAGE_KEY, 'iface-1']);
  savePreferredMicDeviceId(storage, '  ');
  assert.equal(readPreferredMicDeviceId(storage), null);
  assert.deepEqual(storage.writes.at(-1), [MIC_DEVICE_STORAGE_KEY, null]);
  // Storage is optional: a refused surface reads as no choice.
  const refused = {
    getItem() {
      throw micError('x');
    },
    setItem() {
      throw micError('x');
    },
    removeItem() {
      throw micError('x');
    },
  };
  assert.equal(readPreferredMicDeviceId(refused), null);
  savePreferredMicDeviceId(refused, 'iface-1'); // does not throw
});

test('acquireMicrophone asks the selected device exactly when one is stored', async () => {
  const asked = [];
  const stream = { tag: 's1' };
  const result = await acquireMicrophone({
    getUserMedia: async (constraints) => {
      asked.push(constraints);
      return stream;
    },
    deviceId: 'iface-1',
  });
  assert.equal(result.stream, stream);
  assert.equal(result.fallback, null);
  assert.deepEqual(asked, [micAudioConstraints('iface-1')]);
});

test('a stored device the browser no longer sees falls back to the default once', async () => {
  const asked = [];
  const storage = fakeStorage({ saved: 'iface-1' });
  const result = await acquireMicrophone({
    getUserMedia: async (constraints) => {
      asked.push(constraints);
      if (constraints.audio?.deviceId?.exact) throw micError('NotFoundError');
      return { tag: 'default' };
    },
    deviceId: 'iface-1',
    storage,
  });
  assert.equal(result.fallback, 'device-gone');
  assert.equal(result.stream.tag, 'default');
  assert.equal(asked.length, 2);
  // The stale choice is cleared, so the next session does not walk into the
  // same dead end.
  assert.deepEqual(storage.writes.at(-1), [MIC_DEVICE_STORAGE_KEY, null]);
  assert.equal(readPreferredMicDeviceId(storage), null);
});

test('an OverconstrainedError for the selected device also falls back', async () => {
  const result = await acquireMicrophone({
    getUserMedia: async (constraints) => {
      if (constraints.audio?.deviceId?.exact)
        throw micError('OverconstrainedError');
      return { tag: 'default' };
    },
    deviceId: 'iface-1',
    storage: fakeStorage({ saved: 'iface-1' }),
  });
  assert.equal(result.fallback, 'device-gone');
});

test('a permission refusal is never retried and keeps its own name', async () => {
  let asks = 0;
  const storage = fakeStorage({ saved: 'iface-1' });
  await assert.rejects(
    acquireMicrophone({
      getUserMedia: async () => {
        asks += 1;
        throw micError('NotAllowedError');
      },
      deviceId: 'iface-1',
      storage,
    }),
    (error) => error.name === 'NotAllowedError',
  );
  assert.equal(asks, 1, 'a second ask would only prompt again');
  // The stored choice is untouched: a refusal is not a gone device.
  assert.deepEqual(storage.writes, []);
});

test('a default input that is also gone throws the browser\'s own refusal', async () => {
  await assert.rejects(
    acquireMicrophone({
      getUserMedia: async () => {
        throw micError('NotFoundError');
      },
      deviceId: null,
    }),
    (error) => error.name === 'NotFoundError',
  );
});

test('acquireMicrophone without a microphone surface says so', async () => {
  await assert.rejects(acquireMicrophone({}), (error) => {
    assert.match(error.message, /No microphone surface/);
    return true;
  });
});