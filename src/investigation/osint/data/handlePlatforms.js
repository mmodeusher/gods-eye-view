/**
 * Bundled handle-platform reference data — Phase 4 of the OSINT buildout
 * (plans/osint-ai-buildout.md §3.3c), consumed by the username vertical.
 *
 * A short, factual table of platform names and their public profile-URL
 * conventions. The username vertical uses it to build DISPLAY-ONLY URL
 * templates ("check manually at …") — this vertical never requests any of
 * these URLs and never claims whether an account exists. (Phase 2 of the
 * free-source build added a separate, scoped, opt-in scraper layer —
 * `osint/scraperAdapter.js` — that fetches a verified subset of these URLs
 * only when the user opts in; its findings are labelled "scraped,
 * unverified".)
 *
 * Fields per entry:
 * - `id`, `name` — platform identity.
 * - `urlTemplate` — the platform's public profile-URL convention with
 *   `{handle}` as the placeholder. Platform hostnames and URL shapes are
 *   facts about public services, stated plainly; nothing is copied from a
 *   licensed dataset (the MIT-licensed Sherlock/Maigret site lists remain a
 *   possible later adoption, per plans/osint-ai-video-findings.md T18/T19).
 * - `minLen`, `maxLen`, `charset` — published username rules where widely
 *   documented (`charset` is a regex character-class body); `null` where
 *   the platform publishes none. Null rules are simply not checked, so
 *   `plausible` only ever asserts what the data actually knows.
 *
 * Deliberately absent:
 * - Instance-scoped identity platforms (Mastodon, Bluesky, ActivityPub):
 *   their handles are only meaningful together with a domain.
 * - Platforms with no public profile URL (Discord).
 * - Platforms whose profile-URL convention could not be stated as fact
 *   (e.g. Pastebin's per-user page shape).
 *
 * Licensing: platform names, hostnames and URL conventions are facts, not
 * copyrightable expression; the list is kept short and factual by design.
 *
 * @module osint/data/handlePlatforms
 */

/**
 * Platform templates, grouped by category (comments below).
 * @type {ReadonlyArray<{
 *   id: string,
 *   name: string,
 *   urlTemplate: string,
 *   minLen: number | null,
 *   maxLen: number | null,
 *   charset: string | null
 * }>}
 */
