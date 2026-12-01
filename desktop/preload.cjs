// Sandboxed Electron preload script (CommonJS required by Electron sandbox: true
// when the repository package.json uses "type": "module").
// Mirrors desktop/preload.js exactly; tests/desktop_test.js verifies parity.
"use strict";

// deno-lint-ignore no-undef
const { contextBridge, ipcRenderer } = require("electron");

const CHANNELS = Object.freeze({
  bootConfig: "icaro:boot-config",
  settingsSet: "icaro:settings-set",
  settingsRemove: "icaro:settings-remove",
  storeList: "icaro:store-list",
  storeGet: "icaro:store-get",
  storePut: "icaro:store-put",
  storeRemove: "icaro:store-remove",
  toggleFullscreen: "icaro:toggle-fullscreen",
});

contextBridge.exposeInMainWorld(
  "__icaroDesktop",
  Object.freeze({
    getBootConfig: () => ipcRenderer.invoke(CHANNELS.bootConfig),
    settingsSet: (key, value) =>
      ipcRenderer.invoke(CHANNELS.settingsSet, String(key), String(value)),
    settingsRemove: (key) =>
      ipcRenderer.invoke(CHANNELS.settingsRemove, String(key)),
    storeList: () => ipcRenderer.invoke(CHANNELS.storeList),
    storeGet: (key) => ipcRenderer.invoke(CHANNELS.storeGet, String(key)),
    storePut: (key, data) => {
      if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) {
        return Promise.reject(
          new Error("storePut expects Uint8Array or ArrayBuffer"),
        );
      }
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      return ipcRenderer.invoke(CHANNELS.storePut, String(key), bytes);
    },
    storeRemove: (key) => ipcRenderer.invoke(CHANNELS.storeRemove, String(key)),
    toggleFullscreen: () => ipcRenderer.invoke(CHANNELS.toggleFullscreen),
  }),
);
