import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatPhoneNumber,
  isTollFree,
  parsePhoneNumber,
  resolvePhoneOSINT,
} from './phone.js';

/** Captures console output for one test and restores it afterwards. */
function captureConsole(t) {
  const captured = { logs: [], warnings: [] };
  const original = { log: console.log, warn: console.warn };
  console.log = (...args) => captured.logs.push(args);
  console.warn = (...args) => captured.warnings.push(args);
  t.after(() => Object.assign(console, original));
  return captured;
}

test('parses a valid UK number and keeps +442071838750 valid', (t) => {
  captureConsole(t);
  const parsed = parsePhoneNumber('+442071838750');
  assert.equal(parsed.isValid, true);
  assert.equal(parsed.countryCode, 'GB');
  assert.equal(parsed.e164, '+442071838750');
  assert.equal(parsed.type, 'valid');
});

test('parses valid French, Chinese, German and Russian numbers', (t) => {
  captureConsole(t);
  const fr = parsePhoneNumber('+33123456789');
  assert.equal(fr.isValid, true);
  assert.equal(fr.countryCode, 'FR');

  const cn = parsePhoneNumber('+8613812345678');
  assert.equal(cn.isValid, true);
  assert.equal(cn.countryCode, 'CN');

  const de = parsePhoneNumber('+4915112345678');
  assert.equal(de.isValid, true);
  assert.equal(de.countryCode, 'DE');

  const ru = parsePhoneNumber('+79161234567');
  assert.equal(ru.isValid, true);
  assert.equal(ru.countryCode, 'RU');
});

test('rejects an unknown country code with a warning', (t) => {
  const captured = captureConsole(t);
  const parsed = parsePhoneNumber('+9999999999');
  assert.equal(parsed.isValid, false);
  assert.equal(parsed.type, 'invalid');
  assert.ok(captured.warnings.length > 0);
});

test('maps an international toll-free number to the toll-free type', (t) => {
  captureConsole(t);
  const parsed = parsePhoneNumber('+448001123456');
  assert.equal(parsed.isValid, true);
  assert.equal(parsed.type, 'toll-free');
  assert.equal(isTollFree('+448001123456'), true);
});

test('NANP parsing is unchanged: +1, bare and formatted domestic', (t) => {
  captureConsole(t);
  for (const input of ['+15125550123', '15125550123', '(512) 555-0123']) {
    const parsed = parsePhoneNumber(input);
    assert.equal(parsed.isValid, true, `${input} should parse`);
    assert.equal(parsed.countryCode, 'US');
    assert.equal(parsed.e164, '+15125550123');
    assert.equal(parsed.areaCode, '512');
    assert.equal(parsed.type, 'valid');
  }
});

test('NANP validation still uses the local area-code database', (t) => {
  captureConsole(t);
  // 555 is not a real NANP area code: the local database rejects it,
  // exactly as before the international parsing change.
  const parsed = parsePhoneNumber('+15551234567');
  assert.equal(parsed.isValid, false);
  assert.equal(parsed.note, 'Unknown area code');
});

test('resolvePhoneOSINT handles an international number', (t) => {
  captureConsole(t);
  const result = resolvePhoneOSINT('+442071838750');
  assert.equal(result.parsed.isValid, true);
  assert.equal(result.parsed.countryCode, 'GB');
  assert.equal(result.parsed.e164, '+442071838750');
  // No NANP area code: no geolocation, but the lookup still succeeds.
  assert.equal(result.geolocation, null);
  assert.equal(typeof result.timestamp, 'string');
});

test('formatPhoneNumber formats international numbers', (t) => {
  captureConsole(t);
  assert.equal(formatPhoneNumber('+442071838750', 'e164'), '+442071838750');
  assert.equal(
    formatPhoneNumber('+442071838750', 'international'),
    '+44 20 7183 8750',
  );
});