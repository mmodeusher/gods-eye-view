// src/ui/osintPanelCollapse.test.mjs — the OSINT panels mount into their
// rails after the panel chrome initialized (src/app/tools.js mounts them once
// the shell exists). Their collapse toggles must still reach PanelChrome, and
// their roots must draw the presented state, so a click collapses and expands
// the panel: the case-management panel (left stack), the annotation-metadata
// panel (right rail) and the workbench's rail panel.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from 'vue';
import { applicationPinia } from './vueRuntime.js';
import { applicationI18n } from './i18n.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { PanelChrome } from './panelChrome.js';
import { CaseManager } from '../investigation/caseManager.js';
import { CaseManagementPanel } from './caseManagementPanel.js';
import { AnnotationMetadataPanel } from './annotationMetadataPanel.js';
import InvestigationWorkbenchView from './views/InvestigationWorkbenchView.vue';

/** A PanelChrome over the page's pinia, as the application shell builds it. */
function chromeFixture(t) {
  const chrome = new PanelChrome({
    elements: {},
    operations: { _showToast() {} },
    readHud: () => ({ visible: false, getVariant: () => null }),
    readCockpit: () => null,
    readShareLinks: () => null,
    readInitialShare: () => null,
    readScrollRestoreOwner: () => null,
    readDisplayScrollTop: () => 0,
  });
  t.after(() => chrome.destroy());
  return { store: usePanelChromeStore(applicationPinia()), chrome };
}

test('the case panel registered after chrome init collapses and expands', (t) => {
  localStorage.clear();
  document.body.innerHTML = '<div id="left-panel-stack"></div>';
  const { chrome } = chromeFixture(t);
  const panel = new CaseManagementPanel({
    caseManager: new CaseManager(),
    onCaseSelected() {},
    panelChrome: chrome,
  });
  t.after(() => panel.destroy());
  // The chrome initialized before this mount; mounting re-scans it.
  panel.mount(document.getElementById('left-panel-stack'));

  assert.ok(
    chrome._disclosurePanelIds?.has('case-management-panel'),
    'the disclosure set includes the case panel after its late mount',
  );
  const button = panel._collapseBtn;
  assert.ok(button, 'the panel drew its collapse button');
  assert.equal(
    button.getAttribute('data-collapse-target'),
    'case-management-panel',
  );

  button.click();
  assert.ok(
    panel._panel.classList.contains('collapsed'),
    'a click on the toggle collapses the panel',
  );
  assert.equal(
    button.getAttribute('aria-expanded'),
    'false',
    'the toggle reports the collapsed state',
  );

  button.click();
  assert.ok(
    !panel._panel.classList.contains('collapsed'),
    'a second click expands it again',
  );
  assert.equal(
    button.getAttribute('aria-expanded'),
    'true',
    'the toggle reports the expanded state',
  );
});

test('the annotation panel registered after chrome init collapses and expands', (t) => {
  localStorage.clear();
  document.body.innerHTML = '<aside id="right-context-rail"></aside>';
  const { chrome } = chromeFixture(t);
  const panel = new AnnotationMetadataPanel({
    caseManager: new CaseManager(),
    onMetadataChanged() {},
    panelChrome: chrome,
  });
  t.after(() => panel.destroy());
  panel.mount(document.getElementById('right-context-rail'));

  assert.ok(
    chrome._disclosurePanelIds?.has('annotation-metadata-panel'),
    'the disclosure set includes the annotation panel after its late mount',
  );
  const button = panel._collapseBtn;
  assert.ok(button, 'the panel drew its collapse button');

  // The panel starts collapsed in its markup; a click expands it...
  button.click();
  assert.ok(
    !panel._panel.classList.contains('collapsed'),
    'a click on the toggle expands the panel',
  );
  // ...and the next click collapses it again.
  button.click();
  assert.ok(
    panel._panel.classList.contains('collapsed'),
    'a second click collapses it again',
  );
});

test('the workbench rail panel collapses and expands after the chrome init', (t) => {
  localStorage.clear();
  document.body.innerHTML = '<div id="left-panel-stack"></div>';
  // The page mounts its views before the shell builds the chrome, as
  // src/standalone/application.js does: the workbench teleports its RailPanel
  // into the left stack, and the chrome's first scan finds its button.
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(InvestigationWorkbenchView)
    .use(applicationPinia())
    .use(applicationI18n());
  app.mount(host);
  t.after(() => app.unmount());

  const { chrome } = chromeFixture(t);
  chrome.refresh();

  const panel = document.getElementById('investigation-workbench-panel');
  assert.ok(panel, 'the workbench teleported into the left stack');
  assert.ok(
    chrome._disclosurePanelIds?.has('investigation-workbench-panel'),
    'the disclosure set includes the workbench panel',
  );
  const button = panel.querySelector('.panel-collapse-btn');
  assert.ok(button, 'the rail panel drew its collapse button');

  // It starts collapsed; a click expands it...
  button.click();
  assert.ok(
    !panel.classList.contains('collapsed'),
    'a click on the toggle expands the panel',
  );
  // ...and the next click collapses it again.
  button.click();
  assert.ok(
    panel.classList.contains('collapsed'),
    'a second click collapses it again',
  );
});