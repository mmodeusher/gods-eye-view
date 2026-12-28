import { Fragment, h, render } from 'vue';
import { t } from '../i18n/index.js';
import UiButton from './kit/UiButton.vue';
import UiDialog from './kit/UiDialog.vue';
import UiSelect from './kit/UiSelect.js';
import { followPanelState } from './rail/panelState.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { UiLifetime } from './uiLifetime.js';
import { applicationPinia } from './vueRuntime.js';
import {
  clearSavedFindings,
  renderSavedFindings,
} from './caseManagementPresentation.js';

/**
 * AnnotationMetadataPanel is the right-rail DETAILS surface. It is
 * case-driven: it shows the active investigation case by NAME, offers the
 * kit's case picker to switch cases, and re-displays what that case
 * actually holds — its saved phone-lookup hits and its saved OSINT
 * investigation findings — so the Cases ↔ Details correlation is visible
 * instead of a dead form (audit G2/B8). The former annotation-edit form
 * (Label / Source / free-text Case ID / key-value rows) had no data
 * source — its `setAnnotation` populate path had no callers anywhere in
 * the app — so it is retired rather than left on screen as dead UI. It is
 * typically mounted to the right-side context rail.
 */
export class AnnotationMetadataPanel {
  /**
   * @param {object} options
   * @param {import('../../investigation/caseManager.js').CaseManager} options.caseManager
   * @param {import('../../investigation/osintService.js').OSINTService} [options.osintService]
   * @param {import('./panelChrome.js').PanelChrome} [options.panelChrome]
   */
  constructor(options) {
    const opts = options || {};
    this.caseManager = opts.caseManager || null;
    this.osintService = opts.osintService || null;
    this._chrome = opts.panelChrome || null;
    this._lifetime = new UiLifetime();
    this._container = null;
    // Bumped on every case-state render: a saved-data read that lands after
    // a newer selection is stale and is dropped, never drawn over the newer
    // case's sections.
    this._caseRenderToken = 0;
    /** @type {Function | null} — the caseManager subscription, removed on destroy. */
    this._unsubscribeCases = null;
    /** @type {Object | null} — the open remove-finding confirmation, or null: { caseId, annotationId, input }. */
    this._removeDialog = null;

    this._createElements();
  }

