/**
 * EXIF/TIFF reader — the media vertical's local parser.
 *
 * Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md §3.3e)
 * ships a hand-rolled reader for the high-value EXIF tags rather than a
 * dependency: the repo is offline-first and dependency-light, and the tags
 * that matter to an investigator (capture datetime, GPS, camera make/
 * model/serial, lens, software, description, orientation) are a small,
 * well-specified slice of the format. Nothing here phones home, and
 * nothing is invented: a tag that is absent is reported as `null`.
 *
 * Coverage, stated honestly:
 * - JPEG with an APP1/Exif block, and standalone TIFF files.
 * - IFD0 + the Exif sub-IFD + the GPS sub-IFD, both byte orders.
 * - High-value tags only (see `HIGH_VALUE_TAGS`). Unknown tags are
 *   skipped, never guessed at.
 * - MakerNote payloads (tag 0x927c) are reported as present but NOT
 *   parsed — vendor-internal layouts are out of scope, and camera
 *   manufacturers frequently hide serials there; that absence is stated
 *   in the result rather than papered over.
 * - `stripExif` removes every APP1 segment from a JPEG (APP1 carries
 *   both EXIF and XMP) so exported bytes carry no EXIF; it never
 *   mutates the input. Stripping a TIFF is refused: EXIF *is* the
 *   container there, and removing it would destroy the file.
 *
 * The EXIF specification is public (CP-RIF / CIPA / JEDA); tag IDs and
 * type codes below are facts from those standards.
 *
 * @module osint/exifReader
 */

/** EXIF type codes → element size in bytes (Exif standard, section 4.3). */
const TYPE_SIZE = Object.freeze({
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
});

/**
 * The high-value IFD0/Exif tags this reader surfaces, by tag ID.
 * Every other tag is skipped. `kind` tells the reader how to decode.
 */
const HIGH_VALUE_TAGS = Object.freeze({
  0x010e: { key: 'imageDescription', kind: 'ascii' },
  0x010f: { key: 'make', kind: 'ascii' },
  0x0110: { key: 'model', kind: 'ascii' },
  0x0112: { key: 'orientation', kind: 'short' },
  0x0131: { key: 'software', kind: 'ascii' },
  0x0132: { key: 'dateTime', kind: 'ascii' },
  0x013b: { key: 'artist', kind: 'ascii' },
  0x8298: { key: 'copyright', kind: 'ascii' },
  // 0x8769 (Exif sub-IFD) and 0x8825 (GPS sub-IFD) are followed, not read.
  0x9000: { key: 'exifVersion', kind: 'undefined' },
  0x9003: { key: 'dateTimeOriginal', kind: 'ascii' },
  0x9004: { key: 'dateTimeDigitized', kind: 'ascii' },
  0x927c: { key: 'makerNotePresent', kind: 'presence' },
  0x9286: { key: 'userComment', kind: 'userComment' },
  0xa431: { key: 'bodySerialNumber', kind: 'ascii' },
  0xa433: { key: 'lensMake', kind: 'ascii' },
  0xa434: { key: 'lensModel', kind: 'ascii' },
  0xa435: { key: 'lensSerialNumber', kind: 'ascii' },
});

/** GPS IFD tags worth converting (Exif standard, GPS tags). */
const GPS_TAGS = Object.freeze({
  0x0002: 'latitudeRef',
  0x0003: 'latitude',
  0x0004: 'longitudeRef',
  0x0005: 'longitude',
  0x0006: 'altitudeRef',
  0x0007: 'altitude',
});

/** The empty tag set every result starts from — absent stays null. */
function emptyTags() {
  return {
    make: null,
    model: null,
    orientation: null,
    imageDescription: null,
    software: null,
    dateTime: null,
    artist: null,
    copyright: null,
    exifVersion: null,
    dateTimeOriginal: null,
    dateTimeDigitized: null,
    makerNotePresent: null,
    userComment: null,
    bodySerialNumber: null,
    lensMake: null,
    lensModel: null,
    lensSerialNumber: null,
  };
}

/**
 * @param {unknown} input - ArrayBuffer, typed array, or DataView
 * @returns {Uint8Array | null} A byte view, or null when not bytes.
 */
function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

/**
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {boolean} little
 * @returns {number} A 16-bit unsigned integer.
 */
function readU16(bytes, offset, little) {
  return little
    ? bytes[offset] | (bytes[offset + 1] << 8)
    : (bytes[offset] << 8) | bytes[offset + 1];
}

/**
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {boolean} little
 * @returns {number} A 32-bit unsigned integer.
 */
