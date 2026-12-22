// Origin: Icaro; WinQuake/sys_win.c
// Icaro Engine entry point
// Equivalent to WinQuake/sys_win.c WinMain() + main()
//
// This file holds only what the intro page needs: the engine, three.js and
// the game modules are in apps/web/src/engine_start.ts, which the page starts
// loading at once but runs only after introGate, so the intro is drawn
// without waiting for them.

import "./error_display_install.ts";
import {
  sysError,
  sysInit,
  sysIsFatalError,
  sysPrintf,
  sysSetPage,
} from "../../../src/platform/sys.ts";
import { browserPageHooks } from "../../../src/platform/browser/page.ts";
import {
  crashNote,
  crashPageStarted,
} from "../../../src/platform/browser/error_display.ts";
import {
  urlCfgArgv,
  urlCfgBaseDirs,
  urlCfgDefaultGameSearch,
} from "../../../src/platform/browser/url_config.ts";
import { introGate } from "./intro.ts";
import { itchPageHooks, itchRoom } from "./itch_room.ts";
import { pwaInitLaunchQueue } from "./pwa_launch.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  pakOnPrefetched,
  pakPrefetch,
} from "../../../src/platform/pak_prefetch.ts";
import { productsSet } from "../../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";
import {
  PAGE_GAME_META,
  pageItchURL,
  pageOnItch,
  pageSetting,
} from "../../../src/platform/page_settings.ts";

productsSet(quakeProducts);
sysSetPage(pageOnItch() ? itchPageHooks(browserPageHooks) : browserPageHooks);

// what the page was opened with, before addressApply rewrites it
const loadedURL = location.href;

// Web-only: a page built for a fork's game directory (tools/client-build/build.js
// client-build-game) names it in a <meta>; a URL that names no
// content gets ?base=icaro&game=<game> before anything reads it
// (urlCfgDefaultGameSearch), so the launcher, a reload and a shared link all
// see the game. On itch.io the room an invite names goes in first (itch_room.ts)
function addressApply() {
  const itch = pageItchURL();
  const room = itch === null ? null : itchRoom(itch);
  let search = location.search;
  if (room !== null) {
    const params = new URLSearchParams(search);
    params.set("room", room);
    search = "?" + params.toString();
  }
  search = urlCfgDefaultGameSearch(search, pageSetting(PAGE_GAME_META)) ??
    search;
  if (search === location.search) return;
  history.replaceState(
    history.state,
    "",
    location.pathname + search + location.hash,
  );
}
addressApply();

// The engine starts downloading now, in parallel with the intro page. A
// failure is reported where main() awaits it, not as an unhandled rejection
// here.
const enginePromise = import("./engine_start.ts");
enginePromise.catch(() => {});
let engine: typeof import("./engine_start.ts") | null = null;
enginePromise.then((module) => {
  engine = module;
}, () => {});

// The games this page ships, which main() hands to the engine. Asked for after
// engine_start.ts has run, so a dev server can't run the client halves ahead of
// the engine's own modules
const gamesPromise = enginePromise.then(() =>
  import("../../../src/games/client_registry.ts")
);
gamesPromise.catch(() => {});

// web-only. No game runs until the engine has loaded.
pwaInitLaunchQueue(
  window,
  () => engine !== null && engine.engineIsPlaying(),
  loadedURL,
);

declare global {
  interface ImportMeta {
    /** Set by Vite; absent when the source is served any other way */
    env?: { DEV: boolean };
  }
}

// Web-only: sw.js caches the game for offline play and instant repeat
// launches. Once the page has loaded, it is told which files the page
// fetched before the worker was in control, and which of Icaro's paks the
// launcher has fetched: those may arrive before the worker is in control, and
// the engine then doesn't ask for them again. ?sw=off unregisters it. The
// Vite dev server registers none: fetching sw.js again after a restart or a
// port change fails, and logs an error that hides real ones. A page packaged
// for itch.io has no sw.js.
function swRegister() {
  if (
    pageOnItch() ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !window.isSecureContext
  ) {
    return;
  }
  if (new URLSearchParams(window.location.search).get("sw") === "off") {
    navigator.serviceWorker.getRegistrations().then((regs) =>
      regs.forEach((r) => r.unregister())
    );
    return;
  }
  if (import.meta.env?.DEV === true) return;
  const register = () => {
    navigator.serviceWorker.register("sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        const urls = performance.getEntriesByType("resource").map((e) =>
          e.name
        );
        if (reg.active !== null) {
          reg.active.postMessage({ type: "cache-urls", urls });
        }
        pakOnPrefetched((url) => {
          reg.active?.postMessage({
            type: "cache-urls",
            urls: [new URL(url, location.href).href],
          });
        });
      })
      .catch((e) => console.warn("Service worker not registered:", e));
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register);
}
swRegister();

async function main() {
  crashPageStarted();
  try {
    sysInit();

    const urlParams = new URLSearchParams(window.location.search);

    // No game starts, and neither LibreQuake nor a player's data is fetched,
    // before a person presses Play on the intro page
    const base = await introGate(urlParams);
    // Icaro's own paks arrive beside the engine's code, not after it (the
    // launcher has asked for them already if it was up for a moment)
    pakPrefetch(PAK_ENGINE_URL);
    if (base === "icaro") pakPrefetch(PAK_BASE_URL);

    // Every URL parameter is checked in url_config.ts; the messages say
    // what it ignored. The engine chunk parses them (engineParseURL), as the
    // ?cfg. allowlist is complete only once it has loaded
    const { engineStart, engineParseURL } = await enginePromise;
    const { contentGame } = await gamesPromise;
    const urlCfg = engineParseURL(urlParams);
    for (const message of urlCfg.messages) sysPrintf("%s\n", message);

    const { basedir, id1dir, message: baseMessage } = urlCfgBaseDirs(base);
    if (baseMessage !== null) sysPrintf("%s\n", baseMessage);

    // The page's ?game= picks the game, as the launcher's and the Game data
    // panel's Play buttons set it
    const argv = urlCfgArgv(urlCfg, base);

    await engineStart({
      choice: contentGame,
      urlCfg,
      urlParams,
      base,
      basedir,
      id1dir,
      argv,
    });
  } catch (e) {
    console.error("Icaro Engine Fatal Error:", e);
    // a sysError has shown the crash screen already
    if (sysIsFatalError(e)) return;
    crashNote(e);
    sysError(e instanceof Error ? e.message : String(e));
  }
}

main();
