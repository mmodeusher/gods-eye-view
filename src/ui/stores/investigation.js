import { defineStore } from 'pinia';
import { presented } from './presented.js';

/**
 * AI investigation workbench as its view renders it. The workbench owner
 * (src/ui/investigationWorkbench.js) publishes its snapshots here and
 * connects itself as the controls; the view renders `view` and sends clicks
 * and typing to the connected owner, mirroring the Provider Settings store.
 */
export const useInvestigationStore = defineStore('gev-investigation', () => {
  /** The presented workbench; null until the owner first publishes. */
  const [view, publish] = presented();

  /** The workbench owner the controls call, or null while none is wired. */
  const [owner, connect] = presented();

  return { view, publish, owner, connect };
});
