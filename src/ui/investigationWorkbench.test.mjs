// src/ui/investigationWorkbench.test.mjs — the workbench owner publishes its
// state, routes every investigation through the service facade's
// investigate() (audit G8/G9: the phone-only branch is gone), degrades when
// no local model answers, lets a newer request supersede an older, turns the
// opt-in network switch through the service, and routes a bytes-input media
// reference to the media vertical.
import assert from 'node:assert/strict';
import test from 'node:test';

import { InvestigationWorkbench } from './investigationWorkbench.js';
import {
  detectInputKind,
  handlerForKind,
} from '../investigation/osint/osintInputKind.js';

/**
 * An OSINT service stub recording calls; `overrides[key]` may be a value or
 * a function of the call's arguments.
 */
function stubService(overrides = {}) {
  const calls = [];
  const answer = (key, ...args) => {
    const value = overrides[key];
    return typeof value === 'function' ? value(...args) : value;
  };
  return {
    calls,
    getAiStatus: async () => {
      calls.push('getAiStatus');
      return answer('aiStatus') ?? { status: 'absent', models: [] };
    },
    getAiConfig: () => {
      calls.push('getAiConfig');
      return (
        answer('aiConfig') ?? {
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'qwen4:latest',
        }
      );
    },
    getNetworkStatus: () => {
      calls.push('getNetworkStatus');
      return answer('network') ?? { enabled: false };
    },
    configureNetwork: async (config) => {
      calls.push(['configureNetwork', config]);
      return (
        answer('configureNetwork', config) ?? {
          enabled: config.enabled === true,
        }
      );
    },
    investigate: async (input, options) => {
      calls.push(['investigate', input, options]);
      return answer('investigation', input, options) ?? investigationFor(input);
    },
    chat: async (request) => {
      calls.push(['chat', request.messages]);
      return (
        answer('chat', request) ?? {
          ok: true,
          text: 'model answer',
          error: null,
        }
      );
    },
  };
}

/** The InvestigationResult shape the facade answers with, per the input's kind. */
function investigationFor(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  const kind = value ? detectInputKind(value) : 'media';
  return {
    kind,
    handler: handlerForKind(kind),
    input: value,
    success: true,
    source: 'live',
    stub: false,
    findings: [],
    leads: ['lead one'],
    note: null,
    summary: { ai: false, text: 'summary text' },
    timestamp: '2026-12-24T00:00:00.000Z',
  };
}

test('the workbench publishes its state and probes AI presence on connect', async () => {
  const service = stubService();
  const published = [];
  const workbench = new InvestigationWorkbench({
    osintService: service,
    publish: (view) => published.push(view),
  });
  // The first publication is the initial state, before any probe lands.
  assert.ok(published.length >= 1);
  assert.equal(published[0].aiStatus.status, 'unknown');

  await workbench.refreshAiStatus();
  assert.equal(workbench.snapshot().aiStatus.status, 'absent');
  assert.deepEqual(workbench.snapshot().aiStatus.models, []);
  assert.ok(service.calls.includes('getAiStatus'));
});

test('the presence block carries the configured model beside the listing', async () => {
  const service = stubService({ aiConfig: { model: 'devstral:24b' } });
  const workbench = new InvestigationWorkbench({ osintService: service });
  // The initial state already reads the configuration; a refresh re-reads it.
  assert.equal(workbench.snapshot().aiStatus.model, 'devstral:24b');
  await workbench.refreshAiStatus();
  const presence = workbench.snapshot().aiStatus;
  assert.equal(presence.model, 'devstral:24b');
  assert.deepEqual(presence.models, []);

  // A service that exposes no configuration — or none at all — reads as
  // null: the panel simply omits the name.
  const configless = new InvestigationWorkbench({
    osintService: {
      getAiStatus: async () => ({
        status: 'present',
        models: ['qwen4:latest'],
      }),
    },
  });
  await configless.refreshAiStatus();
  assert.equal(configless.snapshot().aiStatus.model, null);
  const bare = new InvestigationWorkbench({});
  assert.equal(bare.snapshot().aiStatus.model, null);
});

test('setDraft tracks the detected kind', () => {
  const workbench = new InvestigationWorkbench({
    osintService: stubService(),
  });
  workbench.setDraft('+15125550123');
  assert.equal(workbench.snapshot().kind, 'phone');
  workbench.setDraft('someone@example.com');
  assert.equal(workbench.snapshot().kind, 'email');
  workbench.setDraft('');
  assert.equal(workbench.snapshot().kind, null);
  assert.equal(workbench.snapshot().draft, '');
});

