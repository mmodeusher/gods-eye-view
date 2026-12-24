import { Fragment, h, render } from 'vue';
import { t } from '../i18n/index.js';
import UiButton from './kit/UiButton.vue';
import UiChip from './kit/UiChip.vue';
import UiDialog from './kit/UiDialog.vue';
import { followPanelState } from './rail/panelState.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { UiLifetime } from './uiLifetime.js';
import { applicationPinia } from './vueRuntime.js';

/**
 * CaseManagementPanel provides a UI for managing investigation cases.
 * It allows users to create, delete, and switch between active cases.
 */
export class CaseManagementPanel {
  /**
   * @param {object} options
   * @param {import('../../investigation/caseManager.js').CaseManager} options.caseManager
   * @param {function} options.onCaseSelected
   */
  constructor({ caseManager, onCaseSelected, panelChrome, osintService }) {
    this.caseManager = caseManager;
    this.onCaseSelected = onCaseSelected;
    this._panelChrome = panelChrome || null;
    this.osintService = osintService || null;
    this._listContainer = null;
    this._lifetime = new UiLifetime();
    // The most recent phone lookup result per case, for the AI section's
    // summarize and lead suggestions; keyed by case so one case's hit is
    // never summarized as another's. Case annotations back it up when none
    // ran in this session.
    this._lastPhoneResultByCase = new Map();
    // Whether the phone status line shows a lookup outcome rather than the
    // section hint; a case switch drops the outcome, so the line never shows
    // another case's result.
    this._phoneStatusIsResult = false;
    // The active case the list last drew, to notice a switch.
    this._renderedActiveCaseId = null;
    // The open kit dialog, or null: { mode: 'create' } names a new case,
    // { mode: 'delete', caseId, name } confirms a delete. The dialog host
    // holds one UiDialog at a time.
    this._dialog = null;

    this._createElements();
  }

