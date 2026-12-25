import { CaseManagementPanel } from './caseManagementPanel.js';
import { t } from '../i18n/index.js';
import { governorRequestRender } from '../renderGovernor.js';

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

    // Fetch phone OSINT data for this case
    this.osintService
      .getPhoneOSINTForCase(caseData.id)
      .then((phoneOSINTData) => {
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
