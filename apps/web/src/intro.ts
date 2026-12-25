// Origin: Icaro
// The launcher's gate (web-only, no C source), in the entry chunk before the
// engine: whether to ask what to play, and what a launch wants. The page it
// shows is launcher.ts. apps/web/src/main.ts waits on introGate before it loads any
// game data. Once the page is painted it fetches Icaro's own two paks, about
// 100 kB compressed, so that Play is quick (platform/pak_prefetch.ts), unless the
// browser asks to save data. LibreQuake and a player's own data are never
// fetched until a person presses a button here, so crawlers, link previews
// and other bots that load the page don't download them (and sw.js fetches no
// pak on install). The site serves no id pak, so id's data is never started
// without the player's pak0.pak. The one exception is a local development host
// (introIsDevHost), where the page asks with HEAD whether static/ serves
// id1's paks, so a developer's own copies start without being added, and
// whether it serves LibreQuake (deno task fetch-data), so it isn't downloaded
// into each new origin's storage (every dev-server port is one). A plain http
// page on another host (deno task lan) asks for LibreQuake alone; on any other
// page nothing is asked.
//
// A person who has pressed Play on this device before skips the page when what
// they start needs no download: that state (localStorage) is only ever written
// by a click there or in the Game data panel, so a bot loading the page fresh
// still stops here. ?launcher=1 shows it anyway.
// docs/wiki/web.md and docs/wiki/games.md#librequake have the rules.

/// <reference lib="dom" />

import { pakPrefetch } from "../../../src/platform/pak_prefetch.ts";
import {
  storageGetSetting,
  storageSetSetting,
  type StorageStore,
} from "../../../src/platform/ports/storage_port.ts";
import { UD_LQ_PREFIX } from "../../../src/platform/librequake_release.ts";
import {
  lqInstall,
  lqInstalled,
} from "../../../src/platform/browser/librequake.ts";
import { padUserActive } from "../../../src/platform/browser/pad_nav.ts";
import {
  urlCfgGames,
  urlCfgLauncher,
} from "../../../src/platform/browser/url_config.ts";
import {
  UD_CHOICE_KEY,
  udImport,
  udLaunchURL,
  udOpenStore,
  udPakKey,
  udRememberChoice,
} from "../../../src/platform/browser/userdata.ts";
import {
  INTRO_ID1_PAK,
  INTRO_PLAYED_KEY,
  type IntroEnv,
  introFirstPak,
  type IntroPaks,
  introStored,
  type IntroWanted,
  launcherShow,
} from "./launcher.ts";

/** introDecide's inputs */
interface IntroDecideArgs {
  readonly params: URLSearchParams;
  readonly played: boolean;
  readonly choice: string | null;
  readonly installed: boolean;
  readonly id1?: boolean;
  /**
   * The page may be skipped on a first visit too: a ?map= link on a local
   * development host that serves LibreQuake (see introGate)
   */
  readonly devMap?: boolean;
}

/** introDecide's answer: start at once, or ask */
type IntroDecision =
  | { readonly start: string | null }
  | { readonly ask: IntroWanted };

/** Calls fn after the next paint: never in a tab that isn't shown. */
export function introAfterPaint(fn: () => void): void {
  // a frame's callbacks run before its paint, and a task they queue after it
  globalThis.requestAnimationFrame(() => setTimeout(fn, 0));
}

/** Whether the browser's Save-Data setting is on (Network Information API). */
export function introSaveData(): boolean {
  const nav = globalThis.navigator as
    | (Navigator & { readonly connection?: { readonly saveData?: boolean } })
    | undefined;
  return nav?.connection?.saveData === true;
}

// A link names content needing id's data with ?game= (mission packs and
// add-ons), read through url_config.ts as apps/web/src/main.ts reads it: a name it
// ignores (?game=../x) asks for nothing here either. Links to a game server
// (?connect) and to a map (?map, as agents use) start LibreQuake. A room
// (?room) starts on Icaro's base until the lobby says what it runs.

/**
 * How long a local pak's HEAD may take before it counts as absent. Long: a
 * development server that is still compiling the page's modules answers after
 * seconds, and LibreQuake would then be downloaded again (115 MB), or on
 * deno task lan's page, which can't check a download, not be playable.
 */
const INTRO_LOCAL_TIMEOUT_MS = 30_000;

// The hosts introLocalPaks asks: this machine, as location.hostname writes
// it. Not *.localhost or LAN addresses.
const INTRO_DEV_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether hostname (location.hostname) is a local development host. */
export function introIsDevHost(hostname: string): boolean {
  return INTRO_DEV_HOSTS.has(hostname);
}

