import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import { createHorizonCull } from '../../render/horizonCull.js';
import {
  SPARROWMAP_ANONYMOUS_RETENTION_DAYS,
  SPARROWMAP_CLASS_LABELS,
  SPARROWMAP_COLORS,
  SPARROWMAP_LIMITS_NOTE,
  SPARROWMAP_REFRESH_INTERVAL_MS,
  SPARROWMAP_SOURCE_LABEL,
} from './policy.js';

/**
 * SparrowMap: the volunteer camera network's public record on the globe —
 * the published government-vehicle tier, the anonymous live road, and the
 * bounded camera nodes, each marked exactly as its data honestly is.
 *
 * Honesty rails this layer holds itself to:
 * - every rendered item is source-labelled "SparrowMap — volunteer camera
 *   network"; the row's limits note carries the constraints they publish;
 * - the anonymous live road is drawn as anonymous dots and labelled so:
 *   never identities, position/time/class only, deleted at 14 days;
 * - no claim of confirmation, identity or attribution is made anywhere —
 *   there are no plate strings to attribute (plate_text is empty in
 *   practice) and no people in this data at all;
 * - a camera without a published position is counted, never drawn at a
 *   guessed spot.
 */

const SPARROWMAP_LAYER_ID = 'sparrow-map';
const SPARROWMAP_OVERLAY_SOURCE_ID = 'sparrow-map';
const PICK_PREFIX = 'sparrow:';
const MAX_CARD_LINES = 12;
/** Thumbnail geometry for the snapshot slot: contain-fit, evidence never cropped. */
const SPARROWMAP_SNAPSHOT_THUMB_WIDTH = 140;
const SPARROWMAP_SNAPSHOT_THUMB_HEIGHT = 105;

