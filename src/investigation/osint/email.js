/**
 * Email Vertical — Phase 4 stub.
 *
 * The facade contract exists end-to-end: the resolver routes `email`
 * lookups here, and `osintService.investigate()` renders whatever this
 * returns. Phase 4 of the OSINT buildout plan (plans/osint-ai-buildout.md
 * §3.3b) replaces this stub with the real module: RFC 5322-lite validation,
 * normalization, provider/role-account identification and a bundled
 * disposable-domain list — all offline, no SMTP probing.
 *
 * Until then this module is honest by construction: it reports that the
 * lookup is not implemented and fabricates nothing (no provider guesses, no
 * risk flags, no case matches).
 *
 * @module osint/email
 */

/**
 * Resolve an email address through the email vertical.
 * @param {string} email - Raw email address
 * @returns {{
 *   success: false,
 *   type: 'email',
 *   stub: true,
 *   error: string,
 *   timestamp: string
 * }} Always an honest "not yet implemented" result — never invented data.
 */
export function resolveEmailOSINT(email) {
  return {
    success: false,
    type: 'email',
    stub: true,
    error:
      'Email OSINT lookup is not yet implemented — Phase 4 of the OSINT ' +
      'buildout adds offline provider, role-account and disposable-domain ' +
      'analysis.',
    timestamp: new Date().toISOString(),
  };
}

export default { resolveEmailOSINT };
