import { createSparrowMapLayer } from '../../layers/sparrowMap/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';
import { isPointerFree } from '../../data/inputOwnership.js';

/** Wire the SparrowMap volunteer camera-network layer into the app catalog. */
export function createApplicationSparrowMap(options) {
  return createSparrowMapLayer({
    overlayHost,
    picking,
    pointer: { isPointerFree },
    ...options,
  });
}
