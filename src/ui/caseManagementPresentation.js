import { h, ref, render } from 'vue';
import { CaseManagementPanel } from './caseManagementPanel.js';
import { formatNumber, t } from '../i18n/index.js';
import UiBadge from './kit/UiBadge.vue';
import UiButton from './kit/UiButton.vue';
import UiChip from './kit/UiChip.vue';
import { governorRequestRender } from '../renderGovernor.js';

/**
 * The kit badge tone for an engine confidence tier: an exact identifier
 * match reads ok, a partial phone match warns, a name-like co-mention
 * stays neutral — the tier's honesty, not a dressed-up claim.
 * @param {string} confidence - The engine's confidence tier
 * @returns {'ok' | 'warn' | 'neutral'}
 */
function confidenceTone(confidence) {
  if (confidence === 'high') return 'ok';
  if (confidence === 'medium') return 'warn';
  return 'neutral';
}

/**
 * A stored value longer than this many characters is a note — one of the
 * honest limits paragraphs or the dork-rationale text — not a short fact
 * beside its label: the row renders it as a block of its own (scenes.css
 * `.case-saved-finding__row--note`) so label and value are never read as
 * one concatenated run. The exact stored text still shows, in full.
 */
const LONG_FINDING_VALUE_CHARS = 80;

/**
 * Draw a case's saved investigation findings — the free-source, scraper
 * and entity-graph rows {@link OSINTService.getInvestigationsForCase}
 * returns — into `container`. Only the stored rows are drawn, exactly as
 * they were labelled, so one case's findings never stand under another's
 * and nothing here is dressed up: the kind badges the input, the rows
 * carry their source labels, the honest limits rows ride with them, and
 * the correlation is counted, never claimed. A case with nothing saved
 * draws nothing (the caller owns the honest empty state).
 *
 * Each saved finding also exposes its correlations for inspection (the
 * manual correlation review): a "Review correlations" control opens the
 * engine's stored case matches and graph edges — kind, confidence tier,
 * score, reason and evidence, the engine's honest fields, never a
 * fabricated percentage — a "Recheck correlations" control re-runs the
 * engine against the case's other stored data on demand, and, when the
 * caller passes `onRequestRemove`, a "Remove from case" control asks the
 * caller to confirm removing this finding (the caller owns the honest
 * removal semantics and the membership events).
 *
 * Shared by the CASES panel's re-display and the DETAILS panel's case
 * view, so the two never drift into duplicate renderers (audit G2/B8).
 * @param {HTMLElement} container - Where to draw the findings
 * @param {Object[]} saved - The case's saved investigation annotations
 * @param {Object} [options]
 * @param {import('../investigation/osintService.js').OSINTService} [options.osintService] - The service whose `checkSavedFindingCorrelations` the recheck control drives
 * @param {(entry: Object) => void} [options.onRequestRemove] - Asks the caller to confirm removing one saved finding from its case
 */
/**
 * The findings section mounted for a container, so a clear can unmount it
 * for real: `render(null, container)` unmounts whatever is mounted ON the
 * container, but the findings tree is mounted on the inner section, so a
 * clear that only touches the container leaves the old section behind —
 * stale rows surviving beside the honest empty note.
 * @type {WeakMap<HTMLElement, HTMLElement>}
 */
const MOUNTED_FINDINGS_SECTIONS = new WeakMap();

/**
 * Unmount and remove the saved-findings section mounted for `container`.
 * Returns true when a section was removed; a clear with nothing mounted is
 * a no-op returning false.
 * @param {HTMLElement} container
 */
export function clearSavedFindings(container) {
  const section = container && MOUNTED_FINDINGS_SECTIONS.get(container);
  if (!section) return false;
  MOUNTED_FINDINGS_SECTIONS.delete(container);
  render(null, section);
  section.remove();
  return true;
}

