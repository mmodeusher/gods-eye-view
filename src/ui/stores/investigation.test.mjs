// src/ui/stores/investigation.test.mjs — the investigation store holds the
// workbench's presented snapshot and the owner the view's controls call; a
// later connect replaces the earlier owner.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';

import { useInvestigationStore } from './investigation.js';

test('the store holds the presented workbench and its connected owner', () => {
  const pinia = createPinia();
  const store = useInvestigationStore(pinia);
  assert.equal(store.view, null);
  assert.equal(store.owner, null);

  const view = { aiStatus: { status: 'absent', models: [] } };
  store.publish(view);
  assert.equal(store.view, view);

  const owner = { investigate: () => 'ran' };
  store.connect(owner);
  assert.equal(store.owner, owner);

  // A newer owner replaces the earlier one.
  const replacement = { investigate: () => 'newer' };
  store.connect(replacement);
  assert.equal(store.owner, replacement);

  // Disconnecting publishes null, leaving the last snapshot in place.
  store.connect(null);
  assert.equal(store.owner, null);
  assert.equal(store.view, view);
});