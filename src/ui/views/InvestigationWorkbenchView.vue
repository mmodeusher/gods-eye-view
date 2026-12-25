<script setup>
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import RailPanel from '../rail/RailPanel.vue';
import UiBadge from '../kit/UiBadge.vue';
import UiButton from '../kit/UiButton.vue';
import UiChip from '../kit/UiChip.vue';
import UiEmpty from '../kit/UiEmpty.vue';
import UiSwitch from '../kit/UiSwitch.vue';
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

/** The hidden media file picker the "Analyze file" action opens. */
const mediaFile = ref(null);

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
/** The opt-in network switch state; the owner publishes what the service reports. */
const networkEnabled = computed(
  () => view.value?.network?.enabled ?? false,
);

function onDraftInput(event) {
  owner.value?.setDraft(event.target.value);
}

function runInvestigate() {
  if (!owner.value || busy.value || !draft.value.trim()) return;
  owner.value.investigate(draft.value);
}

/** Turn the opt-in network adapter through the owner (the service persists it). */
function onNetworkChange(enabled) {
  owner.value?.setNetworkEnabled(enabled);
}

function pickMediaFile() {
  mediaFile.value?.click();
}

/**
 * Read the picked file's bytes and run them through the facade: the media
 * vertical's EXIF pipeline consumes the bytes, never a filename alone.
 */
