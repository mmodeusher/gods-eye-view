/**
 * Username/Handle Vertical — Phase 4 stub.
 *
 * The facade contract exists end-to-end: the resolver routes `username`
 * lookups here, and `osintService.investigate()` renders whatever this
 * returns. Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md
 * §3.3c) replaces this stub with the real module: a bundled platform table
 * (~150 platforms with profile-URL templates used only as investigator
 * hints — the app never scrapes platforms) plus length/charset plausibility
 * rules and `findHandlesInText`.
 *
 * Until then this module is honest by construction: it reports that the
 * lookup is not implemented and fabricates nothing (no platform guesses, no
 * plausibility claims).
 *
 * @module osint/username
 */

/**
 * Resolve a username/handle through the username vertical.
 * @param {string} handle - Raw handle (with or without a leading @)
 * @returns {{
 *   success: false,
 *   type: 'username',
 *   stub: true,
 *   error: string,
 *   timestamp: string
 * }} Always an honest "not yet implemented" result — never invented data.
 */
export function resolveUsernameOSINT(handle) {
  return {
    success: false,
    type: 'username',
    stub: true,
    error:
      'Username/handle OSINT lookup is not yet implemented — Phase 4 of the ' +
      'OSINT buildout adds the offline platform table and plausibility ' +
      'rules.',
    timestamp: new Date().toISOString(),
  };
}

export default { resolveUsernameOSINT };
