# CASES & DETAILS Surfaces — Audit + Improvement Plan

Status: read-only audit deliverable, 2026-12-24. Companion to
[`osint-ai-buildout.md`](osint-ai-buildout.md) (§3.4a Phase 5 case-panel Vue
migration), [`osint-features-research.md`](osint-features-research.md) (§2.7,
§4) and [`osint-ai-video-findings.md`](osint-ai-video-findings.md).

Scope: how the **CASES** panel (left rail) and the **DETAILS** panel (right
rail) work end-to-end today, the logical gaps and UX problems in those
surfaces, and a prioritized improvement plan split into (A) quick fixes safe
to ship now, (B) work better done inside the planned Phase 5 Vue migration,
and (C) new capabilities that need a user decision.

Method: every claim below is grounded in source read at the commit `d0940cb47`
working tree. File:line cites are given for each. Where a behaviour could not
be verified by running the app (this was a static, read-only audit; no
`npm test`, no browser), it is marked **[unverified]**.

> **Concurrent work + line-number snapshot.** A concurrent agent is editing
> `src/investigation/osint/**` (email/username verticals), including
> `osintService.js` and `osintResolver.js`, which shifts their line numbers.
> This audit is read-only and does not touch that area. Cites for those two
> files are re-anchored to the tree as of this audit and may drift further; the
> **method names and the existence of each bug** are the stable anchors. Files
> outside that area were not touched by the concurrent work and their cites are
> stable. Findings about the workbench's phone-only branch are stated as they
> are in the tree today and will need revisiting when those verticals land.

---

## (a) System map — how CASES + DETAILS work today

### Data model

`CaseManager` (`src/investigation/caseManager.js`) is the case store. Cases
live in a private `Map` keyed by UUID (`caseManager.js:10-11`), persisted to
`localStorage['gev_osint_cases']` as `{ cases: [id, case][], activeCaseId }`
(`caseManager.js:17,161-171`). A `Case` is `{ id, name, description?,
createdAt, updatedAt, annotationIds[] }` (`src/investigation/types.js:2-9`).
CRUD: `createCase` (`:29-45`), `getCase` (`:52-54`), `listCases` (newest
first, `:60-64`), `deleteCase` (`:70-78`), `addAnnotationToCase` /
`removeAnnotationFromCase` (`:85-111`), plus an active-case slot
`setActiveCase`/`getActiveCaseId` (`:117-130`) and a subscribe/notify bus
(`:137-159`). There is **no rename/edit** method and **no status/tags**
field.

`AnnotationPersistence` (`src/investigation/annotationPersistence.js`) is the
annotation store: a `Map` of `annotationId → OSINTAnnotationExtension`
persisted to `localStorage['gev_osint_annotations']` as an
`Array<[id, ext]>` ↔ `Map` round-trip (`:16,33-45,64-84`). An extension is
`{ caseId, source, metadata?, isPersistent }` (`types.js:17-22`). It holds a
`#caseManager` reference it never reads (`:13-14,23-26`). It does **not**
integrate with the live `AnnotationEngine`; it is a standalone OSINT-annotation
store written only by the OSINT service.

### Wiring

`src/app/tools.js` builds the stack: `CaseManager` →
`AnnotationPersistence` → `createDefaultOSINTService({ caseManager,
annotationPersistence })` (`tools.js:564-569`), then
`CaseManagementPresentation` (which lazily builds `CaseManagementPanel`) and
mounts it into `#left-panel-stack` (`tools.js:571-589`). It separately builds
`AnnotationMetadataPanel` and mounts it into `#right-context-rail`
(`tools.js:602-617`). Both panels are exposed on `window.__godsEyeView`
(`tools.js:632-635`). The AI workbench owner is built next and connected to
the investigation store (`tools.js:594-600`).

### CASES panel (left rail)

`CaseManagementPanel` (`src/ui/caseManagementPanel.js`) is hand-built DOM with
Vue `h`/`render` kit buttons. It stacks three sections plus a case list:

1. **Phone OSINT** — a `tel` input + `Lookup` button (`:157-272`), with a
   status line that initially reads "Create a case first, then enter a phone
   number to lookup" (`:251-253`).
2. **Case AI** — "Summarize hits" / "Suggest leads" buttons (`:390-461`).
3. **Case list** — one `div.case-item` per case; the active case gets a
   `Delete` button; clicking a row selects/activates it (`:614-676`).
