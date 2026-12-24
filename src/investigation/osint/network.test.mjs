import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveDomainOrIpOSINT } from './network.js';
import {
  createNetworkAdapter,
  RDAP_BASE_URL,
  DOH_RESOLVE_URL,
} from './networkAdapter.js';
import { decomposeDomain } from './data/publicSuffixes.js';

// A domain lookup makes exactly these calls, in this order, when opted in:
// one RDAP call and one DNS-over-HTTPS call (decision §8 Q6: rate-limit
// friendly, one call per lookup type per domain).
const DOMAIN_RDAP_URL = `${RDAP_BASE_URL}/domain/example.com`;
const DOMAIN_DOH_URL = `${DOH_RESOLVE_URL}?name=example.com&type=A`;

/** A fetch stub answering RDAP and DoH with faithful synthetic payloads. */
function recordingFetch(calls, { offline = false, status = 200 } = {}) {
  return async (url, init) => {
    calls.push({ url, accept: init?.headers?.Accept ?? null });
    if (offline) throw new Error('Failed to fetch');
    if (url.startsWith(RDAP_BASE_URL)) {
      return {
        ok: status === 200,
        status,
        json: async () => ({
          objectClassName: url.includes('/ip/') ? 'ip' : 'domain',
          handle: 'EXAMPLE-1234',
          ldhName: 'example.com',
          ip: '93.184.216.34',
          events: [
            { eventAction: 'registration', eventDate: '1995-08-14T04:00:00Z' },
            { eventAction: 'expiration', eventDate: '2035-08-13T04:00:00Z' },
          ],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        Status: 0,
        Answer: [
          { name: 'example.com', type: 1, TTL: 300, data: '93.184.216.34' },
        ],
      }),
    };
  };
}

// ── Opt-in gating: OFF by default ────────────────────────────────────────────

test('a domain lookup is purely local and reports the opt-in switch off', async () => {
  const result = await resolveDomainOrIpOSINT('example.com');
  assert.equal(result.success, true);
  assert.equal(result.kind, 'domain');
  // Real structural analysis — no stub flag on a real vertical.
  assert.equal(result.stub, undefined);
  assert.deepEqual(result.structural.labels, ['example', 'com']);
  assert.equal(result.network.enabled, false);
  assert.equal(result.network.calls, undefined);
  assert.match(result.note, /network lookups.*disabled/i);
  assert.match(result.note, /configureNetwork/);
});

test('the network vertical never reaches the network while the switch is off', async (t) => {
  let fetchCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('the opt-in switch is off — nothing may fetch');
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  await resolveDomainOrIpOSINT('example.com');
  await resolveDomainOrIpOSINT('sub.domain.example.co.uk');
  await resolveDomainOrIpOSINT('93.184.216.34');
  await resolveDomainOrIpOSINT('https://example.com/x');
  assert.equal(fetchCalls, 0);
});

// ── Opt-in gating: ON via an injected transport ──────────────────────────────

test('an opted-in domain lookup makes one RDAP and one DoH call, labelled', async () => {
  const calls = [];
  const result = await resolveDomainOrIpOSINT('example.com', {
    network: { enabled: true, fetchImpl: recordingFetch(calls) },
  });
  assert.equal(result.success, true);
  assert.equal(result.network.enabled, true);
  assert.equal(calls.length, 2, 'exactly one call per lookup type');
  // Sequential, no bursts: RDAP first, then DNS-over-HTTPS.
  assert.equal(calls[0].url, DOMAIN_RDAP_URL);
  assert.equal(calls[1].url, DOMAIN_DOH_URL);
  for (const call of calls) {
    assert.equal(call.accept, 'application/json');
  }
  // Network-sourced findings are labelled by source, apart from local facts.
  assert.equal(result.network.calls.length, 2);
  const [rdap, doh] = result.network.calls;
  assert.equal(rdap.source, 'rdap');
  assert.equal(rdap.ok, true);
  assert.equal(rdap.url, DOMAIN_RDAP_URL);
  assert.equal(rdap.data.handle, 'EXAMPLE-1234');
  assert.equal(rdap.data.ldhName, 'example.com');
  assert.equal(rdap.data.events.length, 2);
  assert.equal(rdap.note, null);
  assert.equal(doh.source, 'doh');
  assert.equal(doh.ok, true);
  assert.equal(doh.data.records.length, 1);
  assert.equal(doh.data.records[0].data, '93.184.216.34');
  // Local structural facts render alongside, untouched.
  assert.deepEqual(result.structural.labels, ['example', 'com']);
  assert.match(result.note, /opt-in network lookups/i);
  assert.match(result.note, /lead material, never proof/i);
});

test('an opted-in IP lookup makes exactly one RDAP call', async () => {
  const calls = [];
  const result = await resolveDomainOrIpOSINT('93.184.216.34', {
    network: { enabled: true, fetchImpl: recordingFetch(calls) },
  });
  assert.equal(result.kind, 'ipv4');
  assert.equal(calls.length, 1, 'one call per lookup type for an IP');
  assert.equal(calls[0].url, `${RDAP_BASE_URL}/ip/93.184.216.34`);
  assert.equal(result.network.calls.length, 1);
  assert.equal(result.network.calls[0].source, 'rdap');
  assert.equal(result.network.calls[0].ok, true);
});

test('an opted-in URL lookup enriches through its validated host', async () => {
  const calls = [];
  const result = await resolveDomainOrIpOSINT('https://example.com/path?q=1', {
    network: { enabled: true, fetchImpl: recordingFetch(calls) },
  });
  assert.equal(result.inputWasUrl, true);
  assert.equal(calls[0].url, DOMAIN_RDAP_URL);
  assert.equal(calls[1].url, DOMAIN_DOH_URL);
});

// ── Graceful offline degradation ─────────────────────────────────────────────

test('a fetch failure degrades gracefully: local parts still render', async () => {
  const result = await resolveDomainOrIpOSINT('example.com', {
    network: {
      enabled: true,
      fetchImpl: recordingFetch([], { offline: true }),
    },
  });
  // The lookup still succeeds on its local parts.
  assert.equal(result.success, true);
  assert.deepEqual(result.structural.labels, ['example', 'com']);
  assert.equal(result.network.enabled, true);
  for (const call of result.network.calls) {
    assert.equal(call.ok, false);
    assert.equal(call.offline, true);
    assert.equal(call.note, 'unavailable offline');
  }
});

test('an HTTP failure is reported as such, not as offline', async () => {
  const result = await resolveDomainOrIpOSINT('example.com', {
    network: { enabled: true, fetchImpl: recordingFetch([], { status: 404 }) },
  });
  assert.equal(result.success, true);
  const [rdap, doh] = result.network.calls;
  assert.equal(rdap.ok, false);
  assert.equal(rdap.offline, undefined);
  assert.equal(rdap.status, 404);
  assert.match(rdap.note, /HTTP 404/);
  // A miss proves nothing: the DoH call still ran and is labelled.
  assert.equal(doh.source, 'doh');
});

// ── The adapter itself (transport-level contract) ────────────────────────────

test('the adapter never throws and normalises every failure', async () => {
  const adapter = createNetworkAdapter({
    fetchImpl: async () => {
      throw new Error('boom');
    },
  });
  const rdap = await adapter.rdapDomain('example.com');
  assert.equal(rdap.ok, false);
  assert.equal(rdap.offline, true);
  assert.equal(rdap.error, 'boom');
  const doh = await adapter.dohA('example.com');
  assert.equal(doh.ok, false);
  assert.equal(doh.offline, true);
});

// ── Bundled public-suffix decomposition ──────────────────────────────────────

test('domain decomposition uses the bundled public-suffix table', async () => {
  const simple = await resolveDomainOrIpOSINT('example.com');
  assert.equal(simple.decomposition.suffix, 'com');
  assert.equal(simple.decomposition.registrableDomain, 'example.com');
  assert.equal(simple.decomposition.subdomain, null);

  const multi = await resolveDomainOrIpOSINT('sub.domain.example.co.uk');
  assert.equal(multi.decomposition.suffix, 'co.uk');
  assert.equal(multi.decomposition.registrableDomain, 'example.co.uk');
  assert.equal(multi.decomposition.subdomain, 'sub.domain');
});

test('an unlisted suffix is an honest unknown, never a verdict', () => {
  const unknown = decomposeDomain('host.acme-corp.example');
  assert.equal(unknown.suffix, null);
  assert.equal(unknown.registrableDomain, null);
  assert.equal(unknown.subdomain, null);
  // The labels are still reported — decomposition being unavailable says
  // nothing about the domain's validity.
  assert.deepEqual(unknown.labels, ['host', 'acme-corp', 'example']);

  const single = decomposeDomain('localhost');
  assert.equal(single.suffix, null);
  assert.deepEqual(single.labels, ['localhost']);
});

// ── Structural validation is preserved ──────────────────────────────────────

test('addressing-standard classes survive the rewrite', async () => {
  const cases = [
    ['8.8.8.8', 'ipv4', 'public'],
    ['192.168.1.1', 'ipv4', 'private'],
    ['100.64.0.1', 'ipv4', 'carrier-grade-nat'],
    ['169.254.1.1', 'ipv4', 'link-local'],
    ['224.0.0.1', 'ipv4', 'multicast'],
    ['::1', 'ipv6', 'loopback'],
    ['fd12:3456::1', 'ipv6', 'unique-local'],
    ['fe80::1', 'ipv6', 'link-local'],
    ['2001:db8::1', 'ipv6', 'global'],
  ];
  for (const [input, kind, addressClass] of cases) {
    const result = await resolveDomainOrIpOSINT(input);
    assert.equal(result.success, true, input);
    assert.equal(result.kind, kind, input);
    assert.equal(result.structural.addressClass, addressClass, input);
  }
});

test('unparseable input still fails honestly, with no network claims', async () => {
  for (const input of ['', 'not a domain!!!', 'localhost']) {
    const result = await resolveDomainOrIpOSINT(input);
    assert.equal(result.success, false, input);
    assert.ok(result.error, input);
    assert.equal(result.structural, undefined, input);
    // No network was attempted for an input that did not parse.
    assert.equal(result.network.calls, undefined, input);
  }
});