  _createElements() {
    this._panel = document.createElement('div');
    this._panel.id = 'annotation-metadata-panel';
    this._panel.className = 'panel-collapsible collapsed';
    this._panel.setAttribute('data-panel-id', 'annotation-metadata-panel');

    // Glow layer for proper z-index and visual consistency
    const glow = document.createElement('div');
    glow.className = 'panel-glow';

    // Inner container holds header + content together (matching right rail pattern)
    const inner = document.createElement('div');
    inner.className = 'annotation-metadata-panel-inner';
    inner.setAttribute('data-rail-scroller', '');

    // Header inside inner container — must be inside for proper scrolling behavior
    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('span');
    title.className = 'panel-title';
    title.textContent = t('DETAILS');
    const divider = document.createElement('span');
    divider.className = 'panel-divider';

    header.append(title, divider);
    // The collapse toggle is the kit's button; PanelChrome still finds it by
    // its class and data-collapse-target. nativeTitle keeps the accessible
    // name a bare aria-label, as the hand-written button had. The click asks
    // the panel chrome store to toggle the panel — the same path every other
    // collapse button takes (PanelCollapseButton) — and the panel's own
    // refresh redraws the glyph and the expanded state.
    render(
      h(
        UiButton,
        {
          class: 'panel-collapse-btn',
          'data-collapse-target': 'annotation-metadata-panel',
          'aria-expanded': 'false',
          label: t('Collapse Annotation Details'),
          nativeTitle: false,
          onClick: () => {
            usePanelChromeStore(applicationPinia()).act(
              'toggle',
              'annotation-metadata-panel',
            );
            this._refreshTogglePanel();
          },
        },
        () => '+',
      ),
      header,
    );

    const content = document.createElement('div');
    content.className = 'panel-content';

    // The case section: the active case by name, with the picker to switch.
    const caseSection = this._createCaseSection();
    content.appendChild(caseSection);

    // OSINT results section (the case's saved phone-lookup hits). The section
    // is part of the content; _createOSINTResultsSection has already pointed
    // _osintResultsContainer at its inner results div — reassigning it to the
    // section here would make setOSINTResults wipe the section's header.
    const osintSection = this._createOSINTResultsSection();
    content.appendChild(osintSection);

    // The saved-findings section: the case's stored OSINT investigation
    // findings, drawn by the shared renderSavedFindings helper.
    const findingsSection = this._createFindingsSection();
    content.appendChild(findingsSection);

    inner.appendChild(header);
    inner.appendChild(content);
    this._panel.appendChild(glow);
    this._panel.appendChild(inner);

    // The kit dialog host: the remove-finding confirmation renders here as
    // one UiDialog. It stays empty while no dialog is open.
    this._dialogHost = document.createElement('div');
    this._dialogHost.className = 'details-dialog-host';
    this._panel.appendChild(this._dialogHost);

    this._collapseBtn = header.querySelector('.panel-collapse-btn');
    // The panel root draws the state the panel chrome presents, synchronously
    // — the store-driven panels do this through vPanelState — so the toggle's
    // click collapses and expands the panel; until the chrome first presents
    // it, the markup's classes stand.
    this._lifetime.own(
      followPanelState(
        usePanelChromeStore(applicationPinia()),
        'annotation-metadata-panel',
        this._panel,
      ),
    );
  }

  /**
   * The case section: an "Active case" label over the kit's case picker (its
   * options carry the case names, so the active case shows by name, never a
   * UUID), with an honest empty note while no case exists.
   * @returns {HTMLElement}
   * @private
   */
  _createCaseSection() {
    const section = document.createElement('div');
    section.className = 'details-case-section';
    section.style.padding = '12px';
    section.style.borderBottom = '1px solid #397080';

    const header = document.createElement('div');
    header.className = 'details-case-header';
    header.style.display = 'flex';
    header.style.alignItems = 'center';
    header.style.gap = '6px';
    header.style.marginBottom = '8px';

    const label = document.createElement('span');
    label.className = 'details-case-label';
    label.textContent = t('Active case');
    label.style.fontSize = '12px';
    label.style.fontWeight = '600';
    label.style.color = '#e3faff';
    label.style.letterSpacing = '0.5px';
    header.appendChild(label);

    // The picker host holds the kit UiSelect (rendered per case-state); the
    // empty note stands in while no case exists.
    const pickerHost = document.createElement('div');
    pickerHost.className = 'details-case-picker';

    const emptyNote = document.createElement('div');
    emptyNote.className = 'details-case-empty';
    emptyNote.style.fontSize = '11px';
    emptyNote.style.color = '#8ab4c0';
    emptyNote.style.fontStyle = 'italic';
    emptyNote.style.display = 'none';

    section.append(header, pickerHost, emptyNote);
    this._casePickerHost = pickerHost;
    this._caseEmptyNote = emptyNote;
    return section;
  }

  /**
   * The saved-findings section: a container the shared renderSavedFindings
   * helper draws the case's stored investigation findings into, with an
   * honest empty note of its own.
   * @returns {HTMLElement}
   * @private
   */
  _createFindingsSection() {
    const section = document.createElement('div');
    section.className = 'details-findings-section';
    section.style.marginTop = '12px';

    const host = document.createElement('div');
    host.className = 'details-findings-host';

    const emptyNote = document.createElement('div');
    emptyNote.className = 'details-findings-empty';
    emptyNote.style.fontSize = '11px';
    emptyNote.style.color = '#8ab4c0';
    emptyNote.style.fontStyle = 'italic';
    emptyNote.style.display = 'none';

    section.append(host, emptyNote);
    this._findingsHost = host;
    this._findingsEmpty = emptyNote;
    return section;
  }

