# OSINT AI Buildout — Local-First AI Investigation Plan

Status: proposal, post-merge (branch `OSINT-Foundation`, merge `fe59a1b43`).
Supersedes: [`plans/osint-correlation-suite.md`](osint-correlation-suite.md) §5–§7 and
[`plans/osint-phone-correlation.md`](osint-phone-correlation.md) §4–§6 where they conflict
with the code that actually landed (see §4 Reconciliation).

Locked decisions from the user:

1. **AI = local/offline models only.** No cloud LLM APIs. Private, consistent with the
   repo's existing offline OSINT resolver approach.
2. **All six verticals**: phone, email, username/handle, domain/IP, image/media,
   entity correlation.
3. **AI everywhere**: woven into existing panels (auto-summarize hits, suggest next
   leads) *and* a dedicated AI investigation workbench.

---

## 1. Vision & Principles

Turn God's Eye View into a local-first AI OSINT workstation:

- **Local-first.** Every deterministic lookup (parse, geolocate, classify, correlate)
  runs on bundled data with zero network — the pattern `src/investigation/osint/phone.js`
  already establishes (NANP + timezone DBs, no API). Every *generative* step (summarize,
  suggest, narrate) runs on a model on the user's own machine (Ollama / LM Studio /
  llama.cpp). Nothing an investigator types leaves `127.0.0.1`.
- **Private by construction.** The AI layer is a separate module from upstream's cloud
  chat/voice providers (`server/providers/openai/`, `src/voice/gemini*`). We do not
  modify those; we add a parallel local-model stack so the fork stays mergeable.
- **Degrade, don't fail.** Every AI affordance has a deterministic fallback. With no
  local model running, panels still summarize (rule-based summaries) and the workbench
  still runs lookups; AI features show a clear "no local model" state, never an error.
- **Respect the post-merge architecture.** New UI is Vue view + Pinia store + framework-free
  owner publishing a plain view object (CONTRIBUTING "Building UI", docs/UI-OWNERSHIP.md).
  All user-visible text goes through `t()`/`tn()`/`msg()` (docs/I18N.md). New panels are
  discoverable by voice via `src/voice/gevActions.js` aliases. `npm test`, `npm run i18n`
  and `npm run check:boundaries` stay green at every phase boundary.

### How this extends the correlation suite

The parent plan's facade (`osintService.js`), router (`osintResolver.js`) and cache
(`osintCache.js`) all landed and work. This plan keeps that spine and does three things:

1. Adds an **AI integration layer** (`src/investigation/osint/ai/`) beside the domain
   modules — a local model client plus task builders, consumed by the same facade.
2. Grows the facade from phone-only to the **six verticals** behind one
   `investigate(input)` entry with input-kind detection.
3. Adds **two AI surfaces**: in-panel affordances on the (Vue-migrated) case panel, and
   a dedicated **AI investigation workbench** panel with voice integration.

---

## 2. Post-merge reality (what actually exists)

Verified against the tree at `fe59a1b43`:

| Piece | State | File |
| --- | --- | --- |
| Case CRUD + localStorage persistence | Working | `src/investigation/caseManager.js` (`gev_osint_cases`) |
| Annotation OSINT extensions | Working (sync `persist`) | `src/investigation/annotationPersistence.js` (`gev_osint_annotations`) |
| OSINT facade | Working, phone-centric, noisy `console.log`s | `src/investigation/osintService.js` (`OSINTService`, `createDefaultOSINTService`) |
| Router with handler registry | Working; `identity`/`cctv`/`geolocation` are stubs | `src/investigation/osintResolver.js` (`registerHandler`) |
| TTL cache + localStorage | Working | `src/investigation/osintCache.js` (`gev_osint_cache`) |
| Phone parse/locate/carrier heuristics | Working, **functional exports** | `src/investigation/osint/phone.js` (`parsePhoneNumber`, `resolvePhoneOSINT`, `formatPhoneNumber`, `getPhoneNumberLocalTime`, `findPhoneMatchesInCase` — placeholder, `getCarrierInfo`) |
| NANP area-code DB | ~268 area codes, city/state/lat/lon/counties | `src/investigation/osint/data/nanpAreaCodes.js` |
| Timezone DB | Working | `src/investigation/osint/data/timezones.js` |
| "ML" module | **Broken dead code** (see §4.2) | `src/investigation/osint/ml/` |
| Case panel UI | Legacy hand-built DOM; violates current conventions | `src/ui/caseManagementPanel.js`, `src/ui/caseManagementPresentation.js`, `src/ui/annotationMetadataPanel.js` |
| Wiring | Working | `src/app/tools.js` L561–604: builds `CaseManager` → `AnnotationPersistence` → `createDefaultOSINTService`, mounts panel in `#left-panel-stack`, metadata panel in `#right-context-rail`, exposes on `window.__godsEyeView` |
| Voice | `cases`/`investigation` aliases open the panel | `src/voice/gevActions.js` L273–274, `PANEL_IDS` L306 |
| Panel chrome | `case-management-panel` registered | `src/ui/panelChrome.js` L18 |
| Local reference for LLM chat | Node-side Ollama + OpenAI-compatible adapters | `scripts/voice-bench/adapters/localChat.mjs`, `scripts/qa-voice-bench.mjs` |
| Upstream typed chat | Cloud OpenAI (`https://api.openai.com`) — **do not touch** | `server/providers/openai/chat.js`, `src/ui/views/panels/ChatPanel.vue`, `src/voice/chatControl.js` |
| Offline datasets | Bundled: `wikidata_places`, `wikidata_cities`, `neighborhoods`, `wof_neighborhoods`, `datacenters`, `dams`, `telegeography_submarine_cables`, `us_census_places`, `us_census_counties`, `natural_earth`, `imaging_sensors`, … | `src/data/local_data/` |
| Test discovery | `*.test.mjs` under `src/` and `server/`, catalogs preloaded, network blocked in tests | `scripts/run-unit-tests.mjs` |

