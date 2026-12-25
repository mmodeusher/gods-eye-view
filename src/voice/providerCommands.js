import { supportedVoiceProviders } from './providerCapabilities.js';
import { browserStorage } from '../browserStorage.js';

const STORAGE_KEY = 'gev.voice.provider';

/** The provider the person last chose, or null when none is stored. */
export function readStoredVoiceProvider(storage) {
  let saved;
  try {
    saved = (storage ?? browserStorage())?.getItem(STORAGE_KEY);
  } catch {
    /* Storage is optional. */
  }
  return typeof saved === 'string' && saved.length > 0 ? saved : null;
}

export function readVoiceProvider(
  storage,
  supported = ['openai', 'gemini'],
  preferred = 'openai',
) {
  const saved = readStoredVoiceProvider(storage);
  return supported.includes(saved)
    ? saved
    : supported.includes(preferred)
      ? preferred
      : supported[0];
}

/** Keep one public controller identity while replacing each provider's lifetime. */
export function createProviderCommands(options, { bind, factories, storage }) {
  const supportedProviders = supportedVoiceProviders(
    options.supportedProviders ?? Object.keys(factories),
    factories,
  );
  window.__gevVoiceCommands?.stop?.({ removeUi: true });
  let provider = readVoiceProvider(storage, supportedProviders);
  let current;
  let disposed = false;
  const lifetime = new AbortController();
  let mountGeneration = 0;
  let voiceEnabled = false;
  const stored = () => storage ?? browserStorage();
  const stop = (settings = {}) => {
    if (disposed) return;
    voiceEnabled = false;
    if (settings.removeUi) {
      disposed = true;
      options.signal?.removeEventListener('abort', destroy);
    }
    try {
      current?.session.stop(settings);
    } finally {
      if (settings.removeUi) {
        lifetime.abort();
        options.runner.dispose?.();
      }
    }
  };
  const destroy = () => stop({ removeUi: true });
  const selectProvider = (
    next,
    { persist = true, resume = null, focus = true } = {},
  ) => {
    if (disposed || !supportedProviders.includes(next) || next === provider)
      return false;
    // The caller may resume an attempt it owns (a missing-key degradation
    // restarts the voice it was starting); otherwise only a live session
    // carries over.
    const resumeVoice = resume ?? (voiceEnabled && current.session.isActive());
    // Carry the input mode, never a held key, microphone or conversation.
    const pushToTalk = Boolean(
      current.session.adapter.getStartOptions?.().pushToTalk,
    );
    const textOnly = Boolean(
      current.session.adapter.getStartOptions?.().textOnly,
    );
    // Settings opened from chat stay chat's Settings.
    const presentation = current.chatPresentation?.() ?? null;
    const generation = ++mountGeneration;
    voiceEnabled = false;
    current.session.destroy();
    // Disposal suppresses the retired adapter's idle event. Clear the shared
    // conversation explicitly before the new mount can use these owners.
    if (disposed || generation !== mountGeneration) return false;
    options.pointer?.clear();
    options.referents?.clear();
    options.runner.resetConversation?.();
    if (disposed || generation !== mountGeneration) return false;
    provider = next;
    // The person's choice is stored. An automatic default or a missing-key
    // degradation is the host's, not the person's, and is not persisted.
    if (persist) {
      try {
        stored()?.setItem(STORAGE_KEY, provider);
      } catch {
        /* Storage is optional. */
      }
    }
    mount(presentation);
    if (resumeVoice && !disposed && provider === next)
      void current.session.start({
        pushToTalk,
        ...(textOnly ? { textOnly } : {}),
      });
    // The new control renders first; focus stays on the provider choice
    // when the person made it, and never for an automatic switch.
    if (focus) void current.ui?.focus?.(['provider'], { anyVisibility: true });
    return true;
  };

  const handleSessionEvent = (event) => {
    if (event?.type === 'state' && event.state === 'connecting')
      voiceEnabled = true;
    if (event?.type === 'state' && ['idle', 'error'].includes(event.state)) {
      // A cloud provider dead-ended on a missing key: degrade to the local
      // provider instead, resuming the attempt. Nothing is persisted and the
      // key error is not forwarded — the local mount's own status speaks.
      if (
        event.state === 'error' &&
        event.missingKey === true &&
        supportedProviders.includes('local') &&
        provider !== 'local' &&
        !disposed
      ) {
        voiceEnabled = true;
        selectProvider('local', {
          persist: false,
          resume: true,
          focus: false,
        });
        return;
      }
      voiceEnabled = false;
    }
    // The host still observes the mounted provider's neutral session events.
    options.onSessionEvent?.(event);
  };

  const sendTextCommand = (text) => {
    if (disposed) return false;
    return current.session.sendText(text);
  };

  const api = {
    // The shared action surface is independent of an active voice connection.
    runner: options.runner,
    supportedProviders,
    signal: lifetime.signal,
    get provider() {
      return provider;
    },
    get session() {
      return current?.session;
    },
    get status() {
      return current?.status ?? current?.session.state ?? 'idle';
    },
    get state() {
      return current?.session.state ?? 'idle';
    },
    get disposed() {
      return disposed;
    },
    start: (settings) => !disposed && current.session.start(settings),
    stop,
    destroy,
    isActive: () => !disposed && current.session.isActive(),
    sendTextCommand,
    sendText: sendTextCommand,
    notifyMapEvent: (event) => !disposed && current.session.sendMapEvent(event),
  };
  // Existing diagnostic and controller accessors continue to reflect the active provider.
  const facade = new Proxy(api, {
    get(target, name, receiver) {
      if (Reflect.has(target, name)) return Reflect.get(target, name, receiver);
      const value = current?.[name];
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
  function mount(presentation = null) {
    voiceEnabled = false;
    const generation = ++mountGeneration;
    current = bind({
      ...options,
      signal: lifetime.signal,
      resetExisting: false,
      disposeRunner: false,
      provider,
      supportedProviders,
      onProviderChange: selectProvider,
      onSessionEvent: (event) => {
        if (!disposed && generation === mountGeneration)
          handleSessionEvent(event);
      },
      createSession: factories[provider],
      presentation,
    });
    window.__gevVoiceCommands = facade;
  }
  mount();
  // Local-first default: while nothing is stored and the host can tell
  // whether a cloud voice key is configured, prefer the local provider when
  // no cloud key exists. The choice is not persisted: it is the host's
  // default, not the person's.
  const resolveDefault = options.resolveDefaultProvider;
  if (
    typeof resolveDefault === 'function' &&
    readStoredVoiceProvider(stored()) == null
  ) {
    const generation = mountGeneration;
    Promise.resolve()
      .then(() => resolveDefault())
      .then((next) => {
        if (disposed || generation !== mountGeneration) return;
        if (!next || next === provider || !supportedProviders.includes(next))
          return;
        // The person may have chosen meanwhile; their choice always wins.
        if (readStoredVoiceProvider(stored()) != null) return;
        selectProvider(next, { persist: false, focus: false });
      })
      .catch(() => {
        /* The default stands. */
      });
  }
  options.signal?.addEventListener('abort', destroy, { once: true });
  if (options.signal?.aborted) destroy();
  return facade;
}