4. **New Case** button at the bottom (`:107-130`).

Lookup flow: `_handlePhoneLookup` (`:279-381`) reads the active case id
(`:302`), **gates on it** — no active case ⇒ "Please create or select a case
first." (`:305-312`) — then calls
`osintService.lookupPhoneNumber(number, { caseId, saveToCase: true })`
(`:326-329`). On success it stores the result in `this._lastPhoneResult`
(`:337`), shows a "Found: …" status (`:338-352`), and dispatches two window
events, `osint:phone-lookup-complete` (`:355-357`) and `case:updated`
(`:363`). The service saves the hit as a persistent annotation attached to the
case (`osintService.js:538-549,566-607`).

Case-AI flow: `_handleSummarize` / `_handleSuggestLeads` (`:493-561`) gate on
an active case and a "latest hit" — `_latestCaseHit` (`:470-486`) prefers the
in-session `_lastPhoneResult`, else the case's newest stored phone annotation
— then call `osintService.summarizeHits` / `suggestLeads` (`:511,548`). Those
delegate to the local-model AI layer (`osint/ai/osintAi.js:297-352`), which
answers with the model's text when a model is reachable and a **deterministic
rule summary / lead list** otherwise (`osintAi.js:80-232`). Leads render as
non-interactive `UiChip` labels (`caseManagementPanel.js:569-575`).

`CaseManagementPresentation` (`src/ui/caseManagementPresentation.js`) owns the
panel and subscribes to case changes (`:32-35`). On a `case:selected` window
event it runs `_showCaseDetails` (`:64-71,80-246`), which fetches
`osintService.getPhoneOSINTForCase(caseId)` (`:124-126`) and renders the
stored hits into a `.phone-lookup-results` block **inside the CASES panel**
(`:103-219`) using `innerHTML` interpolation of lookup data (`:194-216`). It
reaches into `panel._panel` (private, `:96`) and guards stale async results
with `_pendingCaseId` (`:30-31,128-136`).

### DETAILS panel (right rail)

`AnnotationMetadataPanel` (`src/ui/annotationMetadataPanel.js`) is the
"DETAILS" block. It renders a metadata form (Label / Source / **Case ID** as
free text, `:98-100`), a key/value editor (`:311-361`), and an "OSINT
Results" section (`:147-190`). It is **mounted collapsed** (`:42`). Its
populate path is `setAnnotation(annotation)` (`:397-431`), which fills the
form and, for `metadata.type === 'phone_osint'`, calls `setOSINTResults`
(`:417-427`) to render the hit via `innerHTML` (`:196-276`). Its edit path
`_handleSubmit` (`:433-455`) rebuilds an extension and calls
`onMetadataChanged`.

### Right rail composition

`ContextView.vue` renders `<aside id="right-context-rail">` hosting the
`global-context-panel` ("CONTEXT") (`src/ui/views/ContextView.vue:1211-1212`).
`tools.js:613-616` appends the DETAILS panel into that same rail. So the right
rail shows CONTEXT and DETAILS side by side; DETAILS is collapsed and, as
below, never receives data.

### Rail / voice / chrome registration

- **Rail items**: `PANEL_RAIL_ITEMS` (`src/ui/panelRailCatalog.js:13-23`) has
  **no entry** for `case-management-panel` or `annotation-metadata-panel`, so
  both rail buttons fall back to the generic `more_horiz` icon and use the
  panel's DOM title as the label (`src/ui/PanelRailView.vue:19-33`,
  `src/ui/panelNavigation.js:66-87`).
- **Panel chrome**: both ids are in `SHARE_PANEL_STATE_SPECS`
  (`src/ui/panelChrome.js:12-20`) and get collapse/accordion treatment; the
  left stack is a one-open-panel accordion (`panelChrome.js:357-384`), so
  opening CASES closes the AI WORKBENCH and vice-versa (both live in
  `#left-panel-stack`, `tools.js:584-589`,
  `src/ui/views/InvestigationWorkbenchView.vue:78-83`).
- **Voice**: `PANEL_ALIASES` maps `cases`/`investigation` →
  `case-management-panel` and `ai`/`ai workbench`/`workbench` →
  `investigation-workbench-panel` (`src/voice/gevActions.js:272-278`); both
  ids are in `PANEL_IDS` (`:301-315`). `annotation-metadata-panel` is in
  **neither**, so DETAILS has no voice alias and cannot be opened by voice
  (`resolvePanelTarget`, `:7327-7331`).