export const HANDLE_PLATFORMS = Object.freeze([
  // ── Social networks ──────────────────────────────────────────────────────
  {
    id: 'x',
    name: 'X',
    urlTemplate: 'https://x.com/{handle}',
    minLen: null,
    maxLen: 15,
    charset: 'A-Za-z0-9_',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    urlTemplate: 'https://www.instagram.com/{handle}/',
    minLen: null,
    maxLen: 30,
    charset: 'A-Za-z0-9._',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    urlTemplate: 'https://www.facebook.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    urlTemplate: 'https://www.tiktok.com/@{handle}',
    minLen: 2,
    maxLen: 24,
    charset: 'A-Za-z0-9._',
  },
  {
    id: 'reddit',
    name: 'Reddit',
    urlTemplate: 'https://www.reddit.com/user/{handle}',
    minLen: 3,
    maxLen: 20,
    charset: 'A-Za-z0-9_-',
  },
  {
    id: 'twitch',
    name: 'Twitch',
    urlTemplate: 'https://www.twitch.tv/{handle}',
    minLen: null,
    maxLen: null,
    charset: 'A-Za-z0-9_',
  },
  {
    id: 'snapchat',
    name: 'Snapchat',
    urlTemplate: 'https://www.snapchat.com/add/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    urlTemplate: 'https://www.pinterest.com/{handle}/',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'telegram',
    name: 'Telegram',
    urlTemplate: 'https://t.me/{handle}',
    minLen: 5,
    maxLen: 32,
    charset: 'A-Za-z0-9_',
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    urlTemplate: 'https://www.linkedin.com/in/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  // ── Blogging, writing, publishing ────────────────────────────────────────
  {
    id: 'medium',
    name: 'Medium',
    urlTemplate: 'https://medium.com/@{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'substack',
    name: 'Substack',
    urlTemplate: 'https://{handle}.substack.com',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'hashnode',
    name: 'Hashnode',
    urlTemplate: 'https://hashnode.com/@{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'devto',
    name: 'DEV Community',
    urlTemplate: 'https://dev.to/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'quora',
    name: 'Quora',
    urlTemplate: 'https://www.quora.com/profile/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'wordpress',
    name: 'WordPress',
    urlTemplate: 'https://{handle}.wordpress.com',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'neocities',
    name: 'Neocities',
    urlTemplate: 'https://{handle}.neocities.org',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'tumblr',
    name: 'Tumblr',
    urlTemplate: 'https://{handle}.tumblr.com/',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  // ── Creator funding and links ────────────────────────────────────────────
  {
    id: 'aboutme',
    name: 'About.me',
    urlTemplate: 'https://about.me/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'linktree',
    name: 'Linktree',
    urlTemplate: 'https://linktr.ee/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'buymeacoffee',
    name: 'Buy Me a Coffee',
    urlTemplate: 'https://buymeacoffee.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'kofi',
    name: 'Ko-fi',
    urlTemplate: 'https://ko-fi.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'patreon',
    name: 'Patreon',
    urlTemplate: 'https://www.patreon.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  // ── Video, audio, image ──────────────────────────────────────────────────
  {
    id: 'youtube',
    name: 'YouTube',
    urlTemplate: 'https://www.youtube.com/@{handle}',
    minLen: 3,
    maxLen: 30,
    charset: null,
  },
  {
    id: 'dailymotion',
    name: 'Dailymotion',
    urlTemplate: 'https://www.dailymotion.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    urlTemplate: 'https://soundcloud.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'bandcamp',
    name: 'Bandcamp',
    urlTemplate: 'https://{handle}.bandcamp.com',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'flickr',
    name: 'Flickr',
    urlTemplate: 'https://www.flickr.com/people/{handle}/',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'imgur',
    name: 'Imgur',
    urlTemplate: 'https://imgur.com/user/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'deviantart',
    name: 'DeviantArt',
    urlTemplate: 'https://www.deviantart.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'dribbble',
    name: 'Dribbble',
    urlTemplate: 'https://dribbble.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'behance',
    name: 'Behance',
    urlTemplate: 'https://www.behance.net/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'artstation',
    name: 'ArtStation',
    urlTemplate: 'https://www.artstation.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  // ── Gaming ───────────────────────────────────────────────────────────────
  {
    id: 'steam',
    name: 'Steam',
    urlTemplate: 'https://steamcommunity.com/id/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'lichess',
    name: 'Lichess',
    urlTemplate: 'https://lichess.org/@/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'speedrun',
    name: 'Speedrun.com',
    urlTemplate: 'https://speedrun.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'boardgamegeek',
    name: 'BoardGameGeek',
    urlTemplate: 'https://boardgamegeek.com/user/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  // ── Development and code ─────────────────────────────────────────────────
  {
    id: 'github',
    name: 'GitHub',
    urlTemplate: 'https://github.com/{handle}',
    minLen: null,
    maxLen: 39,
    charset: 'A-Za-z0-9-',
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    urlTemplate: 'https://gitlab.com/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'bitbucket',
    name: 'Bitbucket',
    urlTemplate: 'https://bitbucket.org/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'codeberg',
    name: 'Codeberg',
    urlTemplate: 'https://codeberg.org/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'launchpad',
    name: 'Launchpad',
    urlTemplate: 'https://launchpad.net/~{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    urlTemplate: 'https://news.ycombinator.com/user?id={handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'replit',
    name: 'Replit',
    urlTemplate: 'https://replit.com/@{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'codepen',
    name: 'CodePen',
    urlTemplate: 'https://codepen.io/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'pypi',
    name: 'PyPI',
    urlTemplate: 'https://pypi.org/user/{handle}/',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'rubygems',
    name: 'RubyGems',
    urlTemplate: 'https://rubygems.org/profiles/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'crates',
    name: 'crates.io',
    urlTemplate: 'https://crates.io/users/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
  {
    id: 'dockerhub',
    name: 'Docker Hub',
    urlTemplate: 'https://hub.docker.com/u/{handle}',
    minLen: null,
    maxLen: null,
    charset: null,
  },
]);