  /**
   * Create the OSINT results display section
   * @returns {HTMLElement}
   * @private
   */
  _createOSINTResultsSection() {
    const section = document.createElement('div');
    section.className = 'osint-results-section';
    section.style.marginTop = '12px';
    section.style.borderTop = '1px solid #397080';
    section.style.paddingTop = '8px';

    // Section header
    const header = document.createElement('div');
    header.className = 'osint-results-header';
    header.style.display = 'flex';
    header.style.alignItems = 'center';
    header.style.gap = '6px';
    header.style.marginBottom = '8px';

    const icon = document.createElement('span');
    icon.className = 'osint-icon';
    // i18n-ignore: magnifier emoji icon, not translatable copy
    icon.textContent = '\uD83D\uDD0D';
    icon.style.fontSize = '14px';

    const title = document.createElement('span');
    title.className = 'osint-results-title';
    title.textContent = t('OSINT Results');
    title.style.fontSize = '12px';
    title.style.fontWeight = '600';
    title.style.color = '#e3faff';
    title.style.letterSpacing = '0.5px';

    header.append(icon, title);

    // Results container
    const resultsContainer = document.createElement('div');
    resultsContainer.className = 'osint-results-container';
    resultsContainer.style.fontSize = '11px';
    resultsContainer.style.color = '#8ab4c0';
    resultsContainer.style.lineHeight = '1.5';

    section.append(header, resultsContainer);

    this._osintResultsContainer = resultsContainer;

    return section;
  }

