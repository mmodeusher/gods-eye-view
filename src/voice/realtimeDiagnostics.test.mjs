// The voice error surface: a microphone refusal is worded per failure class,
// as the voice sessions word it, and any other failure keeps its recorded
// detail. The diagnostics class is injectable, so no test touches the page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { t } from '../i18n/index.js';
import { RealtimeDiagnostics } from './realtimeDiagnostics.js';

/** A DOMException-shaped microphone error. */
function micError(name) {
  return Object.assign(new Error(name), { name });
}

test('a denied microphone is worded as the permission advice', () => {
  const statuses = [];
  const diagnostics = new RealtimeDiagnostics({
    readStatus: () => 'error',
    readChannel: () => null,
    readPeer: () => null,
    readCostTracker: () => ({}),
    operations: { setStatus: (...args) => statuses.push(args) },
  });
  diagnostics.reportError(
    'Realtime connection',
    micError('NotAllowedError'),
  );
  assert.equal(
    statuses[0][1],
    t('Microphone permission was denied. Allow microphone access and try again.'),
  );
  assert.equal(statuses[0][0], 'error');
});

test('a browser that sees no input is worded as no microphone found', () => {
  const statuses = [];
  const diagnostics = new RealtimeDiagnostics({
    readStatus: () => 'error',
    readChannel: () => null,
    readPeer: () => null,
    readCostTracker: () => ({}),
    operations: { setStatus: (...args) => statuses.push(args) },
  });
  diagnostics.reportError('Realtime connection', micError('NotFoundError'));
  assert.equal(
    statuses[0][1],
    t('No microphone was found. Connect one, or type a command.'),
  );
  diagnostics.reportError(
    'Realtime connection',
    micError('DevicesNotFoundError'),
  );
  assert.equal(
    statuses[1][1],
    t('No microphone was found. Connect one, or type a command.'),
  );
});

test('an unrelated failure keeps its recorded detail', () => {
  const statuses = [];
  const diagnostics = new RealtimeDiagnostics({
    readStatus: () => 'error',
    readChannel: () => null,
    readPeer: () => null,
    readCostTracker: () => ({}),
    operations: { setStatus: (...args) => statuses.push(args) },
  });
  diagnostics.reportError('ICE connection', new Error('ICE failed'));
  assert.equal(statuses[0][1], 'ICE connection: ICE failed');
});