export function renderSavedFindings(container, saved, options = {}) {
  const entries = (Array.isArray(saved) ? saved : []).filter(
    (entry) => entry?.metadata,
  );
  if (!entries.length) return;

  const { osintService = null, onRequestRemove = null } = options;

  // A re-render replaces any previously mounted section for real, so two
  // renders can never pile two sections into one container.
  clearSavedFindings(container);

  const section = document.createElement('div');
  section.className = 'case-saved-findings';
  container.appendChild(section);

  /** One correlation count as a kit chip with its number beside it. */
  const correlationItem = (label, count) =>
    h('span', { class: 'case-saved-finding__correlation-item' }, [
      h(UiChip, null, () => label),
      h('span', { class: 'case-saved-finding__count' }, formatNumber(count)),
    ]);

  /** One engine match/edge row: kind chip, confidence badge and score,
      then the reason and the two sources it compared — all data. */
  const matchRow = (match, key) =>
    h('div', { class: 'case-saved-finding__match', key }, [
      h('div', { class: 'case-saved-finding__match-head' }, [
        h(UiChip, { mono: true }, () => String(match?.kind ?? '')),
        h(UiBadge, { tone: confidenceTone(match?.confidence) }, () =>
          String(match?.confidence ?? ''),
        ),
        h(
          'span',
          { class: 'case-saved-finding__count' },
          formatNumber(typeof match?.score === 'number' ? match.score : 0),
        ),
      ]),
      h('p', { class: 'case-saved-finding__match-reason' }, () =>
        String(match?.reason ?? ''),
      ),
      h(
        'div',
        { class: 'case-saved-finding__match-evidence' },
        (Array.isArray(match?.evidence) ? match.evidence : []).map(
          (evidence, index) =>
            h(
              'span',
              { class: 'case-saved-finding__evidence', key: index },
              () =>
                `${evidence?.source ?? ''} · ${evidence?.field ?? ''}: ${
                  evidence?.value ?? ''
                }`,
            ),
        ),
      ),
    ]);

  // The review state: which findings have their review open, and the
  // manual re-check's answer per finding (annotationId -> the service's
  // answer). Both are reactive so opening a review or a re-check landing
  // redraws the list without a caller round-trip.
  const openReviews = ref(new Set());
  const rechecks = ref(new Map());

  const toggleReview = (annotationId) => {
    const next = new Set(openReviews.value);
    if (next.has(annotationId)) next.delete(annotationId);
    else next.add(annotationId);
    openReviews.value = next;
  };

  const recheck = async (entry) => {
    if (
      !osintService ||
      typeof osintService.checkSavedFindingCorrelations !== 'function'
    ) {
      return;
    }
    const pending = new Map(rechecks.value);
    pending.set(entry.annotationId, { pending: true });
    rechecks.value = pending;
    let answer;
    try {
      answer = await osintService.checkSavedFindingCorrelations(
        entry.caseId,
        entry.annotationId,
      );
    } catch {
      answer = {
        success: false,
        matches: [],
        error: 'Re-check failed.',
      };
    }
    const settled = new Map(rechecks.value);
    settled.set(entry.annotationId, answer);
    rechecks.value = settled;
  };

  const SavedFindings = {
    render: () => [
      h('div', { class: 'case-saved-findings__heading' }, t('Saved findings')),
      ...entries.map((entry) => {
        const metadata = entry.metadata;
        const findings = Array.isArray(metadata.findings)
          ? metadata.findings
          : [];
        const correlation = metadata.correlation ?? null;
        const caseMatches = Array.isArray(metadata.caseCorrelation?.matches)
          ? metadata.caseCorrelation.matches
          : [];
        const edges = Array.isArray(correlation?.edges)
          ? correlation.edges
          : [];
        const reviewOpen = openReviews.value.has(entry.annotationId);
        const recheckAnswer = rechecks.value.get(entry.annotationId) ?? null;
        return h(
          'div',
          { class: 'case-saved-finding', key: entry.annotationId },
          [
            h('div', { class: 'case-saved-finding__head' }, [
              h(UiBadge, { mono: true }, () => metadata.kind ?? 'unknown'),
              h(
                'span',
                { class: 'case-saved-finding__input' },
                typeof metadata.input === 'string' ? metadata.input : '',
              ),
              ...(metadata.timestamp
                ? [
                    h(
                      'span',
                      { class: 'case-saved-finding__time' },
                      new Date(metadata.timestamp).toLocaleString(),
                    ),
                  ]
                : []),
            ]),
            ...findings.map((finding, index) => {
              const value =
                typeof finding?.value === 'number'
                  ? formatNumber(finding.value)
                  : String(finding?.value ?? '');
              // A long stored value (a limits note, a dork rationale) gets
              // its own readable block; short values keep the label-column
              // row. Either way the exact stored label and value show.
              const longNote = value.length > LONG_FINDING_VALUE_CHARS;
              return h(
                'div',
                {
                  class: longNote
                    ? 'case-saved-finding__row case-saved-finding__row--note'
                    : 'case-saved-finding__row',
                  key: `${entry.annotationId}-finding-${index}`,
                },
                [
                  h(
                    'span',
                    { class: 'case-saved-finding__label' },
                    typeof finding?.label === 'string' ? finding.label : '',
                  ),
                  h(
                    'span',
                    {
                      class: longNote
                        ? 'case-saved-finding__value case-saved-finding__value--note'
                        : 'case-saved-finding__value',
                    },
                    value,
                  ),
                ],
              );
            }),
            ...(correlation
              ? [
                  h('div', { class: 'case-saved-finding__correlation' }, [
                    correlationItem(
                      t('Entities'),
                      correlation.nodes?.length ?? 0,
                    ),
                    correlationItem(t('Edges'), correlation.edges?.length ?? 0),
                    correlationItem(
                      t('Ranked pivots'),
                      correlation.pivots?.length ?? 0,
                    ),
                  ]),
                ]
              : []),
            // The per-finding controls: review the stored correlations,
            // re-check them against the case's other data on demand, and
            // (when the caller owns removal) remove this finding from the
            // case. One fragment for the whole row — a render() per button
            // would replace the last.
            h(
              'div',
              { class: 'case-saved-finding__actions' },
              h(
                UiButton,
                {
                  class: 'case-saved-finding__review-btn',
                  variant: 'action',
                  size: 'compact',
                  label: reviewOpen
                    ? t('Hide correlations')
                    : t('Review correlations'),
                  onClick: () => toggleReview(entry.annotationId),
                },
                () =>
                  reviewOpen
                    ? t('Hide correlations')
                    : t('Review correlations'),
              ),
              ...(osintService &&
              typeof osintService.checkSavedFindingCorrelations === 'function'
                ? [
                    h(
                      UiButton,
                      {
                        class: 'case-saved-finding__recheck-btn',
                        variant: 'action',
                        size: 'compact',
                        label: t('Recheck correlations'),
                        onClick: () => recheck(entry),
                      },
                      () => t('Recheck correlations'),
                    ),
                  ]
                : []),
              ...(onRequestRemove
                ? [
                    h(
                      UiButton,
                      {
                        class: 'case-saved-finding__remove-btn',
                        variant: 'action',
                        tone: 'danger',
                        size: 'compact',
                        label: t('Remove from case'),
                        onClick: () => onRequestRemove(entry),
                      },
                      () => t('Remove from case'),
                    ),
                  ]
                : []),
            ),
            // The manual correlation review: the engine's stored case
            // matches and graph edges for inspection, the re-check's
            // answer when one ran, or the honest empty state. Only what
            // the store actually holds is drawn — never a claim.
            ...(reviewOpen
              ? [
                  h('div', { class: 'case-saved-finding__review' }, [
                    ...(caseMatches.length
                      ? [
                          h(
                            'span',
                            { class: 'case-saved-finding__review-heading' },
                            t('Stored case correlations'),
                          ),
                          ...caseMatches.map((match, index) =>
                            matchRow(
                              match,
                              `${entry.annotationId}-case-match-${index}`,
                            ),
                          ),
                        ]
                      : []),
                    ...(edges.length
                      ? [
                          h(
                            'span',
                            { class: 'case-saved-finding__review-heading' },
                            t('Stored graph correlations'),
                          ),
                          ...edges.map((edge, index) =>
                            matchRow(
                              edge,
                              `${entry.annotationId}-edge-${index}`,
                            ),
                          ),
                        ]
                      : []),
                    ...(recheckAnswer
                      ? [
                          ...(recheckAnswer.pending
                            ? [
                                h(
                                  'span',
                                  {
                                    class: 'case-saved-finding__review-heading',
                                  },
                                  t('Working…'),
                                ),
                              ]
                            : recheckAnswer.success &&
                                Array.isArray(recheckAnswer.matches) &&
                                recheckAnswer.matches.length
                              ? [
                                  h(
                                    'span',
                                    {
                                      class:
                                        'case-saved-finding__review-heading',
                                    },
                                    t(
                                      "Rechecked against the case's other stored data",
                                    ),
                                  ),
                                  ...recheckAnswer.matches.map((match, index) =>
                                    matchRow(
                                      match,
                                      `${entry.annotationId}-recheck-${index}`,
                                    ),
                                  ),
                                ]
                              : [
                                  h(
                                    'span',
                                    {
                                      class: 'case-saved-finding__review-note',
                                    },
                                    () =>
                                      typeof recheckAnswer.error === 'string'
                                        ? recheckAnswer.error
                                        : t(
                                            "Recheck found no evidence-backed correlation with the case's other stored data",
                                          ),
                                  ),
                                ]),
                        ]
                      : []),
                    ...(!caseMatches.length && !edges.length && !recheckAnswer
                      ? [
                          h(
                            'span',
                            { class: 'case-saved-finding__review-note' },
                            t('No case correlations stored with this finding'),
                          ),
                        ]
                      : []),
                  ]),
                ]
              : []),
          ],
        );
      }),
    ],
  };
  MOUNTED_FINDINGS_SECTIONS.set(container, section);
  render(h(SavedFindings), section);
}

