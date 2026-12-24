/**
 * @typedef {import('./types.js').Case} Case
 * @typedef {import('./types.js').OSINTAnnotationExtension} OSINTAnnotationExtension
 */

import { CaseManager } from './caseManager.js';

/**
 * AnnotationPersistence manages the synchronization between the
 * AnnotationEngine and persistent storage (localStorage).
 */
export class AnnotationPersistence {
  /** @type {string} */
  #STORAGE_KEY = 'gev_osint_annotations';
  /** @type {Map<string, import('./types.js').OSINTAnnotationExtension>} */
  #persistentAnnotations = new Map();

  /**
   * @param {CaseManager} [caseManager]
   */
  constructor(caseManager) {
    this.#loadFromStorage();
    // Membership cleanup: a deleted case removes its annotation rows instead
    // of leaving them orphaned with a dangling caseId, and an annotation
    // detached from a case loses its row. The constructor argument is the
    // handle that registers the cleanup — it is not kept as a field (the old
    // stored #caseManager was dead weight).
    caseManager?.onMembershipChange?.((event) =>
      this.#onMembershipChange(event),
    );
  }

  /**
   * Persists an annotation's OSINT metadata and persistence flag.
   * @param {string} annotationId
   * @param {import('./types.js').OSINTAnnotationExtension} extension
   */
  persist(annotationId, extension) {
    this.#persistentAnnotations.set(annotationId, extension);
    this.#saveToStorage();
  }

  /**
   * Removes an annotation from persistence.
   * @param {string} annotationId
   */
  remove(annotationId) {
    this.#persistentAnnotations.delete(annotationId);
    this.#saveToStorage();
  }

  /**
   * Retrieves the extension for an annotation.
   * @param {string} annotationId
   * @returns {import('./types.js').OSINTAnnotationExtension | undefined}
   */
  get(annotationId) {
    return this.#persistentAnnotations.get(annotationId);
  }

  /**
   * Returns all persisted annotations.
   * @returns {Map<string, import('./types.js').OSINTAnnotationExtension>}
   */
  getAll() {
    return this.#persistentAnnotations;
  }

  /**
   * Mirrors a case-membership change from the CaseManager: a deleted case
   * takes its annotation rows with it; an annotation detached from a case
   * loses its row. Rows without a caseId are never touched.
   * @param {{ type: string, caseId?: string, annotationId?: string }} event
   */
  #onMembershipChange(event) {
    if (event?.type === 'caseDeleted') {
      let changed = false;
      for (const [id, extension] of this.#persistentAnnotations) {
        if (extension.caseId === event.caseId) {
          this.#persistentAnnotations.delete(id);
          changed = true;
        }
      }
      if (changed) this.#saveToStorage();
    } else if (event?.type === 'annotationDetached') {
      if (this.#persistentAnnotations.delete(event.annotationId)) {
        this.#saveToStorage();
      }
    }
  }

  #saveToStorage() {
    try {
      const data = JSON.stringify(
        Array.from(this.#persistentAnnotations.entries()),
      );
      localStorage.setItem(this.#STORAGE_KEY, data);
    } catch (e) {
      console.error('[AnnotationPersistence] Failed to save:', e);
    }
  }

  #loadFromStorage() {
    try {
      const data = localStorage.getItem(this.#STORAGE_KEY);
      if (!data) return;
      this.#persistentAnnotations = new Map(JSON.parse(data));
    } catch (e) {
      console.error('[AnnotationPersistence] Failed to load:', e);
      this.#persistentAnnotations = new Map();
    }
  }
}
