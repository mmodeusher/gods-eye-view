import SceneChromeView from './SceneChromeView.vue';
import {
  CORE_APPLICATION_VIEWS,
  mountApplicationViews as mountCoreViews,
} from './mount.js';
import InvestigationWorkbenchView from './InvestigationWorkbenchView.vue';

/**
 * Application views by name, with the default `SceneChromeView` (including the
 * default `Omnibar`) bound to `scene-chrome`. A page places each one with a
 * host element, `<div class="gev-view" data-gev-view="NAME"></div>`
 * (`display: contents`), where the view's markup belongs.
 */
export const APPLICATION_VIEWS = Object.freeze({
  ...CORE_APPLICATION_VIEWS,
  'scene-chrome': SceneChromeView,
  'investigation-workbench': InvestigationWorkbenchView,
});

/**
 * Render every application view into its host using `APPLICATION_VIEWS` by
 * default. Optional `views` overrides or extends individual view components.
 * @param {Document} [doc] Page document.
 * @param {{omit?: string[], props?: Object<string, object>, views?: Object<string, object>}} [options]
 */
export function mountApplicationViews(
  doc = globalThis.document,
  { omit = [], props = {}, views = null, provide = null } = {},
) {
  return mountCoreViews(doc, {
    omit,
    props,
    views: views ? { ...APPLICATION_VIEWS, ...views } : APPLICATION_VIEWS,
    provide,
  });
}