/** Own the case management panel and application reactions to lifecycle activity. */
export class CaseManagementPresentation {
  /**
   * @param {import('../../investigation/caseManager.js').CaseManager} manager
   * @param {object} [options]
   * @param {function} [options.onCaseSelected]
   * @param {function} [options.requestRender]
   * @param {import('./panelChrome.js').PanelChrome} [options.panelChrome]
   * @param {import('../../investigation/osintService.js').OSINTService} [options.osintService]
   */
  constructor(
    manager,
    {
      requestRender = governorRequestRender,
      onCaseSelected,
      panelChrome,
      osintService,
    } = {},
  ) {
    this.manager = manager;
    this.onCaseSelected = onCaseSelected;
    this.requestRender = requestRender;
    this.osintService = osintService || null;
    this._panel = null;
    this._chrome = panelChrome || null;
    /** @type {string | null} — Tracks the caseId for the in-flight async fetch, preventing stale results from overwriting newer displays */
    this._pendingCaseId = null;
    /** @type {Function | null} — The case:selected handler, removed on destroy */
    this._onCaseSelectedEvent = null;
    /** @type {Object | null} — The last case drawn, re-fetched after a saved finding is removed from it */
    this._lastCaseData = null;
    this._unsubscribe = manager.subscribe((state) => {
      this.requestRender('case-management-updated');
      this.refresh();
    });
  }

