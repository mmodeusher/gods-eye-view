# OSINT Features Research — Landscape, Per-Vertical Gaps, Ranked Proposals

Status: research deliverable (read-only survey + web research), 2026-12-23.
Companion to: [`plans/osint-ai-buildout.md`](osint-ai-buildout.md) (§3 architecture, §8 decisions)
and its parents [`osint-correlation-suite.md`](osint-correlation-suite.md),
[`osint-phone-correlation.md`](osint-phone-correlation.md).

Scope: survey the current tree, research the open-source / local-first OSINT
landscape per vertical, and propose ranked features that respect the locked
constraints:

- **AI layer = local/offline only** (already built: `src/investigation/osint/ai/` —
  `localModelClient.js` OpenAI-compatible client defaulting to Ollama
  `http://127.0.0.1:11434/v1` with model `qwen4:latest`, `aiStatus.js` probe,
  `prompts.js`, `osintAi.js` task fns with deterministic fallbacks).
- **Six verticals**: phone, email, username/handle, domain/IP, image/media,
  entity correlation. Dual surface: in-panel affordances + dedicated AI
  workbench (not yet built).
- **User-approved opt-in network adapters**: exchange-level intl phone DBs
  (bundled-when-shipped / refreshable-when-online, permissive license) and an
  opt-in WHOIS/DNS adapter (`src/investigation/osint/network.js`, planned).
- **Hard rules**: no platform scraping, no paid-API dependence as core, no
  cloud LLMs, ever.

Everything below is honest about licensing/ToS. Where a dataset or service is
not freely bundle-able, it is marked opt-in or not-viable rather than wished
away.

---

## 1. Landscape survey

### 1.1 Username / handle tooling