There are **no tests** for any `src/investigation/**` file today, and the tree is not
listed in `scripts/package-boundaries.json` (it is application-internal, not a package
export — so no boundary-group changes are needed, but `check-import-directions.mjs`
still parses every file under `src/`).

---

## 3. Architecture

### 3.1 Local model integration layer — NEW `src/investigation/osint/ai/`

```
src/investigation/osint/
├── ai/
│   ├── localModelClient.js   # transport: discover models, chat/stream, health probe
│   ├── osintAi.js            # task builders: prompts + deterministic fallbacks
│   ├── aiStatus.js           # availability state machine (pure, testable)
│   └── prompts.js            # prompt templates (English source strings, msg()-safe)
```

**`localModelClient.js`** — a browser-side port of the proven logic in
`scripts/voice-bench/adapters/localChat.mjs` (`createOllamaAdapter`,
`createOpenAiChatAdapter`):

- One client shape: **OpenAI-compatible `/v1` endpoint**, configured as
  `{ baseUrl, model }`. Default `http://127.0.0.1:11434/v1` (Ollama); LM Studio
  (`http://127.0.0.1:1234/v1`) and llama.cpp server work by changing `baseUrl`.
  Supporting one protocol covers every mainstream local runtime.
- `discoverModels(signal)` → `GET {baseUrl}/models`, cached ~60 s in memory.
- `chat({ messages, signal, temperature, maxTokens })` → `{ text, finishReason }`.
  Streaming via NDJSON/SSE only in the workbench chat surface (Phase 6); panel
  summaries use one-shot completions.
- `probe()` → `{ available, models[], version? }` — used by `aiStatus.js`.
- Injectable `fetchImpl` (the repo's standard pattern: `createToolServices`,
  `createNominatimOutlineClient`) so unit tests stub transport and the
  `--import=./src/testSupport/noNetwork.mjs` test guard stays satisfied.
