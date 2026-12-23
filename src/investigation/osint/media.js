/**
 * Image/Media Vertical — Phase 4 stub.
 *
 * The facade contract exists end-to-end: the resolver routes `media`
 * lookups here, and `osintService.investigate()` renders whatever this
 * returns. Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md
 * §3.3e) replaces this stub with the real module: local EXIF reading,
 * filename/size/dimensions, a WebCrypto SHA-256 fingerprint for dedup, and
 * offline geo-enrichment of EXIF GPS against the bundled place datasets.
 *
 * Until then this module is honest by construction: it reports that the
 * analysis is not implemented and fabricates nothing (no EXIF claims, no
 * capture location, no dimensions).
 *
 * @module osint/media
 */

/**
 * Analyze a media reference through the media vertical.
 * @param {string} reference - Media file reference (path or filename)
 * @returns {{
 *   success: false,
 *   type: 'media',
 *   stub: true,
 *   error: string,
 *   timestamp: string
 * }} Always an honest "not yet implemented" result — never invented data.
 */
export function resolveMediaOSINT(reference) {
  return {
    success: false,
    type: 'media',
    stub: true,
    error:
      'Media analysis is not yet implemented — Phase 4 of the OSINT buildout ' +
      'adds local EXIF reading and offline geo-enrichment.',
    timestamp: new Date().toISOString(),
  };
}

export default { resolveMediaOSINT };