| Tool | License | What it does | Bundle-relevant takeaway |
| --- | --- | --- | --- |
| [Sherlock](https://github.com/sherlock-project/sherlock) | **MIT** | Username across 400+ sites (481 listed at [docs.sherlockproject.org/sites](https://docs.sherlockproject.org/sites)); JSON site database ([resource tree](https://github.com/sherlock-project/sherlock/blob/master/sherlock_project/sites.py)); `--local` uses a local `data.json`; v0.16.x, community-maintained | **Site list is MIT** → profile-URL templates + min/max/charset rules are bundle-able as *display hints*. The app must never run its HTTP checks (that is the scraping line). |
| [Maigret](https://github.com/soxoj/maigret) | **MIT** | 6K–10K sites (7,516 active of 8,215), recursive search (follows usernames/IDs found on profiles), profile-info extraction, web UI graph + HTML/PDF reports, auto-updated site DB from GitHub every 24 h **with built-in offline fallback**, optional `--ai` profiling via an OpenAI-compatible API ([maigret.app](https://maigret.app/gh)) | Same: MIT site data. Its "offline fallback DB + daily refresh" pattern is exactly the bundled-when-shipped / refreshable-when-online model the user approved for phone data — apply it to platform lists. Paid "private site DB" edition exists but is separate. |
| [WhatsMyName](https://github.com/WebBreacher/WhatsMyName) | **CC BY-SA 4.0 (data)** | 691–700+ community-maintained site definitions; several tools reuse the data file; project now maintains data, not checker scripts | Bundle-able with attribution + share-alike note on the *data* slice. |
| [Holehe](https://github.com/megadose/holehe) | GPL-3.0 | Email-registration checks via password-recovery flows, 121 modules; **effectively unmaintained** (last commit Sept 2024); an independent test found 64% of modules rate-limited on a residential IP ([holehe.org blog](https://holehe.org/blog/holehe-vs-sherlock-vs-maigret-vs-whatsmyname)) | Do not build on it. Its failure modes (rate-limit → false "not found", soft-404 false positives) are the reason the app ships *hints*, never verification claims. |
| [Blackbird](https://github.com/megadose/Blackbird) | public repo | Username+email search on WhatsMyName data, optional AI summary with daily limit | Confirms demand for AI-summarized enumeration output. |
| [PhoneInfoga](https://github.com/sundowndev/PhoneInfoga) | GPL-3.0 | Phone number info gathering; "stable but unmaintained" per its README | Phone-vertical prior art only; not a dependency. |
| [GHunt](https://github.com/michanGHunt/GHunt) / GHunt | AGPL-3.0 | Google-account investigation; requires the operator's own Google session cookies | Out of scope (session-cookie tooling). |

Cross-cutting honesty (from [OSINTCompass](https://osintcompass.com/tools/sherlock/) and the
holehe.org comparison): a "found" hit is a **lead, not proof**; soft-404s and
rate limits produce both false positives and false negatives; bigger lists
decay faster. Our URL-template vertical must word results as "check manually
at …", never "account confirmed".

### 1.2 Email tooling & breach-data licensing reality

| Source | License / terms | Takeaway |
| --- | --- | --- |
| [Have I Been Pwned — ProductFAQ](https://haveibeenpwned.com/ProductFAQ), [API docs](https://haveibeenpwned.com/api/v3), [TermsOfUse](https://haveibeenpwned.com/TermsOfUse) | Breach/paste APIs: **CC BY 4.0** with visible attribution; ToS bans "substantially similar" services; cached results must be kept only as long as necessary. **k-anonymity email search is Pro/High-RPM (paid) only.** Direct search sends the full address (PII disclosure to HIBP). **Pwned Passwords: free, keyless, whole corpus downloadable, and explicitly redistributable — "You can bundle them with an offline product", no attribution required, Bloom-filter/subset redistribution allowed.** | The single most important licensing fact of this survey: **the breach *corpus* (email→breach mappings) cannot be legally bundled** (stolen-credential corpora are also unlawful to possess in many jurisdictions), but **Pwned Passwords hashes are the one breach-adjacent dataset that is explicitly offline-bundle-able**. Anything else is an opt-in network adapter with attribution. |
| [LeakCheck](https://leakcheck.io/) | Commercial; free API ~3 req/s; full compromised-data views paid; email-by-hash search | Opt-in adapter candidate only; never core. |
| [mosint](https://github.com/alpkeskin/mosint) | **MIT** | "Evidence-graph email OSINT … cited findings from 14 sources". Key epistemology: findings are graded **`observed`** (what a source states directly) vs **`possible`** (weaker signals, "never presented as proof"). Breach values are read only to describe *shape* (length/character classes); values never enter the graph or logs. This grading is a ready-made model for our correlation `confidence` + reason strings. |
| [MailAccess](https://github.com/RIK189/MailAccess) (RIK1849/MailAccess) | **MIT** | Self-hostable email OSINT platform: fan-out across breach DBs / social / DNS, unified exposure score, Maltego export. |
| [Exposure-Check-OSINT](https://armgit.com/RanaKhan77/Exposure-Check-OSINT) | Apache-2.0 | Self-hosted exposure checker, 26 "source lanes" / 310 checks, keyless: HudsonRock/XposedOrNot/ProxyNova-COMB corpora, HIBP k-anon, **Maigret (MIT) + WhatsMyName (CC BY-SA 4.0) username corpus**, DNS blocklists (Spamhaus ZEN etc.), crt.sh, RDAP, PhoneValidity. Its `docs/SOURCES.md` per-source attribution practice is the model for our data-file license headers. Note: it ships stolen-credential corpora *as an opt-in lane* with the legality caveats documented — we should not copy that part. |
| [disposable-email-domains/Disposable-Email-Domains](https://github.com/disposable-email-domains/Disposable-Email-Domains) | **CC0** ("copy, modify, distribute and use … even for commercial purposes, all without asking permission") | **Bundle-able offline**, no attribution needed. Used by PyPI as a blocklist. This is the email-vertical data win. |
| [disposable/disposable-email-domains](https://github.com/disposable/disposable-email-domains) | **MIT**, updated daily; normal / strict / forwarding lists (`domains.txt`, `domains_strict.txt`, `domains_forwarding.txt`) | Alternative/complement; MIT. |
| [theHarvester](https://github.com/laramies/theHarvester) | **GPL-2.0-only**, v4.11.1 | Domain/org recon from search engines, cert-transparency logs, DNS datasets, code repos. New P0/P1/P2 source classification (P0 = queries a provider without directing traffic at the target; P2 = contacts the target). Many sources need (some paid) keys. Passive-by-default discipline worth mirroring in `network.js`. |

### 1.3 Phone / numbering-plan data

| Source | License | Granularity | Takeaway |
| --- | --- | --- | --- |
| [Google libphonenumber](https://github.com/google/libphonenumber) | **Apache-2.0** | Country calling codes, national numbering patterns, per-country validation regexes, number-type metadata | The canonical offline source of truth for *all* countries. |
| [libphonenumber-js](https://github.com/catamphetamine/libphonenumber-js) | **MIT** (code rewrite); metadata derived from Google's Apache-2.0 `PhoneNumberMetadata.xml` | Metadata tiers: `min` ~80 kB (length checks), **`max` ~145 kB (strict validation + `getType()`: mobile/fixedLine/tollFree/premium/etc. for every country)**, `mobile` ~95 kB; auto-synced from Google daily via CI (latest sync May 2026) | **Directly fixes the phone vertical's international gap** — replaces the hand-rolled `data/countryDialing.js` idea from buildout §3.3(a) with a tested, auto-updated, permissively licensed dependency. 145 kB is within the repo's data budget. |
| [NANPA CO Code Assignment Records](https://www.nanpa.com/reports/co-code-reports/cocodes_assign), [NPA Reports](https://nanpa.com/reports/npa-reports) | Public NANPA assignment data (downloadable ZIP/CSV/Excel) | **NPA-NXX (exchange) → rate center, OCN/company name, assign date, status** for the whole NANP | This is the realistic "exchange-level" dataset for NANP: today's `data/nanpAreaCodes.js` maps area code → primary city only; NXX→rate-center data upgrades geolocation from "area-code centroid" to "rate center". |
| [Ofcom numbering data](https://www.ofcom.org.uk/phones-and-broadband/phone-numbers/numbering-data) | **Open Government Licence** (Ofcom); weekly-updated CSV/XLSX | UK geographic codes, 07 mobile, 080 freephone, 087/09 premium, per-block allocated/free | The model for "exchange-level intl DB, refreshable-when-online": a regulator publishes per-number-range allocation files weekly. [Rangecheck](https://rangecheck.co.uk/data/) republishes a deterministic OGL slice as CC BY 4.0 (745 UK area codes, 566 mobile-prefix files). |
| [numberresearch.org](https://numberresearch.org/datasets) | Free datasets **CC BY 4.0**; NPA-NXX prefix-assignment tables are *member-only, no redistribution* | NANP area-code registry (800 rows), numbering-change events (276 rows) | Honest licensing note: the *derived* prefix tables are not redistributable; stick to NANPA/Ofcom primaries. |
| [Crawllama](https://github.com/arn-c0de/Crawllama) | — | Local-LLM OSINT agent with "Phone intelligence – validation, carrier lookup, country detection" | Prior art for AI-assisted phone analysis; its carrier "lookup" ultimately leans on network sources — our carrier estimate stays heuristic and honestly labeled. |

### 1.4 Domain / IP / network tooling

| Source | License / terms | Takeaway |
| --- | --- | --- |
| [ICANN RDAP Technical Implementation Guide (conformance notes)](https://icann.github.io/rdap-conformance-tool/conformance_considerations/) | TIG §1.14 (2024): RDAP servers **MUST** send `Access-Control-Allow-Origin: *` | **RDAP is browser-friendly** — unlike port-43 WHOIS (raw TCP, impossible from a browser page). The opt-in `network.js` adapter can do RDAP over plain `fetch`. [IANA RDAP bootstrap](https://data.iana.org/rdap/dns.json) maps TLD → registry RDAP base URL. [RFC 7480](https://www.rfc-editor.org/info/rfc7480) / RFC 9083 define the protocol. |
| [Public Suffix List](https://publicsuffix.org/list/), [repo](https://github.com/publicsuffix/list) | **MPL-2.0**; the project explicitly warns: "please do not bake static copies of the PSL into your software without update mechanisms" | Bundle-able for hostname decomposition **with a refresh path** (fetch-on-online + bundled fallback), exactly the bundled/refreshable pattern. |
| [MaxMind GeoLite2 EULA](https://www.maxmind.com/en/geolite/eula), [dev portal](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/) | EULA incorporates **CC BY-SA 4.0**; download requires a free MaxMind account + license key; ≤30 downloads/day; old versions must be destroyed within 30 days; attribution required. **EULA §5: the data must not be used "to identify a specific household, individual, or street address"**; accuracy is city/region-level at best (accuracy radius up to 1000 km) | Bundle-able with friction (account, key, freshness obligation, attribution) — fits "refreshable-when-online", not "bundle-and-forget". The §5 restriction is a real OSINT-relevant honesty constraint: IP geolocation may place an *infrastructure* hint, never a person. |
| [CAIDA AS Relationships](https://www.caida.org/catalog/datasets/as-relationships/) | CAIDA Acceptable Use Agreement — limited license, citation + publication reporting required | AS-graph enrichment; citation burden makes it a poor *bundled* dataset; fine as an opt-in enrichment reference. |
| [RouteViews](https://www.routeviews.org/routeviews/licenses/) | **CC BY 4.0** (+ logo/attribution for commercial derivatives); [RIPE RIS](https://www.ripe.net/ripedocs/ris/) similar | BGP tables/prefix-to-AS mappings are CC-BY — a compact prefix→ASN/country table derived from RIR/BGP public data with attribution is a legitimate bundled "asnHints" dataset (buildout §3.3(d) said v1 doesn't need one; research says it *is* feasible at small size). |
| [OpenOSINT](https://github.com/OpenOSINT/OpenOSINT) | **MIT** | 21–22 public-source tools behind NL chat + MCP server + Claude Code plugin; **passive by default**, active checks behind `--allow-active`; tools include `search_dns`, `search_rdap`, `search_whois`, `search_ip`, `search_gdelt_geo`, `generate_dorks`, `search_paste`, `search_github`, `search_breach` (HIBP), `search_shodan`, `search_censys`, `search_virustotal`, `search_abuseipdb`, `search_username` (sherlock), `search_email` (holehe), `search_domain` (sublist3r), `search_phone` (phoneinfoga). Its [blog post on running OSINT locally with Ollama](https://openosint.tech/blog/ollama-osint.html) is the best honest write-up of local-model capability trade-offs (see §1.6). |
| [SpiderFoot](https://github.com/smicallef/spiderfoot) | master is **MIT** (re-licensed from GPL-2.0 in May 2022); the tagged v4.0 release was GPL-2.0; effectively **dormant** (last release Apr 2022; Intel 471 acquired Nov 2022) | 300+ source modules are prior art for fan-out architecture, but the project is not a safe dependency; do not cite its license loosely (version-dependent). |
| [Recon-ng](https://github.com/lanmaster53/recon-ng) | GPL-3.0 (per [osint-s.com catalog](https://osint-s.com/free-osint-tools/)) | Web-recon framework prior art only. |
| [dnstwist](https://github.com/zma/dnstwist) | Apache-2.0 | Domain-permutation/typosquat generation — a nice offline `network.js`-adjacent feature (generate permutations locally, no network). |
| [crt.sh](https://crt.sh/) | Free, keyless CT-log search | Opt-in subdomain/cert history lane (theHarvester/OpenOSINT/Exposure-Check all use it). |
| [domainlookup.dev](https://domainlookup.dev/llms-full.txt) | — | Documents the canonical resolution chain: normalize → PSL → IANA RDAP bootstrap → registry RDAP → port-43 WHOIS fallback → Cloudflare DoH cross-check → crt.sh. A ready blueprint for `network.js`. |

### 1.5 Image / media tooling

| Tool | License | Takeaway |
| --- | --- | --- |
| [exifr](https://github.com/MikeKovarik/exifr) / [npm](https://www.npmjs.com/package/exifr) | **MIT**, v7.1.3, ~3.1M weekly downloads | "Fastest and most versatile JavaScript EXIF reading library": browser+Node, JPEG/TIFF/PNG/**HEIC**/AVIF, EXIF/GPS/XMP/IPTC/ICC, thumbnail extraction, GPS DMS→DD conversion, orientation handling, salvages broken files; `lite` bundle 12 kB gzipped. **Supersedes the ~200-line hand-rolled `exifReader.js` specced in buildout §3.3(e)** — or keep the hand-rolled parser as a zero-dependency fallback and add exifr as the primary. Either way the plan's "no EXIF library is installed" gap closes cleanly. |
| [ExifTool](https://www.exiftool.org/) | **Artistic-1.0-Perl OR GPL-1.0-or-later** (dual), v13.70 Dec 2026 | The reference implementation (maker notes, video GPS tracks, **C2PA JUMBF** content-credentials reading, hashes). Perl process — not a browser library; relevant only if we ever add a server-side/media-batch lane. |
| [ExifReader](https://github.com/Borewit/exifreader) / exiv2 / metadata-extractor | MPL-2.0 / GPLv2+ / Apache-2.0 | Alternatives; exifr is the best browser fit. |
| [imageprism](https://github.com/nebulaanish/imageprism) | **MIT** | CPU-only (ONNX Runtime, no PyTorch/GPU/API keys) multi-dimension image similarity: pHash+dHash+aHash (pure algorithm), CLIP ViT-B/32 quantized ~89 MB, DINOv2, face embeddings; honest per-dimension score calibration. |
| [ImgSearch](https://github.com/seamile/ImgSearch) | **MIT** | Lightweight self-hosted reverse-image-search engine: TinyCLIP + HNSWlib + LanceDB, local vector store, dedup, thresholds. |
| [ai_osint_hub](https://github.com/hamidaliyev091/ai_osint_hub) | — | The closest architectural cousin: EXIF/GPS intake, sandboxed OCR, **pHash/dHash + CLIP cosine correlation with canonical dedup**, optional built-in offline embeddings (fastembed ONNX), **local Ollama/LM Studio for "quarantined case reflection, entity extraction, contradiction synthesis"**, cloud BYOK reverse-image behind explicit consent + EXIF stripping. |
| [TinEye legal](https://tineye.com/legal), [API terms](https://tineye.com/api_terms) | Free **non-commercial only**; commercial API is paid ($200/5k searches); "Automated searching on TinEye via search scripts will not be tolerated" (IP blocking); displaying results outside the TinEye interface is prohibited | **Web-scale reverse-image search is not viable** for this app (scraping prohibited, API paid). The viable local-first alternative is *similarity search against the investigator's own media library* (pHash/CLIP), with web engines offered only as manual "open in browser" hints. |

### 1.6 Case-management / workflow / correlation tooling

| Tool | License | Model | Takeaway for us |
| --- | --- | --- | --- |
| [Cytoscape.js](https://js.cytoscape.org/) | **MIT**, no dependencies | Graph theory + renderer: compound nodes, layouts, selectors, algorithms (BFS→PageRank), JSON serialization, touch gestures | The safe default for an entity-graph view inside the Vue app (Vue 3.5 + Cesium already in `package.json`; no graph lib yet). |
| [sigma.js](https://www.sigmajs.org/) / graphology | **MIT** | WebGL rendering for 100k+ nodes; used by BloodHound, Gephi Lite | Overkill for case-sized graphs (<1k nodes); Cytoscape fits better. |
| [Sleuthgraph](https://github.com/thinkengineio/sleuthgraph) + [sleuthgraph-web](https://github.com/thinkengineio/sleuthgraph-web) | **Apache-2.0** | "Open-source OSINT investigation workbench": case list → case detail + evidence → Cytoscape graph view (Next.js + Mantine) | Direct analog of our Phase 6 workbench; confirms the case→evidence→graph route structure. |
| [AMBER ICI](https://github.com/gs-ai/AMBER-ICI) | **MIT** | "Local-first browser interface for investigative workflows powered by a local Ollama server": case workspaces with case-bounded evidence, **standalone entity graph, timeline, and vector-store views**, streaming SHA-256 artifact identity, ingestion provenance, duplicate detection, source citations, **Ollama restricted to loopback endpoints**, `WEB` master switch (with OFF, no outbound request of any kind), agent chains with per-agent local models | The single closest reference architecture to this fork's direction. Validates: loopback-only AI, case-bounded evidence, SHA-256 media identity, graph+timeline views, explicit network master switch. |
| [DEEP](https://github.com/blackhole8080-darkmatter/DEEP) | — | Local-first voice+chat OSINT assistant: infer indicator type (IP/domain/URL/CVE/ASN/hash/MAC), fan out across public sources concurrently, one dossier with risk verdict; **every finding names the API that produced it**; a timed-out source lands in `degraded` and the rest still renders; if nothing answers the verdict is `unknown`, "never a fabricated all-clear" | Validates our "degrade, don't fail" rule and suggests: per-source status chips + provenance on every finding. |
| [OpenOSINT — Run OSINT locally with Ollama](https://openosint.tech/blog/ollama-osint.html) | — | Honest capability trade-off study: local models "miss pivots", produce "weaker synthesis", occasionally emit malformed tool-call JSON; recommended models llama3.2 3B/11B, qwen2.5:14b, mistral:7b-instruct; per-investigation provider switching | Confirms our architecture choice (deterministic layer does the lookups; the model only narrates/suggests) and the need for grounded prompts + validation of model output (`parseKindLabel` in `osintAi.js` already does this for classification). |
| [hermes-osint](https://github.com/Expert21/hermes-osint), [osint-agent-skills](https://github.com/frangelbarrera/osint-agent-skills/blob/main/integrations/ollama.md) | — | Local-LLM OSINT analysts (Ollama Modelfile system prompts; autonomous tool selection; report synthesis) | Prior art for the workbench chat strip; both concede local models are fine for "straightforward DNS/WHOIS/RDAP/certificate-transparency lookups and report generation". |
| [DFIR-IRIS](https://github.com/dfir-iris/iris-web) | **LGPL-3.0** | Case platform: cases with assets, IOCs, evidence records, notes, tasks, **timeline you can graph**, DOCX-template reports, REST API; community-run since Airbus CSIRT (2019); v3 beta Sept 2026 | Case-model prior art: assets/IOCs/evidence/tasks/timeline map onto our Case + annotations + OSINT results. |
| [Timesketch](https://faun.dev/toolbox/timesketch/) | **Apache-2.0** (Google) | Collaborative forensic **timeline** analysis: sketches, search/tag/annotate over Plaso/CSV/JSONL events, analyzers | Timeline-UX prior art: events carry source+timestamp+tags; our case timeline should do the same with OSINT hits as events. |
| [MISP](https://github.com/MISP/MISP) | **AGPL-3.0** | Threat-intel sharing: events → attributes/objects, **cross-event correlation** (including CIDR-range matching), taxonomies/galaxies, workflows, STIX/MISP-JSON exchange | Correlation-model prior art (typed attributes + automatic correlation); its AGPL code is not a dependency, but the *object/attribute* data model is worth borrowing for annotation metadata. |
| [TheHive](https://thehive-project.org/) | free core (license not re-verified here) | Case board with case **templates** (JSON) describing standard steps per incident type | Suggests: per-vertical "investigation playbooks" (checklist of leads) as static data. |

### 1.7 Bundled offline datasets already in the tree

`src/data/local_data/` (sizes via `du`): `wof_neighborhoods` 17M,
`us_census_places` 12M, `wikidata_places` 9M, `natural_earth` 7.4M,
`osm_military_names` 3.7M, `datacenters` 2.4M, `cctv_ground_heights` 1.9M,
`wikidata_cities` 1.6M, `us_census_counties` 1.5M,
`telegeography_submarine_cables` 1M, `dams` 724K, `ourairports` 540K,
`egm96` 524K, `sky` 308K, `neighborhoods` 224K, `ucs_satellites` 92K,
`imaging_sensors` 64K, `owner_flags` 48K.

**Absent** (the gaps this document proposes to fill): email-domain/disposable
lists, handle-platform tables, dialing-code/numbering-plan tables, EXIF tooling,
graph rendering, breach-adjacent data, public-suffix list, IP-prefix/ASN tables.

---

## 2. Per-vertical gap table

Legend — **Has today**: real paths/functions in the tree (weaknesses included).
**Feasible local-first**: offline-bundle-able. **Opt-in network**: per
buildout §8 Q5/Q6 decisions. **Not viable**: scraping / paid-API dependence /
cloud LLM.

### 2.1 Phone

| | |
| --- | --- |
| **Has today** | `src/investigation/osint/phone.js` — `parsePhoneNumber` (NANP parse/validate, toll-free/premium via `TOLL_FREE_CODES`/`PREMIUM_RATE_CODES`), `resolvePhoneOSINT` (area-code geolocation, timezone, carrier heuristic, nearest city), `formatPhoneNumber`, `getPhoneNumberLocalTime`, `getCarrierInfo`, `findPhoneMatchesInCase` (**placeholder returning `[]`**, L530–544), `correlatePhoneWithCase`. Data: `osint/data/nanpAreaCodes.js` (~277 hand-curated area codes, primary-city centroid only), `osint/data/timezones.js`. Facade: `osintService.js` `lookupPhoneNumber`/`correlateWithCase` (string state/city matching, L184–253)/`discoverCamerasNear` (returns empty `cameras: []`, L265–293). |
| **Weaknesses** | (a) **Non-NANP parse is broken for most of the world**: `parsePhoneNumber` L95 accepts a non-`+1` code only if `/\d{3}/.test(possibleCC)` — i.e. only 3-digit country codes pass; `+44`, `+33`, `+49`, `+86`, `+7`, `+20`, `+27`… are rejected as `isValid: false`, and even 3-digit codes get no length/type validation. (b) `cleaned = original.replace(/[^\d+]/g, '')` (L79) keeps *every* `+`, so `"555-123+4567"` parses as a plus-containing string. (c) `estimateCarrierType` (L279–296): the "VoIP prefixes" `{'528','610','676','931'}` are arbitrary exchange numbers with no basis, and everything else defaults to `'mobile'` — a misleading claim. (d) Geolocation is area-code centroid, not exchange/rate-center. (e) No E.164-normalized matching for case correlation. (f) Heavy `console.log` tracing (L314–322, 345–347, 364, 403). |
| **Feasible local-first** | **libphonenumber-js** (MIT code; Apache-2.0 metadata, `max` tier ~145 kB): full intl parse/validate + `getType()` (mobile/fixedLine/tollFree/premium/personalNumber…) for every country — replaces the broken hand-rolled intl branch *and* the planned `data/countryDialing.js`. **NANPA CO-code assignments** (public): NPA-NXX → rate center + company (OCN) → exchange-level NANP geolocation. **Ofcom numbering data** (OGL, weekly): UK exchange-level. Keep NANP regression tests green (commit `9ecaba8f9` per buildout §5 Phase 3). |
| **Opt-in network** | Exchange-level intl DB refresh (user-approved §8 Q5): regulator numbering-plan publications (Ofcom weekly CSVs; NANPA daily CO-code files; other national regulators) as a bundled-when-shipped / refreshable-when-online dataset with permissive licensing and documented acquisition path. |
| **Not viable** | Paid carrier APIs (Twilio/NumVerify — already rejected in buildout §4.3); scraping lookup platforms; cloud LLM carrier claims. |

### 2.2 Email

| | |
| --- | --- |
| **Has today** | Nothing beyond input detection: `osint/ai/osintAi.js` `detectInputKind` has an `EMAIL_PATTERN` (L168) and `LABEL_ALIASES` maps "email address"→`email` (L206), but **no `osint/email.js` module exists** (buildout §3.3(b) is unimplemented). |
| **Feasible local-first** | Bundled `data/emailDomains.js`: **CC0** disposable-domain list ([disposable-email-domains](https://github.com/disposable-email-domains/Disposable-Email-Domains), PyPI-used) or **MIT** [disposable/disposable-email-domains](https://github.com/disposable/disposable-email-domains) (daily-updated, normal/strict/forwarding tiers); role-account table (`info@`, `admin@`…); curated free-provider table; RFC 5322-lite validation + `+tag`-as-indicator normalization. **Pwned Passwords** hash corpus (SHA-1/NTLM) is the one breach-adjacent dataset explicitly redistributable offline (no attribution required) — useful as a "this password was in a breach" check, *not* as email→breach mapping. |
| **Opt-in network** | HIBP breach search (CC BY 4.0, visible attribution; ToS: no substantially-similar service, minimal result retention; **k-anonymity tier is paid** — free tier = direct search, which discloses the full address to HIBP: must be labeled). LeakCheck free API (~3 req/s) as an alternative lane. SMTP probing stays out (unreliable + off-principles, per buildout §3.3(b)). |
| **Not viable** | Bundling stolen-credential corpora (COMB/ProxyNova/HudsonRock-style): unlawful possession in many jurisdictions, GDPR exposure, and no legitimate redistribution license — even tools that ship them (Exposure-Check-OSINT) document the risk and gate them behind opt-in lanes. Web-scale "email account enumeration" (holehe-style password-reset flows): scraping-adjacent, rate-limited, ToS-violating, and the upstream project is unmaintained. |

### 2.3 Username / handle

| | |
| --- | --- |
| **Has today** | `detectInputKind` recognizes `@handle` only (`USERNAME_PATTERN = /^@[A-Za-z0-9._]{2,32}$/`, osintAi.js L172 — deliberately conservative). **No `osint/username.js`, no `data/handlePlatforms.js`** (buildout §3.3(c) unimplemented). |
| **Feasible local-first** | Bundled `data/handlePlatforms.js` derived from **Sherlock's MIT site data** (481 sites, [docs.sherlockproject.org/sites](https://docs.sherlockproject.org/sites)) and/or **WhatsMyName CC BY-SA 4.0** (691+ sites): `{ id, name, profileUrlTemplate, minLen, maxLen, charset }`. URL templates used **only for display** ("check manually at …") — never fetched. `resolveUsernameOSINT` returns `plausible` (length/charset rules pass) + `findHandlesInText` for case-note extraction. Refresh path: Maigret-style "fetch updated list when online, fall back to bundled" (buildout §8 Q5 pattern). |
| **Opt-in network** | None needed for v1 — enumeration *is* the scraping line. (A future "open each URL in the browser" hand-off is UI, not network.) |
| **Not viable** | Running Sherlock/Maigret/holehe HTTP checks from the app (platform scraping + rate-limit evasion); paid "private site DB" editions; AI claiming account existence. |

### 2.4 Domain / IP

| | |
| --- | --- |
| **Has today** | **No `osint/network.js`** (buildout §3.3(d) unimplemented). Bundled infrastructure data exists and is unused by the investigation layer: `src/data/local_data/datacenters/` (2.4M), `telegeography_submarine_cables/` (1M), `dams/`, `us_census_places/`, `wikidata_places/`. `osintResolver.js` has no domain/ip handler; `geolocation` handler only accepts 3-digit area codes (L207–231). |
| **Feasible local-first** | Hostname decomposition (subdomain / registrable domain / TLD) with a bundled **public-suffix subset** (MPL-2.0; the PSL project itself warns against static copies without update mechanisms → ship bundled + refresh-when-online). Private/reserved-range tables (RFC 1918/4198/6514, loopback, link-local, multicast) computed in code. Offline "what infrastructure is near this" for IPs that carry coordinates: datacenter/cable/place datasets already bundled. **dnstwist-style (Apache-2.0) domain-permutation generation** — pure local computation, no network. Compact prefix→ASN/country table derived from public BGP/RIR data (RouteViews CC BY 4.0 / RIPE RIS) with attribution — small enough to bundle, unlike full AS-relationship graphs (CAIDA AUA citation burden). |
| **Opt-in network** | **RDAP** (ICANN TIG mandates `Access-Control-Allow-Origin: *` → browser `fetch` works; IANA bootstrap `https://data.iana.org/rdap/dns.json`; RFC 9083 JSON) for registrar/dates/nameServers; **DNS-over-HTTPS** (Cloudflare/Google — plain HTTPS, browser-OK) for A/AAAA/MX/NS/TXT/CAA; **crt.sh** CT-log subdomain history; **port-43 WHOIS** only via a server-side proxy (raw TCP is impossible from a browser page) — mark results "unavailable offline". All behind explicit opt-in + per-lookup confirmation + rate limiting (buildout §8 Q6). GeoLite2 (CC BY-SA 4.0 + MaxMind account/key + 30-day freshness + attribution + **EULA §5 bans use to identify specific households/individuals/streets**) as an optional refreshable IP-geo enrichment, clearly labeled with its accuracy radius. |
| **Not viable** | Passive-DNS commercial feeds (SecurityTrails/VirusTotal paid tiers) as core; scraping registry sites; using IP geolocation to place a *person* (EULA + honesty). |

### 2.5 Image / media

| | |
| --- | --- |
| **Has today** | **Nothing** — no `osint/media.js`, no EXIF library in `package.json` (buildout §3.3(e) unimplemented; its ~200-line hand-rolled `exifReader.js` idea is now optional given exifr). |
| **Feasible local-first** | **exifr** (MIT, 12–22 kB gzipped lite bundle): EXIF/GPS/XMP/IPTC from JPEG/TIFF/PNG/HEIC/AVIF, thumbnail extraction, GPS DMS→DD, orientation, broken-file salvage. WebCrypto SHA-256 digest for dedup/fingerprint (already specced). **pHash/dHash/aHash** perceptual hashes (pure algorithms — imageprism's hash dimension needs no model) for near-duplicate detection across case media. Geo-enrichment of `captureGps` against bundled `wikidata_places`/neighborhoods/census (point-in-polygon, same approach as existing offline resolvers). Optional local CLIP embeddings (ONNX, ~89 MB model, imageprism/ImgSearch pattern) for semantic similarity *within the investigator's own library* — Phase 7+, interface-only per buildout §3.3(e). C2PA/Content-Credentials reading (ExifTool reads C2PA JUMBF; a JS C2PA parser is future work). |
| **Opt-in network** | None for v1. (OCR via local tesseract-like models is a possible later lane; sandboxed OCR is the ai_osint_hub pattern.) |
| **Not viable** | Web-scale reverse-image search: TinEye is free non-commercial only, its API is paid ($200/5k), automated searching is explicitly prohibited (IP blocking), and displaying results outside its interface is prohibited ([tineye.com/legal](https://tineye.com/legal), [api_terms](https://tineye.com/api_terms)); Google/Bing/Yandex offer no official public reverse-image API; SauceNAO-style scraping violates ToS. Offer these only as manual "open in browser" hints. Cloud vision LLMs: banned by the AI-layer decision. |

### 2.6 Entity correlation

| | |
| --- | --- |
| **Has today** | **No `osint/correlate.js`** (buildout §3.3(f) unimplemented). What exists: `osintService.correlateWithCase` (phone↔annotation state/city string matching, L184–253), `findPhoneMatchesInCase` (returns `[]`), `osintAi.correlateEntities` (prompt + fallback bullet list over `{entities, connections}` with `confidence`/`reason`, osintAi.js L318–355), `src/ui/stores/entityCard.js` (existing store hook), `src/workflows/runs.js` + `registry.js` (frozen-record pattern to mirror). |
| **Feasible local-first** | `buildEntityGraph(caseId)` — nodes: case, annotations, phones, emails, handles, domains/IPs, media, places; edges: `located_in`, `mentions`, `same_place`, `same_domain`, `temporal`. `scoreConnections(graph)` — deterministic weighted scoring with machine-checkable reason strings (the `osintAi.correlateEntities` fallback already renders `from ↔ to: reason (confidence N)`). **mosint's `observed` vs `possible` grading** is the right epistemology: direct-source facts vs weaker leads, never presented as proof. Rendering: **Cytoscape.js (MIT)** or plain SVG for case-sized graphs. AI narrative via the existing local-model path; fallback = structured bullets. |
| **Opt-in network** | None — correlation is pure local computation over case data. |
| **Not viable** | Maltego (commercial) integration as core; cloud graph services; AI "concluding" identity without deterministic evidence (DEEP's rule: verdict `unknown` when nothing answers, never a fabricated all-clear). |

### 2.7 Workflow / case UX (cross-vertical)

| | |
| --- | --- |
| **Has today** | `src/investigation/caseManager.js` (CRUD + `gev_osint_cases` localStorage, `crypto.randomUUID`, subscribe/notify), `annotationPersistence.js` (`gev_osint_annotations`, correct Array↔Map persistence), `types.js` (Case = id/name/description/createdAt/updatedAt/annotationIds — **no status/tags/priority**), legacy UI: `src/ui/caseManagementPanel.js` (hand-built DOM + inline styles + `prompt()`; partially kit-ified via Vue `h`/`render` + `UiButton`), `caseManagementPresentation.js` (**`innerHTML` interpolation of lookup data at L194–240** — XSS-shaped and an i18n sink; reaches into `panel._panel` private, L96), `annotationMetadataPanel.js` (same generation). Wiring: `src/app/tools.js` L561–604. Voice: `src/voice/gevActions.js` `PANEL_ALIASES` L273–274 (`cases`/`investigation` → `case-management-panel`), `PANEL_IDS` L297. |
| **Feasible local-first** | Case timeline (Timesketch/DFIR-IRIS model: events = OSINT hits + annotations, sorted by timestamp, source-labeled); lead board (osintAi `suggestLeads` items as chips — already specced in buildout §3.4(a)); entity graph view (Cytoscape); report generation (local model narrates, deterministic layer assembles facts → Markdown; STIX-ish export optional); per-vertical playbooks (TheHive template model) as static data. |
| **Opt-in network** | None. |
| **Not viable** | Multi-user server case sync (out of scope for a local-first desktop app); cloud report hosting. |

---

## 3. Ranked feature proposals

Effort: **S** < ~1 day, **M** ~1–3 days, **L** > ~1 week. Phase refs are to
buildout §5's 7-phase roadmap (§5 of this doc recommends adjustments).

| # | Feature | Verticals | Data source + license + offline feasibility | Effort | Phase fit |
| --- | --- | --- | --- | --- | --- |
| 1 | **Entity-correlation graph** — `osint/correlate.js`: `buildEntityGraph` + `scoreConnections` (deterministic, reason-string edges, mosint-style `observed`/`possible` grading) + `narrate` via existing `osintAi.correlateEntities`; render with Cytoscape.js (MIT) or SVG in the Vue case view; hook the existing `src/ui/stores/entityCard.js` | correlation (all) | Pure local computation over case data; Cytoscape.js MIT, no deps; place matching reuses bundled `wikidata_places` tiles | **L** | 4 (module) → 5/6 (graph view) |
| 2 | **International phone parsing via libphonenumber-js** — replace the broken non-NANP branch in `parsePhoneNumber` and the planned `data/countryDialing.js`; `max` metadata gives `getType()` (mobile/fixedLine/tollFree/premium) + strict validation for every country; keep NANP regression tests | phone | libphonenumber-js **MIT** + Google metadata **Apache-2.0**; `max` tier ~145 kB; auto-synced upstream daily; fully offline | **M** | 3 |
| 3 | **Exchange-level numbering data** — (a) NANPA CO-code assignments (NPA-NXX → rate center + company) upgrade area-code-centroid geolocation to rate-center; (b) optional Ofcom OGL UK dataset as the first "intl exchange DB"; bundled-when-shipped, refreshable-when-online per §8 Q5, with documented acquisition path + permissive-license review gate | phone | NANPA public assignment files; Ofcom **Open Government Licence** (weekly CSV); Rangecheck CC BY 4.0 republishing as precedent; numberresearch.org's member-only tables are the counter-example (do not use) | **M** | 3 (extension, gated on dataset-size/license review per §8 Q5) |
| 4 | **Username enumeration via URL-template hints** — `osint/username.js` + `data/handlePlatforms.js` (~150–500 platforms from Sherlock's MIT site data / WhatsMyName CC BY-SA): `{ id, name, profileUrlTemplate, minLen, maxLen, charset }`; `resolveUsernameOSINT` → `plausible` list; `findHandlesInText` for case notes; **display-only hints, zero fetching**; refresh-when-online list update (Maigret pattern) | username | Sherlock **MIT**; WhatsMyName **CC BY-SA 4.0** (attribute data slice); Maigret MIT as architectural precedent; both bundle-able as data | **M** | 4 |
| 5 | **DNS/WHOIS/RDAP opt-in network adapter** — `osint/network.js`: hostname decomposition (bundled PSL subset, MPL-2.0, refresh-when-online), RDAP via IANA bootstrap (CORS-allowed per ICANN TIG), DoH for A/AAAA/MX/NS/TXT (browser-OK), crt.sh CT history, port-43 WHOIS only via server proxy; explicit opt-in setting + per-lookup confirmation; results labeled network-vs-local; "unavailable offline" degradation; rate-limit friendly; optional dnstwist-style (Apache-2.0) local permutation generation | domain/IP (+ email MX, correlation) | PSL **MPL-2.0** (with update mechanism); RDAP/DoH/crt.sh free public services; GeoLite2 **CC BY-SA 4.0 + account/key + 30-day freshness + EULA §5 no-individual-identification** as optional labeled enrichment; RouteViews **CC BY 4.0** prefix→ASN table | **M–L** | 4 (network.js), 7 (proxy/GeoLite2) |
| 6 | **EXIF/media pipeline** — `osint/media.js` + `exifReader` via **exifr (MIT)** (or hand-rolled zero-dep parser as fallback): EXIF/GPS/XMP/IPTC, dimensions, WebCrypto SHA-256, `captureGps` → nearest bundled places/neighborhoods/census (point-in-polygon), **pHash/dHash** perceptual dedup + near-duplicate detection across case media; local-CLIP semantic similarity (ONNX ~89 MB) as Phase 7+ interface-only | media (+ correlation, geolocation) | exifr **MIT** (12–22 kB gz); perceptual hashes are pure algorithms; all geo data already bundled; **web reverse-image search not viable** (TinEye ToS/pricing) — local library similarity is the honest substitute | **M** | 4 (7 for CLIP/vision) |
| 7 | **AI-assisted report generation** — extend `osint/ai/prompts.js` + `osintAi.js` with `generateReport({ case, graph })`: grounded prompt (restate only what lookups produced — the existing prompts already demand this), deterministic fallback = structured Markdown assembled from facts; export Markdown (STIX-ish optional); per-source status chips (DEEP pattern: degraded source ≠ failed report; nothing answered → `unknown`, never fabricated) | all + workbench | Local model only (locked); no new data; effort is prompt + fallback + export templates | **M** | 6 (workbench), 7 (export polish) |
| 8 | **Case timeline / lead-board UX** — case events timeline (OSINT hits + annotations, source-labeled, Timesketch/DFIR-IRIS model) + lead chips from `osintAi.suggestLeads` (chips re-open the input, never auto-run) + per-vertical playbooks (TheHive template model) as static data; delivered inside the Phase 5 Vue migration (deletes the `innerHTML` path) | all | Pure local; kit components first (`UiChip`, `UiEmpty`, `UiBadge`) | **M** | 5 (timeline/lead board), 6 (playbooks) |
| 9 | **Email vertical** — `osint/email.js` + `data/emailDomains.js`: **CC0** disposable list (or MIT disposable/disposable), role-account table, free-provider table, RFC 5322-lite validation, `+tag` as indicator; `resolveEmailOSINT` → `{ valid, normalized, provider, isRoleAccount, isDisposable, riskFlags[] }` | email | disposable-email-domains **CC0** (PyPI-used); disposable/disposable **MIT**; no network needed | **S–M** | 4 |
| 10 | **Breach data — honest handling** — do **not** bundle any stolen-credential corpus (legality). Optional: (a) **Pwned Passwords** hash filter (explicitly redistributable offline, no attribution) as a password-exposure check; (b) opt-in HIBP adapter (CC BY 4.0, visible attribution, ToS-compliant retention, k-anon tier is paid → label the free direct-search PII disclosure); (c) LeakCheck free tier as alternative lane | email (+ media hashes) | Pwned Passwords **free/redistributable**; HIBP breach API **CC BY 4.0 + ToS restrictions**; corpora like COMB/ProxyNova: **not viable** to bundle | **S** (a) / **M** (b,c) | 7 |
| 11 | **Input-kind detection module** — extract `detectInputKind` from `osintAi.js` (stopgap, L166–202) into `osint/osintInputKind.js` with the precedence table + tests (phone → email → domain/IP → URL → bare handle); `classifyInput` defers to it | all | Pure local; already specced (buildout §3.2) | **S** | 2 |
| 12 | **Cache & stats correctness** — fix the `gev_osint_cache` round-trip bug (see §4), fix `cacheHits` miscount, per-vertical TTLs (static 7 d / AI 1 h / media 24 h per buildout §3.2), drop caseId from cache keys, use the unused `create*CacheKey` helpers | all (infra) | N/A | **S** | 1 |
| 13 | **Workbench surface** — `src/ui/investigationWorkbench.js` owner + store + `InvestigationWorkbenchView.vue`: investigate field (debounced `detectInvestigationInput`), result stream, case linkage, AI chat strip (streaming, seeded with the scored graph); voice aliases `ai`/`ai workbench`/`workbench` (§8 Q3) | all | Local model only | **L** | 6 |
| 14 | **CCTV / phone-location hook** — replace `discoverCamerasNear`'s empty return with a real hook into the existing CCTV stack (`src/ui/cctv/`, `find_cctv_cameras` tool) when a phone hit has coordinates, or delete the method if the hook isn't worth it | phone (+ cctv) | Existing bundled `cctv_ground_heights` + CCTV stack | **S–M** | 7 |

**Recommended top order for the report**: 1, 2, 4, 5, 6, 7, 8, 9 — with 3
(gated), 10–14 as supporting work.

---

## 4. Existing-code improvement list

Verified against the tree at the time of writing (paths + line numbers are
current):

1. **`src/investigation/osintCache.js` persistence is silently broken.**
   `_saveToStorage` (L261–268) writes `Object.fromEntries(this._cache)` — a
   plain object — while `_loadFromStorage` (L240–255) calls
   `entries.forEach(...)` (L245). Plain objects have no `forEach`, so the
   `try` block throws on every load, the `catch` runs `this._cache.clear()`
   (L253), and **the cache never survives a page reload**. Contrast
   `annotationPersistence.js` L64–84, which correctly round-trips with
   `Array.from(...entries())` + `new Map(JSON.parse(data))`. Fix: serialize
   `Array.from(this._cache)` and load with `new Map(JSON.parse(data))`.
2. **`osintService.js` stats miscount.** `lookupPhoneNumber` increments
   `this._stats.cacheHits++` on *every* successful lookup (L99–101), not just
   cache hits — `getStats()` is misleading. Track `source === 'cache'`
   separately (the resolver already sets `source: 'cache'` on hits, L114).
3. **Cache keys include caseId.** `osintResolver._buildCacheKey` (L275–279)
   appends `:caseId`, so the same phone number is cached once per case; and
   the purpose-built helpers `createPhoneCacheKey` / `createGeolocationCacheKey`
   / `createIdentityCacheKey` (`osintCache.js` L288–310) are **never used** by
   the resolver. Remove caseId from the key (case linkage belongs in the
   annotation layer, not the lookup cache).
4. **No per-vertical TTLs.** Every `cache.set` uses the 1 h default
   (`osintCache.js` L35, L81); buildout §3.2 wants static data 7 d / AI
   summaries 1 h / media 24 h. Also `_evictOldest` (L225–234) re-sorts the
   whole Map on every insert once full — fine at 1000 entries, worth a note.
5. **Phone parser rejects most international numbers.** `parsePhoneNumber`
   L95: `/\d{3}/.test(possibleCC)` only admits 3-digit country codes —
   `+44`/`+33`/`+49`/`+86`/`+7`/`+20`/`+27` etc. return `isValid: false`.
   Even admitted 3-digit codes get no length/type validation. Fix via
   libphonenumber-js (proposal #2) rather than patching the regex.
6. **`parsePhoneNumber` keeps stray `+` signs.** L79
   `original.replace(/[^\d+]/g, '')` preserves every `+` in the input
   (`"555-123+4567"` survives as `"+555+123+4567"`). Strip to a leading `+`
   only.
7. **`estimateCarrierType` is a misleading heuristic.** L279–296: "VoIP
   prefixes" `{'528','610','676','931'}` have no documented basis, and the
   default `'mobile'` is presented as a carrier-type claim. Either drop the
   VoIP set or label it explicitly as unverified; prefer libphonenumber
   `getType()` for real mobile/fixed-line/toll-free detection.
8. **`findPhoneMatchesInCase` is a placeholder returning `[]`**
   (`phone.js` L530–544) — buildout §3.3(a)/Phase 3 already calls for the
   real implementation against `AnnotationPersistence.getAll()`; nothing
   today populates it, so `correlatePhoneWithCase`'s `annotationMatches` is
   always empty.
9. **`enhancedCorrelatePhoneWithCase` shim still exists** (`osintService.js`
   L364–368) even though `src/investigation/osint/ml/` is already **gone**
   from the tree and §8 Q4 decided "delete outright". Remove the shim (and
   any `window.__godsEyeView` references) in the Phase 1 cleanup.
10. **`console.log` flood** in `osintService.js` (L75–84, 97, 109–113, 119),
    `osintResolver.js` (L69, 81–84, 104, 109, 122–124, 128), `phone.js`
    (L314–322, 345–347, 364, 403), `caseManagementPresentation.js` (L57–60,
    85–88, 129–134, 138–139). Strip to `console.warn/error` for real
    failures (buildout §3.2/§4.4).
11. **`innerHTML` interpolation in the case panel.**
    `caseManagementPresentation._showCaseDetails` builds result HTML with
    template literals interpolating `phoneNumber`, `geolocation.city/state`,
    `carrier.carrier`, `timestamp` (L194–240) — XSS-shaped (lookup data is
    user/annotation-sourced) and an i18n sink. The Phase 5 Vue migration
    deletes this path; until then, at minimum escape or use `textContent`.
12. **Private-member reach-in**: `caseManagementPresentation.js` L96 reads
    `this.panel._panel` (private). Fix when the panel is rebuilt.
13. **`prompt()` for case naming + untranslated literals**
    (`caseManagementPanel.js` — `'New Case'` etc.): both are `npm run i18n`
    findings today (buildout §4.4); the Vue migration closes them.
14. **Zero tests outside `ai/`.** The only `*.test.mjs` under
    `src/investigation/**` are the four AI-layer files
    (`ai/aiStatus.test.mjs`, `ai/osintAi.test.mjs`, `ai/prompts.test.mjs`,
    `ai/localModelClient.test.mjs`). `osintCache`, `osintResolver`,
    `osintService`, `caseManager`, `annotationPersistence`, `phone.js` have
    **no tests** — the cache bug (#1) and stats bug (#2) are exactly the
    class of defect unit tests would have caught. Add tests for every file
    touched by Phases 1–4.
15. **`aiStatus.js` drifted from the plan.** Buildout §3.1 specced
    `absent | probing | present | error`; the implementation
    (`aiStatus.js` L36–55) uses `present | absent | unknown` with a 4 s probe
    timeout and 30 s result cache. The implementation is fine — reconcile the
    plan text (or rename) so docs and code agree.
16. **`osintInputKind.js` not extracted.** `detectInputKind` lives inside
    `osintAi.js` (L166–202) as a self-described "stopgap"; Phase 2 should
    extract it with the precedence table + tests and have `classifyInput`
    defer to it (osintAi.js L14–16 already says so).
17. **`identity`/`cctv` resolver stubs return `status: 'pending'` strings**
    (`osintResolver.js` L239–267) that no UI reads; buildout §3.2 says
    replace their notes with real pointers to the correlation vertical.
18. **`discoverCamerasNear` returns empty `cameras: []` with a note**
    (`osintService.js` L265–293) — wire to the CCTV stack or remove
    (proposal #14).
19. **`types.js` Case shape is thin** — no `status`/`tags`/`priority`/
    `activeLead` fields; case rename isn't supported by `caseManager.js`.
    Add when the timeline/lead-board UX (proposal #8) lands.
20. **Data freshness**: `nanpAreaCodes.js` is a hand-curated snapshot (~277
    entries; the plan said ~268; NANP has 300+ area codes in service
    including overlays) with no update path. The refresh-when-online dataset
    pattern (proposal #3) should cover it, or at least document the snapshot
    date in the module header.
21. **NANP geolocation is area-code centroid, not exchange** — `buildLocationInfo`
    (phone.js L257–267) returns the area-code's primary city; `findNearestCity`
    adds a 100-mile neighbor. Rate-center data (proposal #3) is the honest
    upgrade; until then, word results as "area-code region", not "location".
22. **Sparrow source path note**: the task brief cited
    `src/investigation/osint/sources/sparrow/source.js`; the real file is
    **`src/sources/sparrow/source.js`** (92 lines) — a live-source adapter
    (polls `https://map.sparrowmap.com/api/sightings`, seconds→ms epoch
    conversion, injectable `fetchImpl`, `httpError`/`admitRecords` from
    `src/sources/live/contract.js`, `i18n-ignore` on the product name). It
    is *not* part of the investigation layer, but it is the repo's existing
    network-adapter idiom and the template `osint/network.js` should follow
    (injectable transport, normalized errors, honest labeling).

---

## 5. Recommended roadmap adjustments (buildout §5, 7 phases)

Keep the 7-phase spine; adjust contents:

- **Phase 1 (cleanup + AI layer)** — add: cache round-trip fix (#1), stats
  fix (#2), cache-key/TTL fix (#3–4), shim removal (#9), console.log strip
  (#10). These are behavior-preserving correctness fixes that belong with
  the existing cleanup commit, not later.
- **Phase 2 (facade + input detection)** — as specced, plus: extract
  `detectInputKind` → `osintInputKind.js` with the precedence table and
  tests (#11/#16); add resolver/cache/caseManager test baselines (#14).
- **Phase 3 (phone completion)** — **replace** the planned
  `data/countryDialing.js` with **libphonenumber-js** (#2): it subsumes the
  dialing table (country codes + validation + `getType()` for every country,
  MIT/Apache-2.0, auto-updated). Add the **NANPA NXX→rate-center dataset**
  (#3a) and gate the Ofcom/intl exchange dataset (#3b) on the
  size/license review §8 Q5 already requires. Keep NANP regression tests
  (commit `9ecaba8f9`) green; real `findPhoneMatchesInCase` (#8) stays here.
- **Phase 4 (verticals)** — order email → username → network → media →
  correlate, with these data decisions:
  - email: **CC0** disposable list (#9), no breach corpus;
  - username: Sherlock-MIT / WhatsMyName-CC BY-SA URL templates,
    display-only (#4);
  - network: **RDAP (CORS-OK) + DoH + crt.sh** browser-first, port-43 WHOIS
    via server proxy only, PSL bundled-with-refresh (MPL-2.0) (#5);
  - media: **exifr (MIT)** over the hand-rolled parser (#6), WebCrypto
    SHA-256, pHash dedup, bundled-geo enrichment;
  - correlate: `buildEntityGraph`/`scoreConnections` with mosint-style
    `observed`/`possible` grading (#1), Cytoscape.js (MIT) or SVG rendering.
- **Phase 5 (Vue case migration)** — as specced, plus **timeline + lead-board
  UX** inside the migration (#8): case events timeline, lead chips from
  `suggestLeads`, playbook checklists; this is what deletes the `innerHTML`
  path (#11) for real.
- **Phase 6 (workbench)** — as specced, plus **AI-assisted report generation**
  (#7): `generateReport({ case, graph })` prompt + deterministic Markdown
  fallback + per-source status chips (DEEP pattern); chat strip seeded with
  the scored graph; voice aliases `ai`/`ai workbench`/`workbench` (§8 Q3).
- **Phase 7 (polish)** — add: **Pwned Passwords optional offline bundle**
  and/or opt-in **HIBP/LeakCheck adapters with attribution** (#10);
  GeoLite2 refreshable enrichment with EULA §5 honesty labeling (#5);
  server proxy for port-43 WHOIS; local-CLIP media similarity (#6);
  C2PA provenance reading (future); `annotationMetadataPanel.js` migration.
- **Cross-cutting (every phase)**: tests for every `src/investigation/**`
  file touched (#14); `npm run i18n` + kit compliance on every new UI;
  data-file license headers per Exposure-Check-OSINT's `docs/SOURCES.md`
  practice; refresh-when-online dataset pattern (bundled-when-shipped) for
  all network-sourced lists.

---

## 6. Licensing & ToS honesty appendix

| Asset | License / terms | Bundle? | Opt-in? | Notes |
| --- | --- | --- | --- | --- |
| libphonenumber-js + metadata | MIT + Apache-2.0 | ✅ | — | ~145 kB `max` tier; auto-synced upstream |
| Sherlock site data | MIT | ✅ (as URL templates) | — | Display-only; never fetch |
| WhatsMyName data | CC BY-SA 4.0 | ✅ w/ attribution | — | Data slice only |
| Maigret | MIT | ✅ (architecture) | — | Paid private DB is separate |
| disposable-email-domains | CC0 | ✅ | — | PyPI-used |
| disposable/disposable-email-domains | MIT | ✅ | — | Daily-updated tiers |
| HIBP breach API | CC BY 4.0 + ToS | ❌ corpus | ✅ | Attribution; minimal retention; k-anon is **paid**; direct search discloses the address |
| Pwned Passwords | Free, redistributable | ✅ | — | The only offline-bundle-able breach-adjacent set; no attribution required |
| COMB / ProxyNova / HudsonRock corpora | Stolen-credential data | ❌ | ❌ | Unlawful possession risk in many jurisdictions; not viable |
| LeakCheck | Commercial, free tier ~3 req/s | ❌ | ✅ | Label free-tier limits |
| Public Suffix List | MPL-2.0 | ✅ w/ refresh | — | Project warns against static copies without updates |
| RDAP / IANA bootstrap | Public protocol (ICANN TIG mandates CORS `*`) | — | ✅ | Browser `fetch` works |
| DNS-over-HTTPS (Cloudflare/Google) | Free public service | — | ✅ | HTTPS, browser-OK |
| port-43 WHOIS | Public service, raw TCP | — | ✅ via server proxy | Impossible from a browser page |
| GeoLite2 | CC BY-SA 4.0 EULA + account/key + 30-day freshness | ⚠️ refreshable | ✅ | **EULA §5: never use to identify a specific household/individual/street**; city-level accuracy radius |
| RouteViews BGP | CC BY 4.0 (+logo for commercial derivatives) | ✅ small tables w/ attribution | — | Full archives are large; derive compact prefix→ASN |
| RIPE RIS / CAIDA AS relationships | CAIDA AUA (citation + publication reporting) | ⚠️ | ✅ | Citation burden; poor bundle fit |
| Ofcom numbering data | Open Government Licence (weekly) | ✅ w/ attribution | — | First intl exchange-level dataset |
| NANPA CO-code assignments | Public assignment data | ✅ | — | NPA-NXX → rate center |
| numberresearch.org derived tables | Member-only, no redistribution | ❌ | — | Counter-example; use primaries |
| TinEye | Free non-commercial; API paid; scraping prohibited; results not displayable outside their UI | ❌ | ❌ | Web reverse-image search **not viable** |
| Google/Bing/Yandex reverse image | No official public API; scraping = ToS violation | ❌ | ❌ | Manual "open in browser" hint only |
| exifr | MIT | ✅ | — | 12–22 kB gz |
| ExifTool | Artistic-1.0-Perl OR GPL-1.0-or-later | ⚠️ (process, not lib) | — | Server-side lane only |
| Cytoscape.js / sigma.js | MIT | ✅ | — | Cytoscape for case-sized graphs |
| SpiderFoot | MIT on master (v4.0 release was GPL-2.0); dormant since ~2022 | ❌ dependency | — | Prior art only; version-dependent license |
| theHarvester | GPL-2.0-only | ❌ dependency | — | Prior art (P0/P1/P2 passive discipline) |
| holehe | GPL-3.0; unmaintained | ❌ | ❌ | Do not build on |
| OSINT tooling generally | — | — | — | Hard rule stands: no platform scraping, no paid-API core, no cloud LLMs |

---

## 7. Sources

Repo (verified paths): `src/investigation/osintService.js`,
`src/investigation/osintResolver.js`, `src/investigation/osintCache.js`,
`src/investigation/caseManager.js`, `src/investigation/annotationPersistence.js`,
`src/investigation/types.js`, `src/investigation/osint/phone.js`,
`src/investigation/osint/data/{nanpAreaCodes,timezones}.js`,
`src/investigation/osint/ai/{localModelClient,aiStatus,prompts,osintAi}.js`
(+4 `*.test.mjs`), `src/sources/sparrow/source.js`,
`src/ui/{caseManagementPanel,caseManagementPresentation,annotationMetadataPanel}.js`,
`src/app/tools.js` (L561–604), `src/voice/gevActions.js` (L273–274, L297),
`src/data/local_data/` (18 datasets), `plans/osint-ai-buildout.md`.

Web (checked 2026-12-23): sherlock-project/sherlock; docs.sherlockproject.org/sites;
soxoj/maigret; maigret.app/gh; WebBreacher/WhatsMyName; megadose/holehe;
holehe.org/blog/holehe-vs-sherlock-vs-maigret-vs-whatsmyname; osintcompass.com/tools/sherlock;
osint-s.com/free-osint-tools; haveibeenpwned.com/{ProductFAQ,api/v3,TermsOfUse,passwords};
troyhunt.com (k-anonymity, CC-licence posts); leakcheck.io; alpkeskin/mosint;
RIK1849/MailAccess; RanaKhan77/Exposure-Check-OSINT (armgit.com);
disposable-email-domains/Disposable-Email-Domains; disposable/disposable-email-domains;
laramies/theHarvester; catamphetamine/libphonenumber-js (+ npm); google/libphonenumber;
nanpa.com/reports/{co-code-reports/cocodes_assign,npa-reports,thousands-block-reports};
ofcom.org.uk/phones-and-broadband/phone-numbers/numbering-data;
rangecheck.co.uk/data; numberresearch.org/datasets; arn-c0de/Crawllama;
icann.github.io/rdap-conformance-tool/conformance_considerations;
publicsuffix.org/list + github.com/publicsuffix/list;
maxmind.com/en/geolite/eula + dev.maxmind.com/geoip/geolite2-free-geolocation-data;
caida.org/catalog/datasets/as-relationships; routeviews.org/routeviews/licenses;
OpenOSINT/OpenOSINT + openosint.tech/blog/ollama-osint.html;
smicallef/spiderfoot; zma/dnstwist; crt.sh; domainlookup.dev/llms-full.txt;
MikeKovarik/exifr (+ npm); exiftool.org; Borewit/exifreader; nebulaanish/imageprism;
seamile/ImgSearch; hamidaliyev091/ai_osint_hub; tineye.com/{legal,api_terms};
js.cytoscape.org; sigmajs.org; thinkengineio/sleuthgraph(+web); gs-ai/AMBER-ICI;
blackhole8080-darkmatter/DEEP; Expert21/hermes-osint;
frangelbarrera/osint-agent-skills; dfir-iris/iris-web; faun.dev/toolbox/timesketch;
MISP/MISP; thehive-project.org; gatewaycyber.com/compare/best-open-source-incident-response-software.
