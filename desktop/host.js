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
  Desktop_ValidateWebPreferences,
} from "./security.js";
import { Desktop_CreateStore } from "./store.js";

/** Ephemeral port by default: persistence lives on disk via IPC, not origin storage. */
export const DESKTOP_DEFAULT_PORT = 0;

export const DESKTOP_DIST_DIR = fileURLToPath(
  new URL("../cloudflare/client/dist", import.meta.url),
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
  { allowedOrigin, bootConfig, store, getWindow },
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

  handle(DESKTOP_IPC_CHANNELS.settingsSet, async (key, value) => {
    await store.setSetting(key, value);
  });

  handle(DESKTOP_IPC_CHANNELS.settingsRemove, async (key) => {
    await store.removeSetting(key);
  });

  handle(DESKTOP_IPC_CHANNELS.storeList, () => store.list());

  handle(DESKTOP_IPC_CHANNELS.storeGet, (key) => store.get(key));

  handle(DESKTOP_IPC_CHANNELS.storePut, async (key, data) => {
    await store.put(key, data);
  });

  handle(DESKTOP_IPC_CHANNELS.storeRemove, async (key) => {
    await store.remove(key);
  });

  handle(DESKTOP_IPC_CHANNELS.toggleFullscreen, () => {
    const win = getWindow();
    if (win === null || win === undefined) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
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
 * 1. Strips dangerous Chromium switches and parses native Quake CLI args.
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
}) {
  const { safeArgv, stripped } = Desktop_StripDangerousSwitches(argv);
  for (const flag of stripped) {
    console.warn("Desktop security: stripped switch " + flag);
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
  });

  const allowedOrigin = new URL(server.url).origin;
  const webPreferences = Desktop_BuildWebPreferences(preloadPath);
  Desktop_ValidateWebPreferences(webPreferences);

  const bootConfig = {
    argv: parsed.argv,
    startupCommands: parsed.startupCommands,
    base: parsed.base,
    basedir: parsed.basedir,
    renderer: parsed.renderer,
    trustedCertHashes: parsed.trustedCertHashes,
  };

  let win = null;
  const unregisterIpc = Desktop_RegisterIpc(electron.ipcMain, {
    allowedOrigin,
    bootConfig,
    store,
    getWindow: () => win,
  });

  win = new electron.BrowserWindow({
    title: "Icaro Engine",
    width: 1280,
    height: 800,
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    webPreferences,
  });

  // Attach the per-launch token strictly to requests for our loopback origin.
  const webRequest = win.webContents?.session?.webRequest;
  if (
    webRequest != null && typeof webRequest.onBeforeSendHeaders === "function"
  ) {
    webRequest.onBeforeSendHeaders(
      { urls: [allowedOrigin + "/*"] },
      (details, callback) => {
        const requestHeaders = {
          ...(details.requestHeaders ?? {}),
          "X-Icaro-Token": token,
        };
        callback({ requestHeaders });
      },
    );
  }

  // Block navigation away from the local loopback origin and deny popups.
  if (typeof win.webContents?.on === "function") {
    win.webContents.on("will-navigate", (event, targetUrl) => {
      if (Desktop_IsAllowedNavigation(targetUrl, allowedOrigin) === false) {
        event.preventDefault();
      }
    });
  }
  if (typeof win.webContents?.setWindowOpenHandler === "function") {
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  }

  const shutdown = async () => {
    unregisterIpc();
    await server.close();
  };

  if (typeof win.on === "function") {
    win.on("closed", () => {
      win = null;
      shutdown().catch(() => {});
    });
  }

  await win.loadURL(server.url);
  return { win, url: server.url, host: server.host, token, store, shutdown };
}
