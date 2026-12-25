import { createAssetDirectorySource } from '../director/packs/source.js';
import { createApplicationTools } from '../app/tools.js';
import { startStandaloneChrome } from './startupChrome.js';
import { loadToolCatalog, loadWorkflowCatalog } from './toolCatalog.js';

/**
 * The voice provider default while nothing is stored: 'local' when the dev
 * server reports no cloud voice key, null otherwise (the traditional default
 * stands). The setup status is loopback-only; its absence (a production
 * build, a LAN visitor) means "unknown", never "configured".
 * @returns {Promise<string | null>}
 */
async function defaultVoiceProvider() {
  try {
    const response = await fetch('/api/setup/status', { cache: 'no-store' });
    if (!response.ok) return null;
    const status = await response.json();
    const cloudConfigured = (status?.keys ?? []).some(
      (key) => (key.id === 'openai' || key.id === 'gemini') && key.set === true,
    );
    return cloudConfigured ? null : 'local';
  } catch {
    return null;
  }
}

export function createStandaloneTools(options) {
  return createApplicationTools({
    startChrome: startStandaloneChrome,
    sceneDataPacks: {
      sources: {
        assets: createAssetDirectorySource({
          // A panel names the app's address; see src/tools/globePanel.js.
          baseUrl: new URL(
            '/scene-assets/',
            globalThis.GEV_APP_BASE_URL ?? document.baseURI,
          ).href,
        }),
      },
    },
    workflowCatalog: loadWorkflowCatalog,
    ...options,
    voice: {
      supportedProviders: ['local', 'openai', 'gemini'],
      panel: true,
      toolCatalog: loadToolCatalog,
      // Local-first default: with no cloud key configured, the voice
      // provider defaults to the local runtime (localSession.js).
      resolveDefaultProvider: defaultVoiceProvider,
      ...options?.voice,
    },
  });
}
