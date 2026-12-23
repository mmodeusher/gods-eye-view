import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveEmailOSINT } from './email.js';
import { resolveUsernameOSINT } from './username.js';
import { resolveDomainOrIpOSINT } from './network.js';
import { resolveMediaOSINT } from './media.js';
import { resolveCorrelationOSINT } from './correlate.js';

// ── Stub honesty ─────────────────────────────────────────────────────────────
// The four pure stubs must report "not yet implemented" and nothing else:
// no invented findings, no fabricated lookups, no half-real fields.

const STUBS = [
  ['email', resolveEmailOSINT('someone@example.com'), 'email'],
  ['username', resolveUsernameOSINT('@casey_dev'), 'username'],
  ['media', resolveMediaOSINT('IMG_1234.JPG'), 'media'],
  ['correlation', resolveCorrelationOSINT('who was at the warehouse'), 'correlation'],
];

for (const [name, result, type] of STUBS) {
  test(`the ${name} stub is honest: not implemented, no invented data`, () => {
    assert.equal(result.success, false);
    assert.equal(result.stub, true);
    assert.equal(result.type, type);
    assert.equal(typeof result.error, 'string');
    assert.match(result.error, /not yet implemented/i);
    assert.match(result.error, /Phase 4/);
    // Exactly the contract fields — anything else would be fabricated data.
    assert.deepEqual(Object.keys(result).sort(), [
      'error',
      'stub',
      'success',
      'timestamp',
      'type',
    ]);
    assert.ok(!Number.isNaN(Date.parse(result.timestamp)));
  });
}

// ── Domain/IP structural validation (the trivially-local part) ─────────────

test('a bare domain is structurally validated and flagged as a stub', () => {
  const result = resolveDomainOrIpOSINT('example.com');
  assert.equal(result.success, true);
  assert.equal(result.kind, 'domain');
  assert.equal(result.stub, true);
  assert.deepEqual(result.structural.labels, ['example', 'com']);
  assert.equal(result.structural.labelCount, 2);
  assert.match(result.note, /Phase 4/);
  // Structural facts only — no infrastructure or registration data invented.
  assert.deepEqual(Object.keys(result.structural).sort(), [
    'isPrivate',
    'isReserved',
    'labelCount',
    'labels',
  ]);
});

test('a multi-label domain counts every label', () => {
  const result = resolveDomainOrIpOSINT('sub.domain.example.co.uk');
  assert.equal(result.kind, 'domain');
  assert.equal(result.structural.labelCount, 5);
});

test('IPv4 addresses carry their addressing-standard class', () => {
  const cases = [
    ['8.8.8.8', 'public', false],
    ['192.168.1.1', 'private', true],
    ['10.0.0.5', 'private', true],
    ['172.16.0.1', 'private', true],
    ['172.32.0.1', 'public', false],
    ['127.0.0.1', 'loopback', true],
    ['169.254.1.1', 'link-local', true],
    ['100.64.0.1', 'carrier-grade-nat', true],
    ['224.0.0.1', 'multicast', false],
    ['240.0.0.1', 'reserved', false],
    ['0.0.0.0', 'this-network', false],
  ];
  for (const [input, addressClass, isPrivate] of cases) {
    const result = resolveDomainOrIpOSINT(input);
    assert.equal(result.success, true, `${input} should parse`);
    assert.equal(result.kind, 'ipv4', input);
    assert.equal(result.structural.addressClass, addressClass, input);
    assert.equal(result.structural.isPrivate, isPrivate, input);
  }
});

test('IPv6 addresses carry their addressing-standard class', () => {
  const cases = [
    ['::1', 'loopback', true],
    ['2001:db8::1', 'global', false],
    ['fd12:3456::1', 'unique-local', true],
    ['fe80::1', 'link-local', true],
    [
      'fe80:0000:0000:0000:0000:0000:0000:0001',
      'link-local',
      true,
    ],
  ];
  for (const [input, addressClass, isPrivate] of cases) {
    const result = resolveDomainOrIpOSINT(input);
    assert.equal(result.success, true, `${input} should parse`);
    assert.equal(result.kind, 'ipv6', input);
    assert.equal(result.structural.addressClass, addressClass, input);
    assert.equal(result.structural.isPrivate, isPrivate, input);
  }
});

test('a URL is validated through its host and marked as a URL input', () => {
  const domain = resolveDomainOrIpOSINT('https://example.com/path?q=1');
  assert.equal(domain.success, true);
  assert.equal(domain.inputWasUrl, true);
  assert.equal(domain.kind, 'domain');
  assert.deepEqual(domain.structural.labels, ['example', 'com']);

  const ip = resolveDomainOrIpOSINT('http://192.168.1.1:8080/x');
  assert.equal(ip.success, true);
  assert.equal(ip.inputWasUrl, true);
  assert.equal(ip.kind, 'ipv4');
  assert.equal(ip.structural.addressClass, 'private');
});

test('unparseable network input fails honestly', () => {
  for (const input of ['', 'not a domain!!!', 'localhost']) {
    const result = resolveDomainOrIpOSINT(input);
    assert.equal(result.success, false, input);
    assert.equal(result.stub, true, input);
    assert.ok(result.error, input);
    assert.equal(result.structural, undefined, input);
  }
});

test('the network stub never invents infrastructure or registration data', () => {
  const result = resolveDomainOrIpOSINT('example.com');
  const allowed = new Set([
    'error',
    'input',
    'inputWasUrl',
    'kind',
    'note',
    'stub',
    'structural',
    'success',
    'timestamp',
    'type',
  ]);
  for (const key of Object.keys(result)) {
    assert.ok(allowed.has(key), `unexpected fabricated field: ${key}`);
  }
  for (const banned of ['infrastructure', 'cables', 'whois', 'dns', 'asn']) {
    assert.equal(result[banned], undefined, banned);
  }
});