  /**
   * Set OSINT phone lookup results for display
   * @param {import('../../investigation/osintService.js').PhoneOSINTResult|null} osintData
   */
  setOSINTResults(osintData) {
    if (!this._osintResultsContainer) return;

    if (!osintData || !osintData.success) {
      this._osintResultsContainer.innerHTML = `<div style="color: #668899; font-style: italic;">${t('No OSINT data available')}</div>`;
      return;
    }

    let html = '';

    // Phone number display
    if (osintData.parsed) {
      html += `<div class="osint-phone-number" style="color: #4ade80; font-weight: 600; margin-bottom: 6px;">`;
      html += `📞 ${osintData.parsed.national || osintData.parsed.e164 || osintData.phoneNumber}`;
      html += `</div>`;

      // Type badge
      if (osintData.parsed.type === 'toll-free') {
        html += `<div class="osint-type-badge" style="display: inline-block; padding: 2px 6px; background: #1a3a4a; border: 1px solid #397080; border-radius: 3px; font-size: 10px; color: #fbbf24; margin-bottom: 6px;">TOLL-FREE</div>`;
      } else if (osintData.parsed.type === 'premium') {
        html += `<div class="osint-type-badge" style="display: inline-block; padding: 2px 6px; background: #1a3a4a; border: 1px solid #397080; border-radius: 3px; font-size: 10px; color: #ef4444; margin-bottom: 6px;">PREMIUM RATE</div>`;
      }
    }

    // Geolocation data
    if (osintData.geolocation) {
      const geo = osintData.geolocation;
      html += `<div class="osint-geolocation" style="margin-top: 6px;">`;
      html += `<div class="osint-geo-row" style="display: flex; gap: 4px; margin-bottom: 3px;">`;
      html += `<span style="color: #668899;">Area Code:</span> <span style="color: #e3faff;">${geo.areaCode}</span>`;
      html += `</div>`;
      html += `<div class="osint-geo-row" style="display: flex; gap: 4px; margin-bottom: 3px;">`;
      html += `<span style="color: #668899;">Location:</span> <span style="color: #e3faff;">${geo.city}, ${geo.state}</span>`;
      html += `</div>`;

      if (geo.latitude && geo.longitude) {
        html += `<div class="osint-geo-row" style="display: flex; gap: 4px; margin-bottom: 3px;">`;
        html += `<span style="color: #668899;">Coordinates:</span> <span style="color: #e3faff;">${geo.latitude.toFixed(4)}, ${geo.longitude.toFixed(4)}</span>`;
        html += `</div>`;
      }

      if (geo.counties && geo.counties.length > 0) {
        html += `<div class="osint-geo-row" style="display: flex; gap: 4px; margin-bottom: 3px;">`;
        html += `<span style="color: #668899;">Counties:</span> <span style="color: #e3faff;">${geo.counties.slice(0, 3).join(', ')}</span>`;
        html += `</div>`;
      }

      if (geo.timezones && geo.timezones.length > 0) {
        const tz = geo.primaryTimezone || geo.timezones[0];
        html += `<div class="osint-geo-row" style="display: flex; gap: 4px;">`;
        html += `<span style="color: #668899;">Timezone:</span> <span style="color: #e3faff;">${tz?.abbreviation || 'N/A'} (${tz?.name || 'Unknown'})</span>`;
        html += `</div>`;
      }

      html += `</div>`;
    }

    // Carrier info
    if (osintData.carrier) {
      html += `<div class="osint-carrier" style="margin-top: 6px; padding-top: 6px; border-top: 1px solid #2a4a5a;">`;
      html += `<div class="osint-carrier-row" style="display: flex; gap: 4px; margin-bottom: 3px;">`;
      html += `<span style="color: #668899;">Type:</span> <span style="color: #e3faff; text-transform: capitalize;">${osintData.carrier.type}</span>`;
      html += `</div>`;
      if (osintData.carrier.note) {
        html += `<div class="osint-carrier-note" style="font-size: 10px; color: #668899; font-style: italic;">${osintData.carrier.note}</div>`;
      }
      html += `</div>`;
    }

    // Timestamp
    if (osintData.timestamp) {
      const lookupTime = new Date(osintData.timestamp);
      html += `<div class="osint-timestamp" style="margin-top: 6px; padding-top: 6px; border-top: 1px solid #2a4a5a; font-size: 10px; color: #668899;">`;
      html += `Lookup: ${lookupTime.toLocaleString()}`;
      html += `</div>`;
    }

    this._osintResultsContainer.innerHTML = html;
  }

  mount(container) {
    this._container = container;
    this._container.appendChild(this._panel);

    // Trigger PanelChrome to discover the new collapse button
    this._chrome?.refresh();

    // Follow the case store: every case change (create, delete, activate, a
    // new saved annotation) redraws the picker and the case's saved data. The
    // subscription is kept so destroy() can remove it.
    if (this.caseManager) {
      this._unsubscribeCases = this.caseManager.subscribe((state) => {
        this._renderCaseState(state);
      });
    } else {
      this._renderCaseState({ cases: [], activeCaseId: null });
    }
  }

  /**
   * Draw the case picker (or its empty note) and the active case's saved
   * data. A pick switches the active case through the case manager, the same
   * path a CASES row takes, so both surfaces stay in step.
   * @param {{ cases?: object[], activeCaseId?: string | null }} state
   * @private
   */
  _renderCaseState(state) {
    const cases = Array.isArray(state?.cases) ? state.cases : [];
    const activeCaseId =
      typeof state?.activeCaseId === 'string' ? state.activeCaseId : null;
    const token = ++this._caseRenderToken;

    if (!cases.length) {
      // No cases: the picker has nothing to offer; say so plainly.
      render(null, this._casePickerHost);
      this._caseEmptyNote.textContent = t(
        'No cases yet — create one to start investigating',
      );
      this._caseEmptyNote.style.display = 'block';
    } else {
      this._caseEmptyNote.style.display = 'none';
      const options = cases.map((c) => ({ value: c.id, label: c.name }));
      // With cases but none active, a placeholder stands in rather than
      // letting the select default to (and imply) a case that is not active.
      if (!activeCaseId) {
        options.unshift({ value: '', label: t('Select a case') });
      }
      render(
        h(UiSelect, {
          options,
          modelValue: activeCaseId ?? '',
          'aria-label': t('Active case'),
          style: { width: '100%' },
          'onUpdate:modelValue': (id) => this._chooseCase(id),
        }),
        this._casePickerHost,
      );
    }

    this._renderCaseFindings(activeCaseId, token);
  }