function readU32(bytes, offset, little) {
  return little
    ? (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>>
        0
    : ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
        0;
}

/**
 * Read one 12-byte IFD entry.
 * @param {Uint8Array} bytes
 * @param {number} offset - Entry start
 * @param {boolean} little
 * @returns {{ tag: number, type: number, count: number, valueOffset: number, inline: boolean } | null}
 */
function readEntry(bytes, offset, little) {
  if (offset + 12 > bytes.length) return null;
  const tag = readU16(bytes, offset, little);
  const type = readU16(bytes, offset + 2, little);
  const count = readU32(bytes, offset + 4, little);
  const size = TYPE_SIZE[type];
  if (!size || count === 0 || count > 1_000_000) return null;
  const inline = count * size <= 4;
  return {
    tag,
    type,
    count,
    valueOffset: inline ? offset + 8 : readU32(bytes, offset + 8, little),
    inline,
  };
}

/**
 * Decode an IFD entry's value per its declared type. Unknown or
 * out-of-bounds values decode to null — never invented.
 * @param {Uint8Array} bytes
 * @param {object} entry
 * @param {boolean} little
 * @returns {unknown} A string, number, boolean, number[] or null.
 */
function decodeValue(bytes, entry, little) {
  const { type, count, valueOffset } = entry;
  const size = TYPE_SIZE[type];
  // Inline values live in the entry's own 4-byte field (which readEntry
  // reports as valueOffset); offset values live in the data area.
  const base = valueOffset;
  if (base + count * size > bytes.length) return null;
  if (type === 2) {
    // ASCII: NUL-terminated string.
    let end = base;
    const limit = Math.min(base + count, bytes.length);
    while (end < limit && bytes[end] !== 0) end++;
    const text = new TextDecoder('ascii')
      .decode(bytes.subarray(base, end))
      .replace(/\0+$/, '');
    return text.length ? text : null;
  }
  if (type === 3 || type === 8) {
    // SHORT (or the rarely-seen type 8): first value, or null.
    return count >= 1 ? readU16(bytes, base, little) : null;
  }
  if (type === 4 || type === 9) {
    return count >= 1 ? readU32(bytes, base, little) : null;
  }
  if (type === 5 || type === 10) {
    // RATIONAL: numerator/denominator pairs.
    const values = [];
    for (let i = 0; i < count; i++) {
      const numerator = readU32(bytes, base + i * 8, little);
      const denominator = readU32(bytes, base + i * 8 + 4, little);
      values.push(denominator === 0 ? null : numerator / denominator);
    }
    return values;
  }
  if (type === 1 || type === 7) {
    // BYTE / UNDEFINED: raw bytes (callers interpret per tag).
    return bytes.subarray(base, base + count);
  }
  return null;
}

/**
 * Decode an ASCII-ish tag whose payload may be typed UNDEFINED by some
 * writers (e.g. BodySerialNumber): strings pass through, byte arrays
 * decode as NUL-trimmed ASCII.
 * @param {Uint8Array} bytes
 * @param {object} entry
 * @param {boolean} little
 * @returns {string | null}
 */
function decodeStringish(bytes, entry, little) {
  const value = decodeValue(bytes, entry, little);
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) {
    const text = new TextDecoder('ascii').decode(value).replace(/\0+$/, '');
    return text.length ? text : null;
  }
  return null;
}

/**
 * Decode a UserComment: an 8-byte character-code prefix followed by the
 * comment text ('ASCII\0…' or 'UNICODE\0' per the Exif standard).
 * @param {Uint8Array} bytes
 * @param {object} entry
 * @param {boolean} little
 * @returns {string | null}
 */
function decodeUserComment(bytes, entry, little) {
  const value = decodeValue(bytes, entry, little);
  if (!(value instanceof Uint8Array) || value.length < 8) return null;
  const code = new TextDecoder('ascii').decode(value.subarray(0, 8));
  const text = value.subarray(8);
  if (!text.length) return null;
  if (code.startsWith('UNICODE')) {
    return new TextDecoder('utf-16le').decode(text) || null;
  }
  return new TextDecoder('ascii').decode(text).replace(/\0+$/, '') || null;
}

/**
 * Parse one IFD into high-value tags, following sub-IFD pointers.
 * @param {Uint8Array} bytes
 * @param {number} ifdOffset
 * @param {boolean} little
 * @param {object} tags - The tag set being filled
 * @returns {{ exifIfd: number | null, gpsIfd: number | null }}
 */