### AI workbench (neighbouring surface)

`InvestigationWorkbench` (`src/ui/investigationWorkbench.js`) owns draft/kind/
results/turns and publishes to `stores/investigation.js`. Its `investigate()`
(`:178-227`) detects the kind and — **only for `kind === 'phone'`** (`:195`) —
calls `osintService.lookupPhoneNumber` + `summarizeHits` + `suggestLeads`.
Non-phone inputs produce a result entry with no lookup, which the view words
as "Only phone lookups run offline today."
(`InvestigationWorkbenchView.vue:144-149`). The workbench has **no case
concept**: it never passes `caseId`, never saves to a case, and never calls
the `osintService.investigate()` facade.

---

## (b) LOGICAL GAPS register

Severity: **H** = breaks a primary flow or misleads the user; **M** = wrong/
missing data or a planned feature absent; **L** = hygiene/latent.
Blast radius = what a fix or regression would touch.

### G1 — New Case is created but never activated; the primary create→lookup flow fails. **H**
`createCase` does not call `setActiveCase` (`caseManager.js:29-45`), and the
New Case button only calls `createCase` (`caseManagementPanel.js:120-125`).
Lookup gates on `getActiveCaseId()` (`:302-312`). So after creating a case the
active id is still `null` (or a previously selected case), and entering a
phone number + Lookup yields "Please create or select a case first." even
though a case exists. The user must discover they have to **click the new case
row** to activate it (`tools.js:574-577`). The status line still reads "Create
a case first…" (`:251-253`). `createCase` has exactly one caller
(`caseManagementPanel.js:123`), so auto-activating is safe.
*Blast radius:* `caseManager.js` / `caseManagementPanel.js` New-Case path.

