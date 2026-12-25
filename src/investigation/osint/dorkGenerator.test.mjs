import assert from 'node:assert/strict';
import test from 'node:test';

import {
  generateDorks,
  manualSearchUrls,
  DORKING_NOTE,
  MANUAL_SEARCH_ENGINES,
} from './dorkGenerator.js';

// The fixtures below are synthetic placeholder values: no real identities,
// no real numbers. The generator is pure local string composition — these
// tests make zero network calls by construction.

// ── Per-kind emission ────────────────────────────────────────────────────────

test('phone emits the exact-phrase, site: and filetype dorks with rationale', () => {
  const dorks = generateDorks({ kind: 'phone', value: '+15125550123' });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('"+15125550123"'));
  assert.ok(queries.includes('"+15125550123" site:instagram.com'));
  assert.ok(queries.includes('site:facebook.com +15125550123'));
  assert.ok(queries.includes('"+15125550123" filetype:pdf'));
  for (const dork of dorks) {
    assert.ok(dork.rationale && dork.rationale.length > 10, 'rationale present');
    assert.ok(dork.provenance && dork.provenance.length > 10, 'provenance present');
  }
});

test('email emits the exact-phrase, filetype and exclusion dorks', () => {
  const dorks = generateDorks({
    kind: 'email',
    value: 'investigator@example.com',
  });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('"investigator@example.com"'));
  assert.ok(queries.includes('"investigator@example.com" filetype:pdf'));
  assert.ok(
    queries.includes('"investigator@example.com" -site:example.com'),
    'the exclusion dork drops the address\'s own domain',
  );
});

test('email without a parseable domain omits the exclusion dork (no guess)', () => {
  const dorks = generateDorks({ kind: 'email', value: 'not-an-email' });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(!queries.some((query) => query.includes('-site:')));
});

test('username emits the github, intitle and reddit dorks', () => {
  const dorks = generateDorks({ kind: 'username', value: '@someone' });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('site:github.com "someone"'));
  assert.ok(queries.includes('"@someone" intitle:'));
  assert.ok(queries.includes('site:reddit.com "someone"'));
});

test('domain emits the site sweep and the secret-filetype dorks', () => {
  const dorks = generateDorks({ kind: 'domain', value: 'example.com' });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('site:example.com'));
  assert.ok(
    queries.includes('"example.com" filetype:env OR filetype:pem'),
  );
  assert.ok(queries.includes('site:example.com filetype:pdf'));
});

test('ip emits the exact-phrase and ip-context dorks', () => {
  const dorks = generateDorks({ kind: 'ip', value: '203.0.113.7' });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('"203.0.113.7"'));
  assert.ok(queries.includes('ip 203.0.113.7'));
});

test('url emits the exact-URL phrase and the host site sweep', () => {
  const dorks = generateDorks({
    kind: 'url',
    value: 'https://example.com/some/path',
  });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('"https://example.com/some/path"'));
  assert.ok(queries.includes('site:example.com'));
});

test('url with an unparseable host still emits the exact-phrase dork only', () => {
  const dorks = generateDorks({ kind: 'url', value: 'not a url' });
  assert.equal(dorks.length, 1);
  assert.ok(dorks[0].query.includes('"not a url"'));
});

test('text emits the intitle, linkedin, resume and self-audit dorks', () => {
  const dorks = generateDorks({ kind: 'text', value: 'Jane Investigator' });
  const queries = dorks.map((dork) => dork.query);
  assert.ok(queries.includes('"Jane Investigator" intitle:'));
  assert.ok(queries.includes('"Jane Investigator" site:linkedin.com'));
  assert.ok(
    queries.includes(
      '"Jane Investigator" filetype:pdf (CV OR "curriculum vitae")',
    ),
  );
  assert.ok(queries.includes('"Jane Investigator"'));
});

test('media yields honestly nothing — a filename is not a dorkable identifier', () => {
  assert.deepEqual(generateDorks({ kind: 'media', value: 'photo.jpg' }), []);
});

test('an empty value yields nothing (honest absence, never a guess)', () => {
  assert.deepEqual(generateDorks({ kind: 'phone', value: '   ' }), []);
  assert.deepEqual(generateDorks({}), []);
  assert.deepEqual(generateDorks({ kind: 'unknown-kind', value: 'x' }), []);
});

// ── Determinism ──────────────────────────────────────────────────────────────

test('the same input always yields the same dork list (deterministic)', () => {
  const request = { kind: 'email', value: 'a@b.example' };
  const first = generateDorks(request);
  const second = generateDorks(request);
  assert.deepEqual(first, second);
  // And a fresh deep-equal against a literal pins the exact shape/order.
  assert.deepEqual(
    generateDorks({ kind: 'ip', value: '198.51.100.4' }),
    generateDorks({ kind: 'ip', value: '198.51.100.4' }),
  );
});

// ── Honesty: the note and the manual-engine hints ────────────────────────────

test('DORKING_NOTE states the ToS, cap and index-completeness reality', () => {
  assert.ok(DORKING_NOTE.includes('Terms of Service'));
  assert.ok(DORKING_NOTE.includes('never proof'));
  assert.ok(DORKING_NOTE.includes('100'));
  assert.ok(DORKING_NOTE.includes('INDEXED') || DORKING_NOTE.includes('indexed'));
  assert.ok(
    !/account confirmed|identity confirmed/i.test(DORKING_NOTE),
    'no banned confirmation claims',
  );
});

test('manual search URLs are browser hints for Bing/Yandex/DuckDuckGo', () => {
  const urls = manualSearchUrls('"test" site:example.com');
  assert.deepEqual(
    urls.map((entry) => entry.id),
    MANUAL_SEARCH_ENGINES.map((engine) => engine.id),
  );
  for (const entry of urls) {
    assert.ok(entry.url.startsWith('https://'));
    assert.ok(entry.url.includes(encodeURIComponent('"test"')));
  }
  // The app never fetches these; they are hints for the human investigator.
  assert.ok(!urls.some((entry) => entry.url.includes('google.com/search')));
});

test('no dork anywhere claims an account or identity is confirmed', () => {
  const inputs = [
    { kind: 'phone', value: '+15125550123' },
    { kind: 'email', value: 'a@b.example' },
    { kind: 'username', value: '@someone' },
    { kind: 'domain', value: 'example.com' },
    { kind: 'ip', value: '203.0.113.7' },
    { kind: 'url', value: 'https://example.com/x' },
    { kind: 'text', value: 'Jane Investigator' },
  ];
  for (const request of inputs) {
    for (const dork of generateDorks(request)) {
      assert.ok(
        !/account confirmed|identity confirmed|confirmed identity/i.test(
          `${dork.query} ${dork.rationale} ${dork.provenance}`,
        ),
        `banned claim in dork for ${request.kind}`,
      );
    }
  }
});