- Timeouts + `AbortSignal` throughout; a hung model can never stall a lookup
  (same discipline as `src/voice/session.js`'s per-action timeout).

**Transport choice: browser → localhost directly, no server proxy in v1.** The dev and
preview servers already run on the user's machine, and Ollama's default CORS config
allows `http://localhost:*` origins. A `server/providers/local-model/` proxy is
*deferred* (Open Question §6.2) — it only matters for exotic deployments and can be
added later without touching this layer, since the client takes `baseUrl`.

**`osintAi.js`** — the AI task surface, framework-free, one function per job:

```js
summarizeHits({ kind, result })       // phone hit → 2–3 sentence brief
suggestLeads({ kind, result, case })  // next steps as a list
extractIndicators({ text })           // pull phone/email/handle/domain from notes
classifyInput(input)                  // deterministic; see osintInputKind.js
```

Each returns `{ ai: boolean, text, data }`. When no model is available the same
function runs a **deterministic fallback** (e.g. phone summary assembled from
`resolvePhoneOSINT` fields with `t()`-translatable templates — stored as `msg()`
strings per docs/I18N.md, worded at render). Callers never branch on availability.

**`aiStatus.js`** — pure state machine: `absent | probing | present | error`, with
`markProbeResult(state)`. The workbench and panel affordances render from it; the
store (`§3.4`) holds it via `presented()`.

**Model discovery & runtime assumptions** (documented in the module header):

- Recommended: Ollama with a small instruct model (e.g. `qwen2.5:7b-instruct` or
  `llama3.1:8b`); any chat-tuned instruction model works.
- **No in-browser inference.** WebLLM/transformers.js inside Cesium's page competes
  with WebGL for the GPU and bloats the bundle. Local runtimes on the host are the
  supported path (this is also why the broken `@tensorflow/tfjs` module gets removed,
  §4.2 — `@tensorflow/tfjs` is not even in `package.json`).
- The client never phones home: all URLs are user-configured, defaulting to loopback.

### 3.2 OSINT service facade evolution — `src/investigation/osintService.js`

Keep `OSINTService` as the single facade. Add, do not rewrite:

- `investigate(input, { caseId })` — the universal entry. Calls
  `detectInvestigationInput(input)` (new `src/investigation/osint/osintInputKind.js`:
  regex order phone → email → domain/IP → URL → bare handle; deterministic, tested),
  routes to the vertical module through the existing resolver, then passes the result
  through `osintAi.summarizeHits`.
- `lookupEmail`, `lookupUsername`, `lookupDomainOrIp`, `analyzeMedia`,
  `correlateEntities` — thin wrappers over the same path, kept because the plan's
  parent doc and any existing callers reference the explicit names.
- `getAiStatus()` / `configureAi({ baseUrl, model })` — delegate to `aiStatus.js`;
  persisted in localStorage key `gev_osint_ai` (separate from the result cache).
- The existing phone methods stay as-is (deprecation of the verbose aliases is not
  worth churn; they are already wired in `src/app/tools.js`).
- While touching the file: strip the `console.log` flood in `lookupPhoneNumber` /
  `resolvePhoneOSINT` / `OSINTResolver.resolve` (keep `console.warn/error` for real
  failures). This is behavior-preserving cleanup and its own commit.

**Cache**: unchanged in shape. Add per-vertical TTLs passed at `cache.set` (resolver
already accepts `{ ttl }`): static data (area codes, email-domain lists, handle
platforms) 7 d; AI summaries 1 h; media analysis 24 h. Keep `gev_osint_cache`.

**Resolver**: the handler map (`_handlers` + `registerHandler`) is the extension
point — no new router. Register `email`, `username`, `domain`, `ip`, `media`,
`correlation` handlers; replace the `identity`/`cctv` placeholder handlers' notes with
real pointers to the correlation vertical (they currently return `status: 'pending'`
strings that no UI reads).

### 3.3 The six verticals — `src/investigation/osint/`

Each module is a functional-export module like `phone.js` (see §4.1 for why), with a
`resolve<Kind>OSINT(input, options)` entry and colocated `*.test.mjs`.

#### (a) Phone — EXISTS, needs completion
- **Have**: `parsePhoneNumber`, `resolvePhoneOSINT` (parse, area-code geolocation,
  timezone, toll-free/premium, carrier heuristic), `formatPhoneNumber`,
  `getPhoneNumberLocalTime`; data in `data/nanpAreaCodes.js`, `data/timezones.js`.
- **Build**:
  1. `findPhoneMatchesInCase` is a placeholder returning `[]` (phone.js L505–517).
     Implement it against `AnnotationPersistence.getAll()` (scan `metadata.phoneNumber`
     and E.164-normalized annotation labels) — this unlocks case↔phone correlation.
  2. Non-NANP: currently returns `countryCode: 'INTL'` with no location. Add a small
     bundled `data/countryDialing.js` (ITU E.164 prefix table, ~250 entries, public
     domain data) for country-level detection; area-code-level intl geolocation stays
     out of scope (Open Question §6.5).
  3. AI: `summarizeHits` for phone results; "nearby cameras" hook reuses the existing
     CCTV stack (`src/ui/cctv/`, `find_cctv_cameras` tool) — optional enrichment.

#### (b) Email — NEW `osint/email.js`
- **Offline/local data**: bundled `data/emailDomains.js` — role accounts
  (`info@`, `admin@`, `support@`…), disposable-email domain list (~2–5 k entries,
  public lists, ship as a plain JSON module), and a curated free-provider table
  (gmail/outlook/yahoo/proton/…). RFC 5322-lite validation + normalization (lowercase,
  `+tag` handling as an *indicator*, not identity change).
- **Build**: `resolveEmailOSINT(email)` → `{ valid, normalized, localPart, domain,
  provider, isRoleAccount, isDisposable, riskFlags[] }`. `suggestLeads` via AI
  (e.g. "the domain matches X; check registration data"). No network verification
  (SMTP probing is both unreliable and off-principles); the local model can correlate
  the address against case notes.

#### (c) Username/handle — NEW `osint/username.js`
- **Offline/local data**: bundled `data/handlePlatforms.js` — a static table of
  ~150 platforms (GitHub, Reddit, X, Telegram, Instagram, Keybase, HackerNews,
  Pastebin, …) with `{ id, name, profileUrlTemplate, minLen, maxLen, charset }`.
  URL templates are used only for *display* ("check manually at …") — the app never
  scrapes platforms.
- **Build**: `resolveUsernameOSINT(handle)` → `{ normalized, platforms: [{ id, name,
  url, plausible }] }` where `plausible` = length/charset rules pass; plus
  `findHandlesInText(text)` (extract `@handles` and bare handles from case notes for
  the correlation vertical and `extractIndicators`).

#### (d) Domain/IP — NEW `osint/network.js`
- **Offline/local data — reuse what's bundled**: `src/data/local_data/datacenters/`
  (datacenter proximity → infrastructure OSINT), `dams/`,
  `telegeography_submarine_cables/` (landing-point ↔ domain/hosting narrative),
  `us_census_places/` + `wikidata_places/` (place context). IP: private/reserved-range
  tables (RFC 1918/4198/6514, loopback, link-local, multicast) computed in code; a
  bundled `data/asnHints.js` is *not* needed for v1.
- **Build**: `resolveDomainOrIpOSINT(value)` → `{ kind: 'domain'|'ipv4'|'ipv6',
  parsed, isPrivate, isReserved, infrastructure: [{ dataset, name, distanceKm }],
  cables: [...] }` — i.e. offline "what infrastructure is near this" for IPs that
  carry coordinates (datacenter-adjacent heuristics), and hostname decomposition
  (subdomain, registrable domain, TLD — a small bundled public-suffix subset covering
  ccTLD second levels + com/org/net/edu/gov/mil/io/co/etc.) for domains. WHOIS stays
  out (network-dependent; Open Question §6.5).

#### (e) Image/media — NEW `osint/media.js`
- **Offline/local**: EXIF reading in the browser. No EXIF library is installed; ship
  a small `data/`-free `exifReader.js` (TIFF/EXIF segment parse for the common tags:
  DateTimeOriginal, GPSLatitude/Longitude, Make/Model, Orientation, Software) —
  ~200 lines, pure `ArrayBuffer` in, plain object out, trivially testable with a
  checked-in fixture JPEG in the test dir. Also read filename, size, dimensions
  (canvas-free: JPEG SOF marker scan), and SHA-256 digest via WebCrypto for
  dedup/fingerprint (stored in cache metadata, never uploaded).
- **Build**: `analyzeMedia(file)` → `{ fileName, bytes, sha256, mimeType,
  dimensions, exif: {...}|null, capturedAt, captureGps: [lat,lon]|null,
  software }`. When `captureGps` exists, enrich with offline datasets: nearest
  `wikidata_places` row, neighborhoods, census place (point-in-polygon against the
  bundled GeoJSON — same approach as existing offline resolvers).
- **Local vision models**: the *interface* accepts `{ imageBytes, prompt }` for a
  multimodal local model in Phase 7+, but the module must work with zero vision
  support (metadata + geoenrichment only).

#### (f) Entity correlation — NEW `osint/correlate.js`
- **The glue vertical.** Inputs: a case, its annotations, and every vertical's results.
- **Build**:
  1. `buildEntityGraph(caseId)` — nodes: case, annotations, phone numbers, emails,
     handles, domains/IPs, media, geolocated places; edges: `located_in`,
     `mentions`, `same_place`, `same_domain`, `temporal` (timestamps within a window).
     Plain data, frozen like the workflows' run records (`src/workflows/runs.js` is
     the pattern to mirror).
  2. `scoreConnections(graph)` — deterministic weighted scoring (same city > same
     state > same region; same registrable domain; shared exchange; time proximity),
     each edge carrying a `confidence` and a machine-checkable reason string.
  3. `narrate(graph, scored)` — hands the scored subgraph to `osintAi` for the
     narrative; fallback emits a structured bullet list from the reasons.
  4. Offline place matching reuses `src/data/local_data/wikidata_places/` tiles the
     same way existing offline resolvers read them (tile by coordinate bucket).