function parseIfd(bytes, ifdOffset, little, tags) {
  let exifIfd = null;
  let gpsIfd = null;
  if (ifdOffset + 2 > bytes.length) return { exifIfd, gpsIfd };
  const count = readU16(bytes, ifdOffset, little);
  if (count === 0 || count > 1000) return { exifIfd, gpsIfd };
  for (let i = 0; i < count; i++) {
    const entry = readEntry(bytes, ifdOffset + 2 + i * 12, little);
    if (!entry) break;
    if (entry.tag === 0x8769) {
      // Exif sub-IFD pointer (LONG).
      const pointer = decodeValue(bytes, entry, little);
      if (typeof pointer === 'number') exifIfd = pointer;
      continue;
    }
    if (entry.tag === 0x8825) {
      // GPS sub-IFD pointer (LONG).
      const pointer = decodeValue(bytes, entry, little);
      if (typeof pointer === 'number') gpsIfd = pointer;
      continue;
    }
    const spec = HIGH_VALUE_TAGS[entry.tag];
    if (!spec) continue;
    if (spec.kind === 'ascii') {
      tags[spec.key] = decodeStringish(bytes, entry, little);
    } else if (spec.kind === 'short') {
      const value = decodeValue(bytes, entry, little);
      tags[spec.key] = typeof value === 'number' ? value : null;
    } else if (spec.kind === 'presence') {
      tags[spec.key] = true; // MakerNote: present, never parsed.
    } else if (spec.kind === 'userComment') {
      tags[spec.key] = decodeUserComment(bytes, entry, little);
    } else if (spec.kind === 'undefined') {
      const value = decodeValue(bytes, entry, little);
      tags[spec.key] =
        value instanceof Uint8Array
          ? new TextDecoder('ascii').decode(value) || null
          : null;
    }
  }
  return { exifIfd, gpsIfd };
}

/**
 * Convert a GPS coordinate (degrees/minutes/seconds rationals + a
 * hemisphere reference) to decimal degrees. West/South are negative.
 * @param {string | null} ref - 'N'/'S' or 'E'/'W'
 * @param {unknown} dms - [degrees, minutes, seconds] rationals
 * @returns {number | null} Decimal degrees, or null when unparseable.
 */
export function gpsToDecimal(ref, dms) {
  if (!Array.isArray(dms) || dms.length < 3) return null;
  const [degrees, minutes, seconds] = dms;
  if (
    typeof degrees !== 'number' ||
    typeof minutes !== 'number' ||
    typeof seconds !== 'number' ||
    !Number.isFinite(degrees) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds)
  ) {
    return null;
  }
  let decimal = Math.abs(degrees) + minutes / 60 + seconds / 3600;
  const reference = String(ref ?? '').toUpperCase();
  if (reference === 'S' || reference === 'W') decimal = -decimal;
  return Math.round(decimal * 1e6) / 1e6;
}

/**
 * Parse the GPS sub-IFD into decimal coordinates when present.
 * @param {Uint8Array} bytes
 * @param {number} gpsIfd
 * @param {boolean} little
 * @returns {object | null} `{ latitude, longitude, altitude, altitudeRef }`
 */
function parseGps(bytes, gpsIfd, little) {
  const raw = {
    latitudeRef: null,
    latitude: null,
    longitudeRef: null,
    longitude: null,
    altitudeRef: null,
    altitude: null,
  };
  if (gpsIfd + 2 > bytes.length) return null;
  const count = readU16(bytes, gpsIfd, little);
  if (count === 0 || count > 1000) return null;
  for (let i = 0; i < count; i++) {
    const entry = readEntry(bytes, gpsIfd + 2 + i * 12, little);
    if (!entry) break;
    const key = GPS_TAGS[entry.tag];
    if (!key) continue;
    raw[key] = decodeValue(bytes, entry, little);
  }
  const latitude = gpsToDecimal(raw.latitudeRef, raw.latitude);
  const longitude = gpsToDecimal(raw.longitudeRef, raw.longitude);
  if (latitude == null || longitude == null) return null;
  // Altitude arrives as a RATIONAL value list; take the first element.
  const altitudeValues = Array.isArray(raw.altitude)
    ? raw.altitude
    : [raw.altitude];
  const altitude =
    typeof altitudeValues[0] === 'number' && Number.isFinite(altitudeValues[0])
      ? Math.round(altitudeValues[0] * 1e3) / 1e3
      : null;
  const altitudeRef =
    raw.altitudeRef instanceof Uint8Array && raw.altitudeRef.length >= 1
      ? raw.altitudeRef[0] === 1
        ? 'below-sea-level'
        : 'above-sea-level'
      : null;
  return { latitude, longitude, altitude, altitudeRef };
}

/**
 * Locate the APP1/Exif block of a JPEG, if any.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array | null} The TIFF block (after the 'Exif\0\0'
 *   preamble), or null when the JPEG carries no EXIF.
 */
function findJpegExif(bytes) {
  let offset = 2; // past SOI
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++; // resynchronise on malformed padding
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xd9) return null; // EOI: no EXIF ahead
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2; // standalone markers carry no length
      continue;
    }
    const length = readU16(bytes, offset + 2, false); // JPEG lengths are big-endian
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    if (marker === 0xe1) {
      const start = offset + 4;
      if (
        bytes[start] === 0x45 && // 'E'
        bytes[start + 1] === 0x78 && // 'x'
        bytes[start + 2] === 0x69 && // 'i'
        bytes[start + 3] === 0x66 && // 'f'
        bytes[start + 4] === 0x00 &&
        bytes[start + 5] === 0x00
      ) {
        return bytes.subarray(start + 6);
      }
    }
    offset += 2 + length;
  }
  return null;
}

