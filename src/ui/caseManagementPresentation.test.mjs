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
function mountPresentation(t, { saved = [], savedFindings = [] } = {}) {
  const caseManager = new CaseManager();
  const osintService = {
    getPhoneOSINTForCase: async () => saved,
    getInvestigationsForCase: async (caseId) =>
      savedFindings.filter((entry) => entry.caseId === caseId),
  };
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

// ── The b7d4fe5df re-display extended: saved investigation findings ───────────

/** A saved investigation annotation shaped as the service stores it. */
function savedInvestigation(caseId, overrides = {}) {
  return {
    annotationId: 'ann-inv-1',
    caseId,
    source: 'osint',
    isPersistent: true,
    metadata: {
      type: 'osint_investigation',
      kind: 'email',
      handler: 'email',
      input: 'casey@example.com',
      timestamp: '2026-12-25T00:00:00.000Z',
      findings: [
        { label: 'Email', value: 'casey@example.com' },
        {
          label: 'HaveIBeenPwned — breach exposure',
          value: '1 breach(es): Adobe',
        },
        {
          label: 'Free-source limits',
          value:
            'Phone-number-to-owner-name and social-account-existence are NOT reliably achievable from free sources.',
        },
      ],
      correlation: {
        nodes: [
          { id: 'n1', kind: 'email', label: 'casey@example.com' },
          { id: 'n2', kind: 'person', label: 'Casey Morgan' },
        ],
        edges: [],
        pivots: [],
        caseMatches: [],
      },
      freeSource: true,
      ...overrides,
    },
  };
}

test('selecting a case re-displays its saved investigation findings, source-labelled', async (t) => {
  const { presentation, caseManager } = mountPresentation(t);
  const findingsCase = caseManager.createCase('Findings case');
  const savedFindings = [savedInvestigation(findingsCase.id)];
  // Re-mount is not how the fixture works: give the stub the saved rows.
  presentation.osintService.getInvestigationsForCase = async (caseId) =>
    savedFindings.filter((entry) => entry.caseId === caseId);

  const panel = presentation.panel;
  panel._listContainer
    .querySelector('.case-item .case-item-select')
    .click();
  await flushResults();

  const container = panel._panel.querySelector('.phone-lookup-results');
  assert.ok(container, 'the results container rendered');
  const text = container.textContent;
  assert.ok(
    text.includes(translate('Saved findings')),
    'the saved-findings heading renders',
  );
  assert.ok(text.includes('casey@example.com'), 'the input re-displays');
  assert.ok(
    text.includes('HaveIBeenPwned — breach exposure'),
    'the free-source row re-displays, source-labelled',
  );
  assert.ok(
    text.includes('Free-source limits'),
    'the honest limits row re-displays with the findings',
  );
  assert.ok(
    text.includes(translate('Entities')),
    'the correlation counts re-display',
  );
  // Banned-claim honesty: the re-display claims nothing beyond the stored
  // rows — no identity, no account existence.
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(!text.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test("one case's saved findings never stand under another's", async (t) => {
  const { presentation, caseManager } = mountPresentation(t);
  const findingsCase = caseManager.createCase('Findings case');
  const otherCase = caseManager.createCase('Other case');
  const savedFindings = [savedInvestigation(findingsCase.id)];
  presentation.osintService.getInvestigationsForCase = async (caseId) =>
    savedFindings.filter((entry) => entry.caseId === caseId);

  const panel = presentation.panel;
  const rowOf = (name) =>
    [...panel._listContainer.querySelectorAll('.case-item')].find(
      (row) =>
        row.querySelector('.case-item-select')?.textContent === name,
    );

  // Select the case WITHOUT the saved findings: nothing re-displays.
  rowOf('Other case').querySelector('.case-item-select').click();
  await flushResults();
  const container = panel._panel.querySelector('.phone-lookup-results');
  assert.ok(container);
  assert.ok(
    !container.textContent.includes(translate('Saved findings')),
    "the other case shows no saved findings of the first case's",
  );

  // Selecting the findings case re-displays them.
  rowOf('Findings case').querySelector('.case-item-select').click();
  await flushResults();
  assert.ok(
    container.textContent.includes(translate('Saved findings')),
    'the findings case shows its own saved findings',
  );
  assert.equal(caseManager.getActiveCaseId(), findingsCase.id);
});
