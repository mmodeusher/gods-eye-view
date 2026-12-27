<script setup>
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import RailPanel from '../rail/RailPanel.vue';
import UiBadge from '../kit/UiBadge.vue';
import UiButton from '../kit/UiButton.vue';
import UiChip from '../kit/UiChip.vue';
import UiEmpty from '../kit/UiEmpty.vue';
import UiSelect from '../kit/UiSelect.js';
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

// The case linkage (audit G10/B3): the picker's options and the case the
// findings save into. The owner publishes both from the case store, so the
// picker never offers a stale case and the save-target line names the case
// the store really holds.
const cases = computed(() => view.value?.cases ?? []);
const activeCaseId = computed(() => view.value?.activeCaseId ?? null);
/**
 * The picker's options. With cases but none active, a placeholder stands in
 * rather than letting the select default to (and imply) a case that is not
 * active — the same honesty the DETAILS picker gives.
 */
const caseOptions = computed(() => {
  const options = cases.value.map((c) => ({ value: c.id, label: c.name }));
  if (!activeCaseId.value && options.length) {
    options.unshift({ value: '', label: t('Select a case') });
  }
  return options;
});

/** The picker's chosen case becomes the active case (the owner switches it). */
function onCaseSelected(caseId) {
  if (!caseId) return;
  owner.value?.setSelectedCase(caseId);
}

/**
 * Where one result's findings saved, as honest wording: the case the store
 * really carries this run's findings (read back by the owner), else the
 * honest "no active case" / "nothing saved" line. Never a claimed save.
 *
 * When the run was case-gated (correlationGate.js), the gate's own verdict
 * words the line first: a correlated save, the honest bootstrap ("no stored
 * case data to correlate against"), or the not-added note with its specific
 * reason — a finding the engine could not evidence-backed-correlate to the
 * case's data is never dressed up as a save.
 * @param {object} item - A published result entry
 * @returns {string | null}
 */
function saveTargetText(item) {
  const gate = item.caseCorrelation;
  if (gate) {
    if (gate.outcome === 'saved-first-finding') {
      return t(
        'No stored case data to correlate against — saved as the case\'s first finding',
      );
    }
    if (gate.outcome === 'not-added-no-correlation') {
      return t(
        'Possible lead — no evidence-backed correlation with this case\'s data — not added to the case',
      );
    }
    if (gate.outcome === 'not-added-below-threshold') {
      return t(
        'Possible lead — the case\'s data yields only correlations below the save gate — not added to the case',
      );
    }
    // 'saved-correlated' and 'no-case' fall through to the read-back line:
    // the store's own answer is the one claimed, never the verdict's.
  }
  if (item.savedToCase) {
    return t('Saved to case: {name}', { name: item.savedToCase.name ?? '' });
  }
  if (!item.saveTargetCaseId) {
    return t('No active case — nothing saved');
  }
  return t('Nothing saved to this case');
}

/**
 * The engine's evidence-backed case matches one result carries, when the
 * run was case-gated and the engine found correlations with the case's
 * stored data. Each match rides its own honest fields — kind, confidence
 * tier, score, reason and the two sources it compared — never a fabricated
 * percentage. An empty list renders nothing (the save line carries the
 * honest verdict on its own).
 * @param {object} item - A published result entry
 * @returns {object[]}
 */
function caseMatchesOf(item) {
  const matches = item.caseCorrelation?.matches;
  return Array.isArray(matches) ? matches : [];
}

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
 * The kit badge tone for an engine confidence tier: an exact identifier
 * match reads ok, a partial phone match warns, a name-like co-mention stays
 * neutral — the tier's honesty, not a dressed-up claim (the tier text
 * itself rides beside it as data).
 * @param {string} confidence - The engine's confidence tier
 * @returns {'ok' | 'warn' | 'neutral'}
 */
function confidenceTone(confidence) {
  if (confidence === 'high') return 'ok';
  if (confidence === 'medium') return 'warn';
  return 'neutral';
}

/**
 * The findings as the render sections carry them. The owner
 * (investigationWorkbench.js — the module that sits beside the service)
 * groups the findings by the layer that produced them and publishes the
 * groups on each result entry: the deterministic facts, the opt-in
 * free-source rows, then the scoped scraper rows, each under its heading
 * stored as msg() English and worded here with t() (docs/I18N.md). A
 * published result without groups (an older published state) renders every
 * row as the core rows, as before. An empty group renders no section.
 */