function onMediaFile(event) {
  const input = event.target;
  const file = input?.files?.[0];
  // Clear the picker so choosing the same file again still fires change.
  if (input) input.value = '';
  if (!file || !owner.value || busy.value) return;
  const reader = new FileReader();
  reader.onload = () => {
    owner.value?.investigate({ name: file.name, bytes: reader.result });
  };
  reader.readAsArrayBuffer(file);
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

/**
 * A finding's value as its row shows it: numbers follow the active locale,
 * everything else rides as the deterministic fact it is — strings and
 * booleans are data, never re-worded (docs/I18N.md).
 */
function formatFindingValue(value) {
  return typeof value === 'number' ? formatNumber(value) : value;
}

/**
 * The correlation edges grouped by kind, keeping the engine's deterministic
 * order (its edges arrive sorted by kind).
 */
function edgeGroupsOf(result) {
  const edges = result?.correlation?.edges ?? [];
  const groups = [];
  const byKind = new Map();
  for (const edge of edges) {
    let group = byKind.get(edge.kind);
    if (!group) {
      group = { kind: edge.kind, edges: [] };
      byKind.set(edge.kind, group);
      groups.push(group);
    }
    group.edges.push(edge);
  }
  return groups;
}

/** The label of the graph node an edge endpoint names (the id when absent). */
function nodeLabelOf(result, id) {
  const node = (result?.correlation?.nodes ?? []).find(
    (candidate) => candidate.id === id,
  );
  return node?.label ?? node?.value ?? id;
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
        <!-- The opt-in network switch: off is the honest resting state, and
             the switch shows the state the service reports (the owner
             publishes it, so a refused change never shows). -->
        <span class="workbench-status__network">
          <label id="workbench-network-label" for="workbench-network-switch">{{
            t('Network lookups')
          }}</label>
          <UiSwitch
            id="workbench-network-switch"
            :checked="networkEnabled"
            :label="t('Network lookups')"
            :disabled="!owner"
            @change="onNetworkChange"
          />
        </span>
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
        <!-- The media file picker: the EXIF pipeline consumes the file's
             bytes, so a picked file routes straight to the media vertical. -->
        <input
          ref="mediaFile"
          class="workbench-investigate__file"
          type="file"
          hidden
          accept=".jpg,.jpeg,.tif,.tiff,image/jpeg,image/tiff"
          @change="onMediaFile"
        />
        <UiButton
          class="workbench-investigate__media"
          variant="action"
          size="compact"
          :disabled="!owner || busy"
          @click="pickMediaFile"
          >{{ t('Analyze file') }}</UiButton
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
          <!-- The facade's result is data: findings, summary, notes, the
               platform templates and the correlation graph render plainly,
               never translated (docs/I18N.md). -->
          <p
            v-if="item.result && item.result.success === false"
            class="workbench-result__error"
          >
            {{ item.result.note }}
          </p>
          <template v-else-if="item.result">
            <div
              v-if="item.result.findings?.length"
              class="workbench-findings"
            >
              <div
                v-for="(finding, index) in item.result.findings"
                :key="`${item.id}-finding-${index}`"
                class="workbench-finding"
              >
                <span class="workbench-finding__label">{{ finding.label }}</span>
                <span class="workbench-finding__value">{{
                  formatFindingValue(finding.value)
                }}</span>
              </div>
            </div>
            <p v-if="item.result.summary" class="workbench-result__summary">
              {{ item.result.summary.text }}
            </p>
            <section
              v-if="item.result.platforms?.length"
              class="workbench-platforms"
            >
              <span class="workbench-section__heading">{{
                t('Platform templates')
              }}</span>
              <div
                v-for="platform in item.result.platforms"
                :key="platform.id"
                class="workbench-platform"
              >
                <span class="workbench-platform__name">{{ platform.name }}</span>
                <span class="workbench-platform__url">{{ platform.url }}</span>
                <UiBadge
                  class="workbench-platform__state"
                  :tone="platform.plausible ? 'ok' : 'neutral'"
                  >{{
                    platform.plausible ? t('Plausible') : t('Ruled out')
                  }}</UiBadge
                >
              </div>
            </section>
            <section
              v-if="
                item.result.correlation &&
                (item.result.correlation.pivots?.length ||
                  item.result.correlation.edges?.length)
              "
              class="workbench-correlation"
            >
              <div
                v-if="item.result.correlation.pivots?.length"
                class="workbench-correlation__group"
              >
                <span class="workbench-section__heading">{{
                  t('Ranked pivots')
                }}</span>
                <div
                  v-for="(pivot, index) in item.result.correlation.pivots"
                  :key="`${item.id}-pivot-${index}`"
                  class="workbench-pivot"
                >
                  <div class="workbench-pivot__head">
                    <UiChip mono>{{ pivot.kind }}</UiChip>
                    <span class="workbench-pivot__label">{{ pivot.label }}</span>
                  </div>
                  <ul class="workbench-pivot__reasons">
                    <li
                      v-for="(reason, reasonIndex) in pivot.reasons"
                      :key="reasonIndex"
                    >
                      {{ reason }}
                    </li>
                  </ul>
                </div>
              </div>
              <div
                v-if="edgeGroupsOf(item.result).length"
                class="workbench-correlation__group"
              >
                <span class="workbench-section__heading">{{
                  t('Correlations')
                }}</span>
                <div
                  v-for="group in edgeGroupsOf(item.result)"
                  :key="group.kind"
                  class="workbench-edge-group"
                >
                  <div class="workbench-edge-group__head">
                    <UiChip mono>{{ group.kind }}</UiChip>
                    <span class="workbench-edge-group__count">{{
                      formatNumber(group.edges.length)
                    }}</span>
                  </div>
                  <div
                    v-for="(edge, edgeIndex) in group.edges"
                    :key="edgeIndex"
                    class="workbench-edge"
                  >
                    <div class="workbench-edge__ends">
                      <span class="workbench-edge__end">{{
                        nodeLabelOf(item.result, edge.from)
                      }}</span>
                      <span class="workbench-edge__link" aria-hidden="true"
                        >↔</span
                      >
                      <span class="workbench-edge__end">{{
                        nodeLabelOf(item.result, edge.to)
                      }}</span>
                    </div>
                    <div class="workbench-edge__meta">
                      <UiBadge mono class="workbench-edge__confidence">{{
                        edge.confidence
                      }}</UiBadge>
                      <span class="workbench-edge__score">{{
                        formatNumber(edge.score)
                      }}</span>
                    </div>
                    <p class="workbench-edge__reason">{{ edge.reason }}</p>
                    <div class="workbench-edge__evidence">
                      <span
                        v-for="(evidence, evidenceIndex) in edge.evidence"
                        :key="evidenceIndex"
                        class="workbench-evidence"
                        >{{ evidence.source }} · {{ evidence.field }}:
                        {{ evidence.value }}</span
                      >
                    </div>
                  </div>
                </div>
              </div>
            </section>
            <p v-if="item.result.note" class="workbench-result__note">
              {{ item.result.note }}
            </p>
          </template>
          <div v-if="item.result?.leads?.length" class="workbench-result__leads">
            <UiChip
              v-for="(lead, index) in item.result.leads"
              :key="`${item.id}-lead-${index}`"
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