/**
 * Parse EXIF metadata from media bytes.
 *
 * Accepts an ArrayBuffer or any typed-array view. Returns the container
 * format (`'jpeg'`/`'tiff'`, null when neither), whether an EXIF block
 * was found, the high-value tags (null when absent — never invented),
 * and GPS decimal coordinates when a GPS sub-IFD is present.
 *
 * @param {ArrayBuffer | Uint8Array | ArrayBufferView} input
 * @returns {{
 *   format: 'jpeg' | 'tiff' | null,
 *   hasExif: boolean,
 *   tags: object | null,
 *   gps: { latitude: number, longitude: number, altitude: number | null, altitudeRef: string | null } | null
 * }}
 */
export function parseExif(input) {
  const bytes = toBytes(input);
  if (!bytes || bytes.length < 8) {
    return { format: null, hasExif: false, tags: null, gps: null };
  }

  // JPEG container: EXIF lives in an APP1 segment.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const tiff = findJpegExif(bytes);
    if (!tiff) {
      return { format: 'jpeg', hasExif: false, tags: null, gps: null };
    }
    return finishTiff(tiff, 'jpeg');
  }

  // TIFF container: the file is its own EXIF structure.
  const isTiff =
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00);
  if (isTiff) {
    return finishTiff(bytes, 'tiff');
  }

  return { format: null, hasExif: false, tags: null, gps: null };
}

/**
 * Finish parsing a TIFF block (the APP1 payload or a standalone file).
 * @param {Uint8Array} bytes
 * @param {'jpeg' | 'tiff'} format - The container the block came from.
 * @returns {{ format: 'jpeg' | 'tiff' | null, hasExif: boolean, tags: object | null, gps: object | null }}
 */
function finishTiff(bytes, format) {
  const little = bytes[0] === 0x49 && bytes[1] === 0x49;
  const big = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!little && !big) {
    return { format: null, hasExif: false, tags: null, gps: null };
  }
  const ifdOffset = readU32(bytes, 4, little);
  if (ifdOffset + 2 > bytes.length) {
    return { format: null, hasExif: false, tags: null, gps: null };
  }
  const tags = emptyTags();
  const { exifIfd, gpsIfd } = parseIfd(bytes, ifdOffset, little, tags);
  if (exifIfd != null) {
    parseIfd(bytes, exifIfd, little, tags);
  }
  const gps = gpsIfd != null ? parseGps(bytes, gpsIfd, little) : null;
  return { format, hasExif: true, tags, gps };
}

/**
 * Strip EXIF from media bytes for the export-safety workflow.
 *
 * JPEG: every APP1 segment is removed (APP1 carries both EXIF and XMP),
 * and the remaining segments are copied verbatim — the input is never
 * mutated. Non-JPEG containers are refused honestly: EXIF stripping
 * applies to JPEG APP1, and on a TIFF the EXIF *is* the file.
 *
 * @param {ArrayBuffer | Uint8Array | ArrayBufferView} input
 * @returns {{ ok: boolean, bytes?: Uint8Array, reason?: string }}
 */
export function stripExif(input) {
  const bytes = toBytes(input);
  if (!bytes) {
    return { ok: false, reason: 'No media bytes provided.' };
  }
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) {
    return {
      ok: false,
      reason:
        'EXIF stripping applies to JPEG files (APP1/Exif segments); this ' +
        'input is not a JPEG container, and on a TIFF the EXIF is the file ' +
        'itself — nothing was altered.',
    };
  }
  const out = [];
  const copyFrom = (start, end) => {
    for (let i = start; i < end; i++) out.push(bytes[i]);
  };
  copyFrom(0, 2); // SOI
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) break; // malformed: stop copying
    const marker = bytes[offset + 1];
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      copyFrom(offset, offset + 2); // standalone marker
      offset += 2;
      continue;
    }
    if (offset + 4 > bytes.length) break;
    const length = readU16(bytes, offset + 2, false); // JPEG lengths are big-endian
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if (marker !== 0xe1) {
      // Keep every segment except APP1 (EXIF and XMP both ride APP1).
      copyFrom(offset, offset + 2 + length);
    }
    offset += 2 + length;
    if (marker === 0xda) {
      // SOS: entropy-coded data follows (not segment-framed) through the
      // EOI marker — copy the remainder verbatim so the file stays valid.
      copyFrom(offset, bytes.length);
      break;
    }
  }
  return { ok: true, bytes: Uint8Array.from(out) };
}

export default { parseExif, stripExif, gpsToDecimal };
