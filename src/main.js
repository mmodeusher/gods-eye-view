import { createStandaloneApplication } from './standalone/application.js';
import { startPageLocale } from './i18n/page.js';
import { describeError } from './app/errors.js';
import { t } from './i18n/index.js';
import { PHOTON_SETTING as photonSetting } from './search/photonSetting.js';

// DIAGNOSTIC: Log environment variables before app creation
console.log('[AppStartup] Environment check:', {
  GOOGLE_MAPS_API_KEY: import.meta.env.GOOGLE_MAPS_API_KEY
    ? '(set)'
    : '(undefined)',
  CESIUM_ION_TOKEN: import.meta.env.CESIUM_ION_TOKEN ? '(set)' : '(undefined)',
  DEV: import.meta.env.DEV,
});

// DIAGNOSTIC: Verify loading screen exists
const loadingScreen = document.getElementById('loading-screen');
console.log(
  '[AppStartup] Loading screen element:',
  loadingScreen ? 'found' : 'MISSING',
);
if (loadingScreen) {
  const loaderStatus = loadingScreen.querySelector('.loader-status');
  console.log(
    '[AppStartup] Loader status element:',
    loaderStatus ? 'found' : 'MISSING',
  );
}

// The page's language loads before any view renders: its catalog, then the
// application that renders in it.
const application = startPageLocale(document).then(() =>
  createStandaloneApplication({
    googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
    cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
    geospatial:
      photonSetting === undefined
        ? {}
        : { endpoints: { photon: photonSetting } },
    allowQaRegistration: import.meta.env.DEV,
  }),
);

application
  .then((app) => app.start())
  .catch((error) => {
    console.error("God's Eye View initialization failed:", error);
    const loaderStatus = document.querySelector(
      '#loading-screen .loader-status',
    );
    loaderStatus.textContent = t('Error: {message}', {
      message: describeError(error),
    });
    loaderStatus.style.color = '#ff4444';
  });