  /**
   * Draw the active case's saved data into the OSINT-results and saved-findings
   * sections, or an honest empty state. Reads that land after a newer case
   * selection are dropped (the token guard), never drawn over the newer case.
   * @param {string | null} activeCaseId
   * @param {number} token
   * @private
   */
  _renderCaseFindings(activeCaseId, token) {
    if (!activeCaseId) {
      this.setOSINTResults(null);
      clearSavedFindings(this._findingsHost);
      this._findingsEmpty.textContent = t('No active case — nothing saved');
      this._findingsEmpty.style.display = 'block';
      return;
    }
    if (!this.osintService) {
      // Without the service there is nothing to read back; say so honestly.
      this.setOSINTResults(null);
      clearSavedFindings(this._findingsHost);
      this._findingsEmpty.textContent = t('No saved findings yet');
      this._findingsEmpty.style.display = 'block';
      return;
    }

    const phoneFetch =
      typeof this.osintService.getPhoneOSINTForCase === 'function'
        ? this.osintService.getPhoneOSINTForCase(activeCaseId)
        : Promise.resolve([]);
    const findingsFetch =
      typeof this.osintService.getInvestigationsForCase === 'function'
        ? this.osintService.getInvestigationsForCase(activeCaseId)
        : Promise.resolve([]);

    Promise.all([phoneFetch, findingsFetch])
      .then(([phoneHits, savedFindings]) => {
        // Stale guard: a newer case was selected while these reads were open.
        if (token !== this._caseRenderToken) return;

        // The case's newest saved phone hit, through the existing renderer.
        const hits = Array.isArray(phoneHits) ? phoneHits : [];
        const latest = hits[hits.length - 1]?.metadata;
        this.setOSINTResults(
          latest
            ? {
                success: true,
                phoneNumber: latest.phoneNumber,
                parsed: latest.parsed,
                geolocation: latest.geolocation,
                carrier: latest.carrier,
                timestamp: latest.timestamp,
              }
            : null,
        );

        // The case's saved investigation findings, through the shared helper
        // — with the removal control wired to this panel's own confirm
        // dialog (the honest removal semantics are the case manager's and
        // the annotation store's, stated in the dialog).
        clearSavedFindings(this._findingsHost);
        const entries = (
          Array.isArray(savedFindings) ? savedFindings : []
        ).filter((entry) => entry?.metadata);
        if (entries.length) {
          this._findingsEmpty.style.display = 'none';
          renderSavedFindings(this._findingsHost, entries, {
            osintService: this.osintService,
            onRequestRemove: (entry) => this._openRemoveFindingDialog(entry),
          });
        } else {
          this._findingsEmpty.textContent = t('No saved findings yet');
          this._findingsEmpty.style.display = 'block';
        }
      })
      .catch(() => {
        // A failed read leaves the honest empty states standing.
        if (token !== this._caseRenderToken) return;
        this.setOSINTResults(null);
        clearSavedFindings(this._findingsHost);
        this._findingsEmpty.textContent = t('No saved findings yet');
        this._findingsEmpty.style.display = 'block';
      });
  }

  /**
   * Switch the active case through the case manager — the same path a CASES
   * row takes — and announce the selection so the CASES panel re-displays the
   * new case's saved data. A placeholder pick ('') changes nothing.
   * @param {string} id
   * @private
   */
  _chooseCase(id) {
    if (!id || !this.caseManager) return;
    const caseData = this.caseManager.getCase(id);
    if (!caseData) return;
    this.caseManager.setActiveCase(id);
    window.dispatchEvent(
      new CustomEvent('case:selected', { detail: caseData }),
    );
  }

