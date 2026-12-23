# OSINT AI Video Findings — YouTube Transcript Mining for AI-Feature Ideas

Status: research deliverable (full transcripts obtained and mined), 2026-12-23.
Companion to: [`plans/osint-ai-buildout.md`](osint-ai-buildout.md) (§3 architecture, §5 phases, §8–§9 decisions)
and [`plans/osint-features-research.md`](osint-features-research.md) (§2 gaps, §3 proposals).

**Source material (user-provided):** two YouTube videos sharing playlist
`PLem_KrRQhmNu1uC-V6Lujs46iice2D2Ho` (indices 52 and 17):

1. <https://www.youtube.com/watch?v=nd5W82KN9B8&list=PLem_KrRQhmNu1uC-V6Lujs46iice2D2Ho&index=52>
2. <https://www.youtube.com/watch?v=7EvQTfYJlbk&list=PLem_KrRQhmNu1uC-V6Lujs46iice2D2Ho&index=17>

## Transcript provenance & method (escalation log)

Per the escalation order, transcripts were obtained as follows:

1. **Method 1 (watch page → `ytInitialPlayerResponse` → `captionTracks` → `timedtext`):**
   PARTIAL. Fetching the watch pages as raw HTML (1.4–1.5 MB each) yielded a parseable
   `ytInitialPlayerResponse` with `captionTracks` — **Video 1**: manual English track +
   auto-generated (`asr`) English; **Video 2**: auto-generated English only
   (`variant=gemini`, YouTube's AI captions). The player response also fixed
   `publishDate` (2024-01-21T07:32:48−08:00 / 2026-05-23T08:00:35−07:00) and
   `lengthSeconds` (590 / 744). **But every `timedtext` baseUrl fetch returned HTTP 200
   with 0 bytes** (xml, json3, srv3, srv2, vtt; via webfetch and curl with a browser
   User-Agent) — signed URLs are dead for this client. Method 1 stopped here.
2. **Method 2 (third-party transcript mirrors):** Video 2 succeeded
   (`youtube2text.diguardia.org`, full 2,675-word transcript). Video 1 failed
   (guessed slug 404'd; `youtubetotranscript.com` unreachable).
3. **Method 3 (local tool — SUCCEEDED FOR BOTH):**
   `python3 -m pip install --user youtube-transcript-api` (installed outside the repo;
   no repo dependency touched), then `YouTubeTranscriptApi().list(video_id)` +
   `find_transcript(['en']).fetch()`:
   - **Video 1** (`nd5W82KN9B8`): manual English track — **122 segments, 1,647 words,
     588 s covered** of a 590 s video.
   - **Video 2** (`7EvQTfYJlbk`): ASR English track — **399 segments, 2,675 words**,
     byte-for-byte consistent with the Method-2 mirror (word count and segment count
     match exactly), which cross-validates both.
4. Method 4 (metadata-only fallback) was not needed; it remains the labeled fallback
   for anything *not* in the transcripts.

**Confidence labels used below:**

- **[TR]** — verified from the obtained transcript (quote/timestamp cited).
- **[METADATA]** — verified from oEmbed / `ytInitialPlayerResponse` / indexed watch-page
  snippets.
- **[WEB]** — external web source; URL cited inline.
- **[INFERRED]** — reasoning from the above; not directly verified.

---

## (a) Per-video identification

### Video 1 — "OSINT: How to Find Information about ANYONE!"

| Field | Value | Evidence |
| --- | --- | --- |
| Title | OSINT: How to Find Information about ANYONE! | [METADATA] oEmbed + `ytInitialPlayerResponse.videoDetails.title` |
| Channel | **CyberFlow** (`https://www.youtube.com/@cyberflow10`) — free cybersecurity-education channel | [METADATA] oEmbed + player response `author` |
| Published | **2024-01-21T07:32:48−08:00** | [METADATA] `playerMicroformatRenderer.publishDate` from the raw watch page |
| Length | **590 s (9:50)** | [METADATA] `lengthSeconds: 590`; transcript covers 588 s |
| Captions | Manual English + auto-generated English | [METADATA] `captionTracks` (manual `en` chosen) |
| Stats at crawl | ~948K views, ~40K likes, comments disabled | [METADATA] indexed watch-page snippet |
| Description | "Find information about anyone online." + St. Jude charity link, Patreon, `@CyberFlow10`, resources: **inteltechniques.com**, **Google Hacking Database (`exploit-db.com/google-hacking-database`)**, people-search sites **spokeo.com, thatsthem.com, beenverified.com, fastpeoplesearch.com** | [METADATA] indexed description snippet |
| Chapters (auto-generated) | Introduction 0:00 · Sources of Data 0:45 · Google Dorks 1:33 · People Search 3:13 · Phone Number 4:22 · Reverse Image 5:02 · **AIF Data 5:35** · Social Media Intelligence 6:09 · Facebook 6:39 · Spiderfoot 7:34 · Harvester 8:06 | [METADATA] indexed watch page |
| Transcript | **Obtained** (122 segments / 1,647 words, manual en) | [TR] via youtube-transcript-api |

**"AIF Data" chapter resolved:** the transcript shows the EXIF discussion running
~5:25–6:09 ("This is called EXIF data…"), and the chapter title "AIF Data 5:35" falls
squarely inside it. **[INFERRED, high confidence]** the auto-chapter garbled "EXIF
Data" → "AIF Data". Do not treat "AIF" as a real technique name.

What it is (from transcript): a broad people-hunting OSINT tour — a real-name source
map (IntelTechniques chart, government records), Google Dorks with concrete operator
examples, breach checks, phone intel, reverse image + EXIF (+ camera-serial
correlation), Facebook SOCMINT tooling, and four automation/correlation frameworks.

### Video 2 — "How Hackers Find Anyone's Info From Just Their Instagram..."

| Field | Value | Evidence |
| --- | --- | --- |
| Title | How Hackers Find Anyone's Info From Just Their Instagram... | [METADATA] oEmbed + player response |
| Channel | **whoamitang** (`https://www.youtube.com/@whoamitang`) — hacking/cybersecurity channel, ~53.6K subs at crawl | [METADATA] oEmbed + indexed channel page |
| Published | **2026-05-23T08:00:35−07:00** | [METADATA] `playerMicroformatRenderer.publishDate` (upgrades the earlier "medium-high confidence" indexed-snippet dating) |
| Length | **744 s (12:24)** | [METADATA] `lengthSeconds: 744` |
| Captions | Auto-generated English only (`variant=gemini`) | [METADATA] `captionTracks` |
| Stats at crawl | ~906K–1.03M views; TubeAI flags it as the channel's **#1 outlier at 25.6× its usual views** | [METADATA]+[WEB] <https://tubeai.app/youtube/channels/whoamitang> |
| Description | One handle → real name, city, phone, every account — "their account was set to private the whole time"; educational disclaimer; free hacking labs (`lab.whoamitang.com`), Discord, "FREE HACKER KIT" | [METADATA] indexed description snippet |
| Chapters (auto-generated) | Introduction to OSINT 0:00 · Setting up Osintgram 0:37 · Configuring tool credentials 2:10 · Analyzing Instagram profiles 3:34 · Mapping locations and data 5:15 · Pivot to social networks 7:14 · Searching with Sherlock 8:11 · Advanced data with Maigret 10:41 · Protecting your privacy 11:54 | [METADATA] indexed watch page |
| Transcript | **Obtained** (399 segments / 2,675 words, ASR en); cross-validated against mirror | [TR] via youtube-transcript-api + <https://youtube2text.diguardia.org/v/how-hackers-find-anyone-s-info-from-just-their-instagram-7EvQTfYJlbk> |

ASR garbles worth noting (caption-quality evidence, not technique claims): "Instasheck"
(≈OSINTGram, 1:57), "Highker API" (≈Hiker, 4:17), "Myriad"/"the maigret" (≈Maigret,
10:44/11:52).

What it is (from transcript): a single-identifier pivot walkthrough — OSINTGram + Hiker
API token, Instagram location-tag pin exposure, following-list email extraction,
hashtag profiling, Sherlock, Maigret, closing with privacy-protection advice.

### Playlist context — "PLem_KrRQhmNu1uC-V6Lujs46iice2D2Ho"

- **[UNVERIFIED — could not retrieve.]** Direct playlist fetch returned an empty JS
  shell; Invidious/API mirrors blocked; no web search surfaced it by ID.
- Known: `PL` prefix = **user-created playlist** (not a channel upload series, `UU…`);
  indices 52 and 17 ⇒ **≥52 items** ([INFERRED] from the provided URLs).
- The two videos come from **different channels** ⇒ a hand-curated thematic mix, not a
  series ([INFERRED], high confidence from oEmbed channel fields). No "series
  curriculum" exists to mine; the videos' complementary shapes (breadth tour vs depth
  pivot-demo) are coincidental.

---

## (b) Technique catalog — grounded in transcripts

Evidence: V1 = Video 1 (CyberFlow); V2 = Video 2 (whoamitang). Timestamps are
transcript-verified ([TR]); short quotes are verbatim from captions (ASR errors in V2
reproduced as-is). "Network?" = whether executing the technique needs the internet.
"AI-layer fit" = fit with `src/investigation/osint/ai/` (OpenAI-compatible local client,
default Ollama `http://127.0.0.1:11434/v1`, model `qwen4:latest`; tasks
`summarizeHits`/`suggestLeads`/`correlateEntities`/`classifyInput` in `osintAi.js`,
prompts in `prompts.js`, deterministic fallbacks everywhere).

| # | Technique | Source | What it is / why it works (evidence) | Verticals | Network? | AI-layer fit & notes |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | **Google dorks with concrete operator patterns** | V1 [TR] 1:22–3:08 | "One of the most powerful tools for OSINT is Google. But not just any Google search… These tricks are called Google Dorks, and they were first discovered by Johnny Long in 2002" [1:22–1:39]. Verified examples: (a) exact-phrase + site operator — 'search for the exact phrase "john doe" on Instagram. The quotation marks tell Google to match the words exactly, and the site operator tells Google to limit the search to a specific domain' [2:09–2:22]; (b) **exclusion dork** — same query 'but it will also exclude the results from the target's own account. This way, we can see if the target has commented or liked any posts on other Instagram accounts' [2:22–2:37]; (c) **filetype dork for resumes** — 'search for PDF files that contain the words "CV" or "Curriculum Vitae" and the words "john" and "doe"… may contain their real name, education, work experience' [2:37–2:53]; (d) **multi-engine** — 'not limited to Google… Bing, Yandex, and DuckDuckGo… may give you results that Google doesn't' [2:53–3:08]. V1 description links the Google Hacking Database (exploit-db.com/google-hacking-database) [METADATA]. | username, email, domain/IP, entity correlation | Query construction: **100% local**. Only the human running the search needs network. | **Best fit in the whole catalog.** A `generateDorks({ kind, result, case })` task: the verified patterns above are directly templatizable (`"NAME" site:platform`, `"NAME" -site:platform/own-account`, `filetype:pdf (CV OR "curriculum vitae") NAME`, engine variants). Local model composes/refines; deterministic fallback = a small operator-template catalog (no data file needed for v1 — prompt-only). UI: "copy dork" / "open search in browser". Zero scraping. |
| T2 | **Pseudonym → real-name source map (IntelTechniques chart) + government records** | V1 [TR] 0:30–1:22 | 'Suppose you want to find out the real name of someone who uses a pseudonym online. You can use this handy chart from IntelTechniques.com to guide you through the process… some are governmental, some are commercial, and some are social media' [0:30–0:50]. Government examples: 'voter registration, property records, court cases, or business licenses… may vary by location' [0:50–1:22]. | all six (identity pivots) | Human-facing (record portals); query hints are local | **Partial.** The *chart* is a static reference (link it in a playbook, don't bundle without license check). Government-record search: manual hints + dork-generator output (T1 can emit `site:.gov`-style record queries). No bundleable dataset (country-varying, networked portals). |
| T3 | **Breach-exposure checks (HIBP; Dehashed)** | V1 [TR] 3:31–4:22 | 'Security researcher Troy Hunt has created a website called haveibeenpwned.com which allows you to check if your email address has been compromised' [3:47–4:01]; 'dehashed.com… also shows you the passwords or password hashes… which can help you to find out if your password has been reused on other websites' [4:01–4:22]. | email, entity correlation | Yes (APIs) | **Split.** HIBP = opt-in network adapter only (CC BY 4.0 + attribution; k-anonymity tier **paid**; free direct search discloses the full address — must be labeled), per features-research §2.2/proposal #10. **Dehashed: do not adopt** (paid, stolen-credential adjacent). Pwned Passwords hashes remain the one offline-bundleable piece. |
| T4 | **Phone-number intelligence (whocalledme.com; PhoneInfoga)** | V1 [TR] 4:22–5:01 | 'user-supplied databases of phone numbers, such as whocalledme.com… search for phone numbers from different countries and see if they have any comments or ratings' [4:22–4:39]; 'PhoneInfoga is one of the most advanced tools to scan phone numbers using only free resources. The goal is to first gather basic information such as country, area, carrier, and line type… Then, try to determine the VoIP provider or search for footprints on search engines' [4:39–5:01]. | phone | Yes (as demoed) | **Local substitute exists.** PhoneInfoga (GPL-3.0, unmaintained) = prior art only; the honest local build is libphonenumber-js + NANPA/Ofcom numbering data (proposals #2/#3, Phase 3). whocalledme-style crowdsourced dumps: manual hint at most; provenance/legality unverified → **flag**. Note: PhoneInfoga's "footprints on search engines" step is itself a dork workflow (T1). |
| T5 | **Reverse image search (Google Images; TinEye)** | V1 [TR] 5:01–5:25 | 'imagine you have a photo and you want to discover its origin or where else it has been used… use a reverse image search tool, such as Google Images… You can also use TinEye, which has a different algorithm than Google and can give you different results' [5:01–5:25]. | image/media, username, entity correlation | Yes | **Not viable as automation** — TinEye bans scripted searching, API paid ($200/5k), results not displayable outside their UI (features-research §1.5/§6). Legitimate shape: manual "open in browser" hint + **local** pHash/CLIP similarity against the investigator's own library. |
| T6 | **EXIF metadata reading + camera-serial correlation** | V1 [TR] 5:25–6:09 | 'The image itself can also reveal… the camera model, the location, the date, and more. This is called EXIF data… you can use the map coordinates to find out where the picture was taken. Or you can use the camera serial number to see if there are other pictures taken with the same camera on the internet, using stolencamerafinder.com' [5:25–5:54]. Viewing tools: ExifTool, exifdata.com, viewexifdata.com [5:54–6:07]. | image/media, phone (location corroboration), entity correlation | EXIF reading: **no**. Serial correlation web service: yes | **EXIF = cheap win, fully local** (exifr MIT; GPS → bundled places; proposal #6, Phase 4). **stolencamerafinder.com = new flagged item**: the serial→other-photos pivot is a genuinely clever correlation idea, but the service is a third-party site of unknown trust/ToS → manual hint only; the *local* analogue is SHA-256/pHash dedup within the investigator's own case media (already proposed). exifr reads Make/Model/serial-adjacent tags — surface them, never auto-query the service. |
| T7 | **EXIF stripping / defensive cleanup** | V1 [TR] 6:07–6:09 | 'if you want to remove the EXIF data, you can use a tool like exifpurge.com or do it online with verexif.com' [6:07–6:09]. | image/media (defensive) | No | **New cheap local win.** Strip EXIF/GPS from case media before export/sharing — pure local ArrayBuffer manipulation, fits the media vertical, defensive framing. (Also the inverse of T6: know what you're leaking.) |
| T8 | **SOCMINT Facebook bulk extraction (ExtractFace)** | V1 [TR] 6:35–7:08 | 'Facebook is one of the most popular… with over 2.8 billion monthly active users' [6:35–6:46]; 'Exract Face is a tool can download all the data from a Facebook profile or a group, such as posts, comments, likes, reactions, photos, videos, friends, members… can also download the metadata, such as timestamps, geolocation, device information… create an offline copy of the data… for further analysis or as evidence' [6:47–7:08]. | entity correlation (in principle) | Yes | **Hard-rule violation — do not adopt.** Platform scraping + device-info harvesting. The concept (offline evidence copy) survives only as: user manually exports data they're entitled to; our app parses the local file. No automated fetching. |
| T9 | **Activity-pattern inference (Facebook Sleep Stats)** | V1 [TR] 7:08–7:27 | 'Facebook Sleep Stats can estimate the sleeping patterns of a Facebook user, based on their online and offline status… infer their habits, routines, or time zones' [7:08–7:27]. | phone (timezone corroboration), entity correlation | Yes (scraped activity data) | **Source violates hard rules — do not adopt the tool.** The analytic is legitimate only on data the investigator already holds: `correlate.js` `temporal` edges + local model narrating routine hypotheses from case annotations. Never claim activity/sleep facts we didn't deterministically observe. |
| T10 | **Automated multi-source fan-out (SpiderFoot; theHarvester; Recon-ng)** | V1 [TR] 7:27–9:07 | 'SpiderFoot… can query more than 100 public data sources at once… The last one is ideal for passive reconnaissance, which means you don't interact with your target directly' [7:36–8:06]; 'theHarvester… great for finding domain related information and harvesting emails… It can also perform active reconnaissance… DNS reverse lookup, DNS TDL expansion, and DNS brute force' [8:06–8:36]; 'Recon-ng… web reconnaissance framework… If you are familiar with Metasploit, Recon-ng will be easier to learn' [8:36–9:07]. | domain/IP, email, username | Yes (the fan-out) | **Prior art, not dependencies** (SpiderFoot dormant/version-dependent license; theHarvester GPL-2.0; Recon-ng GPL-3.0). Adopt the architecture: fan-out resolver, per-source status chips, passive-vs-active discipline (theHarvester's own active steps — DNS brute force — are exactly what our opt-in `network.js` must NOT do by default), per buildout §8 Q6. |
| T11 | **Visual link-analysis / correlation graphing (Maltego)** | V1 [TR] 9:07–9:37 | 'Maltego… can analyze complex environments and visually present them. It can do data mining and data correlation, and it works with entities, such as people, companies, websites, documents… The distinctive feature of this tool is "transforms", which are plugins…' [9:07–9:37]. | entity correlation | Analysis: no; some feeds: yes | **Concept adopted, tool rejected** (commercial). Local build = `buildEntityGraph`/`scoreConnections` + Cytoscape.js (MIT) — proposal #1, Phases 4–5. Maltego's "transforms" ≈ our per-vertical resolvers + lead chips. |
| T12 | **Single-identifier pivot workflow (handle → full profile)** | V2 [TR] 0:00–0:36 | 'I'm going to take this Instagram handle, just one username, and I'll get her real name, the city she lives in, her phone number, and every other account she's ever made online. I got all of this through OSINT' [0:00–0:12]; 'everything I'm about to show you on this video is done on my own accounts… OSINT by itself is legal, but the second you start using it to stalk, harass, or even scam someone… it becomes illegal' [0:22–0:36]. | all six (cross-vertical workflow) | As demoed: yes; **our build: local-data + opt-in only** | **This is the product thesis, minus the scraping.** Exactly the workbench + correlation spine (buildout §3.3(f)/§3.4(b); proposal #1). Our version sources facts only from bundled data, user-supplied case data, opt-in adapters; every claim graded `observed`/`possible` (mosint model). |
| T13 | **OSINTGram + Hiker API token (Instagram data pull)** | V2 [TR] 0:38–3:31 | 'OSINTGram… has 12,000 stars on GitHub… You give it one single Instagram username, and it pulls back everything Instagram is publicly leaking on that account' [0:38–0:50]; credentials.ini fields `username`, `password`, `hiker_api_token` [2:27–2:33]; 'using your own Instagram account is a very bad idea because Instagram is very aggressive and cracks down on bots' [2:41–2:53]; 'First 100 requests are free after registration and confirmation with your Telegram' [3:04–3:08]. | (Instagram specifically) | Yes | **Hard-rule violation — do not adopt.** Platform scraping via a third-party **paid/freemium** API. Flagged in (d). |
| T14 | **Location-tag → exact-pin exposure** | V2 [TR] 5:15–7:13 | 'in the location it says Anthony, Texas. But why does it say a full address in our terminal?' [5:40–5:46]; 'these locations… users create them… they first have to drop a pin on an exact location. Then they can name that location whatever… behind that is an exact location, exact address, a pin… she actually doxxed herself' [5:46–6:21]; cross-checked on Google Maps against the "Welcome to Texas" sign [6:23–6:55]. | image/media, phone (location corroboration), entity correlation | As demoed: yes | **Adopt as knowledge, not tooling.** (1) Playbook copy for the media vertical: a location *name* is an alias for a *pin* — static educational text, Phases 4/5. (2) Our EXIF-GPS → bundled-place enrichment (T6) is the tool-side analogue. (3) Never build Instagram-tag fetching. |
| T15 | **Social-graph email harvesting (target's following list → emails)** | V2 [TR] 7:13–7:51 | 'following email… gets all the emails of users followed by the target… we got a three out of four emails from her following list from Hack The Box, Network Chuck, and David Bombal… now we have leverage. We have something we can pivot to when we hit a roadblock or a wall' [7:13–7:43]. | email, entity correlation | Yes | **Source violates hard rules — do not adopt the harvesting.** Legitimate residue: **association graphing** — when the investigator *already has* emails/handles in case notes, `correlate.js` edges (`mentions`, `same_domain`) + AI `suggestLeads` surface pivot candidates. Never fetch social graphs. |
| T16 | **Hashtag / interest profiling** | V2 [TR] 7:51–8:11 | 'hash tags and get some hashtags on her posts. For example, farm girl, family, Texas, road trips. So, now we know she likes road trips, she's a farm girl, she lives in Anthony, Texas' [7:51–8:05]. | entity correlation, username | As demoed: yes | **Adopt locally.** Prompt addition in `prompts.js`: local model extracts indicator-style attributes (interests, places, relationships) from case-note text the user provides — grounded only in user data, fallback = keyword extraction. No platform fetching. |
| T17 | **Pretexting / impersonation outreach** | V2 [TR] 7:43–8:09 | 'we can always send nice personalized emails or DMs pretending to be Miss Firewall to our friends… we can make nice personalized DMs or emails to her friends pretending to be her so we can get her even more information' [7:43–8:09]. | (none — ethical out) | Yes | **Do not adopt in any form** — social-engineering assistance, outside ethical-OSINT scope. Not even as a lead suggestion. |
| T18 | **Sherlock username enumeration (400+ sites; batch file; `--site`)** | V2 [TR] 8:11–10:40 | 'You give it a single username and it looks through over 400 websites to check if that username exists… You can even give it a TXT file full of usernames… it gave us 46 results back… sites like seven cups, airliners, Discord, Reddit, YouTube, TryHackMe' [8:25–9:48]; batch via `cat firewall_fam.txt` + `--site YouTube` → 16 results [9:50–10:34]; 'Sherlock only looks up their usernames on different sites and doesn't really give us any information' [10:34–10:40]. | username | Yes (the HTTP checks) | **Adopt the data, not the checks.** Bundle Sherlock's **MIT** site list as display-only URL templates + min/max/charset plausibility (proposal #4, Phase 4: "check manually at …", never "account confirmed"). Batch-username input = cheap UI win. **Never run the HTTP checks from the app** — the scraping line (§2.3). |
| T19 | **Maigret info-rich enumeration + recursive search** | V2 [TR] 10:41–11:53 | 'First it searches up the username on the site and then gathers information on the sites' [10:52–10:55]; 'it went through 500 sites… way more information-rich… on my GitHub, not only did it find my follower count, 67, my following count, full name, it also found my location, my Germany… you don't have to go through each website… it just extracts all the information itself' [11:26–11:53]. | username, entity correlation | Yes (checks/fetches) | **Adopt the data model + recursion concept.** Maigret's MIT site data feeds the same `handlePlatforms.js`; its recursive pivot maps to AI `suggestLeads` ("this profile mentions X — check it"); its offline-fallback-DB + daily-refresh pattern validates the bundled-when-shipped / refreshable-when-online dataset model (features-research §1.1). |
| T20 | **Self-audit ("Google yourself")** | V2 [TR] 11:54–12:18 | 'My number one tip is that you just go on Google, type in your name, see what results come up, look at the ones you don't like. If it's one of your social media accounts… just change it or private your social media account… just email them or DM them. I'm sure they'll gladly remove it' [11:59–12:18]. | all (defensive) | Human-facing only | **Cheap win.** Pairs with T1: a "self-audit" mode generates a dork checklist for the user's own name/handles (local string composition; user runs searches manually). Defensive framing fits the repo's ethics posture. |

### Playlist-wide observation

[INFERRED] The two videos are complementary halves of one workflow: Video 1 is the
**breadth tour** (what sources exist: source maps, dorks, brokers, breaches, image/EXIF,
SOCMINT, automation frameworks), Video 2 is the **depth demo** (one identifier → pivot
chain, tool by tool). Together they sketch almost exactly the six-vertical + correlation
architecture this repo is building — with the crucial difference that nearly every
*data-acquisition* step shown (OSINTGram/Hiker, Sherlock/Maigret HTTP checks, Facebook
extraction, broker lookups, reverse-image engines, camera-serial service) sits on the
far side of this project's hard rules. What transfers cleanly: the **workflow shape, the
query-craft (dorks — now with verified operator patterns), the static datasets (site
lists, numbering plans), the analytic concepts (correlation graphs, association pivots,
pattern inference), and the epistemology** (leads ≠ proof).

---

## (c) Mapping to verticals + roadmap

### Vertical coverage (six verticals from buildout §1.2)

| Vertical | Techniques serving it | Net assessment |
| --- | --- | --- |
| **phone** | T2 (record portals), T3 (opt-in HIBP), T4 (libphonenumber + numbering data), T9 (temporal corroboration concept), T14 (location-tag knowledge) | Videos validate proposals #2/#3 (Phase 3). T4's whocalledme angle stays a flagged manual hint. |
| **email** | T2 (hint), T3 (opt-in HIBP; Dehashed flagged), T15 (association concept only) | Validates proposal #9 (CC0 disposable list, Phase 4) and #10 (breach honesty, Phase 7). |
| **username** | T1 (dorks), T2 (hint), T18 (Sherlock data), T19 (Maigret data + recursion), T20 (self-audit) | **Strongest video-derived signal.** Proposal #4 (Phase 4) plus the *new* cheap items: dork generator (T1) and self-audit (T20). |
| **domain/IP** | T10 (fan-out architecture → opt-in network.js) | Validates proposal #5 (Phase 4). theHarvester's active steps (DNS brute force) are a caution, not a feature. |
| **image/media** | T5 (reverse-image → manual hint + local pHash), T6 (EXIF + serial), T7 (EXIF stripping), T14 (location-tag playbook) | Validates proposal #6 (Phase 4). T7 (stripping) and T14 (playbook note) are free additions. |
| **entity correlation** | T11 (graph concept → Cytoscape), T12 (pivot workflow = the product), T15/T16 (association + profiling concepts) | Validates proposal #1 (Phases 4–5) and the Phase 6 workbench. Both videos are popular-audience proof that correlation workbenches are what people want. |

### Roadmap phase mapping (buildout §5; features-research §5)

| Phase | Video-derived items | New work? |
| --- | --- | --- |
| **1 — cleanup + AI layer** | None required. Cache/stats fixes from features-research §4 still stand. | No |
| **2 — facade + input detection** | None. | No |
| **3 — phone completion** | T4's local substitute (libphonenumber-js + NANPA/Ofcom) — already proposals #2/#3. | No (already planned) |
| **4 — verticals** | T18/T19 → `handlePlatforms.js` from Sherlock-MIT/WhatsMyName data (proposal #4); T6 → exifr media pipeline + surface serial/maker tags (proposal #6); T5 → local pHash dedup + manual reverse-image hints; T7 → EXIF stripping on export (small addition to the media module). | T7 is new but tiny (strip before export) |
| **5 — Vue case migration** | **T1 dork generator** as an in-panel affordance ("Generate dorks" on phone/email/username results — the verified operator patterns are the template content); **T14** location-tag note + **T2** source-map link + **T20** self-audit checklist as static playbook copy (proposal #8's playbook mechanism). | Small new items, fit within existing phases |
| **6 — workbench** | **T1** as a first-class `generateDorks` task in `prompts.js`/`osintAi.js`; **T12/T16** pivot-workflow UX + indicator-profiling prompts seeded with the scored graph; T10's per-source status chips discipline. | One genuinely new AI task (`generateDorks` + deterministic template fallback); everything else is prompt/UX surface on existing machinery |
| **7 — polish** | T3 → Pwned Passwords offline bundle / opt-in HIBP-LeakCheck adapters (proposal #10); T5 → local CLIP similarity; T6 → camera-serial correlation stays a manual hint (never automated). | No |

**Does anything need a new phase? No.** The only technique not already contemplated in
the two plan docs is the **search-operator/dork generator** (T1/T20) — it slots into
Phases 5–6 as an extension of the existing AI task surface, optionally with a tiny
bundled operator cheat-sheet later (licensing check needed; prompt-only v1 needs zero
data). T7 (EXIF stripping) is a small addition to the Phase 4 media module.

**Conflicts with local-first / opt-in-network decisions:** none of the adopted items
require network. The dork generator is pure local string composition; the user's manual
browser search is outside the app. T3 (HIBP) and T10 (WHOIS/RDAP/DNS fan-out) remain
opt-in adapters exactly per §8 Q5/Q6 — the videos don't change that calculus.

---

## (d) Conflicts & hard-rule flags — DO NOT ADOPT

Hard rules (buildout §7 risk table; features-research header): **no platform scraping,
no paid APIs as core, no cloud LLMs, ever.**

| Item | Source | Violation | Disposition |
| --- | --- | --- | --- |
| **OSINTGram + Hiker API token** | V2 [TR] 0:38–3:31 | Platform scraping (Instagram) via a third-party **paid/freemium** API ("First 100 requests are free") | ❌ Do not adopt, do not integrate, do not hint as a workflow step. Educational knowledge only. |
| **Sherlock/Maigret/holehe HTTP checks** run from the app | V2 [TR] 8:11–11:53 | Scraping-adjacent enumeration; rate-limit/ToS issues; "never verification claims" | ❌ Adopt **data only** (MIT/CC-BY-SA site lists as display templates). Never fetch. |
| **ExtractFace (Facebook bulk download)** | V1 [TR] 6:47–7:08 | Platform scraping + device-info harvesting | ❌ Do not adopt. |
| **Facebook Sleep Stats** | V1 [TR] 7:08–7:27 | Scraped activity data; surveillance-adjacent profiling | ❌ Do not adopt the tool. Temporal-edge analysis on user-held case data is the only sanctioned analogue. |
| **Dehashed** | V1 [TR] 4:01–4:22 | Paid; stolen-credential adjacent (shows passwords/hashes per email) | ❌ Do not adopt. |
| **stolencamerafinder.com** | V1 [TR] 5:47–5:54 | Third-party site of unknown trust/ToS; correlates camera serials across the web | ⚠️ Manual hint only; local pHash/SHA-256 dedup is the sanctioned substitute. |
| **People-search brokers** (Spokeo, That's Them, BeenVerified, FastPeopleSearch) | V1 description [METADATA] | Paid services; aggregated-PII ethics/ToS concerns | ⚠️ Manual "open in browser" hints at most; never automated, never cited as evidence. |
| **whocalledme.com** | V1 [TR] 4:22–4:39 | User-supplied caller-ID dumps; provenance/legality unverified | ⚠️ Flag; at most a manual hint with explicit caveats. |
| **Web-scale reverse image (TinEye/Google)** | V1 [TR] 5:01–5:25 | TinEye: scraping prohibited, API paid, results not displayable outside their UI | ❌ Not viable; manual browser hint + local pHash/CLIP only. |
| **Pretexting / impersonation DMs** | V2 [TR] 7:43–8:09 | Social-engineering assistance; outside ethical-OSINT scope | ❌ Do not adopt in any form. Not even as a lead suggestion. |
| **Maltego as integration** | V1 [TR] 9:07–9:37 | Commercial product | ❌ Cytoscape.js (MIT) instead (proposal #1). |
| **theHarvester active recon (DNS brute force etc.)** | V1 [TR] 8:22–8:34 | Actively touches the target's infrastructure | ❌ Never default-on; opt-in `network.js` stays passive-by-default (P0/P1 discipline). |
| **Cloud vision/LLM for any step** | (implicit) | Banned by AI-layer decision (buildout §1, §8) | ❌ All AI tasks stay on the local OpenAI-compatible client with deterministic fallbacks. |

Honesty note carried from the transcripts: Video 2's headline claims ("phone number…
home address… even if private") describe *best-case* pivot chains using scraping tools
we will not run. Our app's results must be worded as **leads, not proof** (mosint
`observed`/`possible` grading; DEEP's "never a fabricated all-clear") — the videos are a
reminder of the hype ceiling investigators expect, and the gap we should manage in copy,
not close by scraping.

---

## (e) Recommended next actions (ranked)

1. **Add a `generateDorks` task to the AI layer** (`prompts.js` + `osintAi.js`, with a
   deterministic dork-template fallback). V1's dork segment is now transcript-verified
   with concrete, templatizable patterns — exact-phrase + `site:`, exclusion dorks
   (`-site:` to surface third-party comments/likes), `filetype:pdf` resume dorks, and
   multi-engine variants (Bing/Yandex/DuckDuckGo). Pure local, zero network, zero new
   data for v1 (prompt-only); optional bundled operator cheat-sheet later. Land in
   Phase 5 as an in-panel affordance and/or Phase 6 workbench item. This is the single
   cheapest video-derived feature and the most on-theme ("google search secrets").
2. **Ship the username vertical on Sherlock-MIT / WhatsMyName data as display-only URL
   templates** (proposal #4, Phase 4) — the direct local-first substitute for V2's
   Sherlock/Maigret segment, plus batch-username input as a cheap UI win.
3. **Ship the EXIF/media pipeline (exifr, MIT) with GPS→bundled-place enrichment, pHash
   dedup, and EXIF stripping on export** (proposal #6 + T7), and add the
   **location-tag→pin** insight (T14) as static playbook copy — free,
   transcript-verified educational content. Surface camera-serial/maker tags (T6) but
   keep stolencamerafinder.com a manual hint.
4. **Build the correlation graph + AI narration** (proposal #1, Phases 4–5) and the
   **workbench pivot workflow** (Phase 6): V2 is popular-audience validation that
   one-identifier→profile correlation is the killer feature. Keep every edge graded
   `observed`/`possible` with reason strings.
5. **Add a defensive "self-audit" mode** (T20) riding on the dork generator — small,
   ethical, demo-friendly.
6. **Breach-honesty work stays Phase 7** (proposal #10): Pwned Passwords offline bundle;
   opt-in HIBP/LeakCheck with attribution and PII-disclosure labeling. V1's breach
   chapter (HIBP + Dehashed) confirms demand; Dehashed itself stays flagged.
7. **Phone vertical**: proceed with libphonenumber-js + NANPA/Ofcom numbering data
   (proposals #2/#3, Phase 3) — V1's PhoneInfoga/whocalledme segment adds no new
   adoptable technique, only demand signal.
8. **Do not pursue** anything in section (d): OSINTGram/Hiker, Facebook SOCMINT tooling,
   Dehashed, broker automation, web reverse-image automation, pretexting support,
   camera-serial service automation, DNS brute-force defaults.
9. **Optionally**, if playlist context is wanted later: the user can export the playlist
   themselves (it renders client-side; this environment's fetches were blocked) and
   re-run this mining on neighboring videos — the method here generalizes
   (youtube-transcript-api worked for both videos).

---

## Sources

Repo (verified paths): `plans/osint-ai-buildout.md`, `plans/osint-features-research.md`,
`src/investigation/osint/ai/{localModelClient,osintAi,aiStatus,prompts}.js`
(export surface: `summarizeHits`, `suggestLeads`, `correlateEntities`, `classifyInput`;
default endpoint `http://127.0.0.1:11434/v1`, model `qwen4:latest`).

Transcripts (obtained 2026-12-23 via `youtube-transcript-api`, installed `--user`,
outside the repo):
- Video 1 manual-English track: `nd5W82KN9B8` — 122 segments / 1,647 words.
- Video 2 ASR-English track: `7EvQTfYJlbk` — 399 segments / 2,675 words.

Web (fetched/searched 2026-12-23):

- Video 1 oEmbed: <https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=nd5W82KN9B8&format=json>
- Video 2 oEmbed: <https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=7EvQTfYJlbk&format=json>
- Watch pages (raw HTML → `ytInitialPlayerResponse`: publishDate, lengthSeconds, captionTracks): <https://www.youtube.com/watch?v=nd5W82KN9B8>, <https://www.youtube.com/watch?v=7EvQTfYJlbk>
- Video 1 third-party AI summary (superseded by transcript, kept for cross-reference): <https://videohighlight.com/v/nd5W82KN9B8>
- Video 2 transcript mirror (cross-validates the youtube-transcript-api dump): <https://youtube2text.diguardia.org/v/how-hackers-find-anyone-s-info-from-just-their-instagram-7EvQTfYJlbk>
- whoamitang channel stats (view outliers): <https://tubeai.app/youtube/channels/whoamitang>
- Channels: <https://www.youtube.com/@cyberflow10>, <https://www.youtube.com/@whoamitang>
- Playlist (attempted; unretrievable — JS wall + blocked mirrors): <https://www.youtube.com/playlist?list=PLem_KrRQhmNu1uC-V6Lujs46iice2D2Ho>
- Google Hacking Database (cited in V1 description): <https://exploit-db.com/google-hacking-database>