### G2 — The DETAILS panel is dead: never populated, its events have no listeners, its edits go nowhere. **H**
`setAnnotation` (`annotationMetadataPanel.js:397-431`) is the only populate
path and **has no callers** anywhere in `src/` (verified by grep). The
`osint:phone-lookup-complete` event dispatched after a lookup
(`caseManagementPanel.js:355-357`, commented "Emit event for DETAILS panel to
refresh OSINT data") has **no `addEventListener`** (verified by grep) — the
comment is aspirational. `onMetadataChanged` is wired to a `console.log`
only (`tools.js:607-609`), so editing the form and submitting does nothing
(`annotationMetadataPanel.js:433-455`). Net: DETAILS renders an empty form,
an empty "OSINT Results" body, and is a dead end.
*Blast radius:* the whole right-rail DETAILS surface; any fix should decide
whether to wire it or retire it.

### G2b — Latent: `_osintResultsContainer` is overwritten with the wrong node. **L (latent)**
`_createOSINTResultsSection` sets `this._osintResultsContainer` to the inner
results div (`annotationMetadataPanel.js:187`), but `_createElements` then
reassigns it to the **outer section** (`:127`). `setOSINTResults` writes
`innerHTML` to that field (`:202,275`), which would wipe the section's own
header. Latent only because `setOSINTResults` is never called today (G2).
*Blast radius:* `annotationMetadataPanel.js:127` vs `:187`.

### G3 — Case-AI "latest hit" is not keyed by case: cross-case summary contamination. **M**
`_latestCaseHit` returns `this._lastPhoneResult` whenever it is set
(`caseManagementPanel.js:470-471`), regardless of which case produced it.
`_lastPhoneResult` is stored on every successful lookup (`:337`) and never
cleared on case switch. Look up a number in Case A, switch to Case B, press
"Summarize hits" → Case A's hit is summarized and presented as Case B's.
*Blast radius:* `caseManagementPanel.js:29,337,470-486`.

### G4 — `setActiveCase` is not persisted; the active case is lost on reload. **M**
`setActiveCase` only notifies (`caseManager.js:117-122`); it never calls
`#saveToStorage`. `activeCaseId` is written to storage only as a side effect
of `createCase`/`deleteCase`/`add/removeAnnotation` (`:161-171`). Select a
case, reload with no other mutation → the selection reverts to whatever was
last saved (often `null`), re-triggering the G1 gating.
*Blast radius:* `caseManager.js:117-122`.

### G5 — Deleting a case orphans its annotations; two membership sources of truth can diverge. **M**
`deleteCase` removes the case but never removes its annotations from
`AnnotationPersistence` (`caseManager.js:70-78`); they persist in
`gev_osint_annotations` with a dangling `caseId`. `removeAnnotationFromCase`
also leaves the annotation stored (`:100-111`). Meanwhile case membership is
tracked **twice** — `case.annotationIds` (`types.js:8`) and
`extension.caseId` (`types.js:18`). Read paths disagree: `getPhoneOSINTForCase`
/ `getAnnotationsForCase` scan by `extension.caseId`
(`osintService.js:864-895,817-845`), while `findPhoneMatchesInCase` walks
`case.annotationIds` (`osint/phone.js:794`). The save path writes both
(`osintService.js:566-607`), so the normal flow is consistent, but deletes
break it and storage leaks.
*Blast radius:* `caseManager.js`, `annotationPersistence.js`,
`osintService.js` read paths.

### G6 — `correlateWithCase` reads a field that does not exist; correlations are always empty. **M**
`osintService.js:648-649` iterates `caseData.annotations`, but the schema
field is `annotationIds` (`caseManager.js:38`, `types.js:8`). The loop never
runs, so `correlations` is always `[]`. The method also has **no callers**
(verified by grep). Dead **and** buggy.
*Blast radius:* `osintService.js:619-688`.

### G7 — Phase 3 phone↔case matching landed but is surfaced nowhere in the UI. **M**
`findPhoneMatchesInCase` / `findPhoneMatchesAcrossCases` are real now
(`osint/phone.js:831-889`, commit `d0940cb47`) and exposed on the facade
(`osintService.js:759-777`), but their only in-tree consumer is
`correlatePhoneWithCase` (`:794-810`, matching call `:805`), which itself has **no callers**. No
panel, workbench, or voice path invokes them. The feature is invisible to the
user.
*Blast radius:* `osintService.js`, case/workbench UI.

### G8 — The `osintService.investigate()` facade is bypassed by the workbench. **M**
`investigate()` is the universal six-vertical entry (`osintService.js:367-373,
429-489`) and is exercised only by tests. The workbench re-implements a
parallel phone-only path (`investigationWorkbench.js:195-215`) instead of
calling it, so the facade's kind detection, routing, and `withAi` attachment
are unused by the app.
*Blast radius:* `investigationWorkbench.js`, `osintService.js`.

### G9 — Workbench is phone-only and says so, now that other verticals exist. **M**
`investigate()` only runs a lookup for `kind === 'phone'`
(`investigationWorkbench.js:195`); every other kind renders "Only phone
lookups run offline today." (`InvestigationWorkbenchView.vue:144-149`). The
email/username/domain/IP/media/correlation handlers are registered
(`osintResolver.js:54-72`) and stubs/verticals exist, so the note is about to
be misleading (and a concurrent agent is building email/username now).
*Blast radius:* `investigationWorkbench.js`, workbench view.

### G10 — Workbench has no case linkage (planned, absent). **M**
Buildout §3.4(b) item 3 specced a "Case linkage — `UiSelect` of cases; Save to
case". The workbench never references a case, never passes `caseId`, and its
results are in-memory only (`RESULT_LIMIT = 10`,
`investigationWorkbench.js:26,216-219`) — nothing persists to a case.
*Blast radius:* workbench owner/store/view, `osintService.js`.

### G11 — `configureAi` has no UI; the AI endpoint/model is console-only. **L–M**
`configureAi({ baseUrl, model })` persists to `gev_osint_ai`
(`osintService.js:254-282,80`) and is the only way to point the AI layer at
LM Studio/llama.cpp, but no panel or setting calls it (verified by grep). The
workbench displays the model name read-only (`InvestigationWorkbenchView.vue:
38-45,90`). Users cannot change it from the app.
*Blast radius:* a settings surface.

### G12 — Cache key includes `caseId`; the same number is cached once per case. **L**
`_buildCacheKey` appends `:${caseId}` (`osintResolver.js:354-357`), so a
lookup under Case A does not serve Case B, and the purpose-built
`createPhoneCacheKey` helper is unused (`osintCache.js:337-340`). Wasteful and
confusing; features-research §4.3 already recommended dropping `caseId` from
the key.
*Blast radius:* `osintResolver.js`, `osintCache.js`.

### G13 — `destroy()` leaks the `case:selected` window listener. **L**
`CaseManagementPresentation.mount` adds a `case:selected` listener
(`caseManagementPresentation.js:65-71`); `destroy()` tears down chrome, panel
and the manager subscription but never removes that listener (`:252-258`).
*Blast radius:* `caseManagementPresentation.js`.

### G14 — `AnnotationPersistence.#caseManager` is dead weight. **L**
The field is assigned and never read (`annotationPersistence.js:13-14,23-26`);
the constructor parameter exists only to satisfy it.
*Blast radius:* `annotationPersistence.js`.

### G15 — Debug `console.log` flood remains in the OSINT path. **L**
`osintService.js:506-554`, `osintResolver.js:87-165`,
`osint/phone.js:68-70,773-860`, `caseManagementPanel.js:261-269,280-372,
591-604`, `caseManagementPresentation.js:57-234`,
`annotationMetadataPanel.js:368-381`, `panelChrome.js:127-188`. Buildout §3.2
/§4.4 called for stripping these in Phase 1; they are still present (the
"DIAGNOSTIC:" blocks are dev leftovers).
*Blast radius:* noise; behavior-preserving cleanup.

### G16 — i18n check passes while user-facing strings stay English-only (checker blind spot). **L–M**
`prompt('Enter case name:')` (`caseManagementPanel.js:121`),
`confirm(\`Are you sure…\`)` (`:662`), the `Found: … / (Toll-Free) /
(Premium Rate)` status template (`:338-348`), and the DETAILS field/OSINT
labels (`annotationMetadataPanel.js:98-100,216-218,227-259,271`) are **not**
wrapped in `t()`. `npm run i18n` currently reports all catalogs complete and
flags nothing (verified by running it), because the checker's sinks
(`scripts/i18n.mjs:221-239`) cover `textContent/innerHTML/setAttribute/…`
assignments and specific object keys — **not** `prompt()`/`confirm()`
arguments or strings assigned to ordinary variables (`statusMsg`, `html`). So
these strings are invisible to CI yet untranslated for users.
*Blast radius:* i18n coverage; any locale.

---

## (c) UX findings (user-friendliness)

Evidence-grounded; ordered roughly by user impact.

1. **Create→lookup is a trap.** Creating a case does not select it (G1); the
   user must realize they need to click the row. The status line keeps saying
   "Create a case first…" after a case exists (`caseManagementPanel.js:251-253`).
   This is the single most confusing moment in the surface.
2. **DETAILS is an empty, collapsed dead end.** It opens (if the user bothers)
   to blank Label/Source/Case-ID fields and an empty "OSINT Results" body, and
   submitting edits does nothing (G2). It also cannot be opened by voice
   (`gevActions.js:301-315`) and has no rail label of its own (generic icon).
3. **Browser-native `prompt()` / `confirm()`.** Case naming and deletion
   confirmation use ugly, untranslated, unstyled browser dialogs
   (`caseManagementPanel.js:121,662`). The kit already ships `UiDialog`
   (`src/ui/kit/UiDialog.vue`) but it is not used here.
4. **Delete is hidden behind selection.** The Delete button renders only on
   the **active** case row (`caseManagementPanel.js:641`), so to delete a case
   you must first select it — undiscoverable and awkward.
5. **Case rows are not keyboard-accessible.** They are `div`s with click
   handlers, no `role`/`tabindex`/keyboard activation (`:617-638`); the
   accessible name is only the text content.
6. **No empty-state guidance.** With zero cases the list container is simply
   empty (`:614-676`); the only hint is the phone-section status text. No
   `UiEmpty`, no "No cases yet — create one" affordance.
7. **Selecting a case wipes the phone input.** `_populatePhoneNumber` clears
   the field on selection (`:683-687`), so typing is lost if the user clicks a
   case mid-entry. The comment admits phone extraction from annotations is
   "future work".
8. **AI output does not say whether the model or the fallback produced it.**
   `_handleSummarize` renders `summary.text` only (`:516`); the `summary.ai`
   flag is discarded. The workbench shows a presence chip, the case panel does
   not — so a rule-based summary is indistinguishable from a model brief.
9. **Lead chips are inert.** Buildout §3.4(a) specced chips that re-open the
   input in the lookup field; `_renderLeads` renders them as plain labels with
   no click handler (`:569-575`).
10. **CASES and AI WORKBENCH cannot be seen together.** Both live in the left
    accordion, which keeps one panel open per side (`panelChrome.js:357-384`);
    opening one closes the other.
11. **Generic rail icons.** CASES and DETAILS get the `more_horiz` fallback
    icon (`panelRailCatalog.js:13-23`, `PanelRailView.vue:23-30`); buildout
    §3.4a planned `folder_managed` for CASES — not done.
12. **"Case ID" is a free-text UUID field.** Even if DETAILS were wired
    (`annotationMetadataPanel.js:100`), the user would have to type/paste a
    UUID; there is no case picker.
13. **No case rename/edit, no triage fields.** `caseManager.js` has no
    update method and `types.js` has no `status`/`tags`/`priority`
    (`types.js:2-9`; features-research §4.19). Users cannot rename, recolor,
    or prioritize cases.
14. **Hardcoded inline hex palette.** The panels set inline styles with
    literals (`#0a1a20`, `#10242e`, `#397080`, `#e3faff`, `#8ab4c0`,
    `#ff6b6b`, `#4ade80` — `caseManagementPanel.js` passim,
    `annotationMetadataPanel.js:202-275`) that bypass the theme tokens the
    sibling CSS uses (`var(--text-primary)` etc.,
    `src/ui/styles/scenes.css:180-224`). Inline styles win over the stylesheet,
    so the two can drift. **[unverified]** actual on-screen contrast/legibility
    — this audit could not run the app.
15. **Misleading workbench note.** "Only phone lookups run offline today."
    (`InvestigationWorkbenchView.vue:144-149`) is about to be false as the
    email/username verticals land (G9).

---

## (d) Improvement plan

Split by where the work belongs. Effort: **S** < ~1 day, **M** ~1–3 days,
**L** > ~1 week.

### A — Quick fixes, safe to ship NOW in the legacy surface

These do not depend on the Phase 5 rewrite and mostly do not touch
`src/investigation/osint/**` (the concurrent agent's area) — they live in
`caseManager.js`, `annotationPersistence.js`, `osintService.js`, and the two
legacy UI files.

| # | Fix | Gaps | Effort |
| --- | --- | --- | --- |
| A1 | Activate the case right after `createCase` in the New-Case flow (call `setActiveCase(id)`), and refresh the phone-section status off the "create first" copy once a case exists. | G1 | S |
| A2 | Persist the active case: call `#saveToStorage()` inside `setActiveCase`. | G4 | S |
| A3 | Fix `correlateWithCase` to read `caseData.annotationIds` (or delete the method, which has no callers). | G6 | S |
| A4 | On `deleteCase`, remove the case's annotations from `AnnotationPersistence` (or null their `caseId`) so deletes do not orphan rows; same for `removeAnnotationFromCase`. | G5 | S |
| A5 | Key `_lastPhoneResult` by `caseId` (or clear it on case switch) so Summarize/Leads never summarize another case's hit. | G3 | S |
| A6 | Correct the `_osintResultsContainer` reassignment so `setOSINTResults` writes the inner container, not the section. | G2b | S |
| A7 | Remove the leaked `case:selected` listener in `destroy()`; drop the unused `#caseManager` field; strip the DIAGNOSTIC `console.log` blocks in the OSINT path. | G13, G14, G15 | S |
| A8 | Add an empty-state hint to the case list ("No cases yet — create one to start investigating"). | UX-6 | S |
| A9 | Make case rows keyboard-operable (button semantics / `role`+`tabindex`+Enter/Space) and show Delete on every row, not just the active one. | UX-4, UX-5 | S |
| A10 | Replace `prompt()`/`confirm()` with the kit `UiDialog` for case naming and delete confirmation (the dialog component is reusable in Phase 5; only the panel wiring is superseded). | UX-3 | M |
| A11 | Mark the untranslated strings (`Enter case name`, delete-confirm, `Found/Toll-Free/Premium`, DETAILS labels) with `t()`/`msg()` so they are at least translatable; optionally extend the i18n checker's sinks to catch `prompt`/`confirm`/variable-assigned UI text. | G16 | M |

Recommended A-order: A1 → A2 → A5 → A3 → A4 → A6 → A8/A9 → A7 → A10 → A11.
A1/A2/A5 are the highest-value, lowest-risk fixes and directly remove the
primary-flow trap.

### B — Better made inside the planned Phase 5 Vue migration (avoid throwaway work)

Buildout §3.4a / §5 Phase 5 already deletes the `caseManagementPanel.js` +
`caseManagementPresentation.js` DOM bodies and the `innerHTML` path. These
fixes should land **there**, not as legacy patches:

| # | Fix | Gaps | Effort |
| --- | --- | --- | --- |
| B1 | The migration itself: `stores/cases.js`, `CasesView.vue`, `CasePhoneLookup.vue`, `CaseOsintResults.vue`, `CaseAiSummary.vue`; keep id `case-management-panel`, chrome + voice contracts. | — | L |
| B2 | Surface Phase 3 matching in the case UI: "Matches in this case" / "Matches across cases" using `findPhoneMatchesInCase` / `findPhoneMatchesAcrossCases`. | G7 | M |
| B3 | Workbench case linkage: `UiSelect` of cases + "Save to case" through the generalized persistence path. | G10 | M |
| B4 | Route the workbench through `osintService.investigate()` (six verticals) instead of the phone-only branch, so new verticals render without further workbench edits. | G8, G9 | M |
| B5 | Show model-vs-fallback provenance in the case AI section (`summary.ai` → badge) and make lead chips re-open the lookup input. | UX-8, UX-9 | S |
| B6 | Add a `PANEL_RAIL_ITEMS` entry for CASES (`folder_managed`, `msg('CASES')`) and a voice alias for DETAILS. | UX-11, UX-2 | S |
| B7 | Case rename/edit + `status`/`tags` on the `Case` schema, surfaced in the Vue view. | UX-13 | M |
| B8 | Decide the DETAILS panel's fate in the migration: wire it to the active case/annotation (with a case picker, not a UUID field) or retire it. | G2, UX-2, UX-12 | M |
| B9 | Drop `caseId` from the cache key and use `createPhoneCacheKey`. | G12 | S |
| B10 | Add a `configureAi` UI (endpoint + model) so the AI layer is not console-only. | G11 | M |
| B11 | Migrate `annotationMetadataPanel.js` (buildout deliberately left it "last"). | G2 | M |

### C — New capabilities the user asked for; need a decision (multiple-choice-able)

| # | Capability | Decision needed | Effort |
| --- | --- | --- | --- |
| C1 | **Correlation vertical (Phase 4 run 3) case needs.** `correlate.js` is still an honest stub (`osint/correlate.js:29-39`). To run it the cases surface must expose: the active case, its annotations (`getAnnotationsForCase` exists, `osintService.js:817-845`), and a place to render a scored graph. Decide: does correlation run per-case, across cases, or both? | per-case vs cross-case scope; where the graph renders | M |
| C2 | **Case timeline.** OSINT hits + annotations as timestamped, source-labeled events (Timesketch/DFIR-IRIS model, features-research #8). Decide whether to build it in Phase 5. | yes/no + phase | M |
| C3 | **Lead board / playbooks.** `suggestLeads` items as a persistent board; per-vertical checklists as static data. Decide scope. | yes/no | M |
| C4 | **Report generation.** Local model narrates, deterministic layer assembles facts → Markdown export (features-research #7). Decide format + whether STIX-ish export is wanted. | yes/no + format | M |
| C5 | **Entity graph view.** Cytoscape.js (MIT) graph of case entities/connections. Decide library + placement (inside CasesView vs its own panel). | yes/no + placement | L |
| C6 | **Unify CASES + AI WORKBENCH?** They are two related left-rail panels that cannot be open at once (UX-10). Decide: merge into one investigation surface, or keep separate and relax the accordion. | merge vs separate | M |
| C7 | **Email/username in the CASES panel.** The case panel is phone-only today; the verticals are landing now. Decide whether the case surface grows kind-aware lookup (likely rides B4). | yes/no + timing | M |

---

## (e) Risks & constraints

- **XSS-shaped sinks.** `caseManagementPresentation.js:194-216` and
  `annotationMetadataPanel.js:202-275` build HTML by interpolating lookup data
  (`phoneNumber`, `geolocation.city/state`, `carrier.carrier`, free-text
  annotation metadata) via `innerHTML`. Today the data is local (user-typed
  number + bundled NANP tables), so exploitability is low, but the pattern is a
  violation and becomes a real injection risk if any field ever carries
  remote/user-controlled markup. Phase 5 (B1) deletes these paths; until then
  prefer `textContent`. Do not extend them.
- **i18n.** New strings need catalog entries or `npm run i18n` fails
  (buildout §7). Note the checker's blind spot (G16): `prompt`/`confirm`/
  variable-assigned text is **not** flagged, so "check passes" ≠ "translated".
  Keep owner-stored copy in `msg()`, word at render with `t()`.
- **Privacy / local-only.** Cases and annotations are `localStorage`-only; the
  AI layer is loopback-only (no cloud LLMs — buildout §1/§8). Any improvement
  (timeline, graph, report) must stay on-device. Do not add cloud sync or
  hosted reports.
- **Concurrent edits.** `src/investigation/osint/**` (email/username) is being
  edited by another agent now. A-list fixes avoid that area; B4/G9 will need
  re-baselining against whatever lands there.
- **Contracts to preserve.** Keep panel id `case-management-panel`
  (`panelChrome.js:18`, `gevActions.js:310`, collapse-persistence keys) and the
  workbench id; do not rename (buildout §3.4a, docs/CODE-BOUNDARIES). Voice
  aliases `cases`/`investigation` and `ai`/`workbench` must keep resolving.
- **Test coverage.** `caseManager.js` and `annotationPersistence.js` have **no
  unit tests** (the only `src/investigation/**` tests are cache/resolver/
  service/phone/verticals/input-kind/AI). Any A-list fix to case lifecycle
  should add colocated `*.test.mjs` so the G1/G4/G5 regressions are caught.
- **Model policy.** The heretic-model filter (`osint/ai/localModelClient.js:
  41-72`) is intentional project policy; not in scope here, do not "fix".

### Could not verify (honesty)

- On-screen contrast/legibility and the real rendered layout (no browser run).
- That the running app mounts DETAILS exactly as traced (code path is clear;
  not executed).
- The correlation vertical's eventual case requirements (still a stub).
- Whether `npm test` is green (not run, per instructions).
- Runtime behavior of the Vue `render()` kit buttons inside the legacy DOM
  (read, not executed).

---

## Report-back summary

**System map (one paragraph).** Cases are a `CaseManager` Map persisted to
`gev_osint_cases` with an active-case slot; phone lookups are saved as
persistent annotations in `gev_osint_annotations` and linked both by
`case.annotationIds` and `extension.caseId`. The CASES panel is legacy
hand-built DOM in the left stack with a phone-OSINT section gated on an active
case, Case-AI Summarize/Leads buttons backed by the local-model layer with
deterministic fallbacks, a case list, and a `prompt()`-driven New Case button;
clicking a case activates it and renders its stored hits back into the same
panel via an `innerHTML` path. The DETAILS panel is a separate legacy DOM panel
in the right rail (next to CONTEXT) that is collapsed, never populated (its
`setAnnotation` has no callers), emits/awaits events nobody listens to, and
whose edits go to a `console.log`. A neighbouring AI workbench panel duplicates
a phone-only lookup path, bypasses the `investigate()` facade, and has no case
concept.

**Top logical gaps (ranked).** G1 new-case-not-activated (primary flow fails)
→ G2 DETAILS dead end → G3 cross-case AI contamination → G4 active case not
persisted → G5 orphaned annotations / dual membership → G6 `correlateWithCase`
reads a nonexistent field → G7 Phase 3 matching surfaced nowhere → G8/G9
workbench bypasses the facade and is phone-only → G10 no case linkage.

**Top UX findings.** Create→lookup trap; empty collapsed dead-end DETAILS;
browser `prompt()`/`confirm()`; Delete hidden behind selection; non-keyboard
case rows; no empty state; case selection wipes the phone input; AI output
hides model-vs-fallback; inert lead chips; CASES/WORKBENCH can't be open
together; generic rail icons; UUID-typed "Case ID"; no rename/triage.

**A/B/C recommendation.** Ship the **A** list now (A1 activate-on-create, A2
persist active case, A5 key the AI hit by case, then A3/A4/A6/A7/A8/A9, then
A10 dialog + A11 i18n) — all S/M, all in files the concurrent agent is not
touching, and they remove the primary-flow trap and the worst data bugs. Put
the **B** list inside the Phase 5 Vue migration (surface Phase 3 matching,
workbench case linkage + `investigate()` routing, rail/voice polish, DETAILS
fate, cache-key and AI-config fixes) so no throwaway DOM work is built. Take
the **C** list to the user as decisions — correlation scope, timeline, lead
board, report, graph view, CASES/WORKBENCH unification, and kind-aware case
lookup — before building them.
