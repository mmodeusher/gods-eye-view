import assert from 'node:assert/strict';
import test from 'node:test';

import {
  summarizeOsintResult,
  suggestNextLeads,
  correlateEntities,
  classifyInput,
  INPUT_KINDS,
} from './prompts.js';

const phoneResult = {
  phoneNumber: '512-555-0123',
  parsed: { isValid: true, e164: '+15125550123', areaCode: '512', type: 'valid' },
  geolocation: { areaCode: '512', city: 'Austin', state: 'TX' },
  carrier: { type: 'mobile' },
};

function assertPromptShape(prompt) {
  assert.equal(typeof prompt.system, 'string');
  assert.ok(prompt.system.length > 0);
  assert.equal(typeof prompt.user, 'string');
  assert.ok(prompt.user.length > 0);
}

test('summarizeOsintResult embeds kind and result, demands grounding', () => {
  const prompt = summarizeOsintResult({ kind: 'phone', result: phoneResult });
  assertPromptShape(prompt);
  assert.match(prompt.user, /Lookup kind: phone/);
  assert.match(prompt.user, /Austin/);
  assert.match(prompt.system, /2-3 sentences/);
  assert.match(prompt.system, /never invent/i);
});

test('suggestNextLeads includes case context when provided', () => {
  const withoutCase = suggestNextLeads({ kind: 'phone', result: phoneResult });
  assertPromptShape(withoutCase);
  assert.doesNotMatch(withoutCase.user, /Case context/);

  const withCase = suggestNextLeads({
    kind: 'phone',
    result: phoneResult,
    investigation: { title: 'Night incident', annotations: 3 },
  });
  assertPromptShape(withCase);
  assert.match(withCase.user, /Case context/);
  assert.match(withCase.user, /Night incident/);
  assert.match(withCase.system, /numbered/i);
});

test('correlateEntities embeds entities and scored connections', () => {
  const prompt = correlateEntities({
    entities: [{ id: 'a', kind: 'phone' }, { id: 'b', kind: 'place' }],
    connections: [{ from: 'a', to: 'b', reason: 'same city', confidence: 0.8 }],
  });
  assertPromptShape(prompt);
  assert.match(prompt.user, /same city/);
  assert.match(prompt.user, /Scored connections/);
});

test('classifyInput lists every allowed label and embeds the input', () => {
  const prompt = classifyInput({ input: 'someone@example.com' });
  assertPromptShape(prompt);
  assert.match(prompt.user, /someone@example\.com/);
  for (const kind of INPUT_KINDS) {
    assert.match(prompt.system, new RegExp(`\\b${kind}\\b`));
  }
});

test('oversized results are truncated, not dropped', () => {
  const huge = { blob: 'x'.repeat(20_000) };
  const prompt = summarizeOsintResult({ kind: 'text', result: huge });
  assert.ok(prompt.user.length < 9_000, `user prompt stayed bounded (${prompt.user.length})`);
  assert.match(prompt.user, /truncated/);
});

test('builders tolerate missing arguments', () => {
  for (const build of [summarizeOsintResult, suggestNextLeads, correlateEntities, classifyInput]) {
    const prompt = build();
    assertPromptShape(prompt);
  }
});
