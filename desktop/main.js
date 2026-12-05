// Sandboxed Electron desktop main-process entry point.
// Run via: deno task client-build && npx electron desktop/main.js [-- <quake args>]

import { Desktop_StartHost } from "./host.js";

/** Launches the Electron app when executed under Electron. */
export async function Desktop_Main() {
  // Dynamic specifier keeps `deno check desktop/main.js` independent of the
  // optional Electron runtime binary while loading real Electron at runtime.
  const electronSpecifier = "electron";
  const electron = await import(electronSpecifier);
  const { app } = electron;

  const gotLock = app.requestSingleInstanceLock();
  if (gotLock === false) {
    app.quit();
    return null;
  }

  let activeWin = null;
  app.on("second-instance", () => {
    if (activeWin !== null) {
      if (activeWin.isMinimized()) activeWin.restore();
      activeWin.focus();
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  await app.whenReady();

  const rawArgv = globalThis.process?.argv ?? [];
  const cliArgs = rawArgv.slice(app.isPackaged === true ? 1 : 2);
  const host = await Desktop_StartHost({
    argv: cliArgs,
    dataDir: app.getPath("userData"),
    electron,
  });
  activeWin = host.win;
  // Settings changes wait a moment before reaching settings.json; write any
  // still waiting before the process exits.
  app.on("will-quit", () => {
    try {
      host.store.flushSettings();
    } catch (e) {
      console.warn("Desktop settings write failed: " + e.message);
    }
  });
  return host;
}

if (
  typeof globalThis.process !== "undefined" &&
  globalThis.process?.versions?.electron !== undefined
) {
  // Not awaited: Electron holds app "ready" until the entry module has
  // loaded, so a top-level await of whenReady() never returns.
  Desktop_Main().catch((e) => {
    console.error(e);
    globalThis.process.exit(1);
  });
}