  get panel() {
    if (!this._panel) {
      this._panel = new CaseManagementPanel({
        caseManager: this.manager,
        onCaseSelected: this.onCaseSelected,
        panelChrome: this._chrome,
        osintService: this.osintService,
        // After a saved finding is removed from its case, the case's
        // re-display re-fetches: the store no longer carries the finding,
        // so the removed row disappears (the membership events have already
        // fired — the case manager notifies its subscribers and emits
        // `annotationDetached`, which the annotation store mirrors).
        onFindingRemoved: () => {
          if (this._lastCaseData) {
            this._showCaseDetails(this._lastCaseData);
          }
        },
      });
    }
    return this._panel;
  }

  mount(container) {
    const el =
      typeof container === 'string'
        ? document.getElementById(container)
        : container;
    if (el) {
      // DIAGNOSTIC: Verify panelChrome is available before mounting
      console.log(
        '[CaseManagementPresentation] Mounting panel, chrome available:',
        Boolean(this._chrome),
      );
      this.panel.mount(el);
      this._chrome?.refresh();

      // Listen for case selection events to show details. The handler is
      // kept so destroy() can remove it: a listener that outlives the
      // presentation would redraw a discarded panel on every selection.
      this._onCaseSelectedEvent = (event) => {
        this._showCaseDetails(event.detail);
      };
      window.addEventListener('case:selected', this._onCaseSelectedEvent, {
        passive: true,
      });
    }
  }