function findingSectionsOf(item) {
  const published = Array.isArray(item.findingGroups)
    ? item.findingGroups
    : null;
  if (published?.length) {
    return published
      .map((group) => ({
        origin: group.origin ?? null,
        heading: group.heading ? t(group.heading) : null,
        findings: Array.isArray(group.findings) ? group.findings : [],
      }))
      .filter((group) => group.findings.length);
  }
  const findings = item.result?.findings ?? [];
  return findings.length
    ? [{ origin: null, heading: null, findings }]
    : [];
}

/**
 * The correlation graphs one result carries, in a legible order: the
 * vertical's own graph, then the free-source graph, then the scraper
 * graph — each tagged with the layer that produced it (null for the
 * vertical). A graph without entities, edges or pivots stays out of the
 * way rather than render empty.
 */
function correlationSectionsOf(result) {
  const sections = [];
  const add = (origin, graph) => {
    if (!graph || typeof graph !== 'object') return;
    const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    const edges = Array.isArray(graph.edges) ? graph.edges : [];
    const pivots = Array.isArray(graph.pivots) ? graph.pivots : [];
    if (!nodes.length && !edges.length && !pivots.length) return;
    sections.push({ origin, nodes, edges, pivots });
  };
  add(null, result?.correlation);
  if (result?.freeSources?.enabled === true) {
    add('free-source', result.freeSources.correlation);
  }
  if (result?.scrapers?.enabled === true) {
    add('scraper', result.scrapers.correlation);
  }
  return sections;
}

/**
 * The heading a correlation section's layer carries. The layer code itself
 * (`free-source`, `scraper`) is data and rides in a chip beside it; the
 * heading is UI copy and follows the locale.
 */
function correlationOriginLabel(origin) {
  if (origin === 'free-source') return t('Free-source correlation');
  if (origin === 'scraper') return t('Scraper correlation');
  return t('Correlations');
}

/**
 * The correlation edges grouped by kind, keeping the engine's deterministic
 * order (its edges arrive sorted by kind).
 */
