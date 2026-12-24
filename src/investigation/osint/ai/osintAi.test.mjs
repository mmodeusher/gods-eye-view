import assert from 'node:assert/strict';
import test from 'node:test';

import { createOsintAi, detectInputKind } from './osintAi.js';

/**
 * A stubbed client: no network anywhere. `outcome` is the resolved value of
 * chatCompletion (or a function of the request for per-call answers).
 */
function stubClient(outcome) {
  const calls = [];
  return {
    calls,
    chatCompletion: async (request) => {
      calls.push(request);
      return typeof outcome === 'function' ? outcome(request) : outcome;
    },
  };
}

const phoneResult = {
  phoneNumber: '512-555-0123',
  parsed: {
    isValid: true,
    e164: '+15125550123',
    national: '512-555-0123',
    areaCode: '512',
    type: 'valid',
    location: { city: 'Austin', state: 'TX', timezones: ['America/Chicago'] },
    carrierType: 'mobile',
  },
  geolocation: {
    areaCode: '512',
    city: 'Austin',
    state: 'TX',
    latitude: 30.27,
    longitude: -97.74,
  },
  carrier: { type: 'mobile', note: 'Estimated based on numbering patterns.' },
  timestamp: '2026-12-23T00:00:00.000Z',
};

const unavailable = { ok: false, text: '', error: { code: 'network', message: 'Failed to fetch' } };

// ── summarizeHits ────────────────────────────────────────────────────────────

test('summarizeHits uses the model when it answers', async () => {
  const client = stubClient({ ok: true, text: '  A valid Austin number.  ', error: null });
  const ai = createOsintAi({ client });
  const result = await ai.summarizeHits({ kind: 'phone', result: phoneResult });
  assert.equal(result.ai, true);
  assert.equal(result.text, 'A valid Austin number.');
  assert.equal(result.data.kind, 'phone');
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].messages[0].role, 'system');
});

test('summarizeHits falls back deterministically when the model is absent', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.summarizeHits({ kind: 'phone', result: phoneResult });
  assert.equal(result.ai, false);
  assert.match(result.text, /\+15125550123/);
  assert.match(result.text, /Austin, TX/);
  assert.match(result.text, /mobile/);
  assert.equal(result.data.kind, 'phone');
});

test('summarizeHits falls back when the client throws (never blocks)', async () => {
  const ai = createOsintAi({
    client: {
      chatCompletion: async () => {
        throw new Error('client exploded');
      },
    },
  });
  const result = await ai.summarizeHits({ kind: 'phone', result: phoneResult });
  assert.equal(result.ai, false);
  assert.match(result.text, /valid number/);
});

test('summarizeHits fallback describes invalid phone results', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.summarizeHits({
    kind: 'phone',
    result: { phoneNumber: 'abc', parsed: { isValid: false }, error: 'Invalid phone number' },
  });
  assert.equal(result.ai, false);
  assert.match(result.text, /did not validate/);
});

// ── suggestLeads ─────────────────────────────────────────────────────────────

test('suggestLeads parses a model list into leads', async () => {
  const client = stubClient({
    ok: true,
    text: '1. Check local time\n- Correlate with the case\n* Review nearby places',
    error: null,
  });
  const ai = createOsintAi({ client });
  const result = await ai.suggestLeads({ kind: 'phone', result: phoneResult });
  assert.equal(result.ai, true);
  assert.deepEqual(result.data.leads, [
    'Check local time',
    'Correlate with the case',
    'Review nearby places',
  ]);
});

test('suggestLeads falls back to rule-based leads when absent', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.suggestLeads({ kind: 'phone', result: phoneResult });
  assert.equal(result.ai, false);
  assert.ok(Array.isArray(result.data.leads));
  assert.ok(result.data.leads.length >= 2);
  assert.ok(result.data.leads.every((lead) => typeof lead === 'string' && lead.length > 0));
  assert.equal(result.text, result.data.leads.join('\n'));
});

// ── Phone fallback templates (Phase 3): grounded, never invented ─────────────

const intlPhoneResult = {
  phoneNumber: '+442071838750',
  parsed: {
    isValid: true,
    e164: '+442071838750',
    national: '020 7183 8750',
    countryCode: 'GB',
    type: 'valid',
    carrierType: 'unknown',
  },
  geolocation: null,
  carrier: { type: 'unknown', note: 'Estimated based on numbering patterns.' },
  timestamp: '2026-12-23T00:00:00.000Z',
};

const tzPhoneResult = {
  phoneNumber: '512-555-0123',
  parsed: { isValid: true, e164: '+15125550123', national: '(512) 555-0123', areaCode: '512', type: 'valid' },
  geolocation: {
    areaCode: '512',
    city: 'Austin',
    state: 'TX',
    primaryTimezone: { name: 'America/Chicago', abbreviation: 'CST', utcOffset: -6 },
  },
  carrier: { type: 'voip' },
};

test('phone summarize fallback names the numbering plan for intl numbers', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.summarizeHits({ kind: 'phone', result: intlPhoneResult });
  assert.equal(result.ai, false);
  assert.match(result.text, /\+442071838750/);
  assert.match(result.text, /GB numbering plan/);
  // Honest caveat: the carrier estimate is not a fact.
  assert.match(result.text, /needs a carrier-database lookup/);
});

