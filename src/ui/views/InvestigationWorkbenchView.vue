<script setup>
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import RailPanel from '../rail/RailPanel.vue';
import UiBadge from '../kit/UiBadge.vue';
import UiButton from '../kit/UiButton.vue';
import UiChip from '../kit/UiChip.vue';
import UiEmpty from '../kit/UiEmpty.vue';
import { useInvestigationStore } from '../stores/investigation.js';

// The presence labels are msg() English stored here and worded with t() at
// render (docs/I18N.md); the statuses come from aiStatus.js's probe.
const AI_STATUS_LABELS = {
  present: msg('Local model ready'),
  absent: msg('No local model found'),
  unknown: msg('Local model status unknown'),
};

const investigation = useInvestigationStore();
const { view, owner } = storeToRefs(investigation);

/** The chat strip's own draft; sent turns live in the owner. */
const chatDraft = ref('');

const aiStatus = computed(() => view.value?.aiStatus?.status ?? 'unknown');
const statusLabel = computed(
  () => t(AI_STATUS_LABELS[aiStatus.value] ?? AI_STATUS_LABELS.unknown),
);
const statusTone = computed(() =>
  aiStatus.value === 'present'
    ? 'ok'
    : aiStatus.value === 'absent'
      ? 'warn'
      : 'neutral',
);
const models = computed(() => view.value?.aiStatus?.models ?? []);
/** The configured model name, published beside the listing (owner). */
const model = computed(() => view.value?.aiStatus?.model ?? null);
/** The listing's size, worded with tn() ("10 models"), never the raw list. */
const modelCount = computed(() =>
  tn(models.value.length, '{count} model', '{count} models', {
    count: formatNumber(models.value.length),
  }),
);
const results = computed(() => view.value?.results ?? []);
const turns = computed(() => view.value?.turns ?? []);
const busy = computed(
  () => Boolean(view.value?.investigating || view.value?.chatting),
);
const kind = computed(() => view.value?.kind ?? null);
const draft = computed(() => view.value?.draft ?? '');

function onDraftInput(event) {
  owner.value?.setDraft(event.target.value);
}

function runInvestigate() {
  if (!owner.value || busy.value || !draft.value.trim()) return;
  owner.value.investigate(draft.value);
}

function onChatInput(event) {
  chatDraft.value = event.target.value;
}

function sendChat() {
  const text = chatDraft.value.trim();
  if (!owner.value || busy.value || !text) return;
  chatDraft.value = '';
  owner.value.sendChat(text);
}
</script>

<template>
  <!-- The workbench is a left-stack panel: PanelChrome finds its collapse
       button here, and the panel store follows its disclosure. -->
  <Teleport to="#left-panel-stack">
    <RailPanel
      id="investigation-workbench-panel"
      start-collapsed
      scroll
      :title="t('AI WORKBENCH')"
    >
      <div class="workbench-status">
        <UiBadge :tone="statusTone">{{ statusLabel }}</UiBadge>
        <!-- The configured model, shown by name; the listing's size as a
             count chip. The heretic-filtered list itself is data, never
             rendered as body text (docs/I18N.md). -->
        <span v-if="model" class="workbench-status__model">{{ model }}</span>
        <UiBadge
          v-if="models.length"
          class="workbench-status__count gev-status-badge--box"
        >
          {{ modelCount }}
        </UiBadge>
      </div>

      <div class="workbench-investigate">
        <input
          class="gev-field workbench-investigate__field"
          type="text"
          :value="draft"
          :placeholder="t('Phone number, email, domain or handle')"
          :disabled="!owner || busy"
          @input="onDraftInput"
          @keydown.enter="runInvestigate"
        />
        <UiButton
          class="workbench-investigate__run"
          variant="primary"
          :disabled="!owner || busy || !draft.trim()"
          @click="runInvestigate"
          >{{ t('Investigate') }}</UiButton
        >
        <UiBadge v-if="kind" mono>{{ kind }}</UiBadge>
      </div>

      <div class="workbench-results">
        <UiEmpty
          v-if="!results.length"
          :title="t('Run an investigation to see results here')"
        />
        <article
          v-for="item in results"
          :key="item.id"
          class="workbench-result"
        >
          <header class="workbench-result__head">
            <UiBadge mono>{{ item.kind }}</UiBadge>
            <span class="workbench-result__input">{{ item.input }}</span>
          </header>
          <!-- Lookup output and model/fallback text are data: rendered
               plainly, never translated (docs/I18N.md). -->
          <p
            v-if="item.lookup && item.lookup.success === false"
            class="workbench-result__error"
          >
            {{ item.lookup.error }}
          </p>
          <p v-else-if="item.summary" class="workbench-result__summary">
            {{ item.summary.text }}
          </p>
          <p
            v-else-if="item.kind !== 'phone'"
            class="workbench-result__note"
          >
            {{
              t(
                'The workbench runs phone lookups today; email, username, domain/IP and media analyses also run offline.',
              )
            }}
          </p>
          <div v-if="item.leads.length" class="workbench-result__leads">
            <UiChip
              v-for="(lead, index) in item.leads"
              :key="`${item.id}-${index}`"
              >{{ lead }}</UiChip
            >
          </div>
        </article>
      </div>

      <div class="workbench-chat">
        <UiEmpty
          v-if="!turns.length"
          :title="t('Ask the local model about your investigation')"
        />
        <div
          v-for="turn in turns"
          :key="turn.id"
          class="workbench-chat__turn"
          :class="`workbench-chat__turn--${turn.role}`"
        >
          <p>{{ turn.text }}</p>
        </div>
        <div class="workbench-chat__row">
          <input
            class="gev-field workbench-chat__field"
            type="text"
            :value="chatDraft"
            :placeholder="t('Ask the local model…')"
            :disabled="!owner || busy"
            @input="onChatInput"
            @keydown.enter="sendChat"
          />
          <UiButton
            class="workbench-chat__send"
            variant="primary"
            :disabled="!owner || busy || !chatDraft.trim()"
            @click="sendChat"
            >{{ t('Ask') }}</UiButton
          >
        </div>
      </div>
    </RailPanel>
  </Teleport>
</template>