test('investigate routes every kind through the service facade with the AI attachment', async () => {
  const service = stubService();
  const workbench = new InvestigationWorkbench({ osintService: service });
  const entry = await workbench.investigate('+15125550123');
  assert.equal(entry.kind, 'phone');
  assert.equal(entry.input, '+15125550123');
  assert.equal(entry.result.success, true);
  assert.equal(entry.result.summary.text, 'summary text');
  assert.deepEqual(entry.result.leads, ['lead one']);
  assert.deepEqual(workbench.snapshot().results[0], entry);
  assert.equal(workbench.snapshot().investigating, false);

  // The facade is asked once per investigation, with the AI attachment the
  // panel has always had.
  const call = service.calls.find(
    (call) => Array.isArray(call) && call[0] === 'investigate',
  );
  assert.equal(call[1], '+15125550123');
  assert.deepEqual(call[2], { withAi: true });

  // A non-phone kind routes through the same facade call — the phone-only
  // branch (audit G8/G9) is gone, and the stream stays newest first.
  const other = await workbench.investigate('someone@example.com');
  assert.equal(other.kind, 'email');
  assert.ok(other.result, 'the email result rides the facade result');
  const calls = service.calls.filter(
    (call) => Array.isArray(call) && call[0] === 'investigate',
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(
    workbench.snapshot().results.map((result) => result.input),
    ['someone@example.com', '+15125550123'],
  );
});

test('the case-save gate verdict rides the published result entry', async () => {
  const caseCorrelation = {
    attempted: true,
    threshold: 'any',
    caseHasData: true,
    outcome: 'not-added-no-correlation',
    persisted: false,
    matches: [],
    reason:
      "The case's stored data shares no correlatable identifier with this finding — the hypothesis engine found no evidence-backed link, so the finding was not added to the case.",
  };
  const service = stubService({
    investigation: {
      kind: 'text',
      handler: 'correlation',
      input: 'Casey Morgan',
      success: true,
      source: 'live',
      stub: false,
      findings: [],
      leads: [],
      note: null,
      caseCorrelation,
      timestamp: '2026-12-24T00:00:00.000Z',
    },
  });
  const workbench = new InvestigationWorkbench({ osintService: service });
  const entry = await workbench.investigate('Casey Morgan');
  // The owner publishes the service's gate verdict on the entry, so the view
  // can word the honest not-added note without importing the service.
  assert.deepEqual(entry.caseCorrelation, caseCorrelation);
  assert.deepEqual(workbench.snapshot().results[0].caseCorrelation, caseCorrelation);
});

test('a result without a gate verdict publishes caseCorrelation as null', async () => {
  const service = stubService();
  const workbench = new InvestigationWorkbench({ osintService: service });
  const entry = await workbench.investigate('+15125550123');
  // A run the service did not gate (no case backends) honestly carries none.
  assert.equal(entry.caseCorrelation, null);
});

test('a superseded investigation publishes nothing', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const service = stubService({
    investigation: async () => {
      await gate;
      return investigationFor('+15125550123');
    },
  });
  const workbench = new InvestigationWorkbench({ osintService: service });
  const first = workbench.investigate('+15125550123');
  const second = workbench.investigate('+12125550123');
  release();
  assert.equal(await first, null, 'the superseded request answers nothing');
  const entry = await second;
  assert.equal(entry.input, '+12125550123');
  assert.deepEqual(workbench.snapshot().results, [entry]);
});

test('chat answers from the model, or with the deterministic note when it does not', async () => {
  const workbench = new InvestigationWorkbench({
    osintService: stubService(),
  });
  const turn = await workbench.sendChat('what do we know?');
  assert.equal(turn.role, 'assistant');
  assert.equal(turn.ai, true);
  assert.equal(turn.text, 'model answer');
  assert.equal(workbench.snapshot().turns.length, 2);

  // A dead endpoint answers with the msg()-marked note, and the note stays
  // out of what the model is sent next.
  const seen = [];
  const offline = new InvestigationWorkbench({
    osintService: stubService({
      chat: (request) => {
        seen.push(request.messages);
        return seen.length === 1
          ? { ok: false, text: '', error: { code: 'network', message: 'x' } }
          : { ok: true, text: 'second answer', error: null };
      },
    }),
  });
  const note = await offline.sendChat('hello');
  assert.equal(note.ai, false);
  assert.match(note.text, /No local model is running/);
  const again = await offline.sendChat('and now?');
  assert.equal(again.ai, true);
  // system + the first user turn + the second user turn: no assistant note.
  assert.equal(seen[1].length, 3);
  assert.ok(
    seen[1].every((message) => message.role !== 'assistant'),
    'the fallback note never seeds the model',
  );
});

test('the workbench degrades without a service', async () => {
  const workbench = new InvestigationWorkbench({});
  assert.equal(await workbench.investigate('+15125550123'), null);
  assert.equal(await workbench.sendChat('hi'), null);
  await workbench.refreshAiStatus();
  assert.equal(workbench.snapshot().aiStatus.status, 'unknown');
});

test('the workbench degrades when the service exposes no investigate', async () => {
  const workbench = new InvestigationWorkbench({
    osintService: {
      getAiStatus: async () => ({ status: 'absent', models: [] }),
    },
  });
  assert.equal(await workbench.investigate('+15125550123'), null);
  // The network reads as off, the honest resting state, when nothing reports.
  assert.deepEqual(workbench.snapshot().network, { enabled: false });
});

