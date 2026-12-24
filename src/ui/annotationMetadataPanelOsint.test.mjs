// src/ui/annotationMetadataPanelOsint.test.mjs — the DETAILS panel's OSINT
// results section: it is part of the panel, and setOSINTResults writes the
// inner results container, never the section whose header it would wipe
// (the audit's G2b).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { t as translate } from '../i18n/index.js';
import { CaseManager } from '../investigation/caseManager.js';
import { AnnotationMetadataPanel } from './annotationMetadataPanel.js';

/** Mounts the DETAILS panel into a fresh host, as src/app/tools.js does. */
function mountPanel(t) {
  localStorage.clear();
  const panel = new AnnotationMetadataPanel({
    caseManager: new CaseManager(),
    onMetadataChanged() {},
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  panel.mount(host);
  t.after(() => {
    panel.destroy();
    host.remove();
  });
  return panel;
}

test('the OSINT results section is mounted with its own container', (t) => {
  const panel = mountPanel(t);
  const section = panel._panel.querySelector('.osint-results-section');
  assert.ok(section, 'the section is in the panel');
  assert.equal(
    panel._osintResultsContainer,
    section.querySelector('.osint-results-container'),
    'the field is the inner container, not the section',
  );
});

test('setOSINTResults writes the inner container and keeps the header', (t) => {
  const panel = mountPanel(t);
  panel.setOSINTResults({
    success: true,
    parsed: { national: '214-555-1234' },
    geolocation: { city: 'Dallas', state: 'TX' },
  });

  const section = panel._panel.querySelector('.osint-results-section');
  assert.ok(
    section.querySelector('.osint-results-title'),
    'the section header survived the write',
  );
  assert.equal(
    section.querySelector('.osint-results-title').textContent,
    translate('OSINT Results'),
  );
  assert.match(
    panel._osintResultsContainer.innerHTML,
    /214-555-1234/,
    'the result rendered into the inner container',
  );
});

test('an absent result shows the no-data line in the inner container', (t) => {
  const panel = mountPanel(t);
  panel.setOSINTResults(null);
  assert.equal(
    panel._osintResultsContainer.textContent,
    translate('No OSINT data available'),
  );
});