### 3.4 UI: the dual AI surface

Post-merge convention (CONTRIBUTING §Building UI, docs/UI-OWNERSHIP.md,
docs/VUE-MIGRATION.md): **owner (framework-free class) publishes a plain view object
to a Pinia store via `presented()`; a Vue view in `src/ui/views/` renders it; user
actions return through handlers connected to the store.** Kit components
(`src/ui/kit/`: `UiButton`, `UiBadge`, `UiChip`, `UiEmpty`, `UiPanel`, `UiSearchField`,
`UiSelect`, `UiSegmented`, `UiDialog`) come first; no hand-written DOM binding for new
UI.

#### (a) In-panel AI affordances — on the case panel

The existing `caseManagementPanel.js` / `caseManagementPresentation.js` are pre-merge
hand-built DOM (inline styles, `innerHTML` interpolation of lookup data, `prompt()`,
untranslated string literals — every one of these is a current-convention violation and
an `npm run i18n` finding). Rather than layer AI onto them, **migrate first, then add
affordances** (Phase 5):

- New store `src/ui/stores/cases.js` — case list, active case, per-case OSINT results,
  AI summary slot, `aiStatus`, using the `presented()` helper
  (`src/ui/stores/presented.js`).
- New view `src/ui/views/CasesView.vue` + panels under `src/ui/views/panels/`
  (`CasePhoneLookup.vue`, `CaseOsintResults.vue`, `CaseAiSummary.vue`), registered in
  `APPLICATION_VIEWS` (`src/ui/views/index.js`) and hosted in the left stack where the
  old panel mounts. It becomes a rail item via `PANEL_RAIL_ITEMS`
  (`src/ui/panelRailCatalog.js`: `{ icon: 'folder_managed', label: msg('CASES') }`) and
  stays registered in `panelChrome.js` + `gevActions.js` `PANEL_IDS` under the same id
  `case-management-panel` so the voice alias and collapse persistence
  (`godsEyeView.v6.panelCollapsed.<id>`) keep working — **do not rename the id**
  (docs/CODE-BOUNDARIES.md: "Do not rename existing ids").
