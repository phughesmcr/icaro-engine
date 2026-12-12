// Electron desktop host lifecycle: loopback static file server, disk store,
// hardened BrowserWindow creation, and narrow IPC handler registration.
// Dependency-injected Electron primitives allow full unit testing under Deno
// without launching Chromium or installing the Electron binary.

import { fileURLToPath } from "node:url";
import { Desktop_ParseArgs } from "./args.js";
import { Desktop_CreateNodeServer } from "./files.js";
import { DESKTOP_IPC_CHANNELS } from "./preload.js";
import {
  Desktop_BuildWebPreferences,
  Desktop_CreateLaunchToken,
  Desktop_IsAllowedNavigation,
  Desktop_SecurityHeaders,
  Desktop_StripDangerousSwitches,
} from "./security.js";
import { Desktop_CreateStore } from "./store.js";

/** Ephemeral port by default: persistence lives on disk via IPC, not origin storage. */
export const DESKTOP_DEFAULT_PORT = 0;

export const DESKTOP_DIST_DIR = fileURLToPath(
  new URL("../web/dist", import.meta.url),
);

export const DESKTOP_PRELOAD_PATH = fileURLToPath(
  new URL("./preload.cjs", import.meta.url),
);

function assertTrustedSender(event, allowedOrigin) {
  const url = event?.senderFrame?.url ?? event?.sender?.getURL?.() ?? "";
  if (Desktop_IsAllowedNavigation(url, allowedOrigin) === false) {
    throw new Error("Rejected IPC from untrusted origin");
  }
}

/**
 * Registers the 8 narrow IPC handlers on Electron's ipcMain, enforcing sender
 * origin checks and routing storage/settings operations to desktop/store.js.
 */
export function Desktop_RegisterIpc(
  ipcMain,
  { allowedOrigin, bootConfig, store, conDebug = false },
) {
  const handle = (channel, fn) => {
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, allowedOrigin);
      return fn(...args);
    });
  };

  handle(DESKTOP_IPC_CHANNELS.bootConfig, () => ({
    ...bootConfig,
    initialSettings: store.getSettingsSnapshot(),
  }));

  // In memory at once (IPC arrives in order); the store writes settings.json
  // shortly after, and on quit.
  handle(DESKTOP_IPC_CHANNELS.settingsSet, (key, value) => {
    store.setSetting(key, value);
  });

  handle(DESKTOP_IPC_CHANNELS.settingsRemove, (key) => {
    store.removeSetting(key);
  });

  handle(DESKTOP_IPC_CHANNELS.storeList, () => store.list());

  handle(DESKTOP_IPC_CHANNELS.storeGet, (key) => store.get(key));

  handle(DESKTOP_IPC_CHANNELS.storePut, async (key, data) => {
    await store.put(key, data);
  });

  handle(DESKTOP_IPC_CHANNELS.storeRemove, async (key) => {
    await store.remove(key);
  });

  // -condebug only: the log is the one file the page may write, and without
  // the flag it can write nothing
  handle(DESKTOP_IPC_CHANNELS.logAppend, (text) => {
    if (conDebug !== true) throw new Error("-condebug is off");
    store.appendConsoleLog(text);
  });

  return () => {
    if (typeof ipcMain.removeHandler !== "function") return;
    for (const channel of Object.values(DESKTOP_IPC_CHANNELS)) {
      ipcMain.removeHandler(channel);
    }
  };
}

/**
 * Starts the hardened Electron desktop host:
 * 1. Warns of dangerous Chromium switches and parses native Quake CLI args.
 * 2. Hydrates disk-backed settings.json and userdata/ store.
 * 3. Starts the loopback HTTP file server with per-launch random token + CSP.
 * 4. Opens a sandboxed BrowserWindow with contextIsolation and preload bridge.
 */
export async function Desktop_StartHost({
  argv,
  distDir = DESKTOP_DIST_DIR,
  preloadPath = DESKTOP_PRELOAD_PATH,
  dataDir,
  electron,
  port = DESKTOP_DEFAULT_PORT,
  createServer = Desktop_CreateNodeServer,
  releaseFetch = null,
}) {
  const { safeArgv, stripped } = Desktop_StripDangerousSwitches(argv);
  // Chromium and Node applied these at startup; removing them here only
  // keeps them out of the game's arguments (see the function's comment).
  for (const flag of stripped) {
    if (flag.startsWith("-") === false) continue; // a switch's value
    console.warn(
      "Desktop security: " + flag +
        " is in effect (Chromium/Node applied it at startup); the game ignores it",
    );
  }

  const parsed = Desktop_ParseArgs(safeArgv);
  for (const message of parsed.messages) {
    console.log(message);
  }

  const store = Desktop_CreateStore(dataDir);
  await store.loadSettings();

  const token = Desktop_CreateLaunchToken();
  const server = await createServer({
    port,
    roots: {
      dist: distDir,
      basedir: parsed.basedir,
      lqMirror: parsed.lqMirror,
    },
    headers: Desktop_SecurityHeaders(),
    token,
    // Chromium's network stack, so the system's proxy settings apply
    releaseFetch: releaseFetch ??
      (electron.net != null ?
        (url, init) => electron.net.fetch(url, init) :
        globalThis.fetch),
  });

  const allowedOrigin = new URL(server.url).origin;
  const webPreferences = Desktop_BuildWebPreferences(preloadPath);

  const bootConfig = {
    argv: parsed.argv,
    startupCommands: parsed.startupCommands,
    base: parsed.base,
    basedir: parsed.basedir,
    renderer: parsed.renderer,
    trustedCertHashes: parsed.trustedCertHashes,
  };

  const conDebug = parsed.argv.includes("-condebug");
  if (conDebug) {
    try {
      store.resetConsoleLog();
    } catch {
      console.warn("Error: Unable to create log file " + store.logPath);
    }
  }

  const unregisterIpc = Desktop_RegisterIpc(electron.ipcMain, {
    allowedOrigin,
    bootConfig,
    store,
    conDebug,
  });

  let win = new electron.BrowserWindow({
    title: "Icaro Engine",
    width: parsed.width ?? 1280,
    height: parsed.height ?? 800,
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    webPreferences,
  });

  // The window's security hooks are installed unconditionally: an Electron
  // without one of these methods throws here rather than loading the page
  // without that policy.
  // Attach the per-launch token strictly to requests for our loopback origin.
  win.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: [allowedOrigin + "/*"] },
    (details, callback) => {
      const requestHeaders = {
        ...(details.requestHeaders ?? {}),
        "X-Icaro-Token": token,
      };
      callback({ requestHeaders });
    },
  );

  // Block navigation away from the local loopback origin and deny popups.
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (Desktop_IsAllowedNavigation(targetUrl, allowedOrigin) === false) {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  const shutdown = async () => {
    unregisterIpc();
    store.flushSettings();
    await server.close();
  };

  win.on("closed", () => {
    win = null;
    shutdown().catch((e) => {
      console.warn("Desktop shutdown failed: " + e.message);
    });
  });

  await win.loadURL(server.url);
  return { win, url: server.url, host: server.host, token, store, shutdown };
}