// Whether a local server answers a HEAD for path with a file: a 2xx that
// isn't HTML (a server's fallback page for a missing file)
async function introServed(
  path: string,
  doFetch: typeof fetch,
): Promise<boolean> {
  try {
    const response = await doFetch(path, {
      method: "HEAD",
      cache: "no-store",
      // a hung local server mustn't hold the intro page for good
      signal: typeof AbortSignal.timeout === "function" ?
        AbortSignal.timeout(INTRO_LOCAL_TIMEOUT_MS) :
        undefined,
    });
    const type = response.headers.get("content-type") ?? "";
    return response.ok && type.startsWith("text/html") === false;
  } catch {
    return false;
  }
}

/**
 * On a local development host only, whether static/ serves dir's paks (a
 * udPakKey directory: id1/pak0, or the rerelease's id1) where
 * apps/web/src/main.ts fetches them when none is stored (pak0.pak, then id1's pak1.pak):
 * { pak0, pak1 }. Each is one HEAD request, so nothing is downloaded. A 2xx
 * that is HTML (a server's fallback page) doesn't count. Any other host gets
 * { pak0: false, pak1: false } without a request.
 */
export async function introLocalPaks(
  hostname: string,
  doFetch: typeof fetch = globalThis.fetch,
  dir = INTRO_ID1_PAK,
): Promise<IntroPaks> {
  if (introIsDevHost(hostname) === false || typeof doFetch !== "function") {
    return { pak0: false, pak1: false };
  }
  const pak0 = await introServed(udPakKey(dir), doFetch);
  const pak1 = pak0 && dir === INTRO_ID1_PAK &&
    await introServed(udPakKey("id1"), doFetch);
  return { pak0, pak1 };
}

/**
 * Whether static/ serves LibreQuake where ?base=librequake fetches it when it
 * isn't stored (its pak0.pak under static/librequake/id1/): one HEAD request,
 * as introLocalPaks. Asked only of a local development host and of a plain
 * http page, as deno task lan serves: that page has no crypto.subtle to check
 * a download with. Any other host gets false without a request, so the site's
 * visitors still download it.
 */
export async function introLocalLibreQuake(
  hostname: string,
  doFetch: typeof fetch = globalThis.fetch,
  secure: boolean = globalThis.isSecureContext !== false,
): Promise<boolean> {
  if (
    (secure && introIsDevHost(hostname) === false) ||
    typeof doFetch !== "function"
  ) {
    return false;
  }
  return await introServed(UD_LQ_PREFIX + "pak0.pak", doFetch);
}

/**
 * The content a launch wants, from its URL, the person's last pick, whether
 * they have played here before (played) and whether id's data is stored here
 * (id1: id1's pak0.pak, or the rerelease's for ?base=rerelease):
 * { base, named, missing } where base is what apps/web/src/main.ts reads as
 * ?base (null for id's data in static/, "librequake", "rerelease", "icaro", or
 * an unknown value apps/web/src/main.ts reports), named is true when the URL chose it, and
 * missing is true when the URL asked for id's data but none is stored: base is
 * then "librequake", since id's data would 404. ?base=id1 and ?base=rerelease
 * ask for id's data by name.
 *
 * With nothing in the URL: the last pick; else LibreQuake for someone who has
 * played before (an update doesn't move them), Icaro's base on a first visit.
 * A pick of id's data with none stored counts as no pick by someone who has
 * played.
 */
export function introWant(
  params: URLSearchParams,
  choice: string | null,
  id1 = false,
  played = false,
): IntroWanted {
  const base = params.get("base");
  const rerelease = base === "rerelease";
  if (base !== null && base !== "id1" && rerelease === false) {
    return { base, named: true };
  }
  if (base !== null || urlCfgGames(params).length > 0) {
    if (id1) {
      return { base: rerelease ? base : null, named: true, missing: false };
    }
    return { base: "librequake", named: true, missing: true };
  }
  // What a room runs isn't known until the lobby answers: start on the base
  // that needs no download, and rtc_lobby.ts checkContent moves the page to
  // the room's
  if (params.has("room") && params.has("connect") === false) {
    return { base: "icaro", named: true, missing: false };
  }
  if (params.has("connect") || params.has("map")) {
    return { base: "librequake", named: true, missing: false };
  }
  if (choice === "id1" && id1) return { base: null, named: false };
  if (choice === "icaro" || (choice === null && played === false)) {
    return { base: "icaro", named: false };
  }
  return { base: "librequake", named: false };
}

