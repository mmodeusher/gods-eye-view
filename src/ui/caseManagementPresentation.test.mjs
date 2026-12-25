// src/ui/caseManagementPresentation.test.mjs — the case:selected re-display
// path: selecting a case draws its saved phone lookup results into the panel.
// The container used to be inserted into the panel root against a sibling of
// the content wrapper, which threw and left the results never appearing; the
// placement and the saved-carrier field are pinned here.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { t as translate } from '../i18n/index.js';
import { CaseManager } from '../investigation/caseManager.js';
import { CaseManagementPresentation } from './caseManagementPresentation.js';

/** A presentation over a case manager with a stub OSINT service. */
function mountPresentation(t, { saved = [] } = {}) {
  const caseManager = new CaseManager();
  const osintService = { getPhoneOSINTForCase: async () => saved };
  const presentation = new CaseManagementPresentation(caseManager, {
    onCaseSelected: (c) => caseManager.setActiveCase(c.id),
    osintService,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  presentation.mount(host);
  t.after(() => {
    presentation.destroy();
    host.remove();
  });
  return { presentation, caseManager };
}

/** Let the container's queued saved-hits fetch render. */
const flushResults = () => new Promise((resolve) => setTimeout(resolve, 0));

test('selecting a case draws its saved phone lookup results', async (t) => {
  const saved = [
    {
      annotationId: 'ann-1',
      metadata: {
        type: 'phone_osint',
        phoneNumber: '3184697461',
        parsed: { national: '(318) 469-7461' },
        geolocation: { city: 'Shreveport', state: 'LA' },
        carrier: { type: 'mobile' },
        timestamp: '2026-12-25T00:00:00.000Z',
      },
    },
  ];
  const { presentation, caseManager } = mountPresentation(t, { saved });

  const caseA = caseManager.createCase('Case A');
  const panel = presentation.panel;
  const row = [...panel._listContainer.querySelectorAll('.case-item')].find(
    (item) =>
      item.querySelector('.case-item-select')?.textContent === 'Case A',
  );
  row.querySelector('.case-item-select').click();
  await flushResults();

  const container = panel._panel.querySelector('.phone-lookup-results');
  assert.ok(container, 'the results container rendered');
  assert.equal(container.style.display, 'block', 'it is shown, not hidden');
  assert.equal(
    container.parentNode,
    panel._panel.querySelector('.phone-osint-section').parentNode,
    'it sits beside the phone section, inside the content wrapper',
  );
  const text = container.textContent;
  assert.ok(text.includes('3184697461'), 'the saved number is shown');
  assert.ok(text.includes('Shreveport, LA'), 'the saved location is shown');
  assert.ok(
    text.includes('mobile'),
    'the saved carrier estimate is shown (the stored field is its type)',
  );
  assert.equal(caseManager.getActiveCaseId(), caseA.id);
});

test('a case with no saved results says so plainly', async (t) => {
  const { presentation, caseManager } = mountPresentation(t);

  caseManager.createCase('Empty case');
  const panel = presentation.panel;
  panel._listContainer
    .querySelector('.case-item .case-item-select')
    .click();
  await flushResults();

  const container = panel._panel.querySelector('.phone-lookup-results');
  assert.ok(container, 'the results container rendered');
  assert.ok(
    container.textContent.includes(
      translate('No phone lookup data yet — enter a number and click Lookup'),
    ),
    'the empty case is told plainly there is no data yet',
  );
});
