// src/ui/contextSurfaceBoot.test.mjs — the CONTEXT surface is not an empty
// shell: the shell presents the panel open at boot (PanelChrome discovers the
// rail panel's kit toggle and publishes its state), so the surface renders its
// content with no explicit show(); and at the view, the body paints while the
// chrome presents the panel open and stops while it presents it collapsed.
// Over happy-dom.
import '../testSupport/registerDom.mjs';
import '../testSupport/stubMgrs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { createApplication } from 'gods-eye-view/application';
import { mountApplicationViews } from './views/index.js';
import ContextView from './views/ContextView.vue';
import { StyleManager } from './applicationShell.js';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { shellServices } from '../testSupport/shellServices.mjs';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { applicationPinia } from './vueRuntime.js';

test('the CONTEXT surface renders its content once the shell presents the panel', async (t) => {
  localStorage.clear();
  document.body.replaceChildren();
  const host = document.createElement('div');
  host.className = 'gev-view';
  host.setAttribute('data-gev-view', 'context');
  document.body.append(host);
  const viewer = { scene: {} };
  const input = fakeInput(viewer);
  const noop = () => {};
  const { port } = fakeCameraPort({ pose: { height: 20_000_000 } });
  const unbind = bindRenderer(viewer, {
    camera: {
      ...port,
      setView: noop,
      cancelFlight: noop,
      flyToBounds: noop,
    },
    frame: { on: () => noop, requestRender: noop },
    globe: { weather: {} },
  });
  const app = createApplication({
    createScene: () => ({ viewer, operations: { surface: {} } }),
    createControls: async ({ scene, defer }) => {
      const styleManager = new StyleManager(scene.viewer, {
        services: shellServices(),
      });
      defer(() => styleManager.dispose());
      return { styleManager };
    },
    createData: noop,
    createTools: noop,
  });
  const stop = async () => {
    if (!host.isConnected) return;
    try {
      await app.destroy();
    } finally {
      mountApplicationViews(document, { omit: ['context'] });
      unbind();
      input.destroy();
    }
  };
  t.after(stop);
  await app.start();
  await new Promise((resolve) => setImmediate(resolve));
  await nextTick();

  const chrome = usePanelChromeStore(applicationPinia());
  assert.deepEqual(
    chrome.panels['global-context-panel'],
    { collapsed: false, auto: null },
    'the shell presents the context panel open at boot',
  );
  assert.ok(
    document.getElementById('global-context-panel'),
    'the context panel rendered',
  );
  assert.ok(
    document.getElementById('context-body'),
    'the panel body rendered once presented',
  );
  const view = document.querySelector('.view-context');
  assert.ok(view, 'the context surface rendered inside the panel');
  assert.match(
    view.textContent,
    /Globe view|No layers on/,
    'the surface shows its headline content',
  );
  await stop();
});

test('the surface paints while the chrome presents the panel open', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  app.mount(host);
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  t.after(() => {
    chrome.detach(owner);
    app.unmount();
    document.body.replaceChildren();
  });
  await nextTick();

  // Absent from the store, the box keeps its markup and paints no body; the
  // chrome presenting it open is what paints the surface.
  assert.equal(chrome.panels['global-context-panel'], undefined);
  assert.equal(
    document.getElementById('context-body'),
    null,
    'unpresented, the body has not painted',
  );
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  await nextTick();
  assert.ok(
    document.getElementById('context-body'),
    'presented open, the body paints',
  );
  assert.ok(
    document.querySelector('.view-context'),
    'the context surface renders inside it',
  );
  chrome.publish(owner, 'global-context-panel', { collapsed: true });
  await nextTick();
  assert.equal(
    document.getElementById('context-body'),
    null,
    'presented collapsed, the body stops painting',
  );
});