/** A round marker in a class colour, as an SVG data URL (rasterized at 4x). */
function markerImage(color, { hollow = false, size = 36 } = {}) {
  const ring = hollow
    ? `<circle cx="18" cy="18" r="${size / 2 - 4}" fill="none" stroke="${color}" stroke-width="2.5"/>`
    : `<circle cx="18" cy="18" r="${size / 2 - 2}" fill="${color}" stroke="#ffffff" stroke-width="2"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 36 36">` +
    ring +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The class label a public-tier record's marker is named by. */
function classLabelKey(vclass) {
  return SPARROWMAP_CLASS_LABELS[vclass] || SPARROWMAP_CLASS_LABELS.unknown;
}

/**
 * Compose the SparrowMap layer without acquiring data at construction.
 *
 * Polling posture (the user's decision): on-demand — one fetch when the
 * layer is enabled — plus an optional user-toggleable refresh no faster
 * than 60 s. Their own frontend polls at ~4 s; that cadence is theirs.
 */
export function createSparrowMapLayer({
  source,
  overlayHost = null,
  input = (viewer) => inputFor(viewer),
  picking = null,
  pointer = null,
  now = () => Date.now(),
  // Factory for the snapshot <img> slot; tests inject a fake so no real
  // network image is ever fetched in a suite. Defaults to the platform Image.
  ImageLoader = null,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('SparrowMap requires a snapshot source');
  let _viewer = null;
  let _enabled = false;
  let _autoRefresh = true;
  /** One on-demand fetch is owed the moment the layer is enabled. */
  let _demand = false;
  let _markers = null;
  let _cameraMarkers = null;
  let _request = null;
  let _records = new Map();
  let _pins = [];
  let _cameraPins = [];
  let _snapshot = null;
  let _lastError = null;
  let _clickHandler = null;
  /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
  let _panel = null;
  let _selectedId = null;
  let _selectedCardId = null;
  /**
   * Snapshot image slots, source-owned like the CCTV frame slots: the
   * overlay dereferences them every frame, so a frame that lands after the
   * card is published paints on the next frame without re-publishing. One
   * slot per record, reused across re-publishes; a slot that failed to load
   * stays failed — no silent retry, no placeholder, no substitute image.
   * @type {Map<string, {slot: {stamp: number, frame: *}, state: string}>}
   */
  const _snapshotSlots = new Map();

  const images = {
    police: markerImage(SPARROWMAP_COLORS.police),
    gov: markerImage(SPARROWMAP_COLORS.gov),
    fleet: markerImage(SPARROWMAP_COLORS.fleet),
    civilian: markerImage(SPARROWMAP_COLORS.civilian),
    public: markerImage(SPARROWMAP_COLORS.public),
    unknown: markerImage(SPARROWMAP_COLORS.unknown),
    anonymous: markerImage(SPARROWMAP_COLORS.anonymous, { hollow: true }),
    camera: markerImage(SPARROWMAP_COLORS.camera),
  };

  const render = () => {
    flushPins();
    flushCameraPins();
    if (_viewer) findFrame(_viewer)?.requestRender('sparrow-map');
  };
  const notifyRow = () => _panel?.invalidate();
  const canSelect = () => overlayHost && picking;
  const changedPins = new Set();
  const changedCameraPins = new Set();
  // Markers skip the depth test so terrain does not swallow them; the
  // horizon cull hides the far side of the planet instead.
  const _horizon = createHorizonCull({
    getViewer: () => _viewer,
    items: () => [..._pins, ..._cameraPins],
    onChange: render,
  });

  function applyPin(pin, changed) {
    if (pin.item.show === pin.inFront) return;
    pin.item = { ...pin.item, show: pin.inFront };
    changed.add(pin);
  }

  function flushPins() {
    if (!changedPins.size) return;
    const items = [...changedPins].map((pin) => pin.item);
    changedPins.clear();
    _markers?.upsert(items);
  }

  function flushCameraPins() {
    if (!changedCameraPins.size) return;
    const items = [...changedCameraPins].map((pin) => pin.item);
    changedCameraPins.clear();
    _cameraMarkers?.upsert(items);
  }

  /** One marker pin for a record, in whichever set draws it. */
  function pinFor(record, kind, image, size, changed) {
    const position = fromDegrees(record.lon, record.lat);
    return {
      item: {
        id: `${PICK_PREFIX}${kind}:${record.id}`,
        pos: position,
        image,
        size: [size, size],
        height: 'absolute',
        disableDepthTest: Number.POSITIVE_INFINITY,
        show: true,
      },
      record,
      kind,
      position,
      inFront: true,
      get show() {
        return this.inFront;
      },
      set show(value) {
        this.inFront = value;
        applyPin(this, changed);
      },
    };
  }

  function rebuild(snapshot) {
    _records = new Map();
    _pins = [];
    _cameraPins = [];
    changedPins.clear();
    changedCameraPins.clear();
    if (!_markers) return;
    // Every record is keyed `<kind>:<id>`, the key a pick resolves to, so
    // two kinds never collide on one id.
    for (const record of snapshot.government || []) {
      const record2 = { ...record, kind: 'government' };
      _records.set(`government:${record2.id}`, record2);
      _pins.push(
        pinFor(
          record2,
          'government',
          images[record2.vclass] || images.unknown,
          18,
          changedPins,
        ),
      );
    }
    for (const record of snapshot.anonymous || []) {
      const record2 = { ...record, kind: 'anonymous' };
      _records.set(`anonymous:${record2.id}`, record2);
      _pins.push(
        pinFor(record2, 'anonymous', images.anonymous, 10, changedPins),
      );
    }
    _markers.set(_pins.map((pin) => pin.item));
    // A camera is drawn only where the network publishes a position
    // (government traffic cameras); a positionless volunteer node is
    // counted, never drawn at a guessed spot.
    for (const record of snapshot.cameras || []) {
      const record2 = { ...record, kind: 'camera' };
      _records.set(`camera:${record2.id}`, record2);
      if (record2.lat == null || record2.lon == null) continue;
      _cameraPins.push(
        pinFor(record2, 'camera', images.camera, 14, changedCameraPins),
      );
    }
    _cameraMarkers?.set(_cameraPins.map((pin) => pin.item));
    _horizon.update();
    if (_selectedId && !_records.has(_selectedId)) clearSelection();
    else if (_selectedId) publishCard();
    render();
  }

  // ---- selection card ----------------------------------------------------
  function publishCard() {
    if (!canSelect()) return;
    const record = _selectedId ? _records.get(_selectedId) : null;
    if (!record) {
      clearSelection();
      return;
    }
    const { title, details, accent } = describeRecord(record);
    const lines = details.slice(0, MAX_CARD_LINES);
    // The snapshot image belongs to government records only, and only while
    // the source published a snapshot URL for them; anonymous passes and
    // positionless cameras never carry media (their privacy design).
    const snapUrl = record.kind === 'government' ? snapshotUrlOf(record) : null;
    let image = null;
    let requireImage = false;
    if (snapUrl) {
      let slotEntry = _snapshotSlots.get(record.id);
      if (!slotEntry) {
        slotEntry = { slot: { stamp: 0, frame: null }, state: 'pending' };
        _snapshotSlots.set(record.id, slotEntry);
        loadSnapshot(record.id, snapUrl, slotEntry);
      }
      if (slotEntry.state === 'failed') {
        // The honest note in place of the image: the URL existed, the frame
        // never arrived. Never a placeholder, never silence, never a
        // substitute picture.
        lines.push(t('Snapshot unavailable'));
      } else {
        image = slotEntry.slot;
        // Painting waits for a real decoded frame (requireImage), so the
        // card never shows an empty box or a stand-in while it loads.
        requireImage = true;
      }
    }
    const card = selectedCard({
      id: `sparrow-card:${record.id}`,
      title,
      details: lines,
      accent,
      position: fromDegrees(record.lon, record.lat),
      image,
      requireImage,
    });
    if (image) {
      // The thumbnail painter is the one painter that draws an image slot;
      // the default label painter is text-only. This is the same variant
      // CCTV uses for its frame cards.
      card.variant = 'thumbnail';
      // Source-owned thumbnail geometry for the snapshot slot: contain, so
      // the whole published frame shows — evidence is never cropped.
      card.thumbnailWidth = SPARROWMAP_SNAPSHOT_THUMB_WIDTH;
      card.thumbnailHeight = SPARROWMAP_SNAPSHOT_THUMB_HEIGHT;
      card.thumbnailFit = 'contain';
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      SPARROWMAP_OVERLAY_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(SPARROWMAP_OVERLAY_SOURCE_ID, true);
  }

  /**
   * Load one snapshot once, on selection only. The slot is source-owned:
   * onload fills it and the overlay paints the frame next tick; onerror marks
   * the slot failed and re-issues the card with the honest unavailable note.
   * The re-issue reads the failed state and loads nothing further — no
   * silent retry loop.
   */
  function loadSnapshot(recordId, url, slotEntry) {
    const make =
      ImageLoader ||
      (typeof Image === 'function' ? () => new Image() : () => null);
    const img = make();
    if (!img) {
      // No image capability here (headless, or an injected loader refused):
      // the honest unavailable note stands in, never a placeholder.
      slotEntry.state = 'failed';
      publishCard();
      return;
    }
    img.onload = () => {
      slotEntry.slot.frame = img;
      slotEntry.slot.stamp = now();
      slotEntry.state = 'ok';
      render();
    };
    img.onerror = () => {
      slotEntry.slot.frame = null;
      slotEntry.slot.stamp = 0;
      slotEntry.state = 'failed';
      publishCard();
    };
    img.src = url;
  }

  /**
   * What a record's card says — every line honest about what the data is.
   * No line may claim confirmation, identity or attribution: this data has
   * no plate strings to attribute and no people in it at all.
   */
  function describeRecord(record) {
    const source = t(SPARROWMAP_SOURCE_LABEL);
    if (record.kind === 'government') {
      const details = [
        source,
        t('Class: {class}', { class: t(classLabelKey(record.vclass)) }),
      ];
      if (record.evidence)
        details.push(t('Evidence: {evidence}', { evidence: record.evidence }));
      if (record.atMs != null)
        details.push(
          t('Time: {time}', { time: new Date(record.atMs).toISOString() }),
        );
      const snapUrl = snapshotUrlOf(record);
      if (snapUrl) {
        details.push(t('Snapshot: {url}', { url: snapUrl }));
        // The image's own label, beside its URL: what the picture is and is
        // not. It never implies the picture identifies anyone or anything.
        details.push(t('SparrowMap snapshot — a record, not a live feed'));
      } else {
        // Absence is stated, never silent: the source published no snapshot
        // for this record, and the card says so in as many words.
        details.push(t('Snapshot: not published by the source'));
      }
      details.push(
        t(
          'Public record — a government vehicle doing public work on a public road',
        ),
      );
      return {
        title: t('Government vehicle record'),
        details,
        accent: SPARROWMAP_COLORS[record.vclass] || SPARROWMAP_COLORS.unknown,
      };
    }
    if (record.kind === 'anonymous') {
      const details = [
        source,
        t('Anonymous — never an identity'),
        t('Position, time and class only'),
      ];
      if (record.atMs != null)
        details.push(
          t('Time: {time}', { time: new Date(record.atMs).toISOString() }),
        );
      details.push(
        t('Deleted after {days} days', {
          days: formatNumber(SPARROWMAP_ANONYMOUS_RETENTION_DAYS),
        }),
      );
      details.push(t('A record, not a live feed'));
      return {
        title: t('Anonymous vehicle pass'),
        details,
        accent: SPARROWMAP_COLORS.anonymous,
      };
    }
    const details = [
      source,
      t('Government traffic camera'),
      t('Position as the network publishes it'),
    ];
    if (record.name) details.push(t('Name: {name}', { name: record.name }));
    if (record.sightings != null)
      details.push(
        tn(record.sightings, '{count} sighting', '{count} sightings', {
          count: formatNumber(record.sightings),
        }),
      );
    if (record.online != null)
      details.push(record.online ? t('Online') : t('Not online'));
    return {
      title: t('Traffic camera'),
      details,
      accent: SPARROWMAP_COLORS.camera,
    };
  }

  /** The snapshot URL of a record, through the source that published it. */
  function snapshotUrlOf(record) {
    return typeof source.snapshotUrl === 'function'
      ? source.snapshotUrl(record)
      : null;
  }

  function clearSelection() {
    _selectedId = null;
    _selectedCardId = null;
    overlayHost?.setEntries(
      SPARROWMAP_OVERLAY_SOURCE_ID,
      [],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
  }

  function pickedRecordId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    const id = pickId.slice(PICK_PREFIX.length);
    return _records.has(id) ? id : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickHandler || !_viewer) return;
    picking.registerPickOwner(
      SPARROWMAP_LAYER_ID,
      (pickedId) =>
        typeof pickedId === 'string' && pickedId.startsWith(PICK_PREFIX),
    );
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickHandler = clicks.onClick((click) => {
      if (pointer && !pointer.isPointerFree()) return;
      const cardHit = picking.clickCard(click);
      if (cardHit) return;
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedRecordId(pickId);
      if (id) {
        _selectedId = id;
        publishCard();
        render();
        return;
      }
      if (pickId && picking.isOwnedByOtherLayer(SPARROWMAP_LAYER_ID, pickId))
        return;
      if (_selectedId) {
        clearSelection();
        render();
      }
    });
  }

  function removeClickHandler() {
    _clickHandler?.();
    _clickHandler = null;
    picking?.unregisterPickOwner(SPARROWMAP_LAYER_ID);
  }

  /** The viewport box for the bounded cameras feed, or null at globe scale. */
  function viewBox() {
    const rectangle = _viewer ? findCamera(_viewer)?.viewRectangle() : null;
    if (!rectangle) return null;
    const { south, west, north, east } = rectangle;
    if (![south, west, north, east].every(Number.isFinite) || north <= south)
      return null;
    return { south, west, north, east };
  }

  const layer = {
    id: SPARROWMAP_LAYER_ID,
    name: 'SparrowMap',
    icon: '📷',
    source: SPARROWMAP_SOURCE_LABEL,
    // On-demand when enabled, plus this gentle optional refresh; the chip
    // below can pause it, and their published rules bound it from below.
    updateInterval: SPARROWMAP_REFRESH_INTERVAL_MS,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('SparrowMap layer is already initialized');
      _viewer = viewer;
      _panel = panel;
      _markers = drawOf(viewer).icons({
        id: 'sparrow-map:markers',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(SPARROWMAP_LAYER_ID),
        show: false,
      });
      _cameraMarkers = drawOf(viewer).icons({
        id: 'sparrow-map:cameras',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(SPARROWMAP_LAYER_ID),
        show: false,
      });
    },

    enable() {
      _enabled = true;
      // The on-demand fetch the layer owes the moment it is turned on.
      _demand = true;
      if (_markers) _markers.show = true;
      if (_cameraMarkers) _cameraMarkers.show = true;
      installClickHandler();
      if (_pins.length || _cameraPins.length) _horizon.update();
      render();
    },

    disable() {
      _enabled = false;
      _demand = false;
      _request?.abort();
      _request = null;
      if (_markers) _markers.show = false;
      if (_cameraMarkers) _cameraMarkers.show = false;
      removeClickHandler();
      clearSelection();
      _horizon.stop();
      render();
    },

    async update() {
      if (!_enabled || !_markers) return false;
      // On-demand when enabled; the optional refresh only while its chip
      // is on. A paused refresh still answers the owed on-demand fetch.
      if (!_autoRefresh && !_demand) return false;
      _demand = false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const snapshot = await source.getSnapshot({
          signal: request.signal,
          box: viewBox(),
        });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        _snapshot = snapshot;
        _lastError = snapshot.ok
          ? null
          : snapshot.offline
            ? msg('SparrowMap unavailable (offline)')
            : msg('SparrowMap unavailable');
        rebuild(snapshot);
        notifyRow();
        return true;
      } catch (error) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:SparrowMap] Fetch error:', error);
        _lastError = error?.message || msg('SparrowMap unavailable');
        notifyRow();
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy() {
      layer.disable();
      if (_markers) {
        _markers.dispose();
        _markers = null;
      }
      if (_cameraMarkers) {
        _cameraMarkers.dispose();
        _cameraMarkers = null;
      }
      _records = new Map();
      _pins = [];
      _cameraPins = [];
      _snapshot = null;
      _viewer = null;
      _panel = null;
    },

    /** The optional refresh toggle: on = poll at 60 s, off = on-demand. */
    getParams() {
      return { autoRefresh: _autoRefresh };
    },

    setParams(params = {}) {
      if (typeof params.autoRefresh === 'boolean') {
        _autoRefresh = params.autoRefresh;
        return true;
      }
      return false;
    },

    getRowControls() {
      const counts = {
        police: 0,
        gov: 0,
        fleet: 0,
        civilian: 0,
        public: 0,
        unknown: 0,
        anonymous: 0,
        cameras: 0,
        positionlessCameras: 0,
        snapshots: 0,
      };
      for (const record of _records.values()) {
        if (record.kind === 'government') {
          counts[record.vclass] += 1;
          // How many records the source published a snapshot for: the
          // honest at-a-glance answer to "did the source publish one?".
          if (snapshotUrlOf(record)) counts.snapshots += 1;
        } else if (record.kind === 'anonymous') counts.anonymous += 1;
        else if (record.lat == null) counts.positionlessCameras += 1;
        else counts.cameras += 1;
      }
      const legend = [
        {
          label: t(classLabelKey('police')),
          count: counts.police,
          color: SPARROWMAP_COLORS.police,
        },
        {
          label: t(classLabelKey('gov')),
          count: counts.gov,
          color: SPARROWMAP_COLORS.gov,
        },
        {
          label: t(classLabelKey('fleet')),
          count: counts.fleet,
          color: SPARROWMAP_COLORS.fleet,
        },
        {
          label: t(classLabelKey('public')),
          count: counts.public,
          color: SPARROWMAP_COLORS.public,
        },
        {
          label: t(classLabelKey('civilian')),
          count: counts.civilian,
          color: SPARROWMAP_COLORS.civilian,
        },
        {
          label: t(classLabelKey('unknown')),
          count: counts.unknown,
          color: SPARROWMAP_COLORS.unknown,
        },
        {
          label: t('Anonymous traffic — not identities'),
          count: counts.anonymous,
          color: SPARROWMAP_COLORS.anonymous,
        },
        {
          label: t('Traffic cameras'),
          count: counts.cameras,
          color: SPARROWMAP_COLORS.camera,
        },
        {
          label: t('Volunteer cameras — positions not published'),
          count: counts.positionlessCameras,
          color: SPARROWMAP_COLORS.civilian,
        },
        {
          label: t('Snapshots published'),
          count: counts.snapshots,
          color: SPARROWMAP_COLORS.unknown,
        },
      ];
      return {
        chips: [
          {
            id: 'sparrow-auto-refresh',
            label: t('AUTO-REFRESH'),
            title: t(
              'Toggle an optional 60-second refresh — SparrowMap is a record, not a live feed',
            ),
            params: { autoRefresh: !_autoRefresh },
            key: 'autoRefresh',
            value: true,
            active: _autoRefresh,
          },
        ],
        legend,
        info: t(
          'SparrowMap volunteer camera network · a record, not a live feed',
        ),
        infoTitle: t(SPARROWMAP_LIMITS_NOTE),
      };
    },

    getStats() {
      let count = 0;
      for (const record of _records.values()) count += 1;
      return {
        count,
        lastUpdate: _snapshot?.fetchedAt ?? null,
        stale: _snapshot
          ? now() - _snapshot.fetchedAt > 2 * SPARROWMAP_REFRESH_INTERVAL_MS
          : false,
        error: _lastError,
      };
    },

    /** Context rows use the record's ID, without the marker prefix. */
    recordIdForPick(pickId) {
      return pickedRecordId(pickId);
    },

    /** Loaded records as plain JSON-safe objects, for tools and QA. */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const out = [];
      for (const record of _records.values()) {
        if (out.length >= maxCount) break;
        out.push({
          id: record.id,
          kind: record.kind,
          // Every finding carries its source label, as rendered.
          source: SPARROWMAP_SOURCE_LABEL,
          name: record.name ?? null,
          vclass: record.kind === 'camera' ? null : record.vclass,
          evidence: record.evidence ?? null,
          lat: record.lat,
          lon: record.lon,
          atMs: record.atMs ?? null,
          snap: record.snap ?? null,
          online: record.online ?? null,
        });
      }
      return out;
    },
  };
  return layer;
}