test('the network switch reads the service and turns it through configureNetwork', async () => {
  const service = stubService();
  const workbench = new InvestigationWorkbench({ osintService: service });
  assert.deepEqual(workbench.snapshot().network, { enabled: false });

  const on = await workbench.setNetworkEnabled(true);
  assert.deepEqual(on, { enabled: true });
  assert.deepEqual(workbench.snapshot().network, { enabled: true });
  const call = service.calls.find(
    (call) => Array.isArray(call) && call[0] === 'configureNetwork',
  );
  assert.deepEqual(call[1], { enabled: true });

  const off = await workbench.setNetworkEnabled(false);
  assert.deepEqual(off, { enabled: false });
  assert.deepEqual(workbench.snapshot().network, { enabled: false });
});

test('a service that cannot record the network choice keeps the state it has', async () => {
  const workbench = new InvestigationWorkbench({
    osintService: { getNetworkStatus: () => ({ enabled: true }) },
  });
  assert.deepEqual(workbench.snapshot().network, { enabled: true });
  // No configureNetwork: the switch never shows a change that was not applied.
  assert.deepEqual(await workbench.setNetworkEnabled(false), {
    enabled: true,
  });
  assert.deepEqual(workbench.snapshot().network, { enabled: true });
});

test('a bytes-input media reference routes to the facade and shows the file name', async () => {
  const mediaResult = {
    kind: 'media',
    handler: 'media',
    input: 'sha256:40b8cd65',
    success: false,
    source: 'live',
    stub: true,
    findings: [],
    leads: [],
    note: 'Media analysis needs the file bytes.',
    timestamp: '2026-12-24T00:00:00.000Z',
  };
  const service = stubService({ investigation: mediaResult });
  const workbench = new InvestigationWorkbench({ osintService: service });
  const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
  const entry = await workbench.investigate({ name: 'IMG_1234.JPG', bytes });
  assert.equal(entry.kind, 'media');
  assert.equal(entry.input, 'IMG_1234.JPG');
  assert.equal(entry.result.stub, true);
  const call = service.calls.find(
    (call) => Array.isArray(call) && call[0] === 'investigate',
  );
  assert.deepEqual(call[1], { name: 'IMG_1234.JPG', bytes });
  assert.deepEqual(call[2], { withAi: true });

  // An unnamed blob is named by the content key the facade keyed it by.
  const unnamed = await workbench.investigate({ bytes });
  assert.equal(unnamed.input, 'sha256:40b8cd65');
});

test('a chat turn carries the investigation context: the draft, the kind and the latest summary', async () => {
  const service = stubService();
  const workbench = new InvestigationWorkbench({ osintService: service });
  // The investigator types a number and investigates it; the draft and the
  // detected kind stay on the table.
  workbench.setDraft('+13184697461');
  await workbench.investigate();
  // Asking a follow-up sends the context beside the standing instruction, so
  // the model knows what is being investigated.
  await workbench.sendChat(
    'Any social media or name connected to the number?',
  );
  const messages = service.calls.find((call) => call[0] === 'chat')[1];
  const system = messages.find((message) => message.role === 'system').content;
  assert.ok(system.includes('+13184697461'), 'the chat carries the draft');
  assert.ok(system.includes('phone'), 'the chat carries the detected kind');
  assert.ok(system.includes('summary text'), 'the chat carries the summary');
  // The user's question is still the turn that follows.
  assert.ok(
    messages.some(
      (message) =>
        message.role === 'user' &&
        message.content ===
          'Any social media or name connected to the number?',
    ),
  );
});

test('the chat context caps the latest summary at CONTEXT_SUMMARY_CHARS', async () => {
  // A summary longer than the cap: the first CONTEXT_SUMMARY_CHARS ride and
  // the rest is cut, marked — the payload never carries it whole.
  const marker = 'TAIL';
  const long = `${'A'.repeat(2_000)}${marker}${'B'.repeat(500)}`;
  const service = stubService({
    investigation: {
      ...investigationFor('+13184697461'),
      summary: { ai: false, text: long },
    },
  });
  const workbench = new InvestigationWorkbench({ osintService: service });
  workbench.setDraft('+13184697461');
  await workbench.investigate();
  await workbench.sendChat('what do we know?');
  const messages = service.calls.find((call) => call[0] === 'chat')[1];
  const system = messages.find((message) => message.role === 'system').content;
  assert.ok(system.includes('A'.repeat(2_000)), 'the summary rides up to cap');
  assert.ok(!system.includes(marker), 'the summary is capped, not whole');
  assert.match(system, /… \(truncated\)/, 'the cap is marked');
});

test('a chat turn with no investigation yet carries just the standing instruction', async () => {
  const service = stubService();
  const workbench = new InvestigationWorkbench({ osintService: service });
  await workbench.sendChat('hello');
  const messages = service.calls.find((call) => call[0] === 'chat')[1];
  const system = messages.find((message) => message.role === 'system').content;
  assert.ok(!system.includes('Current investigation context'));
});