/**
 * Whether the launcher must ask: { start: base } to go straight on, or
 * { ask: want } (see introWant). It asks unless a person pressed Play on
 * this device before (played), or the URL is a devMap link to LibreQuake,
 * and the content is there without a download; a URL that asked for id's
 * data it can't have always shows its page, as ?launcher=1 does.
 */
export function introDecide(
  { params, played, choice, installed, id1, devMap }: IntroDecideArgs,
): IntroDecision {
  const want = introWant(params, choice, id1 === true, played);
  const download = want.base === "librequake" && installed === false;
  const known = played || (devMap === true && want.base === "librequake");
  if (
    known && download === false && want.missing !== true &&
    urlCfgLauncher(params) === false
  ) {
    return { start: want.base };
  }
  return { ask: want };
}

/** The persistent settings, store and installer, as introGate uses them. */
function introBrowserEnv(): IntroEnv {
  return {
    document: globalThis.document,
    get: (key) => storageGetSetting(key),
    set: (key, value) => {
      storageSetSetting(key, value);
    },
    remember: udRememberChoice,
    openStore: udOpenStore,
    localPaks: (dir) =>
      introLocalPaks(globalThis.location?.hostname ?? "", undefined, dir),
    localLibreQuake: () =>
      introLocalLibreQuake(globalThis.location?.hostname ?? ""),
    install: lqInstall,
    importPaks: udImport,
    navigate: (query) => {
      const page = globalThis.location;
      page.href = udLaunchURL(page.pathname, page.search, query);
    },
    canDrop: () =>
      globalThis.matchMedia?.("(any-pointer: fine)").matches ===
        true,
    persist: () => globalThis.navigator?.storage?.persist?.().catch(() => {}),
    afterPaint: introAfterPaint,
    saveData: introSaveData,
    prefetch: pakPrefetch,
    gamepads: () => {
      try {
        return globalThis.navigator?.getGamepads?.() ?? [];
      } catch {
        return []; // a permissions policy refuses
      }
    },
    frame: (fn) => {
      globalThis.requestAnimationFrame(() => fn());
    },
    userActive: padUserActive,
  };
}

/**
 * Called by apps/web/src/main.ts before any game data loads: resolves to the ?base value
 * apps/web/src/main.ts should use (see introWant) once a person has picked what to play,
 * or at once when introDecide says the launcher can be skipped. env stands in
 * for the browser in tests.
 */
export async function introGate(
  params: URLSearchParams,
  env: IntroEnv = introBrowserEnv(),
): Promise<string | null> {
  let store: StorageStore | null = null;
  try {
    store = await env.openStore();
  } catch {
    // no storage: LibreQuake can't be kept, id's data still plays
  }
  let installed = (await lqInstalled(store)) !== null;
  // id1's pak0.pak is what a player adds, here or in Options, Game data;
  // pak1.pak makes it registered Quake. ?base=rerelease has its own pak0.pak
  const stored = await introStored(store);
  const firstPak = introFirstPak(params);
  let id1 = stored.some((i) => i.key === udPakKey(firstPak));
  // id's paks that a development host's static/ serves, not stored
  const served: string[] = [];
  // a developer's own paks in static/, on a local development host only
  // (only when the URL names no base or id's: another base never needs it)
  const base = params.get("base");
  if (
    id1 === false && typeof env.localPaks === "function" &&
    (base === null || base === "id1" || base === "rerelease")
  ) {
    const local = await env.localPaks(firstPak);
    id1 = local.pak0 === true;
    if (id1) served.push(udPakKey(firstPak));
    if (id1 && local.pak1) served.push(udPakKey("id1"));
  }
  // LibreQuake served by this host's static/ plays from there, as if
  // installed (introLocalLibreQuake). Icaro deviation, dev hosts only: a
  // ?map= link (as agents use) then starts without the page on a first visit
  // too, since each dev-server port is a new origin with no Play remembered;
  // it writes no "played" state
  let devMap = false;
  if (
    installed === false && typeof env.localLibreQuake === "function" &&
    (base === null || base === "librequake")
  ) {
    installed = await env.localLibreQuake();
    devMap = installed && params.has("map") &&
      globalThis.isSecureContext !== false;
  }
  const decision = introDecide({
    params,
    played: env.get(INTRO_PLAYED_KEY) === "1",
    choice: env.get(UD_CHOICE_KEY),
    installed,
    id1,
    devMap,
  });
  if ("start" in decision) return decision.start;

  return await launcherShow(env, {
    params,
    want: decision.ask,
    store,
    installed,
    served,
    stored,
  });
}
