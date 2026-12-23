import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INPUT_KINDS,
  KIND_HANDLERS,
  detectInputKind,
  handlerForKind,
} from './osintInputKind.js';

// ── Precedence table ─────────────────────────────────────────────────────────
// One row per decision the deterministic floor makes, grouped by kind and in
// the plan's precedence order (phone → email → ip → media → domain → url →
// @username → text).

const TABLE = [
  // phone — NANP shapes and E.164-style international numbers
  ['512-555-0123', 'phone', 'NANP with dashes'],
  ['(512) 555-0123', 'phone', 'NANP with parentheses'],
  ['5551234567', 'phone', 'NANP plain digits'],
  ['+15125550123', 'phone', 'E.164 NANP'],
  ['15125550123', 'phone', 'country code without plus'],
  ['+442079460958', 'phone', 'international number'],
  ['+33123456789', 'phone', 'international number'],

  // email — always beats a phone-shaped local part or domain
  ['someone@example.com', 'email', 'plain address'],
  ['first.last+tag@sub.example.co.uk', 'email', 'plus tag and subdomain'],

  // ip — IPv4 with in-range octets, IPv6 with or without compression
  ['192.168.1.1', 'ip', 'IPv4 private'],
  ['8.8.8.8', 'ip', 'IPv4 public'],
  ['10.0.0.0', 'ip', 'IPv4 boundary'],
  ['2001:db8::1', 'ip', 'IPv6 compressed'],
  ['::1', 'ip', 'IPv6 loopback'],
  ['fe80:0000:0000:0000:0000:0000:0000:0001', 'ip', 'IPv6 full form'],
  ['999.999.999.999', 'text', 'octets out of range, not a domain either'],
  ['256.1.1.1', 'text', 'octet out of range'],
  ['2001:db8:1:2:3:4:5:6:7', 'text', 'nine groups is not IPv6'],
  ['2001:zzzz::1', 'text', 'non-hex group is not IPv6'],

  // media — file references with a known extension, checked before domain
  // because `photo.jpg` is domain-shaped
  ['IMG_1234.JPG', 'media', 'bare filename with media extension'],
  ['photo.jpg', 'media', 'lowercase filename'],
  ['./photo.png', 'media', 'relative path'],
  ['/tmp/clip.mp4', 'media', 'absolute path with video extension'],
  ['voice-note.ogg', 'media', 'audio extension'],
  ['https://example.com/photo.jpg', 'url', 'a scheme makes it a URL, not a file reference'],

  // domain — bare hostnames
  ['example.com', 'domain', 'registrable domain'],
  ['sub.domain.example.co.uk', 'domain', 'multi-label domain'],
  ['localhost', 'text', 'no dot: too ambiguous for the floor'],

  // url — http(s) with any path
  ['https://example.com/path?q=1', 'url', 'https with query'],
  ['http://127.0.0.1:8080/x', 'url', 'http to a loopback host'],

  // username — only an explicit @handle counts
  ['@casey_dev', 'username', 'handle with underscore'],
  ['@casey', 'username', 'short handle'],
  ['casey_dev', 'text', 'bare handle without @ is conservative'],

  // text — everything else, including empties and non-strings
  ['just some words', 'text', 'free text'],
  ['', 'text', 'empty input'],
  ['   ', 'text', 'whitespace only'],
  [null, 'text', 'null'],
  [undefined, 'text', 'undefined'],
  [42, 'text', 'number'],
];

test('detectInputKind follows the precedence table', () => {
  for (const [input, expected] of TABLE) {
    assert.equal(
      detectInputKind(input),
      expected,
      `input ${JSON.stringify(input)} should detect as ${expected}`,
    );
  }
});

test('every detected kind is a known input kind', () => {
  for (const [input] of TABLE) {
    assert.ok(
      INPUT_KINDS.includes(detectInputKind(input)),
      `${JSON.stringify(input)} produced an unknown kind`,
    );
  }
});

test('detection is deterministic: repeated calls agree', () => {
  for (const [input] of TABLE) {
    const first = detectInputKind(input);
    assert.equal(detectInputKind(input), first);
    assert.equal(detectInputKind(`  ${String(input ?? '')}  `), first);
  }
});

// ── Kind → handler routing map ───────────────────────────────────────────────

test('every kind routes to a registered vertical handler', () => {
  const registered = [
    'phone',
    'email',
    'username',
    'domain',
    'ip',
    'media',
    'correlation',
  ];
  for (const kind of INPUT_KINDS) {
    assert.ok(
      registered.includes(handlerForKind(kind)),
      `${kind} routes to an unregistered handler`,
    );
  }
  // The six verticals' kinds are exactly the map's keys.
  assert.deepEqual(Object.keys(KIND_HANDLERS).sort(), [...INPUT_KINDS].sort());
});

test('url rides the domain/IP vertical and free text rides correlation', () => {
  assert.equal(handlerForKind('url'), 'domain');
  assert.equal(handlerForKind('text'), 'correlation');
  assert.equal(handlerForKind('phone'), 'phone');
  assert.equal(handlerForKind('email'), 'email');
  assert.equal(handlerForKind('username'), 'username');
  assert.equal(handlerForKind('media'), 'media');
  assert.equal(handlerForKind('domain'), 'domain');
  assert.equal(handlerForKind('ip'), 'ip');
});

test('an unknown kind degrades to correlation rather than throwing', () => {
  assert.equal(handlerForKind('banana'), 'correlation');
  assert.equal(handlerForKind(undefined), 'correlation');
});