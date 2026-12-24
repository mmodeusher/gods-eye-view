import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveEmailOSINT } from './email.js';
import { resolveUsernameOSINT } from './username.js';
import { resolveDomainOrIpOSINT } from './network.js';
import { resolveMediaOSINT } from './media.js';
import { resolveCorrelationOSINT } from './correlate.js';

// ── Stub honesty ─────────────────────────────────────────────────────────────
// Every vertical left the pure-stub list in Phase 4: email, username, the
// network vertical and media (for bytes input) ship real offline-first
// analysis, pinned below and in their own suites. Correlation shipped its
// real engine too (osint/entityGraph.js) — the pin below holds it to the
// hypothesis-engine contract: a graph with evidence, never a bare
// "probably connected" claim. Media's filename-only honesty stays pinned
// just below (the EXIF pipeline is real for bytes input).

test('the correlation vertical is real, not a stub: a graph with evidence, never a bare claim', () => {
  const result = resolveCorrelationOSINT(
    'call 512-555-0123 or email casey@example.com',
  );
  assert.equal(result.success, true);
  assert.equal(result.stub, undefined);
  assert.equal(result.type, 'correlation');
  // A real graph: entities as nodes, scored edges with evidence.
  assert.ok(Array.isArray(result.graph.nodes));
  assert.ok(Array.isArray(result.graph.edges));
  assert.ok(Array.isArray(result.pivots));
  assert.ok(Array.isArray(result.caseMatches));
  assert.ok(result.graph.nodes.length > 0);
  // Hypothesis-engine honesty: every edge carries evidence and confidence;
  // the note never claims identity or account existence.
  for (const edge of result.graph.edges) {
    assert.ok(Array.isArray(edge.evidence) && edge.evidence.length > 0);
    assert.ok(['high', 'medium', 'low'].includes(edge.confidence));
    assert.equal(typeof edge.reason, 'string');
  }
  assert.match(result.note, /hypothesis engine/i);
  assert.match(result.note, /never|no account existence/i);
  const rendered = `${result.note}\n${result.pivots
    .map((pivot) => pivot.reasons.join(' '))
    .join('\n')}`.toLowerCase();
  for (const banned of [
    'is the same person',
    'same identity',
    'account found',
    'account confirmed',
    'identity confirmed',
    'verified',
  ]) {
    assert.ok(!rendered.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('the media vertical keeps filename-only honesty (the EXIF pipeline is pinned in media.test.mjs)', () => {
  const result = resolveMediaOSINT('IMG_1234.JPG');
  assert.equal(result.success, false);
  assert.equal(result.stub, true);
  assert.equal(result.type, 'media');
  // A filename reveals nothing: the honest message asks for the bytes and
  // fabricates no EXIF, GPS or camera data.
  assert.match(result.error, /bytes/i);
  assert.ok(Array.isArray(result.nextSteps));
  assert.equal(result.exif, undefined);
  assert.equal(result.gps, undefined);
  assert.deepEqual(Object.keys(result).sort(), [
    'error',
    'nextSteps',
    'stub',
    'success',
    'timestamp',
    'type',
  ]);
});

// ── Email vertical: offline-first analysis (Phase 4) ────────────────────────
// The email vertical ships real deterministic analysis from bundled data.
// These pins hold it to honesty: provider/role detection tables, structural
// facts for unknown domains, hint-only network steps, and no network.

/** Provider detection table: [address, provider, category]. */
const PROVIDER_CASES = [
  ['john@gmail.com', 'Google (Gmail)', 'free'],
  ['JOHN.DOE@GMAIL.COM', 'Google (Gmail)', 'free'],
  ['john.doe@googlemail.com', 'Google (Gmail)', 'free'],
  ['jane@outlook.com', 'Microsoft (Outlook.com)', 'free'],
  ['jane@hotmail.com', 'Microsoft (Hotmail)', 'free'],
  ['jane@live.com', 'Microsoft (Microsoft Account)', 'free'],
  ['jane@msn.com', 'Microsoft (Microsoft Account)', 'free'],
  ['jane@yahoo.com', 'Yahoo (Yahoo Mail)', 'free'],
  ['jane@ymail.com', 'Yahoo (Yahoo Mail)', 'free'],
  ['jane@rocketmail.com', 'Yahoo (Yahoo Mail)', 'free'],
  ['jane@icloud.com', 'Apple (iCloud Mail)', 'free'],
  ['jane@me.com', 'Apple (iCloud Mail)', 'free'],
  ['jane@mac.com', 'Apple (iCloud Mail)', 'free'],
  ['jane@proton.me', 'Proton (Proton Mail)', 'free'],
  ['jane@protonmail.com', 'Proton (Proton Mail)', 'free'],
  ['jane@pm.me', 'Proton (Proton Mail)', 'free'],
  ['jane@aol.com', 'AOL (AOL Mail)', 'free'],
  ['jane@mail.com', 'mail.com (mail.com)', 'free'],
  ['jane@gmx.com', 'GMX (GMX Mail)', 'free'],
  ['jane@gmx.net', 'GMX (GMX Mail)', 'free'],
  ['jane@gmx.us', 'GMX (GMX Mail)', 'free'],
  ['jane@fastmail.com', 'Fastmail (Fastmail)', 'paid'],
  ['jane@yandex.com', 'Yandex (Yandex Mail)', 'free'],
  ['jane@qq.com', 'Tencent (QQ Mail)', 'free'],
  ['jane@163.com', 'NetEase (163 Mail)', 'free'],
];

test('the email vertical detects providers from bundled data', () => {
  for (const [email, provider, category] of PROVIDER_CASES) {
    const result = resolveEmailOSINT(email);
    assert.equal(result.success, true, email);
    assert.equal(result.type, 'email');
    assert.equal(result.provider, provider, email);
    assert.equal(result.providerCategory, category, email);
    assert.equal(result.accountType, 'public-mailbox-provider', email);
    assert.equal(result.disposableDomainHint, false, email);
    assert.equal(result.isRoleAccount, false, email);
    assert.equal(result.plusTagged, false, email);
  }
});

test('an unknown domain stays structural: no provider, no ownership claim', () => {
  const result = resolveEmailOSINT('casey@acme-corp.example');
  assert.equal(result.success, true);
  assert.equal(result.normalized, 'casey@acme-corp.example');
  assert.equal(result.localPart, 'casey');
  assert.equal(result.domain, 'acme-corp.example');
  // Structural facts only — ownership is never guessed offline.
  assert.equal(result.provider, null);
  assert.equal(result.providerCategory, null);
  assert.equal(result.accountType, 'custom-domain');
  assert.equal(result.disposableDomainHint, false);
  assert.match(result.note, /offline/i);
  // Network steps stay hints, never performed.
  assert.ok(Array.isArray(result.nextSteps));
  assert.ok(result.nextSteps.length > 0);
  for (const step of result.nextSteps) {
    assert.match(step, /opt-in|not performed/i, step);
  }
});

test('role-account local parts are detected', () => {
  const roles = [
    'info',
    'admin',
    'support',
    'sales',
    'contact',
    'help',
    'office',
    'press',
    'privacy',
    'security',
    'billing',
    'noreply',
    'no-reply',
    'webmaster',
    'postmaster',
    'abuse',
  ];
  for (const local of roles) {
    const result = resolveEmailOSINT(`${local}@example.com`);
    assert.equal(result.success, true, local);
    assert.equal(result.isRoleAccount, true, local);
  }
  const normal = resolveEmailOSINT('casey@example.com');
  assert.equal(normal.isRoleAccount, false);
});

test('disposable-domain hints come only from the bundled list', () => {
  const hinted = resolveEmailOSINT('casey@mailinator.com');
  assert.equal(hinted.success, true);
  assert.equal(hinted.disposableDomainHint, true);

  const notHinted = resolveEmailOSINT('casey@gmail.com');
  assert.equal(notHinted.disposableDomainHint, false);

  // A miss proves nothing: an unlisted domain is simply not hinted, and the
  // result never claims the address is *not* disposable.
  const unknown = resolveEmailOSINT('casey@some-startup.dev');
  assert.equal(unknown.disposableDomainHint, false);
  assert.equal(unknown.notDisposable, undefined);
});

test('a +tag is an indicator, never an identity change', () => {
  const result = resolveEmailOSINT('Casey+newsletter@Gmail.com');
  assert.equal(result.success, true);
  assert.equal(result.plusTagged, true);
  // The tag survives normalization; the address is lowercased, not rewritten.
  assert.equal(result.normalized, 'casey+newsletter@gmail.com');
  assert.equal(result.localPart, 'casey+newsletter');
  assert.ok(result.normalized.includes('+newsletter'));
});

test('structurally invalid addresses fail honestly', () => {
  const invalid = [
    '',
    '   ',
    'not-an-email',
    'a@@example.com',
    'a@b', // no dot
    'a@b.c', // one-letter TLD
    'casey@localhost', // single-label hostname fails by design
    '.casey@example.com', // leading dot
    'casey.@example.com', // trailing dot
    'casey..doe@example.com', // doubled dot
    'casey doe@example.com', // whitespace
    'casey@exa mple.com', // whitespace in the domain
    'casey@-example.com', // leading-hyphen label
  ];
  for (const input of invalid) {
    const result = resolveEmailOSINT(input);
    assert.equal(result.success, false, JSON.stringify(input));
    assert.equal(result.type, 'email');
    assert.ok(result.error, JSON.stringify(input));
    // A failed parse fabricates nothing: no provider, no findings-shaped data.
    assert.equal(result.provider, undefined, JSON.stringify(input));
    assert.equal(result.accountType, undefined, JSON.stringify(input));
    assert.ok(!Number.isNaN(Date.parse(result.timestamp)));
  }
});

test('the email vertical never reaches the network', (t) => {
  let fetchCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('the email vertical must not fetch');
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  resolveEmailOSINT('casey@gmail.com');
  resolveEmailOSINT('casey@acme-corp.example');
  resolveEmailOSINT('casey@mailinator.com');
  resolveEmailOSINT('not-an-email');
  assert.equal(fetchCalls, 0);
});

// ── Username vertical: offline-first platform templates (Phase 4) ───────────
// The username vertical ships normalization plus bundled, display-only URL
// templates. These pins hold it to honesty: template correctness, plausibility
// rules, no account-existence claims, and no network.

test('the username vertical normalizes handles without folding case', () => {
  const cases = [
    ['@casey_dev', 'casey_dev'],
    ['casey_dev', 'casey_dev'],
    ['  @Casey_Dev  ', 'Casey_Dev'],
    ['@Casey', 'Casey'],
  ];
  for (const [input, normalized] of cases) {
    const result = resolveUsernameOSINT(input);
    assert.equal(result.success, true, input);
    assert.equal(result.type, 'username');
    assert.equal(result.normalized, normalized, input);
    // Case is preserved: it is identity, not noise.
    assert.equal(result.input, input.trim(), input);
  }
});

test('platform templates are built from the bundled data and labelled unverified', () => {
  const result = resolveUsernameOSINT('@casey_dev');
  assert.equal(result.platformCount, result.platforms.length);
  assert.ok(result.platformCount > 0);

  const byId = Object.fromEntries(
    result.platforms.map((entry) => [entry.id, entry]),
  );
  // Template correctness: the well-known public URL conventions.
  assert.equal(byId.github.url, 'https://github.com/casey_dev');
  assert.equal(byId.x.url, 'https://x.com/casey_dev');
  assert.equal(byId.reddit.url, 'https://www.reddit.com/user/casey_dev');
  assert.equal(byId.telegram.url, 'https://t.me/casey_dev');
  assert.equal(
    byId.hackernews.url,
    'https://news.ycombinator.com/user?id=casey_dev',
  );
  assert.equal(byId.dockerhub.url, 'https://hub.docker.com/u/casey_dev');
  assert.equal(byId.wordpress.url, 'https://casey_dev.wordpress.com');

  // The list is a lead, clearly labelled: unverified — check manually.
  assert.match(result.note, /unverified/i);
  assert.match(result.note, /check manually/i);
  assert.match(result.note, /claims whether an account exists/i);

  // No account-existence claims anywhere: each entry carries exactly the
  // display fields, nothing that could read as a verification result.
  for (const entry of result.platforms) {
    assert.deepEqual(Object.keys(entry).sort(), [
      'id',
      'name',
      'plausible',
      'url',
    ]);
    assert.equal(entry.exists, undefined);
    assert.equal(entry.verified, undefined);
    assert.equal(entry.checked, undefined);
  }
  for (const step of result.nextSteps) {
    assert.match(step, /never|not as one identity/i, step);
  }
});

test('plausibility follows the published length/charset rules only', () => {
  const result = resolveUsernameOSINT('casey_dev');
  const byId = Object.fromEntries(
    result.platforms.map((entry) => [entry.id, entry]),
  );
  // 'casey_dev' (8 chars): underscores pass X/Reddit/Telegram/Twitch and
  // the Instagram/TikTok charsets (which include '_'), and fail GitHub's
  // (letters, digits, hyphens only).
  assert.equal(byId.x.plausible, true);
  assert.equal(byId.reddit.plausible, true);
  assert.equal(byId.telegram.plausible, true);
  assert.equal(byId.twitch.plausible, true);
  assert.equal(byId.github.plausible, false); // underscore not in charset
  assert.equal(byId.instagram.plausible, true); // '_' is in the charset
  assert.equal(byId.tiktok.plausible, true); // '_' is in the charset
  // Platforms with no published rules are plausible — nothing to violate.
  assert.equal(byId.facebook.plausible, true);
  assert.equal(byId.youtube.plausible, true);

  // A dot passes Instagram/TikTok but fails GitHub/X — the charsets differ.
  const dotted = resolveUsernameOSINT('case.y');
  const dottedById = Object.fromEntries(
    dotted.platforms.map((entry) => [entry.id, entry]),
  );
  assert.equal(dottedById.instagram.plausible, true);
  assert.equal(dottedById.tiktok.plausible, true);
  assert.equal(dottedById.github.plausible, false); // dot not in charset
  assert.equal(dottedById.x.plausible, false); // dot not in charset
  assert.equal(dottedById.reddit.plausible, false); // dot not in charset

  // Length rules bite in both directions.
  const long = resolveUsernameOSINT('a'.repeat(20));
  const longById = Object.fromEntries(
    long.platforms.map((entry) => [entry.id, entry]),
  );
  assert.equal(longById.x.plausible, false); // over X's 15
  assert.equal(longById.github.plausible, true); // under GitHub's 39
  const short = resolveUsernameOSINT('ab');
  const shortById = Object.fromEntries(
    short.platforms.map((entry) => [entry.id, entry]),
  );
  assert.equal(shortById.tiktok.plausible, true); // at TikTok's minimum
  assert.equal(shortById.reddit.plausible, false); // under Reddit's 3
  assert.equal(shortById.telegram.plausible, false); // under Telegram's 5
});

test('not-a-handle input fails honestly', () => {
  for (const input of ['', '   ', '@', '@a b', 'casey@dev', 'two words']) {
    const result = resolveUsernameOSINT(input);
    assert.equal(result.success, false, JSON.stringify(input));
    assert.equal(result.type, 'username');
    assert.ok(result.error, JSON.stringify(input));
    // A failed parse fabricates nothing.
    assert.equal(result.platforms, undefined, JSON.stringify(input));
    assert.ok(!Number.isNaN(Date.parse(result.timestamp)));
  }
});

test('the username vertical never reaches the network', (t) => {
  let fetchCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('the username vertical must not fetch');
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  resolveUsernameOSINT('@casey_dev');
  resolveUsernameOSINT('casey');
  resolveUsernameOSINT('not a handle');
  assert.equal(fetchCalls, 0);
});

// ── Domain/IP vertical: real structural analysis (Phase 4) ──────────────────
// The network vertical ships real local analysis now: addressing-standard
// classes and bundled public-suffix decomposition. RDAP/DNS enrichment is
// opt-in (network.test.mjs pins that); with the switch off the result is
// purely local and says so.

test('a bare domain is structurally validated, with no stub flag', async () => {
  const result = await resolveDomainOrIpOSINT('example.com');
  assert.equal(result.success, true);
  assert.equal(result.kind, 'domain');
  // Real analysis, not a stub — but no network claims either.
  assert.equal(result.stub, undefined);
  assert.deepEqual(result.structural.labels, ['example', 'com']);
  assert.equal(result.structural.labelCount, 2);
  assert.equal(result.network.enabled, false);
  assert.equal(result.network.calls, undefined);
  assert.match(result.note, /network lookups.*disabled/i);
  // Structural facts only — no infrastructure or registration data invented.
  assert.deepEqual(Object.keys(result.structural).sort(), [
    'isPrivate',
    'isReserved',
    'labelCount',
    'labels',
  ]);
  // Bundled public-suffix decomposition, honest when the suffix is unknown.
  assert.equal(result.decomposition.suffix, 'com');
  assert.equal(result.decomposition.registrableDomain, 'example.com');
});

test('a multi-label domain counts every label and decomposes', async () => {
  const result = await resolveDomainOrIpOSINT('sub.domain.example.co.uk');
  assert.equal(result.kind, 'domain');
  assert.equal(result.structural.labelCount, 5);
  assert.equal(result.decomposition.suffix, 'co.uk');
  assert.equal(result.decomposition.registrableDomain, 'example.co.uk');
  assert.equal(result.decomposition.subdomain, 'sub.domain');
});

test('IPv4 addresses carry their addressing-standard class', async () => {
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
    const result = await resolveDomainOrIpOSINT(input);
    assert.equal(result.success, true, `${input} should parse`);
    assert.equal(result.kind, 'ipv4', input);
    assert.equal(result.structural.addressClass, addressClass, input);
    assert.equal(result.structural.isPrivate, isPrivate, input);
  }
});

test('IPv6 addresses carry their addressing-standard class', async () => {
  const cases = [
    ['::1', 'loopback', true],
    ['2001:db8::1', 'global', false],
    ['fd12:3456::1', 'unique-local', true],
    ['fe80::1', 'link-local', true],
    ['fe80:0000:0000:0000:0000:0000:0000:0001', 'link-local', true],
  ];
  for (const [input, addressClass, isPrivate] of cases) {
    const result = await resolveDomainOrIpOSINT(input);
    assert.equal(result.success, true, `${input} should parse`);
    assert.equal(result.kind, 'ipv6', input);
    assert.equal(result.structural.addressClass, addressClass, input);
    assert.equal(result.structural.isPrivate, isPrivate, input);
  }
});

test('a URL is validated through its host and marked as a URL input', async () => {
  const domain = await resolveDomainOrIpOSINT('https://example.com/path?q=1');
  assert.equal(domain.success, true);
  assert.equal(domain.inputWasUrl, true);
  assert.equal(domain.kind, 'domain');
  assert.deepEqual(domain.structural.labels, ['example', 'com']);

  const ip = await resolveDomainOrIpOSINT('http://192.168.1.1:8080/x');
  assert.equal(ip.success, true);
  assert.equal(ip.inputWasUrl, true);
  assert.equal(ip.kind, 'ipv4');
  assert.equal(ip.structural.addressClass, 'private');
});

test('unparseable network input fails honestly', async () => {
  for (const input of ['', 'not a domain!!!', 'localhost']) {
    const result = await resolveDomainOrIpOSINT(input);
    assert.equal(result.success, false, input);
    assert.ok(result.error, input);
    assert.equal(result.structural, undefined, input);
  }
});

test('the network vertical never invents infrastructure or registration data', async () => {
  const result = await resolveDomainOrIpOSINT('example.com');
  const allowed = new Set([
    'decomposition',
    'error',
    'input',
    'inputWasUrl',
    'kind',
    'network',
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
  // With the opt-in switch off, no network call is even represented.
  assert.equal(result.network.enabled, false);
  assert.equal(result.network.calls, undefined);
});
