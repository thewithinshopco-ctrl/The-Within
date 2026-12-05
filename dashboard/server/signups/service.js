import { defaultSyncSeconds, InboxSettingsError, readInboxSettings } from "./config.js";
import { InboxSyncError, syncSignupMailbox } from "./mail.js";
import { openSignupStore } from "./store.js";

export function createSignupService({
  loadSettings = readInboxSettings,
  syncMailbox = syncSignupMailbox,
  openStore = openSignupStore,
} = {}) {
  let store;
  let operation;
  let timer;
  let started = false;
  let state;
  const storage = () => store ??= openStore();

  async function synchronize() {
    let settings;
    try {
      settings = await loadSettings();
      if (!settings) {
        state = null;
        return defaultSyncSeconds;
      }
      state = { source: settings.sourceKey, phase: "syncing", message: null };
      const validity = await syncMailbox(settings, storage());
      storage().markSynced(settings.sourceKey, validity, Date.now());
      state = { source: settings.sourceKey, phase: "connected", message: null };
    } catch (error) {
      state = {
        source: settings?.sourceKey,
        phase: "error",
        message: error instanceof InboxSettingsError || error instanceof InboxSyncError
          ? error.message : "The inbox sync could not finish. Saved signups are still available.",
      };
    }
    return settings?.seconds ?? defaultSyncSeconds;
  }

  function sync() {
    operation ??= synchronize().finally(() => { operation = null; });
    return operation;
  }

  async function status() {
    let settings;
    try {
      settings = await loadSettings();
    } catch (error) {
      return {
        phase: "error", configured: false, lastSyncAt: null, unparsed: 0,
        message: error instanceof InboxSettingsError ? error.message : "Could not read the signup inbox settings.",
      };
    }
    if (!settings) {
      return {
        phase: "unconfigured", configured: false, lastSyncAt: null, unparsed: 0,
        message: "Saved signups appear here when the Shopify notification inbox is connected.",
      };
    }

    if (started && state?.source !== settings.sourceKey && !operation) void sync();
    const lastRun = storage().lastRun(settings.sourceKey);
    const current = state?.source === settings.sourceKey ? state : null;
    return {
      phase: operation ? "syncing" : current?.phase ?? (lastRun ? "connected" : "ready"),
      configured: true,
      lastSyncAt: lastRun?.syncedAt ?? null,
      unparsed: lastRun?.unparsed ?? 0,
      message: operation ? null : current?.message ?? null,
    };
  }

  async function poll() {
    const seconds = await sync();
    if (started) {
      timer = setTimeout(poll, seconds * 1000);
      timer.unref();
    }
  }

  return {
    sync,
    status,
    list: (filters) => storage().list(filters),
    exportRows: (filters) => storage().exportRows(filters),
    start() {
      if (started) return;
      started = true;
      void poll();
    },
    async stop() {
      started = false;
      clearTimeout(timer);
      await operation;
      store?.close();
      store = null;
    },
  };
}