  /**
   * Show phone OSINT results for a specific case.
   * Uses _pendingCaseId guard to prevent stale async results from overwriting newer displays.
   * @param {Object} caseData - The case data object
   */
  _showCaseDetails(caseData) {
    // Guard: if there's already a pending fetch for a different case, this result will be discarded
    const requestedCaseId = caseData?.id;
    this._pendingCaseId = requestedCaseId;
    // The last case drawn: a saved-finding removal re-fetches this case.
    this._lastCaseData = caseData ?? null;

    console.log(
      '[CaseManagementPresentation] Showing case details for:',
      caseData,
    );

    if (!this.osintService) {
      console.warn('[CaseManagementPresentation] osintService not available');
      return;
    }

    // Find the panel element to update
    const panel = this.panel._panel;
    if (!panel) {
      console.warn('[CaseManagementPresentation] Panel not found');
      return;
    }

    // Create or update phone lookup results display area
    let resultsContainer = panel.querySelector('.phone-lookup-results');
    if (!resultsContainer) {
      // Create the container for phone lookup results
      resultsContainer = document.createElement('div');
      resultsContainer.className = 'phone-lookup-results';
      resultsContainer.style.padding = '12px';
      resultsContainer.style.borderTop = '1px solid #397080';
      resultsContainer.style.backgroundColor = '#0a1a20';
      resultsContainer.style.display = 'none'; // Initially hidden

      // Insert it after the phone OSINT input section but before the case
      // list. The reference node must be a child of the node it is inserted
      // into: the phone section lives inside the panel's content wrapper, so
      // the container goes in beside it there — inserting it into the panel
      // root against that sibling throws and the results never appear.
      const phoneSection = panel.querySelector('.phone-osint-section');
      const sectionParent = phoneSection?.parentNode;
      if (sectionParent) {
        sectionParent.insertBefore(resultsContainer, phoneSection.nextSibling);
      } else {
        // If we can't find the right position, append to panel
        panel.appendChild(resultsContainer);
      }
    }

    // Fetch the case's saved results: its phone hits and — the b7d4fe5df
    // re-display extended — the investigation findings (free-source,
    // scraper and entity-graph rows) the case carries. A service without
    // the investigations reader simply has none to re-display.
    const findingsFetch =
      typeof this.osintService.getInvestigationsForCase === 'function'
        ? this.osintService.getInvestigationsForCase(caseData.id)
        : Promise.resolve([]);
    Promise.all([
      this.osintService.getPhoneOSINTForCase(caseData.id),
      findingsFetch,
    ])
      .then(([phoneOSINTData, savedFindings]) => {
        // STALE RESULT GUARD: discard if a newer case was selected while we were waiting
        if (this._pendingCaseId !== requestedCaseId) {
          console.log(
            '[CaseManagementPresentation] Stale result discarded for case:',
            requestedCaseId,
            '— newer case is',
            this._pendingCaseId,
          );
          return;
        }

        console.log(
          '[CaseManagementPresentation] Retrieved phone OSINT data:',
          phoneOSINTData,
        );

        // Update the display based on whether we have data
        if (phoneOSINTData && phoneOSINTData.length > 0) {
          // Show the container and populate with data
          resultsContainer.style.display = 'block';

          // Clear previous content
          resultsContainer.innerHTML = '';

          // Add header
          const header = document.createElement('div');
          header.className = 'phone-lookup-results-header';
          header.style.display = 'flex';
          header.style.alignItems = 'center';
          header.style.gap = '8px';
          header.style.marginBottom = '8px';

          const icon = document.createElement('span');
          icon.className = 'phone-icon';
          // i18n-ignore: phone emoji icon, not translatable copy
          icon.textContent = '\uD83D\uDCF1';
          icon.style.fontSize = '14px';

          const title = document.createElement('span');
          title.className = 'phone-lookup-results-title';
          title.textContent = t('Phone Lookup Results');
          title.style.fontSize = '12px';
          title.style.fontWeight = '600';
          title.style.color = '#e3faff';
          title.style.letterSpacing = '0.5px';

          header.append(icon, title);
          resultsContainer.appendChild(header);

          // Add each phone lookup result
          phoneOSINTData.forEach((annotation, index) => {
            const resultDiv = document.createElement('div');
            resultDiv.className = 'phone-lookup-result-item';
            resultDiv.style.padding = '8px';
            resultDiv.style.marginBottom = '6px';
            resultDiv.style.backgroundColor = '#10242e';
            resultDiv.style.border = '1px solid #397080';
            resultDiv.style.borderRadius = '4px';
            resultDiv.style.fontSize = '11px';

            const phoneNumber = annotation.metadata.phoneNumber;
            const geolocation = annotation.metadata.geolocation;
            const carrier = annotation.metadata.carrier;
            const parsed = annotation.metadata.parsed;

            // Phone number
            const phoneSpan = document.createElement('div');
            phoneSpan.innerHTML = `<strong>${t('Phone:')}</strong> ${phoneNumber}`;
            resultDiv.appendChild(phoneSpan);

            // Geolocation info
            if (geolocation) {
              const geoSpan = document.createElement('div');
              geoSpan.innerHTML = `<strong>${t('Location:')}</strong> ${geolocation.city || ''}${geolocation.state ? `, ${geolocation.state}` : ''}`;
              resultDiv.appendChild(geoSpan);
            }

            // Carrier info — the stored carrier is the lookup's estimate
            // ({ type, note }), so its type is the field that exists.
            if (carrier?.type) {
              const carrierSpan = document.createElement('div');
              carrierSpan.innerHTML = `<strong>${t('Carrier:')}</strong> ${carrier.type}`;
              resultDiv.appendChild(carrierSpan);
            }

            // Timestamp
            if (annotation.metadata.timestamp) {
              const timestampSpan = document.createElement('div');
              timestampSpan.innerHTML = `<small><strong>${t('Lookup Time:')}</strong> ${new Date(annotation.metadata.timestamp).toLocaleString()}</small>`;
              resultDiv.appendChild(timestampSpan);
            }

            resultsContainer.appendChild(resultDiv);
          });
        } else {
          // No data available - show message
          resultsContainer.style.display = 'block';
          resultsContainer.innerHTML = `
            <div style="padding: 8px; font-size: 11px; color: #8ab4c0; font-style: italic;">
              ${t('No phone lookup data yet — enter a number and click Lookup')}
            </div>
          `;
        }

        // The case's saved investigation findings re-display alongside the
        // phone hits: source-labelled rows, the honest limits rows and the
        // correlation counts the case actually carries — nothing invented.
        this._renderSavedFindings(resultsContainer, savedFindings);
      })
      .catch((error) => {
        console.error(
          '[CaseManagementPresentation] Error fetching phone OSINT data:',
          error,
        );
        // Only show error if this is still the active case
        if (this._pendingCaseId !== requestedCaseId) {
          return;
        }
        resultsContainer.style.display = 'block';
        resultsContainer.innerHTML = `
          <div style="padding: 8px; font-size: 11px; color: #ff6b6b;">
            ${t('Error retrieving phone lookup data.')}
          </div>
        `;
      });
  }