function edgeGroupsOf(graph) {
  const edges = graph?.edges ?? [];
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
function nodeLabelOf(graph, id) {
  const node = (graph?.nodes ?? []).find(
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

      <!-- The case linkage (audit G10/B3): the picker names the case the
           findings save into; the owner switches it through the case store,
           so CASES and the workbench never disagree. With no case the honest
           empty line stands in place of the picker. -->
      <div class="workbench-case">
        <label id="workbench-case-label" for="workbench-case-select">{{
          t('Save to case')
        }}</label>
        <UiSelect
          v-if="cases.length"
          id="workbench-case-select"
          class="workbench-case__select"
          :options="caseOptions"
          :model-value="activeCaseId ?? ''"
          @update:model-value="onCaseSelected"
        />
        <span v-else class="workbench-case__empty">{{
          t('No cases yet — create one to start investigating')
        }}</span>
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
          <!-- Where this run's findings saved: the case the store really
               carries them in (read back by the owner), else the honest
               "no active case" / "nothing saved" line — never a claimed
               save (audit G10/B3 honesty). A case-gated run's verdict
               words the line first (correlationGate.js). -->
          <p class="workbench-result__save">{{ saveTargetText(item) }}</p>
          <!-- The specific, honest reason a gated run's finding was saved
               or withheld — the engine's own words about what the case
               stored and what it found, never a fabricated percentage. -->
          <p
            v-if="
              item.caseCorrelation?.reason &&
              String(item.caseCorrelation.outcome).startsWith('not-added')
            "
            class="workbench-result__case-reason"
          >
            {{ item.caseCorrelation.reason }}
          </p>
          <!-- The possible correlations with this case, when the engine
               found them: each match's kind, confidence tier, score,
               reason and evidence — the engine's honest fields, rendered
               as data (like the edges below), never an identification. -->
          <section
            v-if="caseMatchesOf(item).length"
            class="workbench-correlation workbench-case-correlation"
          >
            <span class="workbench-section__heading">{{
              t('Possible correlations with this case')
            }}</span>
            <div
              v-for="(match, matchIndex) in caseMatchesOf(item)"
              :key="`${item.id}-case-match-${matchIndex}`"
              class="workbench-edge"
            >
              <div class="workbench-edge__meta">
                <UiChip mono>{{ match.kind }}</UiChip>
                <UiBadge :tone="confidenceTone(match.confidence)">{{
                  match.confidence
                }}</UiBadge>
                <span class="workbench-edge__score">{{
                  formatNumber(match.score)
                }}</span>
              </div>
              <p class="workbench-edge__reason">{{ match.reason }}</p>
              <div class="workbench-edge__evidence">
                <span
                  v-for="(evidence, evidenceIndex) in match.evidence"
                  :key="evidenceIndex"
                  class="workbench-evidence"
                  >{{ evidence.source }} · {{ evidence.field }}:
                  {{ evidence.value }}</span
                >
              </div>
            </div>
          </section>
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
            <!-- The findings render grouped by the layer that produced
                 them: the deterministic facts, then the opt-in free-source
                 rows, then the scoped scraper rows — every row source-
                 labelled, the honest limits and scope rows visible inside
                 their group (the facade's result is data: the rows are
                 never translated, docs/I18N.md). -->
            <section
              v-for="group in findingSectionsOf(item)"
              :key="group.origin ?? 'core'"
              class="workbench-finding-group"
            >
              <span
                v-if="group.heading"
                class="workbench-section__heading"
                >{{ group.heading }}</span
              >
              <div class="workbench-findings">
                <div
                  v-for="(finding, index) in group.findings"
                  :key="`${item.id}-${group.origin ?? 'core'}-finding-${index}`"
                  class="workbench-finding"
                >
                  <span class="workbench-finding__label">{{
                    finding.label
                  }}</span>
                  <span class="workbench-finding__value">{{
                    formatFindingValue(finding.value)
                  }}</span>
                </div>
              </div>
            </section>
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
            <!-- The correlation graphs, one section per layer that built
                 one: the vertical's own graph, the free-source graph, the
                 scraper graph — each tagged with its layer, its entities
                 listed by kind and source, its pivots ranked with their
                 reasons, and its edges grouped by kind (the engine's own
                 deterministic order). An empty group stays out of the way
                 rather than render empty; a graph is a hypothesis engine's
                 output, never an identification. -->
            <section
              v-for="section in correlationSectionsOf(item.result)"
              :key="section.origin ?? 'graph'"
              class="workbench-correlation"
            >
              <div
                v-if="section.origin"
                class="workbench-correlation__origin"
              >
                <span class="workbench-section__heading">{{
                  correlationOriginLabel(section.origin)
                }}</span>
                <UiBadge mono>{{ section.origin }}</UiBadge>
              </div>
              <div
                v-if="section.nodes.length"
                class="workbench-correlation__group"
              >
                <span class="workbench-section__heading">{{
                  t('Entities')
                }}</span>
                <div
                  v-for="node in section.nodes"
                  :key="node.id"
                  class="workbench-entity"
                >
                  <UiChip mono>{{ node.kind }}</UiChip>
                  <span class="workbench-entity__label">{{ node.label }}</span>
                  <span class="workbench-entity__source">{{
                    node.source
                  }}</span>
                </div>
              </div>
              <div
                v-if="section.pivots.length"
                class="workbench-correlation__group"
              >
                <span class="workbench-section__heading">{{
                  t('Ranked pivots')
                }}</span>
                <div
                  v-for="(pivot, index) in section.pivots"
                  :key="`${item.id}-${section.origin ?? 'graph'}-pivot-${index}`"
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
                v-if="edgeGroupsOf(section).length"
                class="workbench-correlation__group"
              >
                <span class="workbench-section__heading">{{
                  t('Correlations')
                }}</span>
                <div
                  v-for="group in edgeGroupsOf(section)"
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
                        nodeLabelOf(section, edge.from)
                      }}</span>
                      <span class="workbench-edge__link" aria-hidden="true"
                        >↔</span
                      >
                      <span class="workbench-edge__end">{{
                        nodeLabelOf(section, edge.to)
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