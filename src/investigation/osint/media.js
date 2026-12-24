/**
 * Image/Media Vertical — local EXIF pipeline (Phase 4).
 *
 * Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md §3.3e)
 * replaces the Phase 2 stub with the real module: given a file's BYTES
 * (an ArrayBuffer, a typed-array view, or `{ name, bytes }`), the local
 * EXIF pipeline (`osint/exifReader.js`) extracts the high-value tags —
 * capture datetime, GPS, camera make/model/serial, lens, software,
 * description, orientation — converts GPS to decimal coordinates with a
 * maps-URL hint, and offers EXIF stripping for the export-safety
 * workflow (`stripExif`, re-exported here). Everything runs on this
 * machine; nothing is uploaded, and nothing is invented.
 *
 * Honesty rules this module holds itself to:
 * - A tag that is absent is reported as `null`, never guessed.
 * - A filename alone (IMG_1234.JPG) reveals nothing: the result stays an
 *   honest stub saying the bytes are needed, with next-step hints. No
 *   capture time, no GPS, no camera — ever.
 * - MakerNote payloads are reported as present but NOT parsed (vendor-
 *   internal layouts are out of scope; that absence is stated, not
 *   papered over).
 * - Camera-serial correlation (stolencamerafinder.com-style) stays a
 *   manual hint, never performed; the serial itself is surfaced as a
 *   finding so the investigator can decide.
 * - Unrecognized containers fail honestly: the pipeline covers JPEG and
 *   TIFF, and says so instead of fabricating from unknown bytes.
 *
 * Caching: the service keys byte-input media lookups by SHA-256 of the
 * content (`media:sha256:<hex>`), so the same bytes always resolve to the
 * same cached analysis under the media TTL (24 h, osintCache.js) — the
 * bytes themselves never enter the cache key or the result.
 *
 * @module osint/media
 */

import { parseExif, stripExif } from './exifReader.js';

// Re-exported so the export-safety workflow can reach stripping through
// the vertical without importing the reader directly.
export { stripExif };

/** The honest scope note every successful result carries. */
const NOTE =
  'Local EXIF analysis only: tags are reported exactly as found (null ' +
  'when absent), GPS is converted to decimal coordinates, and nothing is ' +
  'sent anywhere. MakerNote payloads are reported as present but not ' +
  'parsed.';

/**
 * The camera-serial manual hint (video findings T6): the serial→other-
 * photos pivot is a genuinely useful correlation idea, but the third-
 * party service is of unknown trust/ToS — a hint, never performed.
 */
const SERIAL_HINT =
  'Camera serial numbers tie photos to one device. Cross-referencing a ' +
  'serial at stolencamerafinder.com is a manual hint only — this app ' +
  'never queries it, and a hit there is a lead, never proof.';

/**
 * The location-tag insight (video findings T14): a location NAME is an
 * alias for a PIN — whoever named the place dropped an exact map pin
 * behind it. Static educational copy; no tag fetching is ever performed.
 */
const LOCATION_INSIGHT =
  'A location tag is an alias for a pin: whoever named the place dropped ' +
  'an exact map pin behind it. The coordinates here are the pin — ' +
  'cross-check any named place against them.';

/**
 * @param {unknown} input - ArrayBuffer, typed array, or null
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
 * A maps-URL hint for decimal coordinates — an investigator convenience,
 * clearly a hint: the app never requests it.
 * @param {number} latitude
 * @param {number} longitude
 * @returns {string}
 */
function buildMapsUrl(latitude, longitude) {
  return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
}

/**
 * Analyze media through the media vertical.
 *
 * With bytes: the local EXIF pipeline runs (format detection, high-value
 * tags, GPS conversion, serial/location insights). Without bytes — a bare
 * filename reference — the result is an honest stub: a filename reveals
 * nothing, and this vertical will not guess any of it.
 *
 * @param {string} [reference] - Media file reference (filename or path),
 *   kept as context when bytes are supplied
 * @param {Object} [options]
 * @param {ArrayBuffer | Uint8Array | ArrayBufferView} [options.bytes] -
 *   The file's bytes (the only input the EXIF pipeline consumes)
 * @param {string} [options.name] - Filename for a bytes input
 * @returns {{
 *   success: boolean,
 *   type: 'media',
 *   stub?: true,
 *   reference?: string | null,
 *   byteSize?: number,
 *   format?: 'jpeg' | 'tiff' | null,
 *   hasExif?: boolean,
 *   exif?: object | null,
 *   gps?: { latitude: number, longitude: number, altitude: number | null, altitudeRef: string | null, mapsUrl: string } | null,
 *   serialHint?: string | null,
 *   locationInsight?: string | null,
 *   nextSteps?: string[],
 *   note?: string,
 *   error?: string,
 *   timestamp: string
 * }}
 */
export function resolveMediaOSINT(reference, options = {}) {
  const timestamp = new Date().toISOString();
  const bytes = toBytes(options.bytes);

  if (bytes) {
    const parsed = parseExif(bytes);
    const name =
      typeof options.name === 'string' && options.name.trim()
        ? options.name.trim()
        : null;
    if (parsed.format == null) {
      return {
        success: false,
        type: 'media',
        reference: name,
        byteSize: bytes.byteLength,
        error:
          "Not a JPEG or TIFF container — this vertical's EXIF pipeline " +
          'covers JPEG and TIFF only; nothing was invented from ' +
          'unrecognized bytes.',
        timestamp,
      };
    }
    const exif = parsed.hasExif ? parsed.tags : null;
    const hasSerial = Boolean(exif?.bodySerialNumber || exif?.lensSerialNumber);
    return {
      success: true,
      type: 'media',
      reference: name,
      byteSize: bytes.byteLength,
      format: parsed.format,
      hasExif: parsed.hasExif,
      exif,
      gps: parsed.gps
        ? {
            ...parsed.gps,
            mapsUrl: buildMapsUrl(parsed.gps.latitude, parsed.gps.longitude),
          }
        : null,
      serialHint: hasSerial ? SERIAL_HINT : null,
      locationInsight: parsed.gps ? LOCATION_INSIGHT : null,
      note: NOTE,
      timestamp,
    };
  }

  // Filename-only reference: an honest stub. A filename reveals nothing —
  // no capture time, no GPS, no camera — and this vertical will not
  // guess any of it.
  const ref = String(reference ?? '').trim();
  return {
    success: false,
    type: 'media',
    stub: true,
    error: ref
      ? `Media analysis needs the file's bytes — "${ref}" is only a ` +
        'reference. Provide an ArrayBuffer, Uint8Array or { name, bytes } ' +
        'to run the local EXIF pipeline.'
      : 'No media file or bytes provided.',
    nextSteps: [
      'Supply the file bytes (ArrayBuffer, Uint8Array, or { name, bytes }) — the local EXIF pipeline runs on bytes and never uploads them',
      'A filename alone reveals nothing: no capture time, no GPS, no camera — and this vertical will not guess any of them',
    ],
    timestamp,
  };
}

export default { resolveMediaOSINT, stripExif };