  _refreshTogglePanel() {
    this._collapseBtn.textContent = this._panel.classList.contains('collapsed')
      ? '+'
      : '−';
    this._collapseBtn.setAttribute(
      'aria-expanded',
      String(!this._panel.classList.contains('collapsed')),
    );
  }

  /**
   * Open the remove-finding confirmation for one saved investigation
   * finding. The dialog states exactly what removal does — verified
   * against caseManager.removeAnnotationFromCase and AnnotationPersistence:
   * it unlinks the finding from the case AND deletes its stored annotation
   * row; the workbench result stays on screen until a reload, and other
   * cases are untouched. On confirm the case manager's membership events
   * fire, and this panel's own subscription redraws the case's saved data
   * (the removed finding is gone from the store).
   * @param {Object} entry - The saved investigation annotation
   * @private
   */
  _openRemoveFindingDialog(entry) {
    this._removeDialog = {
      caseId: entry.caseId,
      annotationId: entry.annotationId,
      input:
        typeof entry.metadata?.input === 'string' ? entry.metadata.input : '',
    };
    this._renderRemoveDialog();
  }

  /**
   * Draw the open remove-finding confirmation into the dialog host, or
   * clear the host when none is open.
   * @private
   */
  _renderRemoveDialog() {
    if (!this._removeDialog) {
      render(null, this._dialogHost);
      return;
    }
    const dialog = this._removeDialog;
    const title = t('Remove "{input}" from this case?', {
      input: dialog.input,
    });
    render(
      h(
        UiDialog,
        {
          class: 'case-dialog',
          open: true,
          'aria-label': title,
          style: {
            backgroundColor: '#0a1a20',
            color: '#e3faff',
            border: '1px solid #397080',
            borderRadius: '6px',
            padding: '16px',
            width: 'min(360px, calc(100vw - 32px))',
          },
          onDismiss: () => this._closeRemoveDialog(),
          onBrowserClose: () => this._closeRemoveDialog(),
        },
        () => [
          h('h2', { class: 'case-dialog__title' }, title),
          h(
            'p',
            { class: 'case-dialog__remove-note' },
            t(
              'This unlinks the finding from the case and deletes its stored annotation. The workbench result stays on screen until you reload, and other cases are untouched.',
            ),
          ),
          h(Fragment, null, [
            h(
              UiButton,
              {
                class: 'case-dialog-confirm',
                variant: 'action',
                tone: 'danger',
                size: 'compact',
                label: t('Confirm'),
                onClick: () => this._confirmRemoveDialog(),
              },
              () => t('Confirm'),
            ),
            h(
              UiButton,
              {
                class: 'case-dialog-cancel',
                variant: 'action',
                size: 'compact',
                label: t('Cancel'),
                onClick: () => this._closeRemoveDialog(),
              },
              () => t('Cancel'),
            ),
          ]),
        ],
      ),
      this._dialogHost,
    );
  }

  _closeRemoveDialog() {
    this._removeDialog = null;
    this._renderRemoveDialog();
  }

  /**
   * Confirm the removal: unlink the finding from its case and delete its
   * stored annotation (the case manager's membership events fire so the
   * panels follow), then close the dialog.
   * @private
   */
  _confirmRemoveDialog() {
    const dialog = this._removeDialog;
    if (!dialog || !this.caseManager) return;
    this.caseManager.removeAnnotationFromCase(
      dialog.caseId,
      dialog.annotationId,
    );
    this._closeRemoveDialog();
  }

  destroy() {
    this._unsubscribeCases?.();
    this._unsubscribeCases = null;
    this._panel.remove();
    this._lifetime.destroy();
  }
}