test('phone summarize fallback reports the primary timezone when known', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.summarizeHits({ kind: 'phone', result: tzPhoneResult });
  assert.equal(result.ai, false);
  assert.match(result.text, /America\/Chicago/);
});

test('phone fallbacks never invent carriers, owners, or social accounts', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const summary = await ai.summarizeHits({ kind: 'phone', result: phoneResult });
  const leads = await ai.suggestLeads({ kind: 'phone', result: phoneResult });
  const text = `${summary.text}\n${leads.text}`;
  for (const banned of [
    'Verizon',
    'AT&T',
    'T-Mobile',
    'Sprint',
    '@',
    'facebook',
    'instagram',
    'twitter',
    'linkedin',
    'owner',
    'name:',
  ]) {
    assert.ok(!text.includes(banned), `invented field leaked: ${banned}`);
  }
});

test('phone leads carry verification hints for carrier, timezone, and intl numbers', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const tzLeads = await ai.suggestLeads({ kind: 'phone', result: tzPhoneResult });
  assert.equal(tzLeads.ai, false);
  assert.ok(tzLeads.data.leads.some((lead) => lead.includes('America/Chicago')));
  assert.ok(tzLeads.data.leads.some((lead) => lead.includes('voip') && lead.includes('numbering patterns')));

  const intlLeads = await ai.suggestLeads({ kind: 'phone', result: intlPhoneResult });
  assert.ok(intlLeads.data.leads.some((lead) => lead.includes('GB') && lead.includes('unverified offline')));
});

test('phone leads reflect case matches when the result carries them', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const withMatches = {
    ...phoneResult,
    annotationMatches: [{ annotationId: 'ann-1', matchType: 'exact', score: 1 }],
  };
  const leads = await ai.suggestLeads({ kind: 'phone', result: withMatches });
  assert.ok(leads.data.leads.some((lead) => lead.includes('1 matching annotation')));
});

test('phone leads for an invalid number are format re-checks', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const leads = await ai.suggestLeads({
    kind: 'phone',
    result: { phoneNumber: 'abc', parsed: { isValid: false }, error: 'Invalid phone number' },
  });
  assert.equal(leads.ai, false);
  assert.ok(leads.data.leads.some((lead) => /re-check the number format/i.test(lead)));
});

// ── correlateEntities ────────────────────────────────────────────────────────

test('correlateEntities falls back to a bullet list of reasons', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.correlateEntities({
    entities: [{ id: 'a' }, { id: 'b' }],
    connections: [
      { from: 'a', to: 'b', reason: 'same city', confidence: 0.8 },
      { from: 'b', to: 'c', reason: 'shared exchange' },
    ],
  });
  assert.equal(result.ai, false);
  assert.match(result.text, /- a ↔ b: same city \(confidence 0\.8\)/);
  assert.match(result.text, /- b ↔ c: shared exchange$/m);
  assert.equal(result.data.connections.length, 2);
});

test('correlateEntities uses the model narrative when available', async () => {
  const ai = createOsintAi({ client: stubClient({ ok: true, text: 'Both point to Austin.', error: null }) });
  const result = await ai.correlateEntities({
    entities: [],
    connections: [{ from: 'a', to: 'b', reason: 'same city', confidence: 0.8 }],
  });
  assert.equal(result.ai, true);
  assert.equal(result.text, 'Both point to Austin.');
});

// ── classifyInput ────────────────────────────────────────────────────────────

test('classifyInput prefers a valid model label and reports the deterministic one', async () => {
  const ai = createOsintAi({ client: stubClient({ ok: true, text: 'email.', error: null }) });
  const result = await ai.classifyInput('512-555-0123');
  assert.equal(result.ai, true);
  assert.equal(result.kind, 'email');
  assert.equal(result.data.deterministic, 'phone');
});

test('classifyInput falls back to deterministic detection on garbage labels', async () => {
  const ai = createOsintAi({ client: stubClient({ ok: true, text: 'I think this is a banana.', error: null }) });
  const result = await ai.classifyInput('someone@example.com');
  assert.equal(result.ai, false);
  assert.equal(result.kind, 'email');
});

test('classifyInput falls back when the model is absent', async () => {
  const ai = createOsintAi({ client: stubClient(unavailable) });
  const result = await ai.classifyInput('@casey_dev');
  assert.equal(result.ai, false);
  assert.equal(result.kind, 'username');
});

test('detectInputKind follows the plan precedence order', () => {
  assert.equal(detectInputKind('512-555-0123'), 'phone');
  assert.equal(detectInputKind('+15125550123'), 'phone');
  assert.equal(detectInputKind('+442079460958'), 'phone');
  assert.equal(detectInputKind('someone@example.com'), 'email');
  assert.equal(detectInputKind('192.168.1.1'), 'ip');
  assert.equal(detectInputKind('999.999.999.999'), 'text'); // invalid IPv4, not a domain either
  assert.equal(detectInputKind('example.com'), 'domain');
  assert.equal(detectInputKind('https://example.com/path'), 'url');
  assert.equal(detectInputKind('@casey'), 'username');
  assert.equal(detectInputKind('just some words'), 'text');
  assert.equal(detectInputKind(''), 'text');
});
