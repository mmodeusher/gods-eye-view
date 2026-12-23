/**
 * OSINT Input-Kind Detection
 *
 * Deterministic classification of an investigator input into one of the six
 * verticals' kinds, in the precedence order fixed by the OSINT buildout plan
 * (plans/osint-ai-buildout.md §3.2): phone → email → ip → domain → url →
 * @username → text, extended with the image/media-reference kind.
 *
 * Precedence notes:
 * - Phone is checked first: NANP shapes and E.164-style `+` numbers never
 *   collide with the other patterns.
 * - The media-reference check runs *before* the domain check on purpose: a
 *   file reference such as `photo.jpg` is domain-shaped, and a file reference
 *   must never misroute to the domain/IP vertical. A media reference is a
 *   bare path/filename with a known media extension and no URL scheme.
 * - Bare handles are conservative: only an explicit `@name` counts as a
 *   username until the local model refines the classification
 *   (`osintAi.classifyInput` owns the deterministic-floor + model-refinement
 *   contract; this module is the deterministic floor).
 *
 * This module is pure logic: no imports, no i18n strings, no network.
 *
 * @module osint/osintInputKind
 */

/** The input kinds the facade recognizes, in precedence order. */
export const INPUT_KINDS = Object.freeze([
  'phone',
  'email',
  'ip',
  'media',
  'domain',
  'url',
  'username',
  'text',
]);

/**
 * Which resolver handler each kind routes to. The six verticals own the
 * handlers; `url` rides the domain/IP vertical (a URL is a domain plus
 * path), and free text rides the correlation vertical (entity correlation
 * is the glue that consumes notes and extracted indicators).
 */
export const KIND_HANDLERS = Object.freeze({
  phone: 'phone',
  email: 'email',
  ip: 'ip',
  media: 'media',
  domain: 'domain',
  url: 'domain',
  username: 'username',
  text: 'correlation',
});

// ── Patterns (deterministic floor; the local model may refine) ──────────────

const NANP_PATTERN = /^(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}$/;
const INTERNATIONAL_PATTERN = /^\+\d{7,15}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4_PATTERN = /^(\d{1,3}\.){3}\d{1,3}$/;
const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const URL_PATTERN = /^https?:\/\/\S+$/i;
const USERNAME_PATTERN = /^@[A-Za-z0-9._]{2,32}$/;

/**
 * Media file extensions the media-reference check recognizes (images, video,
 * audio). Deliberately a closed list: an unknown extension is not a media
 * reference, whatever the file might be.
 */
const MEDIA_EXTENSIONS = Object.freeze([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'avif',
  'heic',
  'heif',
  'tif',
  'tiff',
  'bmp',
  'svg',
  'ico',
  'mp4',
  'mov',
  'avi',
  'mkv',
  'webm',
  'mp3',
  'wav',
  'ogg',
  'flac',
  'm4a',
  'aac',
]);

const MEDIA_PATTERN = new RegExp(
  '^(?:\\/?[\\w.-]+\\/)*[\\w][\\w .()-]*\\.(' +
    MEDIA_EXTENSIONS.join('|') +
    ')$',
  'i',
);

// ── Shape checks ─────────────────────────────────────────────────────────────

/**
 * Whether every dotted-quad octet of an IPv4-shaped value is in 0–255.
 * @param {string} value
 * @returns {boolean}
 */
function isOctetRange(value) {
  return value.split('.').every((octet) => Number(octet) <= 255);
}

/**
 * Conservative IPv6 shape check: 8 hex groups, or up to 7 groups with at
 * most one `::` compression. Embedded IPv4 tails (`::ffff:10.0.0.1`) are
 * intentionally not recognized — the floor stays strict and the local model
 * can refine ambiguous inputs.
 * @param {string} value
 * @returns {boolean}
 */
function isIPv6(value) {
  if (!value.includes(':')) return false;
  if (!/^[0-9a-f:.]+$/i.test(value)) return false;
  const hexGroup = /^[0-9a-f]{1,4}$/i;
  if (value.includes('::')) {
    const halves = value.split('::');
    if (halves.length > 2) return false; // at most one compression
    const [head, tail] = halves;
    const headGroups = head ? head.split(':') : [];
    const tailGroups = tail ? tail.split(':') : [];
    if (headGroups.length + tailGroups.length > 7) return false;
    return [...headGroups, ...tailGroups].every((group) =>
      hexGroup.test(group),
    );
  }
  const groups = value.split(':');
  return groups.length === 8 && groups.every((group) => hexGroup.test(group));
}

/**
 * Whether a value is an IPv4 address with in-range octets.
 * @param {string} value
 * @returns {boolean}
 */
function isIPv4(value) {
  return IPV4_PATTERN.test(value) && isOctetRange(value);
}

/**
 * Whether a value is a bare media file reference (optionally with a path,
 * no URL scheme) ending in a known media extension.
 * @param {string} value
 * @returns {boolean}
 */
function isMediaReference(value) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false; // has a scheme
  return MEDIA_PATTERN.test(value);
}

// ── Public surface ───────────────────────────────────────────────────────────

/**
 * Detect the investigation kind of an input, in the plan's precedence order:
 * phone → email → ip (IPv4/IPv6) → media reference → domain → url →
 * @username → text.
 *
 * Deterministic and pure: the same input always yields the same kind. It is
 * the floor of the classify contract — `osintAi.classifyInput` may refine
 * the kind when a local model answers, but never replaces this detection.
 *
 * @param {unknown} input - Raw investigator input
 * @returns {'phone' | 'email' | 'ip' | 'media' | 'domain' | 'url' | 'username' | 'text'}
 */
export function detectInputKind(input) {
  const value = String(input ?? '').trim();
  if (!value) return 'text';
  if (NANP_PATTERN.test(value) || INTERNATIONAL_PATTERN.test(value)) {
    return 'phone';
  }
  if (EMAIL_PATTERN.test(value)) return 'email';
  if (isIPv4(value) || isIPv6(value)) return 'ip';
  if (isMediaReference(value)) return 'media';
  if (DOMAIN_PATTERN.test(value)) return 'domain';
  if (URL_PATTERN.test(value)) return 'url';
  if (USERNAME_PATTERN.test(value)) return 'username';
  return 'text';
}

/**
 * The resolver handler type a kind routes to.
 * @param {string} kind - A value of {@link INPUT_KINDS}
 * @returns {string} Handler type ('correlation' for an unknown kind)
 */
export function handlerForKind(kind) {
  return Object.hasOwn(KIND_HANDLERS, kind)
    ? KIND_HANDLERS[kind]
    : 'correlation';
}
