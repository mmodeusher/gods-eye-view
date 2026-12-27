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
import { AnnotationPersistence } from '../investigation/annotationPersistence.js';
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

// ── The manual correlation review + the false-positive remove control ──────────

/** A saved finding carrying the gate's case matches, as the service stores it. */
function savedWithMatches(caseId, matches) {
  const entry = savedInvestigation(caseId);
  entry.metadata.caseCorrelation = {
    threshold: 'any',
    outcome: 'saved-correlated',
    caseHasData: true,
    reason:
      "The engine found an evidence-backed correlation with the case's stored data — the finding saved with its evidence.",
    matches,
  };
  return entry;
}

test('a saved finding exposes its correlations for inspection', async (t) => {
  const { presentation, caseManager } = mountPresentation(t);
  const findingsCase = caseManager.createCase('Findings case');
  const match = {
    caseId: findingsCase.id,
    caseName: 'Findings case',
    annotationId: 'ann-1',
    kind: 'phone',
    label: '+13184697461',
    matchField: 'metadata.phoneNumber',
    matchedValue: '3184697461',
    matchType: 'exact',
    score: 1,
    confidence: 'high',
    reason: 'Identical phone in the case annotation',
    evidence: [
      { source: 'input', field: 'parsed.e164', value: '+13184697461' },
      {
        source: `${findingsCase.id}:ann-1`,
        field: 'metadata.phoneNumber',
        value: '3184697461',
      },
    ],
  };
  const savedFindings = [savedWithMatches(findingsCase.id, [match])];
  presentation.osintService.getInvestigationsForCase = async (caseId) =>
    savedFindings.filter((entry) => entry.caseId === caseId);

  const panel = presentation.panel;
  panel._listContainer
    .querySelector('.case-item .case-item-select')
    .click();
  await flushResults();

  const container = panel._panel.querySelector('.phone-lookup-results');
  const reviewBtn = container.querySelector(
    '.case-saved-finding__review-btn',
  );
  assert.ok(reviewBtn, 'the review control renders');
  assert.equal(
    reviewBtn.textContent.trim(),
    translate('Review correlations'),
    'the control is labelled',
  );

  // Before opening: the stored correlations are not dressed up on screen.
  assert.ok(
    !container.textContent.includes(
      translate('Stored case correlations'),
    ),
    'the review is closed by default',
  );

  reviewBtn.click();
  await flushResults();
  const text = container.textContent;
  assert.ok(
    text.includes(translate('Stored case correlations')),
    'opening the review draws the stored case correlations',
  );
  assert.ok(text.includes('high'), 'the confidence tier shows');
  assert.ok(
    text.includes('Identical phone in the case annotation'),
    'the match reason shows as data',
  );
  assert.ok(
    text.includes('3184697461'),
    'the evidence the match compared shows',
  );
  // Banned-claim honesty: the review claims nothing beyond the stored rows.
  for (const banned of [
    'account confirmed',
    'identity confirmed',
    'is the same person',
    'account found',
  ]) {
    assert.ok(!text.includes(banned), `invented claim leaked: ${banned}`);
  }
});

test('a saved finding with no stored correlations says so honestly', async (t) => {
  const { presentation, caseManager } = mountPresentation(t);
  const findingsCase = caseManager.createCase('Findings case');
  // A finding whose metadata carries no caseCorrelation and no graph edges.
  const bare = savedInvestigation(findingsCase.id);
  bare.metadata.correlation = { nodes: [], edges: [], pivots: [] };
  presentation.osintService.getInvestigationsForCase = async (caseId) =>
    [bare].filter((entry) => entry.caseId === caseId);

  const panel = presentation.panel;
  panel._listContainer
    .querySelector('.case-item .case-item-select')
    .click();
  await flushResults();

  const container = panel._panel.querySelector('.phone-lookup-results');
  container.querySelector('.case-saved-finding__review-btn').click();
  await flushResults();
  assert.ok(
    container.textContent.includes(
      translate('No case correlations stored with this finding'),
    ),
    'the honest empty state stands in place of a claim',
  );
});

test('removing a saved finding unlinks it, deletes its row, and spares other cases', async (t) => {
  const caseManager = new CaseManager();
  const annotationPersistence = new AnnotationPersistence(caseManager);
  const findingsCase = caseManager.createCase('Findings case');
  const otherCase = caseManager.createCase('Other case');

  // One finding in each case, linked to its case.
  annotationPersistence.persist('ann-1', {
    caseId: findingsCase.id,
    source: 'osint',
    metadata: {
      type: 'osint_investigation',
      kind: 'phone',
      input: '3184697461',
      findings: [{ label: 'Number', value: '3184697461' }],
    },
    isPersistent: true,
  });
  caseManager.addAnnotationToCase(findingsCase.id, 'ann-1');
  annotationPersistence.persist('ann-2', {
    caseId: otherCase.id,
    source: 'osint',
    metadata: {
      type: 'osint_investigation',
      kind: 'email',
      input: 'casey@example.com',
      findings: [],
    },
    isPersistent: true,
  });
  caseManager.addAnnotationToCase(otherCase.id, 'ann-2');

  // The service reads the case's saved findings back from the real store.
  const osintService = {
    getPhoneOSINTForCase: async () => [],
    getInvestigationsForCase: async (caseId) => {
      const out = [];
      for (const [annotationId, extension] of annotationPersistence
        .getAll()
        .entries()) {
        if (
          extension.caseId === caseId &&
          extension.metadata?.type === 'osint_investigation'
        ) {
          out.push({ annotationId, ...extension });
        }
      }
      return out;
    },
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

  const panel = presentation.panel;
  panel._listContainer
    .querySelector('.case-item .case-item-select')
    .click();
  await flushResults();

  const container = panel._panel.querySelector('.phone-lookup-results');
  const removeBtn = container.querySelector(
    '.case-saved-finding__remove-btn',
  );
  assert.ok(removeBtn, 'the remove control renders');

  removeBtn.click();
  // The confirmation states exactly what removal does (verified against
  // caseManager/annotationPersistence), honestly.
  const dialog = panel._dialogHost;
  assert.ok(
    dialog.textContent.includes(
      translate(
        'This unlinks the finding from the case and deletes its stored annotation. The workbench result stays on screen until you reload, and other cases are untouched.',
      ),
    ),
    'the dialog states the removal semantics truthfully',
  );

  dialog.querySelector('.case-dialog-confirm').click();

  // The membership unlink + stored-annotation deletion (verified semantics).
  assert.equal(
    caseManager.getCase(findingsCase.id).annotationIds.includes('ann-1'),
    false,
    'the finding is unlinked from its case',
  );
  assert.equal(
    annotationPersistence.get('ann-1'),
    undefined,
    'the stored annotation row is deleted',
  );
  // Other cases are untouched.
  assert.equal(
    caseManager.getCase(otherCase.id).annotationIds.includes('ann-2'),
    true,
    'the other case keeps its membership',
  );
  assert.ok(annotationPersistence.get('ann-2'), 'the other row is kept');

  // The re-display re-fetched: the removed finding is gone from the panel,
  // and with nothing saved the case honestly draws no saved-findings section.
  await flushResults();
  assert.ok(
    !container.textContent.includes('3184697461'),
    'the removed finding no longer re-displays',
  );
  assert.ok(
    !container.textContent.includes(translate('Saved findings')),
    'with nothing saved, no saved-findings section stands',
  );
});
