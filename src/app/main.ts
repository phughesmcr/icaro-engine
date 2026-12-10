// Origin: Icaro; WinQuake/sys_win.c
// Icaro Engine entry point
// Equivalent to WinQuake/sys_win.c WinMain() + main()
//
// This file holds only what the intro page needs: the engine, three.js and
// the game modules are in src/app/engine_start.ts, which the page starts
// loading at once but runs only after Intro_Gate, so the intro is drawn
// without waiting for them (docs/perf/perf-bundle-2026-12.md).

import { Sys_Error, Sys_Init, Sys_Printf } from "../platform/sys.ts";
import "../platform/browser/sys_browser.ts";
import {
  Desktop_Init,
  Desktop_IsPresent,
} from "../platform/desktop/adapter.ts";
import {
  URLCfg_Argv,
  URLCfg_BaseDirs,
  URLCfg_DefaultGameSearch,
  URLCfg_Parse,
} from "../platform/browser/url_config.ts";
import { Intro_Gate } from "../platform/browser/intro.ts";
import { PWA_InitLaunchQueue } from "../platform/browser/pwa_launch.ts";
import { Pak_OnPrefetched } from "../platform/pak_prefetch.ts";
import { Products_Set } from "../platform/ports/products_port.ts";
import { quakeProducts } from "../games/quake/products.ts";

Products_Set(quakeProducts);

// Web-only: a page built for a fork's game directory (web/build/build.js
// client-build-game) names it in a <meta>; a URL that names no
// content gets ?base=icaro&game=<game> before anything reads it
// (URLCfg_DefaultGameSearch), so the launcher, a reload and a shared link all
// see the game
function DefaultGame_Apply() {
  const meta = document.querySelector('meta[name="icaro-game"]');
  const search = URLCfg_DefaultGameSearch(
    location.search,
    meta !== null ? meta.getAttribute("content") : null,
  );
  if (search === null) return;
  history.replaceState(
    history.state,
    "",
    location.pathname + search + location.hash,
  );
}
DefaultGame_Apply();

// The engine starts downloading now, in parallel with the intro page. A
// failure is reported where main() awaits it, not as an unhandled rejection
// here.
const enginePromise = import("./engine_start.ts");
enginePromise.catch(() => {});
let engine: typeof import("./engine_start.ts") | null = null;
enginePromise.then((module) => {
  engine = module;
}, () => {});

// web-only: set up before the game can rewrite the page's URL. No game runs
// until the engine has loaded.
PWA_InitLaunchQueue(
  window,
  () => engine !== null && engine.Engine_IsPlaying(),
);

// Web-only: sw.js caches the game for offline play and instant repeat
// launches. Once the page has loaded, it is told which files the page
// fetched before the worker was in control, and which of Icaro's paks the
// launcher has fetched: those may arrive before the worker is in control, and
// the engine then doesn't ask for them again. ?sw=off unregisters it.
// Not on desktop: the host serves the files from disk on a new loopback port
// each launch, so a worker's cache would only fill the profile.
function SW_Register() {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !window.isSecureContext ||
    Desktop_IsPresent()
  ) {
    return;
  }
  if (new URLSearchParams(window.location.search).get("sw") === "off") {
    navigator.serviceWorker.getRegistrations().then((regs) =>
      regs.forEach((r) => r.unregister())
    );
    return;
  }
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
        Pak_OnPrefetched((url) => {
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
SW_Register();

async function main() {
  try {
    Sys_Init();

    // Initialize desktop bridge before Intro_Gate and UD_MountPaks so disk
    // settings, disk userdata store, trusted WT cert hashes, and native CLI
    // argv are active from the start. Returns null in a standard browser tab.
    const desktop = await Desktop_Init();

    // Every URL parameter is checked in url_config.ts; the messages say
    // what it ignored
    const urlParams = new URLSearchParams(window.location.search);
    const urlCfg = URLCfg_Parse(urlParams);
    for (const message of urlCfg.messages) Sys_Printf("%s\n", message);

    // On desktop, let native CLI -base/-basedir inform Intro_Gate without
    // round-tripping untrusted URL parameters.
    const introParams = new URLSearchParams(urlParams);
    if (
      desktop !== null && desktop.base !== null &&
      introParams.has("base") === false
    ) {
      introParams.set("base", desktop.base);
    }

    // No game starts, and neither LibreQuake nor a player's data is fetched,
    // before a person presses Play on the intro page
    const base = await Intro_Gate(introParams);
    let withGame = true;
    if (
      base === "librequake" && urlCfg.games.length > 0 && urlCfg.base === null
    ) {
      // the link asked for a pack of id's data, which isn't in this browser
      // (the intro page said so): play LibreQuake without the pack
      withGame = false;
    }
    const { basedir, id1dir, message: baseMessage } = URLCfg_BaseDirs(base);
    if (baseMessage !== null) Sys_Printf("%s\n", baseMessage);

    // The desktop's command line picks the game when it has flags (argv[0] is
    // the program's name); without any, the page's ?game= does, as the
    // launcher's and the Game data panel's Play buttons set it
    const urlArgv = URLCfg_Argv(urlCfg, withGame);
    const argv = desktop !== null && desktop.argv.length > 0 &&
        (desktop.argv.length > 1 || urlArgv.length === 0) ?
      [...desktop.argv] :
      urlArgv;

    const { Engine_Start } = await enginePromise;
    await Engine_Start({
      desktop,
      urlCfg,
      urlParams,
      base,
      basedir,
      id1dir,
      argv,
    });
  } catch (e) {
    console.error("Icaro Engine Fatal Error:", e);
    Sys_Error((e as Error).message);
  }
}

main();