  /**
   * Draw a case's saved investigation findings into the results container,
   * below the phone hits — delegated to the shared {@link renderSavedFindings}
   * so the CASES re-display and the DETAILS case view never drift apart.
   * The removal control asks the panel's dialog to confirm; the honest
   * removal semantics (membership unlink + stored-annotation deletion) are
   * the case manager's and the annotation store's, stated in the dialog.
   * @param {HTMLElement} container - The results container
   * @param {Object[]} saved - The case's saved investigation annotations
   * @private
   */
  _renderSavedFindings(container, saved) {
    renderSavedFindings(container, saved, {
      osintService: this.osintService,
      onRequestRemove: (entry) => this._openRemoveFindingDialog(entry),
    });
  }

  /**
   * Ask the panel's dialog host to confirm removing one saved finding from
   * its case. The dialog states exactly what removal does (verified
   * against caseManager/annotationPersistence): it unlinks the finding from
   * the case and deletes its stored annotation; the workbench result stays
   * on screen until a reload and other cases are untouched.
   * @param {Object} entry - The saved investigation annotation
   * @private
   */
  _openRemoveFindingDialog(entry) {
    this.panel?._openRemoveFindingDialog?.({
      caseId: entry.caseId,
      annotationId: entry.annotationId,
      input:
        typeof entry.metadata?.input === 'string' ? entry.metadata.input : '',
    });
  }

  refresh() {
    this._panel?._refreshTogglePanel();
  }

  destroy() {
    this._chrome?.destroy();
    this._panel?.destroy();
    this._panel = null;
    this._unsubscribe?.();
    this._unsubscribe = null;
    if (this._onCaseSelectedEvent) {
      window.removeEventListener('case:selected', this._onCaseSelectedEvent);
      this._onCaseSelectedEvent = null;
    }
  }
}