  _createElements() {
    this._panel = document.createElement('div');
    this._panel.id = 'case-management-panel';
    this._panel.className = 'panel-collapsible'; // Start expanded so phone OSINT input is visible
    this._panel.setAttribute('data-panel-id', 'case-management-panel');

    // Glow layer for proper z-index and visual consistency (matches working panels)
    const glow = document.createElement('div');
    glow.className = 'panel-glow';

    // Inner container holds header + content together (matching CCTV/Scene pattern)
    const inner = document.createElement('div');
    inner.className = 'case-management-panel-inner';

    // Header inside inner container — must be inside for proper scrolling behavior
    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('span');
    title.className = 'panel-title';
    title.textContent = t('CASES');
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
          'data-collapse-target': 'case-management-panel',
          'aria-expanded': 'false',
          label: t('Collapse Investigation Cases'),
          nativeTitle: false,
          onClick: () => {
            usePanelChromeStore(applicationPinia()).act(
              'toggle',
              'case-management-panel',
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

    // Phone OSINT input section
    const phoneSection = this._createPhoneInputSection();

    // AI section: summarize the case's OSINT hits and suggest leads.
    const aiSection = this._createAiSection();

    const listContainer = document.createElement('div');
    listContainer.className = 'case-list-container';
    listContainer.style.padding = '12px';
    listContainer.style.display = 'flex';
    listContainer.style.flexDirection = 'column';
    listContainer.style.gap = '8px';

    const actions = document.createElement('div');
    actions.className = 'case-actions';
    actions.style.padding = '12px';
    actions.style.borderTop = '1px solid #397080';

    render(
      h(
        UiButton,
        {
          class: 'case-btn create-case-btn',
          style: {
            width: '100%',
            padding: '8px',
            backgroundColor: '#10242e',
            color: '#e3faff',
            border: '1px solid #397080',
            cursor: 'pointer',
          },
          onClick: () => this._openCreateDialog(),
        },
        () => t('New Case'),
      ),
      actions,
    );
    content.append(phoneSection, aiSection, listContainer, actions);
    inner.appendChild(header);
    inner.appendChild(content);
    this._panel.appendChild(glow);
    this._panel.appendChild(inner);

    // The kit dialog host: the New Case and delete-confirm dialogs each
    // render here as one UiDialog. It stays empty while no dialog is open.
    this._dialogHost = document.createElement('div');
    this._dialogHost.className = 'case-dialog-host';
    this._panel.appendChild(this._dialogHost);

    this._listContainer = listContainer;
    this._collapseBtn = header.querySelector('.panel-collapse-btn');
    // The panel root draws the state the panel chrome presents, synchronously
    // — the store-driven panels do this through vPanelState — so the toggle's
    // click collapses and expands the panel; until the chrome first presents
    // it, the markup's classes stand.
    this._lifetime.own(
      followPanelState(
        usePanelChromeStore(applicationPinia()),
        'case-management-panel',
        this._panel,
      ),
    );
  }

  /**
   * The kit dialogs that replace the browser prompt()/confirm() they used to
   * be: naming a new case and confirming a delete. One dialog host holds a
   * single UiDialog, drawn as one render() per dialog with the buttons riding
   * in one fragment — a render() per button would replace the last. The owner
   * decides what a dismiss means and closes the dialog itself, per UiDialog's
   * contract (open/dismiss/browserClose).
   * @private
   */
  _openCreateDialog() {
    this._dialog = { mode: 'create' };
    this._renderDialog();
  }

  /**
   * @param {import('../../investigation/caseManager.js').Case} caseData
   * @private
   */
  _openDeleteDialog(caseData) {
    this._dialog = {
      mode: 'delete',
      caseId: caseData.id,
      name: caseData.name,
    };
    this._renderDialog();
  }

  _closeDialog() {
    this._dialog = null;
    this._renderDialog();
  }

  /**
   * Draw the open dialog into the host, or clear the host when none is open.
   * @private
   */
  _renderDialog() {
    if (!this._dialog) {
      render(null, this._dialogHost);
      return;
    }
    const dialog = this._dialog;
    const creating = dialog.mode === 'create';
    const title = creating
      ? t('New Case')
      : t('Delete case "{name}"?', { name: dialog.name });
    const actions = [
      h(
        UiButton,
        {
          class: 'case-dialog-confirm',
          variant: 'action',
          size: 'compact',
          label: t('Confirm'),
          onClick: () => this._confirmDialog(),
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
          onClick: () => this._closeDialog(),
        },
        () => t('Cancel'),
      ),
    ];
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
          onDismiss: () => this._closeDialog(),
          onBrowserClose: () => this._closeDialog(),
        },
        () => [
          h('h2', { class: 'case-dialog__title' }, title),
          ...(creating
            ? [
                h('input', {
                  class: 'case-name-input',
                  type: 'text',
                  placeholder: t('Case name'),
                  'aria-label': t('Case name'),
                  style: {
                    display: 'block',
                    boxSizing: 'border-box',
                    width: '100%',
                    padding: '6px 8px',
                    margin: '10px 0',
                    backgroundColor: '#10242e',
                    color: '#e3faff',
                    border: '1px solid #397080',
                    borderRadius: '4px',
                    fontSize: '12px',
                  },
                  onKeydown: (e) => {
                    if (e.key === 'Enter') this._confirmDialog();
                  },
                }),
              ]
            : []),
          h(Fragment, null, actions),
        ],
      ),
      this._dialogHost,
    );
  }

  /**
   * Confirm the open dialog: create the named case, or delete the confirmed
   * one. An empty name creates nothing and keeps the dialog open.
   * @private
   */
  _confirmDialog() {
    const dialog = this._dialog;
    if (!dialog) return;
    if (dialog.mode === 'create') {
      const name = this._dialogHost
        .querySelector('.case-name-input')
        ?.value.trim();
      if (!name) return;
      this.caseManager.createCase(name);
      this._closeDialog();
    } else if (dialog.mode === 'delete') {
      this.caseManager.deleteCase(dialog.caseId);
      this._closeDialog();
    }
  }

  /**
   * Create the phone number OSINT input section
   * @returns {HTMLElement}
   * @private
   */
  _createPhoneInputSection() {
    const section = document.createElement('div');
    section.className = 'phone-osint-section';
    section.style.padding = '12px';
    section.style.borderBottom = '1px solid #397080';
    section.style.backgroundColor = '#0a1a20';

    // Section header
    const header = document.createElement('div');
    header.className = 'phone-osint-header';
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
    title.className = 'phone-osint-title';
    title.textContent = t('Phone OSINT');
    title.style.fontSize = '12px';
    title.style.fontWeight = '600';
    title.style.color = '#e3faff';
    title.style.letterSpacing = '0.5px';

    header.append(icon, title);

    // Input row
    const inputRow = document.createElement('div');
    inputRow.className = 'phone-osint-input-row';
    inputRow.style.display = 'flex';
    inputRow.style.gap = '6px';

    // The kit has no field control, so the tel input is a plain h('input')
    // (the kit's own UiSlider builds one the same way) and the Lookup action
    // is the kit's button; both render into this row as one fragment.
    const InputRow = {
      render: () => [
        h('input', {
          type: 'tel',
          class: 'phone-osint-input',
          placeholder: t('Enter phone number (e.g., 214-555-1234)'),
          style: {
            flex: '1',
            padding: '6px 8px',
            backgroundColor: '#10242e',
            color: '#e3faff',
            border: '1px solid #397080',
            borderRadius: '4px',
            fontSize: '12px',
            outline: 'none',
          },
          // Keyboard shortcut (Enter key)
          onKeydown: (e) => {
            if (e.key === 'Enter') {
              this._handlePhoneLookup(e.target);
            }
          },
        }),
        h(
          UiButton,
          {
            class: 'phone-osint-lookup-btn',
            style: {
              padding: '6px 12px',
              backgroundColor: '#105676',
              color: '#e3faff',
              border: '1px solid #397080',
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: '500',
              whiteSpace: 'nowrap',
            },
            onClick: () => this._handlePhoneLookup(this._phoneInput),
          },
          () => t('Lookup'),
        ),
      ],
    };
    render(h(InputRow), inputRow);

    // Status message area
    const status = document.createElement('div');
    status.className = 'phone-osint-status';
    status.style.fontSize = '11px';
    status.style.color = '#8ab4c0';
    status.style.marginTop = '6px';
    status.style.minHeight = '16px';
    status.style.fontStyle = 'italic';
    status.textContent = t(
      'Create a case first, then enter a phone number to lookup',
    );

    section.append(header, inputRow, status);

    this._phoneInput = inputRow.querySelector('.phone-osint-input');
    this._phoneStatus = status;
    this._lookupBtn = inputRow.querySelector('.phone-osint-lookup-btn');

    return section;
  }

  /**
   * Handle phone number OSINT lookup
   * @param {HTMLInputElement} input - The phone input element
   * @private
   */
  async _handlePhoneLookup(input) {
    const phoneNumber = input.value.trim();

    if (!phoneNumber) {
      this._phoneStatus.textContent = t('Please enter a phone number.');
      this._phoneStatus.style.color = '#ff6b6b';
      return;
    }

    if (!this.osintService) {
      this._phoneStatus.textContent = t('OSINT service not available.');
      this._phoneStatus.style.color = '#ff6b6b';
      return;
    }

    // Get active case ID
    const activeCaseId = this.caseManager.getActiveCaseId();

    if (!activeCaseId) {
      this._phoneStatus.textContent = t(
        'Please create or select a case first.',
      );
      this._phoneStatus.style.color = '#ff6b6b';
      return;
    }

    // Set loading state
    this._lookupBtn.textContent = '...';
    this._lookupBtn.disabled = true;
    this._phoneStatus.textContent = t('Looking up phone number...');
    this._phoneStatus.style.color = '#8ab4c0';
    // From here the line belongs to this lookup, not the section hint.
    this._phoneStatusIsResult = true;

    try {
      const result = await this.osintService.lookupPhoneNumber(phoneNumber, {
        caseId: activeCaseId,
        saveToCase: true,
      });

      if (result.success) {
        // The AI section summarizes this result (or the case's stored hits);
        // it is keyed by the case that ran the lookup.
        this._lastPhoneResultByCase.set(activeCaseId, result);
        let statusMsg = `Found: ${result.parsed?.national || phoneNumber}`;

        if (result.geolocation) {
          statusMsg += ` — ${result.geolocation.city}, ${result.geolocation.state}`;
        }

        if (result.tollFree) {
          statusMsg += ' (Toll-Free)';
        } else if (result.premiumRate) {
          statusMsg += ' (Premium Rate)';
        }

        this._phoneStatus.textContent = statusMsg;
        this._phoneStatus.style.color = '#4ade80';

        // Emit event for DETAILS panel to refresh OSINT data
        window.dispatchEvent(
          new CustomEvent('osint:phone-lookup-complete', { detail: result }),
        );

        // Also dispatch case update event to refresh case list
        window.dispatchEvent(new CustomEvent('case:updated'));
      } else {
        console.error('[CaseManagementPanel] Lookup failed:', result.error);
        this._phoneStatus.textContent = t('Lookup failed: {error}', {
          error: result.error || 'Unknown error',
        });
        this._phoneStatus.style.color = '#ff6b6b';
      }
    } catch (error) {
      console.error('[CaseManagementPanel] Phone OSINT lookup error:', error);
      this._phoneStatus.textContent = t('Error: {message}', {
        message: error.message || 'Lookup failed',
      });
      this._phoneStatus.style.color = '#ff6b6b';
    } finally {
      this._lookupBtn.textContent = t('Lookup');
      this._lookupBtn.disabled = false;
    }
  }

  /**
   * Create the AI section: a summarize action for the case's OSINT hits and
   * a lead-suggestions row, both driven by the OSINT service's local-model
   * task functions (deterministic fallbacks when no model answers).
   * @returns {HTMLElement}
   * @private
   */
  _createAiSection() {
    const section = document.createElement('div');
    section.className = 'case-ai-section';
    section.style.padding = '12px';
    section.style.borderBottom = '1px solid #397080';

    const title = document.createElement('span');
    title.className = 'case-ai-title';
    title.textContent = t('Case AI');
    title.style.fontSize = '12px';
    title.style.fontWeight = '600';
    title.style.color = '#e3faff';
    title.style.letterSpacing = '0.5px';

    const row = document.createElement('div');
    row.className = 'case-ai-actions';
    row.style.display = 'flex';
    row.style.gap = '6px';
    row.style.marginTop = '8px';

    // The kit's action buttons, as one fragment (a second render() into the
    // same row would replace the first); the shared action-button surface
    // styles them.
    const AiActions = {
      render: () => [
        h(
          UiButton,
          {
            class: 'case-ai-summarize-btn',
            variant: 'action',
            size: 'compact',
            label: t('Summarize hits'),
            onClick: () => this._handleSummarize(),
          },
          () => t('Summarize hits'),
        ),
        h(
          UiButton,
          {
            class: 'case-ai-leads-btn',
            variant: 'action',
            size: 'compact',
            label: t('Suggest leads'),
            onClick: () => this._handleSuggestLeads(),
          },
          () => t('Suggest leads'),
        ),
      ],
    };
    render(h(AiActions), row);

    const status = document.createElement('div');
    status.className = 'case-ai-status';
    status.style.fontSize = '11px';
    status.style.color = '#8ab4c0';
    status.style.marginTop = '6px';
    status.style.minHeight = '16px';

    const leads = document.createElement('div');
    leads.className = 'case-ai-leads';
    leads.style.display = 'flex';
    leads.style.flexWrap = 'wrap';
    leads.style.gap = '4px';
    leads.style.marginTop = '6px';

    section.append(title, row, status, leads);
    this._aiSummarizeBtn = row.querySelector('.case-ai-summarize-btn');
    this._aiLeadsBtn = row.querySelector('.case-ai-leads-btn');
    this._aiStatus = status;
    this._aiLeads = leads;
    return section;
  }

  /**
   * The most recent OSINT hit for the active case: this session's last
   * lookup, else the case's newest stored phone annotation.
   * @param {string} caseId
   * @returns {Promise<object|null>}
   * @private
   */
  async _latestCaseHit(caseId) {
    const session = this._lastPhoneResultByCase.get(caseId);
    if (session) return session;
    try {
      const annotations = await this.osintService.getPhoneOSINTForCase(caseId);
      const latest = annotations?.[annotations.length - 1];
      const metadata = latest?.metadata;
      if (!metadata) return null;
      return {
        phoneNumber: metadata.phoneNumber,
        parsed: metadata.parsed,
        geolocation: metadata.geolocation,
        carrier: metadata.carrier,
      };
    } catch {
      return null;
    }
  }

  /**
   * Summarize the active case's OSINT hits with the local model (or the
   * deterministic fallback when no model answers).
   * @private
   */
  async _handleSummarize() {
    if (!this.osintService) {
      this._aiStatus.textContent = t('OSINT service not available.');
      return;
    }
    const caseId = this.caseManager.getActiveCaseId();
    if (!caseId) {
      this._aiStatus.textContent = t('Please create or select a case first.');
      return;
    }
    const hit = await this._latestCaseHit(caseId);
    if (!hit) {
      this._aiStatus.textContent = t('No OSINT hits for this case yet.');
      return;
    }
    this._setAiBusy(true);
    this._aiStatus.textContent = t('Working…');
    try {
      const summary = await this.osintService.summarizeHits({
        kind: 'phone',
        result: hit,
      });
      // Model brief or rule summary: data, rendered plainly.
      this._aiStatus.textContent = summary?.text ?? '';
    } catch (error) {
      this._aiStatus.textContent = t('Error: {message}', {
        message: error.message || 'Lookup failed',
      });
    } finally {
      this._setAiBusy(false);
    }
  }

  /**
   * Suggest next leads for the active case's OSINT hits as a chip row.
   * @private
   */
  async _handleSuggestLeads() {
    if (!this.osintService) {
      this._aiStatus.textContent = t('OSINT service not available.');
      return;
    }
    const caseId = this.caseManager.getActiveCaseId();
    if (!caseId) {
      this._aiStatus.textContent = t('Please create or select a case first.');
      return;
    }
    const hit = await this._latestCaseHit(caseId);
    if (!hit) {
      this._aiStatus.textContent = t('No OSINT hits for this case yet.');
      return;
    }
    this._setAiBusy(true);
    this._aiStatus.textContent = t('Working…');
    try {
      const leads = await this.osintService.suggestLeads({
        kind: 'phone',
        result: hit,
      });
      this._renderLeads(leads?.data?.leads ?? []);
      this._aiStatus.textContent = '';
    } catch (error) {
      this._aiStatus.textContent = t('Error: {message}', {
        message: error.message || 'Lookup failed',
      });
    } finally {
      this._setAiBusy(false);
    }
  }

  /**
   * Render suggested leads as kit chips (labels, not controls). One fragment
   * for the whole row: a render() per chip would replace the last one.
   * @param {string[]} leads
   * @private
   */
  _renderLeads(leads) {
    this._aiLeads.innerHTML = '';
    const chips = (Array.isArray(leads) ? leads : [])
      .filter((lead) => typeof lead === 'string' && lead.trim())
      .map((lead) => h(UiChip, null, () => lead.trim()));
    if (chips.length) render(h(Fragment, null, chips), this._aiLeads);
  }

  /**
   * Disable both AI buttons while a task runs.
   * @param {boolean} busy
   * @private
   */
  _setAiBusy(busy) {
    if (this._aiSummarizeBtn) this._aiSummarizeBtn.disabled = busy;
    if (this._aiLeadsBtn) this._aiLeadsBtn.disabled = busy;
  }

  mount(container) {
    container.appendChild(this._panel);

    // Tell PanelChrome to discover the new collapse button so disclosure works.
    this._panelChrome?.refresh();

    this._unsubscribe = this.caseManager.subscribe((state) => {
      this._render(state.cases, state.activeCaseId);
    });
  }

  _render(cases, activeCaseId) {
    // A deleted case's in-session lookup result is not summarized again.
    for (const caseId of this._lastPhoneResultByCase.keys()) {
      if (!cases.some((c) => c.id === caseId)) {
        this._lastPhoneResultByCase.delete(caseId);
      }
    }
    // Switching cases drops a previous case's status ("Found: …"), so the
    // line never shows another case's result.
    if (activeCaseId !== this._renderedActiveCaseId) {
      this._renderedActiveCaseId = activeCaseId;
      this._phoneStatusIsResult = false;
    }
    this._refreshPhoneHint(cases, activeCaseId);

    this._listContainer.innerHTML = '';
    if (!cases.length) {
      const empty = document.createElement('div');
      empty.className = 'case-list-empty';
      empty.style.padding = '4px 0';
      empty.style.fontSize = '11px';
      empty.style.fontStyle = 'italic';
      empty.style.color = '#8ab4c0';
      empty.textContent = t('No cases yet — create one to start investigating');
      this._listContainer.appendChild(empty);
      return;
    }
    for (const c of cases) {
      const item = document.createElement('div');
      item.className = 'case-item';
      if (c.id === activeCaseId) item.classList.add('active');
      item.style.padding = '4px 8px';
      item.style.borderRadius = '4px';
      item.style.display = 'flex';
      item.style.justifyContent = 'space-between';
      item.style.alignItems = 'center';
      item.style.gap = '6px';
      if (c.id === activeCaseId) {
        item.style.backgroundColor = '#397080';
      }

      item.style.cursor = 'pointer';
      const chooseCase = () => {
        this.onCaseSelected(c);
        // Dispatch event to show case details panel
        window.dispatchEvent(new CustomEvent('case:selected', { detail: c }));

        // Also populate phone number input field when case is selected
        this._populatePhoneNumber(c);
      };
      // A click anywhere on the row selects the case; the row's controls
      // stop propagation so they do not select twice.
      item.addEventListener('click', chooseCase);

      // One fragment for the row's two kit buttons: the select control — a
      // real button, so Enter and Space activate it and its accessible name
      // is the case name; the active row is marked with aria-current — and
      // the Delete button, on every row, not just the active one (its click
      // stops propagation, and the confirm/delete flow is unchanged). A
      // render() per button would replace the last one.
      render(
        h(
          Fragment,
          null,
          h(
            UiButton,
            {
              class: 'case-item-select',
              style: {
                flex: '1',
                minWidth: '0',
                textAlign: 'left',
                padding: '0',
                border: 'none',
                background: 'none',
                color: 'inherit',
                font: 'inherit',
                cursor: 'pointer',
              },
              'aria-current': c.id === activeCaseId ? 'true' : undefined,
              onClick: (e) => {
                e.stopPropagation(); // The row would otherwise select twice
                chooseCase();
              },
            },
            () => c.name,
          ),
          h(
            UiButton,
            {
              class: 'delete-case-btn',
              style: {
                padding: '2px 6px',
                backgroundColor: '#ff4d4d',
                color: '#fff',
                border: 'none',
                borderRadius: '3px',
                cursor: 'pointer',
                fontSize: '10px',
                marginLeft: '8px',
              },
              onClick: (e) => {
                e.stopPropagation(); // Prevent triggering case selection
                this._openDeleteDialog(c);
              },
            },
            () => t('Delete'),
          ),
        ),
        item,
      );

      this._listContainer.appendChild(item);
    }
  }

  /**
   * The phone section's hint line, off the "create first" copy once a case
   * exists: it only rewrites the line while the line still shows a hint,
   * never a lookup result or error.
   * @param {import('../../investigation/caseManager.js').Case[]} cases
   * @param {string | null} activeCaseId
   * @private
   */
  _refreshPhoneHint(cases, activeCaseId) {
    if (!this._phoneStatus || this._phoneStatusIsResult) return;
    if (!cases.length) {
      this._phoneStatus.textContent = t(
        'Create a case first, then enter a phone number to lookup',
      );
    } else if (activeCaseId) {
      this._phoneStatus.textContent = t('Enter a phone number to lookup');
    } else {
      this._phoneStatus.textContent = t('Select a case to run a lookup');
    }
    this._phoneStatus.style.color = '#8ab4c0';
  }

  /**
   * Populate phone number input field when a case is selected.
   * Currently clears the input; future work can extract phone numbers from annotations.
   * @param {Object} caseData - The selected case data
   */
  _populatePhoneNumber(caseData) {
    if (this._phoneInput && caseData) {
      this._phoneInput.value = '';
    }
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

  destroy() {
    this._unsubscribe?.();
    this._panel.remove();
    this._lifetime.destroy();
  }
}
