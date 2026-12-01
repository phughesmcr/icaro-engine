// Narrow typed IPC bridge exposed by the Electron sandboxed preload script.
// Exposes ONLY the 8 explicitly allowed methods on window.__icaroDesktop —
// never ipcRenderer, require, fs, or process.

/** Canonical IPC channel names shared by desktop/preload.* and desktop/host.js. */
export const DESKTOP_IPC_CHANNELS = Object.freeze({
  bootConfig: "icaro:boot-config",
  settingsSet: "icaro:settings-set",
  settingsRemove: "icaro:settings-remove",
  storeList: "icaro:store-list",
  storeGet: "icaro:store-get",
  storePut: "icaro:store-put",
  storeRemove: "icaro:store-remove",
  toggleFullscreen: "icaro:toggle-fullscreen",
});

/** Expected public method names on globalThis.__icaroDesktop. */
export const DESKTOP_BRIDGE_METHODS = Object.freeze([
  "getBootConfig",
  "settingsSet",
  "settingsRemove",
  "storeList",
  "storeGet",
  "storePut",
  "storeRemove",
  "toggleFullscreen",
]);

/**
 * Builds the frozen __icaroDesktop API object wrapping Electron's ipcRenderer.
 * Rejects any unexpected arguments before invoking IPC.
 */
export function Desktop_CreateBridge(ipcRenderer) {
  if (
    ipcRenderer === null || typeof ipcRenderer !== "object" ||
    typeof ipcRenderer.invoke !== "function"
  ) {
    throw new Error("Desktop_CreateBridge: valid ipcRenderer is required");
  }

  return Object.freeze({
    getBootConfig: () => ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.bootConfig),
    settingsSet: (key, value) =>
      ipcRenderer.invoke(
        DESKTOP_IPC_CHANNELS.settingsSet,
        String(key),
        String(value),
      ),
    settingsRemove: (key) =>
      ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.settingsRemove, String(key)),
    storeList: () => ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.storeList),
    storeGet: (key) =>
      ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.storeGet, String(key)),
    storePut: (key, data) => {
      if (
        !(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)
      ) {
        return Promise.reject(
          new Error("storePut expects Uint8Array or ArrayBuffer"),
        );
      }
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      return ipcRenderer.invoke(
        DESKTOP_IPC_CHANNELS.storePut,
        String(key),
        bytes,
      );
    },
    storeRemove: (key) =>
      ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.storeRemove, String(key)),
    toggleFullscreen: () =>
      ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.toggleFullscreen),
  });
}

/** Exposes the frozen __icaroDesktop bridge through Electron's contextBridge. */
export function Desktop_ExposeBridge(contextBridge, ipcRenderer) {
  const bridge = Desktop_CreateBridge(ipcRenderer);
  contextBridge.exposeInMainWorld("__icaroDesktop", bridge);
  return bridge;
}