- AI affordances inside it:
  - Every resolved hit gets a **"Summarize"** `UiButton` → `osintService.summarize(kind,
    result)` → streamed/replaced text in `CaseAiSummary.vue`, with a `UiBadge` showing
    model presence and an `UiEmpty` fallback state ("No local model — showing rule
    summary").
  - **"Suggest leads"** renders `suggestLeads` items as `UiChip` rows; clicking a chip
    re-opens that input in the lookup field (investigator-in-the-loop; chips never
    auto-run).
  - All copy through `t()` in templates; anything the owner stores is `msg()`-marked.
- `annotationMetadataPanel.js` gets the same treatment on its own schedule (its AI
  touchpoint is a "Summarize this annotation" affordance reusing the same store
  actions) — deliberately last, to keep the diff reviewable.

#### (b) Dedicated AI investigation workbench — NEW

- **Owner**: `src/ui/investigationWorkbench.js` — a class owning workbench state
  (input draft, detected kind, results, conversation turns, `aiStatus`), importing only
  `osintService`/`osintAi` and publishing via a `publish` option. No Vue, no Pinia
  (portable-owner rule; `npm run check:boundaries` enforces this for portable exports —
  keep it framework-free regardless for consistency).
- **Store**: `src/ui/stores/investigation.js` — `presented()` slots for the workbench
  view + a `connect(owner)` pattern mirroring `src/ui/stores/providerSettings.js`.
- **View**: `src/ui/views/InvestigationWorkbenchView.vue`, registered in
  `APPLICATION_VIEWS` as `'investigation-workbench'`, hosted in the left panel stack
  (next to CASES). Structure:
  1. **Investigate field** — `UiSearchField`/`UiInput`-style input; on pause (250 ms,
     same cadence as the omnibar's `lookupQuery`) runs `detectInvestigationInput` and
     shows the detected kind as a `UiBadge`; Enter runs `osintService.investigate`.
  2. **Result stream** — one card per investigation (kind badge, deterministic facts,
     AI summary, lead chips), newest first, kept in the store.
  3. **Case linkage** — `UiSelect` of cases; "Save to case" persists via
     `AnnotationPersistence` exactly as `OSINTService._savePhoneOSINTToCase` does
     today (reuse that code path, generalized to all kinds).
  4. **AI chat strip** — a bounded conversation with the local model, seeded with the
     active case's scored graph; uses `localModelClient.chat` with streaming.
- **Voice**: extend `src/voice/gevActions.js` —
  - `PANEL_ALIASES`: `['ai', 'ai workbench', 'investigate', 'investigation workbench']`
    → `'investigation-workbench-panel'` (keep the existing `cases`/`investigation`
    aliases pointing at the case panel; disambiguate by having `investigation` stay on
    the case panel — its users know it — and give the workbench `ai`/`workbench`).
  - `PANEL_IDS`: add `'investigation-workbench-panel'`.
  - Optional later: a `run_workflow`-style action (`src/voice/workflowActions.js`) once
    investigations become `defineWorkflow` entries — explicitly *not* v1, to avoid
    coupling to the workflows registry (`src/workflows/registry.js`) before the surface
    is stable.
- **i18n**: view text via `t()`; owner keeps English in `msg()` and words at publish;
  `npm run i18n` must pass (new English keys need catalog entries or the check flags
  them missing per docs/I18N.md).

### 3.5 Directory sketch (target state)

```
src/investigation/
├── osintService.js            # +investigate(), +AI delegation (evolved)
├── osintResolver.js           # +6 handlers (evolved)
├── osintCache.js              # unchanged shape, per-vertical TTLs
├── osint/
│   ├── osintInputKind.js      # NEW: deterministic input classification
│   ├── ai/                    # NEW: localModelClient / osintAi / aiStatus / prompts
│   ├── phone.js               # exists; +real findPhoneMatchesInCase, +country table
│   ├── email.js               # NEW
│   ├── username.js            # NEW
│   ├── network.js             # NEW
│   ├── media.js               # NEW (+exifReader.js)
│   ├── correlate.js           # NEW
│   ├── data/                  # nanpAreaCodes.js, timezones.js exist;
│   │                          # NEW: emailDomains.js, handlePlatforms.js,
│   │                          #      countryDialing.js, publicSuffixes.js
│   └── ml/                    # REMOVED (§4.2)
src/ui/
├── stores/cases.js            # NEW (Phase 5)
├── stores/investigation.js    # NEW (Phase 6)
├── investigationWorkbench.js  # NEW owner (Phase 6)
├── views/CasesView.vue        # NEW (Phase 5)
├── views/InvestigationWorkbenchView.vue  # NEW (Phase 6)
└── views/panels/…             # case + workbench sub-components
```

---

## 4. Reconciliation notes

### 4.1 `OsintPhone` class vs `parsePhoneNumber` — resolved

`plans/osint-phone-correlation.md` §4.1 specifies a class-based `OsintPhone` API
(`parse/validate/geolocate/correlate` methods). **The committed code is functional**:
`src/investigation/osint/phone.js` exports `parsePhoneNumber`, `resolvePhoneOSINT`,
`formatPhoneNumber`, `isTollFree`, `isPremiumRate`, `getPhoneNumberLocalTime`,
`findPhoneMatchesInCase`, `getCarrierInfo`, and `src/investigation/osintService.js` +
`osintResolver.js` import exactly those. **Recommendation: the functional export is the
source of truth.** Reasons: it is committed, it is what the facade/resolver/tests-in-
future bind to, and it matches the repo's dominant functional-module idiom (sources,
workflows, cache are all factory/function-based; classes are rare). The class in the old
plan is retired; §4 of that plan should be read as historical. The parent suite plan's
`OsintService`/`OsintResolver`/`OsintCache` classes *did* land as classes — those names
stand (`OSINTService`, `OSINTResolver`, `OSINTCache`), no renaming.

### 4.2 The `osint/ml/` module is broken dead code — remove it

- `src/investigation/osint/ml/phonePatternModel.js` imports `@tensorflow/tfjs`, which
  is **not** in `package.json` dependencies — the module cannot load.
- Both `ml/index.js` (L98) and `phonePatternModel.js` (L206) import from
  `'../osint/phone.js'`, which from `src/investigation/osint/ml/` resolves to the
  nonexistent `src/investigation/osint/osint/phone.js` — broken path on top of the
  missing dependency.
- `OSINTService.enhancedCorrelatePhoneWithCase` already warns "ML enhancement not
  available in this build" and falls back (osintService.js L335–339).
- Nothing else imports `osint/ml/`. **Delete `src/investigation/osint/ml/`** and drop
  the `enhancedCorrelatePhoneWithCase` shim (or keep the shim delegating to plain
  correlation for one release — decision §6.4). If pattern-scoring is ever wanted
  again, the local LLM layer (§3.1) is the sanctioned home for it, not tfjs.

### 4.3 Obsolete parts of the old plans post-merge

| Old plan item | Status |
| --- | --- |
| suite §3 `osint/geospatial.js`, `osint/identity.js`, `osint/cctv.js`, `osint/media.js` (as specced) | Not landed and superseded: geospatial correlation moves into `correlate.js` + reuse of bundled `local_data`; identity/CCTV enrichments ride the verticals; media is re-specced here (§3.3e) as local EXIF/geo, not satellite passes |
| suite §6.1–6.2 DOM snippets for the panels | Obsolete — panels migrate to Vue (§3.4a); do not add DOM binding code |
| suite §11 config object shape | Superseded by `configureAi` + localStorage `gev_osint_ai` |
| suite §13 Q1 rate limiting | Moot for AI (localhost); for future network lookups keep the resolver-level debounce |
| phone plan §4.3/§7 paid carrier APIs (Twilio, NumVerify) | **Rejected** by the local-only decision; heuristic carrier estimate stands, honestly labeled |
| phone plan §6.1–6.2 hand-built HTML panels | Superseded by §3.4a |
| phone plan §4.1 `OsintPhone` class | Superseded — see §4.1 |

### 4.4 Known drift inside the current UI code (fix in Phase 5, don't extend)

- `caseManagementPresentation.js` `_showCaseDetails` builds results with
  `innerHTML` interpolation of lookup data (XSS-shaped and an i18n sink) and writes
  inline styles; it also reaches into `panel._panel` (private). Migration to the Vue
  case view deletes this class body wholesale.
- `caseManagementPanel.js` uses `prompt()` for case naming and untranslated literals
  (`'CASES'`, `'New Case'`) — both are `npm run i18n` findings today; the migration is
  what closes them.
- `osintService.js`/`osintResolver.js`/`phone.js` carry heavy `console.log` tracing —
  strip in the cleanup commit (Phase 1).

---

## 5. Phased roadmap

Every phase ends with: `npm test` green, `npm run i18n` passing, `npm run check:boundaries`
passing, `npm run format` applied. Phases are independently shippable; each lists its
test gate. New test files colocated as `*.test.mjs` (auto-discovered under `src/`).

### Phase 1 — Cleanup + local model integration layer (no UI)

**New**: `src/investigation/osint/ai/localModelClient.js`, `aiStatus.js`, `prompts.js`,
`osintAi.js`; tests for each (stubbed `fetchImpl`; assert probe→present/absent
transitions, chat success/timeout/abort, fallback summaries).
**Modify**: `src/investigation/osintService.js` (`configureAi`, `getAiStatus`, strip
console.log flood); **Delete**: `src/investigation/osint/ml/` and the
`enhancedCorrelatePhoneWithCase` shim.
**Gate**: ai unit tests; existing suite unaffected; boundaries unaffected (no package
exports touched).

### Phase 2 — Facade: input detection + six-kind routing

**New**: `src/investigation/osint/osintInputKind.js` (+tests: phone/email/domain/ipv4/
ipv6/handle/ambiguous precedence table); vertical stub modules `email.js`, `username.js`,
`network.js`, `media.js`, `correlate.js` each exporting `resolve*OSINT` that returns
`{ success: false, error: msg('Not implemented yet') }`-style results so the facade
contract exists end-to-end.
**Modify**: `osintResolver.js` (register the six handlers), `osintService.js`
(`investigate()`), cache TTL constants.
**Gate**: detection tests; resolver routing tests (handler chosen per kind, cache hit
path); stub-contract tests.

### Phase 3 — Phone vertical completion + first AI affordance at service level

**Modify**: `phone.js` — real `findPhoneMatchesInCase` against
`AnnotationPersistence`; `data/countryDialing.js` + intl country detection; tests
(match scoring, intl parse, NANP regression preserved — keep the `+1` NANP
country-code tests green, per commit `9ecaba8f9`).
**New**: `osintAi` phone summarize/suggestLeads fallback templates + tests.
**Gate**: phone tests; AI fallback test with `aiStatus: absent`.

### Phase 4 — Remaining verticals, offline-first (one commit-set per vertical)

Order: **email → username → network → media → correlate.** Each ships: module +
bundled data file (`data/emailDomains.js`, `data/handlePlatforms.js`,
`data/publicSuffixes.js`, `exifReader.js` + fixture, place-matching for correlate) +
tests. `correlate.js` last (depends on all). Data files are static JSON-shaped modules;
licensing noted in each header (public-domain lists only).
**Gate**: per-vertical unit tests; correlate graph/score tests with frozen fixtures.

### Phase 5 — Case panel Vue migration + in-panel AI affordances

**New**: `src/ui/stores/cases.js`, `src/ui/views/CasesView.vue`,
`src/ui/views/panels/CasePhoneLookup.vue`, `CaseOsintResults.vue`, `CaseAiSummary.vue`
(+ component tests mounting over happy-dom per `src/testSupport/vueDom.mjs`,
`src/ui/kit/*.test.mjs` style).
**Modify**: `src/ui/views/index.js` (register `cases` view), `src/app/tools.js`
(build the owner, connect store, mount into `#left-panel-stack`),
`src/ui/panelRailCatalog.js` (rail item), `src/ui/panelChrome.js` (id unchanged),
`src/voice/gevActions.js` (aliases unchanged — verify).
**Delete**: `src/ui/caseManagementPanel.js`, `src/ui/caseManagementPresentation.js`
DOM bodies (keep the id + chrome contract); remove the `#case-management-panel`
special-cases in `src/ui/styles/scenes.css` as the new view owns its styles;
`src/ui/annotationMetadataPanel.js` left untouched this phase.
**Gate**: component tests (render from store, i18n via `t()`); `npm run i18n` clean;
voice alias test in `src/voice/gevActions.test.mjs` stays green.

### Phase 6 — AI investigation workbench panel

**New**: `src/ui/investigationWorkbench.js` (owner + tests: publish shape, superseded-
request guards mirroring `_pendingCaseId` discipline), `src/ui/stores/investigation.js`
(+tests), `src/ui/views/InvestigationWorkbenchView.vue` (+component test), chat strip
with streaming.
**Modify**: `src/ui/views/index.js`, `src/app/tools.js` (construct owner with
`osintService`), `src/voice/gevActions.js` (`PANEL_ALIASES` + `PANEL_IDS` entries +
alias tests), `src/ui/panelChrome.js` (register `investigation-workbench-panel`).
**Gate**: owner/store/view tests; i18n; boundaries; voice alias tests.

### Phase 7 — Polish (optional, each item independent)

- Save-to-case for every vertical through the generalized persistence path; evidence
  trail per hit (which local dataset produced it).
- Workbench → workflows: promote "investigate" to a `defineWorkflow` entry
  (`src/workflows/registry.js`) only if the surface has stabilized.
- Optional `server/providers/local-model/` proxy + multimodal image prompts.
- `annotationMetadataPanel.js` migration + "Summarize this annotation".

---

## 6. Open questions (decision-ready)

1. **Local runtime target** — (a) Ollama-only defaults, (b) generic OpenAI-compatible
   `baseUrl` config with Ollama as default preset *(recommended; covers LM Studio &
   llama.cpp for free)*, (c) also embed in-browser inference *(rejected: GPU contention,
   bundle size)*.
2. **Transport** — (a) browser → `http://127.0.0.1` directly *(recommended for v1;
   dev/preview servers are local and Ollama allows localhost origins)*, (b) always via
   a new `/api/local-model` server proxy, (c) auto: direct, proxy as configured
   fallback (Phase 7).
3. **Workbench voice alias wording** — (a) `ai` / `ai workbench` / `workbench`
   *(recommended; keeps `investigation` on CASES)*, (b) re-point `investigation` to the
   workbench, (c) no voice alias.
4. **`enhancedCorrelatePhoneWithCase` shim** — (a) delete outright *(recommended)*,
   (b) keep delegating for one release.
5. **International depth** — (a) country-level detection from a bundled dialing table
   *(recommended)*, (b) country-only "INTL" as today, (c) pursue exchange-level intl
   databases (large, networked sourcing — out of local-first scope).
6. **WHOIS / DNS** — defer entirely *(recommended: network-dependent, contradicts
   local-first)* vs add a later opt-in `network.js` adapter.

## 7. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| User has no local model running | AI affordances dead on first run | Deterministic fallbacks everywhere (`osintAi.js`); `aiStatus` shows a plain "no local model" state with the Ollama hint; every deterministic lookup unaffected |
| Local model performance / cold start (multi-second first token) | Panels feel stalled | One-shot small prompts; in-flight state in store; superseded-request guards; abort on navigation; caching of summaries (`gev_osint_cache`, 1 h TTL) |
| CORS when the app is served from a non-localhost origin (e.g. LAN/IP access) | Direct localhost calls blocked | Documented; Phase 7 proxy fallback; `probe()` failure surfaces as `absent`, never an error toast storm |
| i18n burden — every new string needs catalog entries | `npm run i18n` fails; CI friction | Write copy late, keep it few; `msg()` in owners, `t()` in templates only; run `npm run i18n` per commit |
| Case panel migration breaks voice/chrome/persistence contracts | Regressions in `gevActions.test.mjs`, panel collapse prefs | Keep panel id `case-management-panel`, `panelChrome` registration and `godsEyeView.v6.panelCollapsed.*` keys; verify alias tests each step |
| Bundled data licensing/size (email-domain list, dialing table) | Repo bloat, license questions | Public-domain sources only; keep lists compact (<200 KB); license note in each module header |
| localStorage growth from cached AI summaries + annotations | Quota errors | Existing `maxSize` eviction (`osintCache.js`) + TTLs; annotations already capped by annotation engine |
| Scope creep toward scraping OSINT platforms | Violates local-first + ToS | Hard rule: no platform scraping, no paid APIs, no cloud LLMs — URL templates are investigator hints only |

## 8. Decisions (user-confirmed, 2026-12-23)

All six open questions answered. Q1–Q3 and the `enhancedCorrelatePhoneWithCase` shim
(Q4 in §6 numbering) take the recommended options; Q5 and Q6 were decided **against**
the recommendations — the user accepts network-dependent components as opt-in:

| # | Question | Decision | Plan impact |
| --- | --- | --- | --- |
| 1 | Local runtime target | **Generic OpenAI-compatible `baseUrl` config, Ollama as default preset** (covers LM Studio, llama.cpp) | As planned — `localModelClient.js` configurable baseUrl |
| 2 | Transport | **Direct browser → `http://127.0.0.1`** for v1 | As planned; Phase 7 proxy stays optional |
| 3 | Workbench voice aliases | **`ai` / `ai workbench` / `workbench`**; `investigation` stays on CASES | As planned — add aliases in `gevActions.js` |
| 4 | `enhancedCorrelatePhoneWithCase` shim | **Delete outright** | As planned — Phase 1 cleanup |
| 5 | International phone depth | **Exchange-level international databases** (NOT the recommended bundled dialing table) | ⚠️ Deviates from local-first for the *data* layer. These databases are large and network-sourced: bundle a compact dialing-code table for offline country detection (keep as baseline), and add exchange-level intl data as a **bundled-when-shipped / refreshable-when-online** dataset with a documented open-source acquisition path (e.g. ITU E.164 numbering-plan allocations, national numbering-plan publications). No scraping of lookup platforms; licensing must be permissive. Scope this as an extension of Phase 3 (phone completion), gated on dataset size/licensing review before merging. |
| 6 | WHOIS / DNS | **Add an opt-in `network.js` adapter now** (NOT deferred) | ⚠️ Deviates from local-first by user choice. Build `src/investigation/osint/network.js` in Phase 4 (or earlier): explicit user opt-in (setting + per-lookup confirmation UI), clearly-labelled network-sourced results vs local results, graceful offline degradation (results marked "unavailable offline"), rate-limit friendly. WHOIS/RDAP and DNS resolutions feed the domain/IP vertical and entity correlation. |

**Net principle after these decisions:** the **AI layer stays strictly local/offline**
(no cloud LLMs, ever). Network dependence is confined to **opt-in data adapters**
(intl exchange DB refresh, WHOIS/DNS) that the app degrades gracefully without.

## 9. Decision addendum (user-confirmed, 2026-12-23, post-research)

| # | Decision | Impact |
| --- | --- | --- |
| 7 | **Work order: harden, then wire** — fix the live bugs found by `plans/osint-features-research.md` (cache persistence, hit counting, intl parsing, dead shim, first tests for `src/investigation/**`) before building the AI workbench surface | Reorders Phases 3–6: a hardening pass precedes wiring |
| 8 | **`libphonenumber-js` adopted** (MIT code / Apache-2.0 metadata, ~145 kB) for international phone parsing — replaces the broken hand-rolled intl branch *and* the planned `countryDialing.js`; NANP path (`startsWith('+1')`) and existing exports unchanged | Phase 3 phone completion uses the library; no hand-rolled intl table needed |
| 9 | **Push is manual by the user** — this shell has no GitHub credentials (no gh CLI, nothing in keychain for HTTPS); the user runs `git push origin OSINT-Foundation` from their own terminal | Orchestrator never pushes; branch stays local until the user ships it |
| 10 | **Exchange-level intl DB + WHOIS/DNS remain opt-in** per §8 Q5/Q6 — the libphonenumber decision covers *parsing*, not *data*; exchange-level refresh and the `network.js` adapter stay as specified in §8 | Unchanged from §8 |