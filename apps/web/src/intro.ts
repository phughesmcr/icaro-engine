// Origin: Icaro
// The launcher (web-only, no C source): the first screen, drawn by the entry
// chunk before the engine. apps/web/src/main.ts waits on introGate before it loads any
// game data. Once it is painted it fetches Icaro's own two paks, about 100 kB
// compressed, so that Play is quick (platform/pak_prefetch.ts), unless the
// browser asks to save data. LibreQuake and a player's own data are never
// fetched until a person presses a button here, so crawlers, link previews
// and other bots that load the page don't download them (and sw.js fetches no
// pak on install). Play starts
// Icaro's own base (docs/wiki/base-content.md); beside it are LibreQuake,
// downloaded on first use (librequake.ts), and "Your Quake data": the player's
// own paks and mods, added with a file picker or dropped on the page, and a
// list of the games what is stored can start (userdata.ts). The Multiplayer
// card joins a room by its code, through ?room=, and shows the code of a room
// link; hosting and browsing rooms stay in the game's menus. The site serves no
// id pak, so id's data is never started without the player's pak0.pak. The one exception is a local development host
// (introIsDevHost), where the page asks with HEAD whether static/ serves
// id1's paks, so a developer's own copies start without being added, and
// whether it serves LibreQuake (deno task fetch-data), so it isn't downloaded
// into each new origin's storage (every dev-server port is one). A plain http
// page on another host (deno task lan) asks for LibreQuake alone; on any other
// page nothing is asked.
//
// A person who has pressed Play on this device before skips the page when what
// they start needs no download: that state (localStorage) is only ever written
// by a click here or in the Game data panel, so a bot loading the page fresh
// still stops here. ?launcher=1 shows it anyway. Every control is reached by
// Tab, the arrow keys, or a gamepad's D-pad and left stick; A or Start presses
// it and B pauses a download. The pad is polled only here, and the game's own
// input (web_input.ts) takes it over once the page is gone.
// docs/wiki/web.md and docs/wiki/games.md#librequake have the rules.

/// <reference lib="dom" />

import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  pakPrefetch,
} from "../../../src/platform/pak_prefetch.ts";
import { productsGet } from "../../../src/platform/ports/products_port.ts";
import { ICARO_SOURCE_URL } from "../../../src/platform/source_url.ts";
import {
  storageGetSetting,
  storageSetSetting,
  type StorageStore,
} from "../../../src/platform/ports/storage_port.ts";
import {
  LQ_RELEASES,
  type LQRelease,
  UD_LQ_PREFIX,
} from "../../../src/platform/librequake_release.ts";
import {
  LQError,
  lqInstall,
  lqInstalled,
  type LQInstallOpts,
} from "../../../src/platform/browser/librequake.ts";
import { modStoredItems } from "../../../src/platform/browser/mod_install.ts";
import {
  urlCfgGames,
  urlCfgLauncher,
} from "../../../src/platform/browser/url_config.ts";
import {
  PAGE_GAME_META,
  PAGE_NAME_META,
  pageSetting,
} from "../../../src/platform/page_settings.ts";
import {
  UD_CHOICE_KEY,
  UD_MOD_NAME_RULE,
  udErrorField,
  udHasGame,
  udImport,
  type UDImportOpts,
  udLaunchURL,
  udModName,
  udOpenStore,
  udPakKey,
  type UDPlayOption,
  udPlayOptions,
  udProgress,
  udRememberChoice,
} from "../../../src/platform/browser/userdata.ts";

/** Whether static/ serves id's paks (introLocalPaks) */
interface IntroPaks {
  readonly pak0: boolean;
  readonly pak1: boolean;
}

/** The content a launch wants (introWant) */
interface IntroWanted {
  readonly base: string | null;
  readonly named: boolean;
  readonly missing?: boolean;
}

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

/** The browser as introGate uses it; tests pass their own */
interface IntroEnv {
  readonly document: Document;
  get(key: string): string | null;
  set(key: string, value: string): void;
  remember(base: string): void;
  openStore(): Promise<StorageStore | null>;
  readonly localPaks?: ((dir: string) => Promise<IntroPaks>) | undefined;
  readonly localLibreQuake?: (() => Promise<boolean>) | undefined;
  install(release: LQRelease, opts: LQInstallOpts): Promise<unknown>;
  /** Copies the player's own paks and zips into the store (userdata.ts udImport) */
  importPaks(
    files: File[],
    mod: string | null,
    opts?: UDImportOpts,
  ): Promise<{ lines: string[]; paks: number }>;
  /** Loads the page again to start a udPlayOptions query */
  navigate(query: string): void;
  /** Whether files can be dragged here (a mouse or trackpad) */
  canDrop(): boolean;
  persist(): unknown;
  /** Calls fn once what is on the page has been painted */
  afterPaint(fn: () => void): void;
  /** Whether the browser asks pages to save data */
  saveData(): boolean;
  /** Fetches one of Icaro's own paks ahead of Play */
  prefetch(url: string): void;
  /** The gamepads, as navigator.getGamepads() lists them */
  gamepads(): ArrayLike<IntroPad | null>;
  /** Calls fn on the next animation frame */
  frame(fn: () => void): void;
  /**
   * Whether the browser would let this press open a file picker or a new tab
   * (user activation, which a gamepad button doesn't give)
   */
  userActive(): boolean;
}

/** What the launcher reads of a Gamepad */
interface IntroPad {
  readonly connected: boolean;
  readonly buttons: ArrayLike<{ readonly pressed: boolean } | undefined>;
  readonly axes: ArrayLike<number | undefined>;
}

// A button, link or field of the launcher
type IntroControl = HTMLElement & {
  readonly disabled?: boolean;
  readonly type?: string;
};

/** introPadStep's actions, as bits */
export const INTRO_PAD_PREV = 1;
export const INTRO_PAD_NEXT = 2;
export const INTRO_PAD_PRESS = 4;
export const INTRO_PAD_BACK = 8;

/** introPadStep's memory, { down: null, armed: 0, polls: 0 } to begin */
interface IntroPadState {
  /** What was down at the last poll, null when no pad was listed */
  down: number | null;
  /** PRESS and BACK seen going down, which act when let go */
  armed: number;
  /** Polls so far */
  polls: number;
}

// A browser may list a pad only some polls after the page opens. One that
// turns up this soon (a second of frames at 60 Hz) may be held from before the
// launcher.
export const INTRO_PAD_SETTLE = 60;

// Standard mapping, as web_input.ts reads it (the entry chunk carries no engine
// code): 0 A, 1 B, 9 Start, 12-15 D-pad up, down, left, right; axes 0 and 1
// the left stick. A stick counts past 0.6 and until it is back under 0.3.
function introPadDown(pad: IntroPad, was: number): number {
  const down = (i: number) => pad.buttons[i]?.pressed === true;
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  const next = (was & INTRO_PAD_NEXT) !== 0 ? 0.3 : 0.6;
  const prev = (was & INTRO_PAD_PREV) !== 0 ? 0.3 : 0.6;
  let up = x < -prev || y < -prev;
  let on = x > next || y > next;
  // a diagonal asks for both: a held stick keeps its way, one from rest takes
  // its larger axis
  if (up && on) {
    const held = was & (INTRO_PAD_PREV | INTRO_PAD_NEXT);
    on = held === INTRO_PAD_NEXT ||
      (held !== INTRO_PAD_PREV && (Math.abs(x) > Math.abs(y) ? x : y) > 0);
    up = !on;
  }
  let bits = 0;
  if (down(12) || down(14) || up) bits |= INTRO_PAD_PREV;
  if (down(13) || down(15) || on) bits |= INTRO_PAD_NEXT;
  if (down(0) || down(9)) bits |= INTRO_PAD_PRESS;
  if (down(1)) bits |= INTRO_PAD_BACK;
  return bits;
}

/** The first connected pad, as the game picks it, or null. */
export function introFirstPad(
  pads: ArrayLike<IntroPad | null>,
): IntroPad | null {
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (pad !== null && pad !== undefined && pad.connected) return pad;
  }
  return null;
}

/**
 * One poll of the launcher's pad: the INTRO_PAD_* actions it asks for. A
 * direction acts as it goes down. PRESS and BACK act as they are let go, so
 * the game, which starts with no memory of the pad, never sees the button that
 * started it still held; and only for a press seen going down here. What a
 * pad already holds when it turns up within INTRO_PAD_SETTLE polls does
 * nothing, since it may be held since before the launcher (the menu's
 * Launcher row). Later, a pad turns up because a button was pressed.
 */
export function introPadStep(
  state: IntroPadState,
  pad: IntroPad | null,
): number {
  state.polls++;
  const was = state.down;
  const down = pad === null ? null : introPadDown(pad, was ?? 0);
  state.down = down;
  // a pad that goes away lets nothing go
  if (down === null || (was === null && state.polls <= INTRO_PAD_SETTLE)) {
    state.armed = 0;
    return 0;
  }
  const pressed = down & ~(was ?? 0);
  const released = (was ?? 0) & ~down & state.armed;
  state.armed = (state.armed | pressed) & down &
    (INTRO_PAD_PRESS | INTRO_PAD_BACK);
  return (pressed & (INTRO_PAD_PREV | INTRO_PAD_NEXT)) | released;
}

/**
 * The control one step (1 or -1) from current in controls, or null past either
 * end. From anywhere else, the first or the last.
 */
export function introNextFocus<T>(
  controls: readonly T[],
  current: T | null,
  step: 1 | -1,
): T | null {
  const at = current === null ? -1 : controls.indexOf(current);
  if (at === -1) {
    return controls[step === 1 ? 0 : controls.length - 1] ?? null;
  }
  return controls[at + step] ?? null;
}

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

/** localStorage key set once a person has pressed Play on this device. */
export const INTRO_PLAYED_KEY = "icaro_played";

// The game's viewport (index.html) forbids pinch-zoom; the launcher's text
// can be zoomed, and the game's is put back when it starts
const INTRO_VIEWPORT =
  "width=device-width, initial-scale=1.0, viewport-fit=cover";

// A link names content needing id's data with ?game= (mission packs and
// add-ons), read through url_config.ts as apps/web/src/main.ts reads it: a name it
// ignores (?game=../x) asks for nothing here either. Links to a game server
// (?connect) and to a map (?map, as agents use) start LibreQuake. A room
// (?room) starts on Icaro's base until the lobby says what it runs.

// The pak that id's data needs first, as udPakKey takes it: id1's pak0.pak,
// or the rerelease's own for ?base=rerelease
const INTRO_ID1_PAK = "id1/pak0";

function introFirstPak(params: URLSearchParams): string {
  return params.get("base") === "rerelease" ?
    productsGet().play.rerelease.dir :
    INTRO_ID1_PAK;
}

// The hosts introLocalPaks asks: this machine, as location.hostname writes
// it. Not *.localhost or LAN addresses.
/** How long a local pak's HEAD may take before it counts as absent. */
const INTRO_LOCAL_TIMEOUT_MS = 2000;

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
      // a hung local server mustn't hold the intro page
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

// A room's code as the lobby gives it (rtc_lobby.ts RTCLOBBY_ROOM_CODE). Written here so that the entry chunk
// carries no net code.
const INTRO_ROOM_CODE = /^[A-HJ-NP-Z2-9]{8}$/;

const INTRO_ROOM_CODE_RULE =
  "A room code is 8 letters and digits, with no 0, 1, I or O.";

/**
 * The room code in raw (typed, or a link's ?room=), upper-cased as the lobby
 * writes it, or null when it can't be one.
 */
export function introRoomCode(raw: string | null): string | null {
  const code = (raw ?? "").trim().toUpperCase();
  return INTRO_ROOM_CODE.test(code) ? code : null;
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

// Whether a link joins a game: a room, or a game server
function introJoins(params: URLSearchParams): boolean {
  return params.has("room") || params.has("connect");
}

/** What a URL that names its content starts, in words. */
export function introDescribe(
  params: URLSearchParams,
  site: IntroSite | null = null,
): string {
  return introJoins(params) ? "a multiplayer game" : introContent(params, site);
}

/** What a page built for a game says of itself (its icaro.json). */
export interface IntroSite {
  name: string;
  description: string | null;
  /** the page's game directory, which goes by name */
  game: string | null;
}

/** The page's own game, or null on a page built without icaro.json. */
export function introSite(doc: Document): IntroSite | null {
  const name = pageSetting(PAGE_NAME_META, doc);
  if (name === null) return null;
  return {
    name,
    description: pageSetting("description", doc),
    game: pageSetting(PAGE_GAME_META, doc),
  };
}

// The content a URL names, in words: what a room's link needs, too
function introContent(
  params: URLSearchParams,
  site: IntroSite | null = null,
): string {
  const { intro } = productsGet();
  // the last directory is the one on top
  const game = urlCfgGames(params).at(-1) ?? null;
  const label = game !== null && Object.hasOwn(intro.gameLabels, game.dir) ?
    intro.gameLabels[game.dir] :
    null;
  const base = params.get("base");
  if (base === "rerelease") {
    return intro.titles.rerelease + (label !== null ? ": " + label : "");
  }
  // a game directory over Icaro's base: a fork's game
  if (base === "icaro" && game !== null && game.mission === false) {
    return site !== null && site.game === game.dir ? site.name : game.dir;
  }
  if (base === "icaro") return "Icaro's own base content";
  if (label !== null) return label;
  if (
    base === "librequake" ||
    (base === null && game === null && params.has("map"))
  ) {
    return intro.titles.libreQuake;
  }
  return intro.titles.defaultGame;
}

// The backdrop is a still of the base's start map, one for each orientation
// (content/base/gen/launcher_art.js, which dims it so text on it stays readable): a
// plain file, fetched after the style applies, over black. No animation or
// transition, and none for anyone who asks for less motion.
const INTRO_STYLE = `
#intro { position: fixed; inset: 0; z-index: 200; overflow: auto;
  background: url("static/backdrop-wide.png") center / cover no-repeat #000;
  image-rendering: pixelated; color: #ddd;
  font: 1rem/1.45 system-ui, sans-serif; display: flex;
  color-scheme: dark; overflow-wrap: anywhere;
  padding: max(16px, env(safe-area-inset-top))
  max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom))
  max(16px, env(safe-area-inset-left));
  -webkit-user-select: text; user-select: text;
  -webkit-touch-callout: default; }
#intro .intro-box { margin: auto; width: 100%; max-width: 46em;
  min-width: 0; }
#intro h1 { font-size: 1.75rem; line-height: 1.2; color: #fc8; }
#intro h2 { font-size: 1.1rem; color: #fc8; }
#intro p { margin: 8px 0; }
#intro .intro-small { font-size: 0.8125rem; color: #aaa; }
#intro a { color: #fc8; }
#intro .intro-cards { display: grid; gap: 12px; margin: 12px 0;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17em), 1fr)); }
#intro section { border: 1px solid #543; border-radius: 8px; padding: 12px;
  background: rgba(0, 0, 0, 0.75); min-width: 0; }
#intro ul { list-style: none; }
#intro button { font: inherit; min-height: 44px; min-width: 44px;
  padding: 8px 16px; margin: 4px 8px 4px 0; color: #fff; background: #533;
  border: 1px solid #a76; border-radius: 6px; cursor: pointer; }
#intro button.intro-main { background: #842; border-color: #fc8; }
#intro button:disabled { opacity: 0.5; cursor: default; }
@media (hover: hover) { #intro button:hover:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
#intro button:active:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
#intro :focus-visible, #intro.intro-nav :focus {
  outline: 3px solid #fff; outline-offset: 2px; }
#intro label { display: block; margin: 8px 0; }
#intro input { font: inherit; min-height: 44px; max-width: 100%; }
#intro input[type="file"] { width: 100%; }
#intro input[type="file"]::file-selector-button { display: block;
  font: inherit; min-height: 44px; margin: 0 0 4px; }
#intro input[type="text"] { display: block; padding: 0 8px; color: #fff;
  background: #222; border: 1px solid #a76; border-radius: 6px; }
#intro input[aria-invalid="true"] { border-color: #f66; }
#intro h3 { font-size: 1rem; margin: 12px 0 4px; }
#intro input.intro-code { text-transform: uppercase; width: 12em; }
#intro .intro-bar { height: 4px; background: #333; margin: 12px 0 4px; }
#intro .intro-bar div { height: 100%; width: 0%; background: #fc8; }
#intro .intro-status { min-height: 1.45em; white-space: pre-wrap; }
#intro .intro-sr { position: absolute; width: 1px; height: 1px; margin: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (orientation: portrait) {
  #intro { background-image: url("static/backdrop-tall.png"); }
}
@media (forced-colors: active), (prefers-contrast: more) {
  #intro { background-image: none; }
}
@media (forced-colors: active) {
  #intro .intro-bar div { background: CanvasText; }
  #intro input[aria-invalid="true"] { border-color: CanvasText; }
}
@media (prefers-reduced-motion: reduce) {
  #intro, #intro * { animation: none !important; transition: none !important;
    scroll-behavior: auto !important; }
}
`;

function introMB(bytes: number): string {
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + " MB";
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
    userActive: () => globalThis.navigator?.userActivation?.isActive === true,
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
  const stored = await introStoredKeys(store);
  const firstPak = introFirstPak(params);
  let id1 = stored.has(udPakKey(firstPak));
  let registered = id1 && stored.has(udPakKey("id1"));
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
    registered = id1 && local.pak1 === true;
    if (id1) served.push(udPakKey(firstPak));
    if (registered) served.push(udPakKey("id1"));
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

  return await introShow(
    env,
    params,
    decision.ask,
    store,
    installed,
    id1,
    registered,
    served,
    stored,
  );
}

/** The keys in the store: none without one, or when it can't be listed. */
async function introStoredKeys(
  store: StorageStore | null,
): Promise<Set<string>> {
  if (store === null) return new Set();
  try {
    return new Set((await modStoredItems(store)).map((i) => i.key));
  } catch {
    return new Set();
  }
}

/**
 * The launcher's library: what the stored keys can start (udPlayOptions),
 * but LibreQuake, which has its own card.
 */
function introLibrary(keys: ReadonlySet<string>): UDPlayOption[] {
  return udPlayOptions(keys).filter((o) => o.query !== "?base=librequake");
}

function introEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text: string | null,
  parent: Node | null,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (text !== null) el.textContent = text;
  if (parent !== null) parent.appendChild(el);
  return el;
}

// What a link that names its content starts, and why, above its card
function introWhy(
  params: URLSearchParams,
  want: IntroWanted,
  site: IntroSite | null,
): string {
  if (want.base === "librequake") {
    if (introJoins(params)) {
      return "This link starts a multiplayer game, which runs LibreQuake.";
    }
    if (params.has("base") === false && params.has("map")) {
      return "This link starts a map by name. LibreQuake runs it.";
    }
  }
  return "This link starts " + introDescribe(params, site) + ".";
}

// The launcher itself; resolves with the base to start once a person picks.
// A bare launch shows every card; a link shows only what can start it.
function introShow(
  env: IntroEnv,
  params: URLSearchParams,
  want: IntroWanted,
  store: StorageStore | null,
  installed: boolean,
  id1: boolean,
  registered: boolean,
  served: readonly string[],
  stored: ReadonlySet<string>,
): Promise<string | null> {
  const doc = env.document;
  return new Promise<string | null>((resolve) => {
    if (doc.getElementById("intro-style") === null) {
      const style = introEl(doc, "style", INTRO_STYLE, doc.head);
      style.id = "intro-style";
    }
    const viewport = doc.querySelector('meta[name="viewport"]');
    const gameViewport = viewport?.getAttribute("content") ?? null;
    viewport?.setAttribute("content", INTRO_VIEWPORT);

    // no aria-modal: nothing behind can be focused. The loading shell is
    // covered, so it leaves the tree until the launcher does.
    const loading = doc.getElementById("loading");
    if (loading !== null) loading.setAttribute("aria-hidden", "true");
    const page = introEl(doc, "div", null, doc.body);
    page.id = "intro";
    page.setAttribute("role", "dialog");
    page.setAttribute("aria-labelledby", "intro-title");
    page.setAttribute("aria-describedby", "intro-about");
    const box = introEl(doc, "main", null, page);
    box.className = "intro-box";

    // a game's own name and words (icaro.json), set as text
    const site = introSite(doc);
    introEl(doc, "h1", site?.name ?? "Icaro", box).id = "intro-title";
    introEl(
      doc,
      "p",
      site?.description ??
        "A web-native indie game engine. Play in the browser, or add your " +
          "own pak files. A link joins a multiplayer room.",
      box,
    ).id = "intro-about";

    // a link to LibreQuake (a room, a map, ?base=librequake, or id's data
    // that isn't here)
    const link = want.named === true;
    let why: HTMLParagraphElement | null = null;
    if (link) {
      why = introEl(
        doc,
        "p",
        want.missing === true ?
          (params.has("room") ?
            "This link's room runs " :
            params.has("connect") ?
            "This link's game runs " :
            "This link starts ") +
          introContent(params) + ", which needs id Software's own files. " +
          "They aren't in this browser. Add them below, or play LibreQuake." :
          introWhy(params, want, site),
        box,
      );
      why.id = "intro-why";
      page.setAttribute("aria-describedby", "intro-about intro-why");
    }

    const cards = introEl(doc, "div", null, box);
    cards.className = "intro-cards";
    // each card is a region named by its heading
    let headings = 0;
    const card = (title: string) => {
      const section = introEl(doc, "section", null, cards);
      const heading = introEl(doc, "h2", title, section);
      heading.id = "intro-card-" + ++headings;
      section.setAttribute("aria-labelledby", heading.id);
      return section;
    };
    // a line a screen reader reads out when it changes
    const statusLine = (parent: Node | null) => {
      const p = introEl(doc, "p", null, parent);
      p.className = "intro-status";
      p.setAttribute("role", "status");
      p.setAttribute("aria-live", "polite");
      return p;
    };
    const small = (text: string, parent: Node) => {
      const p = introEl(doc, "p", text, parent);
      p.className = "intro-small";
      return p;
    };

    const buttons: HTMLButtonElement[] = [];
    // the file and mod name fields
    const fields: HTMLInputElement[] = [];
    // while a download or an import runs, nothing else can be started
    let working = false;
    // once a launch has started, its own loaders fetch what is left
    let started = false;
    // the launcher is on the page: the pad is polled until it isn't
    let up = true;
    // what a gamepad's A does where a click isn't enough
    const padPress = new Map<Element, () => void>();
    // what its B does
    let padBack = () => {};
    // A file picker and a new tab need the person's own press, which a
    // gamepad button isn't: say so rather than do nothing
    const needsPress = (
      el: HTMLElement,
      say: (text: string) => void,
      what: string,
    ) => {
      padPress.set(el, () => {
        if (env.userActive()) {
          el.click();
          return;
        }
        say(
          "To " + what + ", press Enter on a keyboard, click or tap: the " +
            "browser doesn't let a gamepad do it.",
        );
      });
    };
    const finish = (base: string | null) => {
      started = true;
      env.set(INTRO_PLAYED_KEY, "1");
      if (want.named === false) env.remember(base === null ? "id1" : base);
      if (gameViewport !== null) {
        viewport?.setAttribute("content", gameViewport);
      }
      up = false;
      if (loading !== null) loading.removeAttribute("aria-hidden");
      page.remove();
      resolve(base);
    };

    const button = (parent: Node, label: string, onClick: () => void) => {
      const b = introEl(doc, "button", label, parent);
      b.type = "button";
      b.addEventListener("click", onClick);
      buttons.push(b);
      return b;
    };
    // The one button that has the focus, and Enter, when the page opens
    let main: HTMLButtonElement | null = null;
    const setMain = (b: HTMLButtonElement, scroll = true) => {
      if (main !== null) main.className = "";
      main = b;
      b.className = "intro-main";
      // a link's reason is above the button; the first focus must not scroll
      // it away, and the button has to say it, since the dialog is not modal
      if (why !== null) {
        const have = b.getAttribute("aria-describedby");
        if (have === null) b.setAttribute("aria-describedby", "intro-why");
        else if (have.split(" ").includes("intro-why") === false) {
          b.setAttribute("aria-describedby", have + " intro-why");
        }
      }
      if (scroll) b.focus?.();
      else b.focus?.({ preventScroll: true });
    };
    let wanted: HTMLButtonElement | null = null;
    const busy = (on: boolean) => {
      working = on;
      for (const b of buttons) b.disabled = on;
      for (const f of fields) f.disabled = on;
    };

    // Icaro's base, or whatever else a link names
    if (link === false || want.base !== "librequake") {
      const base = link ? want.base : "icaro";
      // Icaro's base alone; a game directory over it goes by its own name
      const game = link ? urlCfgGames(params).at(-1) ?? null : null;
      const own = base === "icaro" && (game === null || game.mission);
      const section = card(own ? "Icaro" : introDescribe(params, site));
      if (own) {
        introEl(
          doc,
          "p",
          "A few small rooms, included with the page.",
          section,
        );
      }
      const play = button(section, "Play", () => finish(base));
      // "Play" alone doesn't say what; the card's heading does
      play.setAttribute("aria-describedby", "intro-card-" + headings);
      if (want.base === base) wanted = play;
    }

    if (want.base === "librequake" || link === false) {
      const section = card("LibreQuake");
      const about = introEl(
        doc,
        "p",
        "Quake's game data, free to download. " +
          (installed ? "" : "It downloads once and stays in this browser. "),
        section,
      );
      const more = introEl(doc, "a", "About LibreQuake", about);
      more.href = "https://github.com/lavenderdotpet/LibreQuake";
      more.rel = "noopener";
      more.target = "_blank";
      more.setAttribute("aria-label", "About LibreQuake (opens in a new tab)");
      // a line of its own, which a download's progress doesn't overwrite
      const aside = statusLine(section);
      aside.className = ""; // no height held while it is empty

      const actions = introEl(doc, "div", null, section);
      const bar = introEl(doc, "div", null, section);
      bar.className = "intro-bar";
      bar.hidden = true;
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-label", "LibreQuake download");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", "100");
      bar.setAttribute("tabindex", "-1");
      const fill = introEl(doc, "div", null, bar);
      // the progress text changes up to ten times a second, so what is read
      // out is a coarser line of its own, off screen
      const status = introEl(doc, "p", null, section);
      status.className = "intro-status";
      const spoken = statusLine(section);
      spoken.className = "intro-sr";
      const tell = (text: string, aloud = text) => {
        status.textContent = text;
        if (spoken.textContent !== aloud) spoken.textContent = aloud;
      };
      // The bar can hold the focus once Pause hides. Its value changes only
      // with the coarse line, or a reader hears every percent as well.
      const mark = (text: string, aloud: string, value: number) => {
        tell(text, aloud);
        if (bar.getAttribute("aria-valuetext") === aloud) return;
        bar.setAttribute("aria-valuenow", String(value));
        bar.setAttribute("aria-valuetext", aloud);
      };
      needsPress(more, (text) => aside.textContent = text, "open that page");
      let controller: AbortController | null = null;
      const cancel = introEl(doc, "button", "Pause download", section);
      cancel.type = "button";
      cancel.hidden = true;
      cancel.addEventListener("click", () => controller?.abort());
      padBack = () => {
        if (cancel.hidden === false) cancel.click();
      };
      small(productsGet().intro.libreQuakeLicence, section);

      const download = async (
        release: LQRelease,
        pressed: HTMLButtonElement,
      ) => {
        busy(true);
        env.persist();
        controller = new AbortController();
        cancel.hidden = false;
        cancel.focus?.(); // the pressed button can't keep it while disabled
        bar.hidden = false;
        tell("Starting the download…");
        let last = 0;
        try {
          await env.install(release, {
            store: store ?? undefined,
            signal: controller.signal,
            onProgress: (phase, done, total) => {
              const percent = total > 0 ? done / total * 100 : 0;
              const value = Math.floor(percent);
              fill.style.width = percent + "%";
              // the width every time; the text, and the bar's value, at
              // most every 100 ms
              const now = Date.now();
              if (phase === "download" && now - last < 100 && done < total) {
                return;
              }
              last = now;
              if (phase === "download") {
                mark(
                  "Downloading LibreQuake: " + introMB(done) + " of " +
                    introMB(total),
                  "Downloading LibreQuake: " + Math.floor(percent / 25) * 25 +
                    "%",
                  value,
                );
              } else if (phase === "verify") {
                // Pause goes away: don't let the focus go with it
                if (doc.activeElement === cancel) bar.focus?.();
                cancel.hidden = true;
                mark("Checking the download…", "Checking the download…", value);
              } else {
                mark(
                  "Unpacking: " + value + "%",
                  "Unpacking LibreQuake…",
                  value,
                );
              }
            },
          });
          finish("librequake");
        } catch (e) {
          cancel.hidden = true;
          busy(false);
          pressed.focus?.();
          if (udErrorField(e, "name") === "AbortError") {
            tell(
              "Paused. Press the download button again to carry on where it " +
                "stopped.",
            );
          } else if (e instanceof LQError) {
            tell(
              "Couldn't get LibreQuake: " + e.message +
                ". Press the download button again to retry.",
            );
          } else {
            tell(
              "Couldn't get LibreQuake: " +
                (udErrorField(e, "message") ?? String(e)) +
                ". Press the download button again to retry.",
            );
          }
        }
      };

      let first: HTMLButtonElement;
      if (installed) {
        first = button(
          actions,
          "Play LibreQuake",
          () => finish("librequake"),
        );
      } else {
        const full = LQ_RELEASES.full;
        const lite = LQ_RELEASES.lite;
        const held = (release: LQRelease) =>
          introMB(release.size) + ", " + introMB(release.unpacked) +
          " stored";
        first = button(
          actions,
          "Download LibreQuake (" + held(full) + ") and play",
          () => download(full, first),
        );
        const second = button(
          actions,
          "First episode only (" + held(lite) + ")",
          () => download(lite, second),
        );
      }
      if (want.base === "librequake") wanted = first;
    }

    // The player's own files: the picker, the mod's folder name and, where
    // there is a mouse, drag and drop on the whole page. No save, config or
    // demo: those need the running game (Options, Game data). added runs
    // after each import, with what is then stored.
    const adder = (
      section: Node,
      added: (keys: Set<string>) => void,
    ): HTMLInputElement => {
      introEl(
        doc,
        "p",
        "Add .pak files (your copy's pak0.pak and pak1.pak, a mission " +
          "pack's, the 2021 rerelease's or a mod's), or a map or mod as a " +
          ".zip. They stay on this device.",
        section,
      ).id = "intro-paks-help";
      const modLabel = introEl(
        doc,
        "label",
        "Mod folder name (only for a mod; a .zip can name it) ",
        section,
      );
      const mod = introEl(doc, "input", null, modLabel);
      mod.type = "text";
      mod.maxLength = 32;
      mod.autocomplete = "off";
      mod.spellcheck = false;
      mod.setAttribute("autocapitalize", "none");
      mod.addEventListener("input", () => {
        mod.removeAttribute("aria-invalid");
        mod.removeAttribute("aria-errormessage");
      });
      const fileLabel = introEl(
        doc,
        "label",
        "Pak, zip and map files ",
        section,
      );
      // no accept attribute: some phones grey out files whose type they
      // don't know
      const input = introEl(doc, "input", null, fileLabel);
      input.type = "file";
      input.multiple = true;
      input.setAttribute("aria-describedby", "intro-paks-help");
      fields.push(mod, input);
      if (env.canDrop()) small("Or drop them anywhere on this page.", section);
      const status = statusLine(section);
      status.id = "intro-add-status";
      let controller: AbortController | null = null;
      const cancel = introEl(doc, "button", "Cancel", section);
      cancel.type = "button";
      cancel.hidden = true;
      cancel.addEventListener("click", () => controller?.abort());
      needsPress(
        input,
        (text) => status.textContent = text,
        "choose files",
      );
      padPress.set(mod, () => {
        status.textContent = "Type the folder name with a keyboard.";
      });

      const add = async (chosen: File[]) => {
        if (chosen.length === 0) return;
        if (working) {
          status.textContent =
            "Wait for this to finish, then drop the files again.";
          return;
        }
        const picked = chosen.filter((f) =>
          /\.(?:cfg|sav|dem)$/i.test(f.name) === false
        );
        if (picked.length === 0) {
          status.textContent = "Choose .pak, .zip or .bsp files.";
          return;
        }
        const name = (mod.value ?? "").trim();
        const bad = name !== "" && udModName(name) === null;
        mod.setAttribute("aria-invalid", String(bad));
        if (bad) {
          mod.setAttribute("aria-errormessage", status.id);
          status.textContent = UD_MOD_NAME_RULE;
          mod.focus?.();
          return;
        }
        mod.removeAttribute("aria-errormessage");
        status.textContent = "Adding…";
        busy(true);
        env.persist();
        controller = new AbortController();
        cancel.hidden = false;
        cancel.focus?.(); // the field can't keep it while disabled
        try {
          const { lines } = await env.importPaks(
            picked,
            name !== "" ? name : null,
            {
              signal: controller.signal,
              onProgress: (file, done, total) => {
                const text = udProgress(file, done, total);
                if (status.textContent !== text) status.textContent = text;
              },
            },
          );
          status.textContent = lines.join("\n");
          const keys = await introStoredKeys(store);
          for (const key of served) keys.add(key);
          busy(false);
          input.focus?.(); // it lost the focus while disabled
          added(keys);
        } catch (e) {
          busy(false);
          status.textContent = "Couldn't add them: " +
            (udErrorField(e, "message") ?? String(e));
          input.focus?.(); // it lost the focus while disabled
        } finally {
          cancel.hidden = true;
        }
      };
      input.addEventListener("change", () => {
        const chosen = [...input.files ?? []];
        input.value = ""; // the same file can be picked again
        return add(chosen);
      });
      // a file dropped outside a handler would replace the page
      page.addEventListener("dragover", (e) => e.preventDefault());
      page.addEventListener("drop", (e) => {
        e.preventDefault();
        return add([...e.dataTransfer?.files ?? []]);
      });
      return input;
    };

    const quake = registered ? "Play Quake (registered)" : "Play Quake";
    if (want.missing === true) {
      const section = card("Your Quake data");
      // the link's mission pack or mod needs its own pak0.pak too
      const games = urlCfgGames(params);
      // an add-on of the rerelease isn't a mod: its pak is known by its files
      const rerelease = params.get("base") === "rerelease";
      const mod = rerelease ?
        null :
        games.findLast((g) => g.mission === false)?.dir ?? null;
      if (mod !== null) {
        small("For this link's mod, the folder name is " + mod + ".", section);
      }
      let play: HTMLButtonElement | null = null;
      const missing = statusLine(section);
      adder(section, (keys) => {
        missing.textContent = "";
        const base = keys.has(udPakKey(introFirstPak(params)));
        // the page's own game directory, as the store's keys spell it
        const needed = games.some((g) =>
            udHasGame(
              keys,
              (rerelease ? "rerelease/" : "") + g.dir.toLowerCase(),
            ) === false
          ) ?
          "the pak for " + introContent(params) :
          null;
        const full = mod !== null && keys.has(udPakKey("id1")) === false ?
          "id1's pak1.pak (a mod needs the registered Quake)" :
          null;
        if (base === false || needed !== null || full !== null) {
          if (base) {
            missing.textContent = "Still needed: " + (needed ?? full) + ".";
          }
          return;
        }
        if (why !== null) {
          why.textContent = "Added. This link starts " +
            introDescribe(params, site) + ".";
        }
        play ??= button(
          section,
          "",
          () => finish(rerelease ? "rerelease" : null),
        );
        play.textContent = rerelease ?
          "Play " + productsGet().intro.titles.rerelease :
          keys.has(udPakKey("id1")) ?
          "Play Quake (registered)" :
          "Play Quake";
        setMain(play);
      });
    } else if (link === false) {
      const section = card("Your Quake data");
      // id's data from the library starts in this page; the rest name their
      // game in the address, which apps/web/src/main.ts read before the launcher, so the
      // page loads again
      const start = (option: UDPlayOption) => {
        if (option.query === "?base=id1") {
          finish(null);
          return;
        }
        started = true;
        env.set(INTRO_PLAYED_KEY, "1");
        env.navigate(option.query);
      };
      introEl(doc, "h3", "Your games", section).id = "intro-games";
      const list = introEl(doc, "ul", null, section);
      // list-style: none alone takes the list away from VoiceOver
      list.setAttribute("role", "list");
      list.setAttribute("aria-labelledby", "intro-games");
      let listed: HTMLButtonElement[] = [];
      // returns the buttons for games the list didn't have before
      let known = new Set<string>();
      const fill = (keys: Set<string>) => {
        for (const old of listed) buttons.splice(buttons.indexOf(old), 1);
        listed = [];
        list.replaceChildren();
        const fresh: HTMLButtonElement[] = [];
        const options = introLibrary(keys);
        const item = () => introEl(doc, "li", null, list);
        if (options.length === 0) {
          small("None yet.", item());
        }
        for (const option of options) {
          const b = button(
            item(),
            "Play " + option.label,
            () => start(option),
          );
          listed.push(b);
          if (known.has(option.query) === false) fresh.push(b);
          if (option.query === "?base=id1" && want.base === null) wanted = b;
        }
        known = new Set(options.map((o) => o.query));
        return fresh;
      };
      fill(new Set([...stored, ...served]));
      adder(section, (keys) => {
        const fresh = fill(keys);
        if (fresh.length > 0) setMain(fresh[0]);
      });
    } else if (want.base === "librequake" && id1) {
      button(card("Your Quake data"), quake, () => finish(null));
    }

    // Multiplayer: a code to join by, or the room a link names
    const room = introRoomCode(params.get("room"));
    if (link === false) {
      const section = card("Multiplayer");
      introEl(
        doc,
        "p",
        "Join a room by its code, or host one from the game's Multiplayer " +
          "menu. You join with the room's own game data" +
          (installed ? "." : "; a LibreQuake room asks before it downloads."),
        section,
      );
      const label = introEl(doc, "label", "Room code ", section);
      const input = introEl(doc, "input", null, label);
      input.type = "text";
      input.className = "intro-code";
      input.maxLength = 12;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("autocapitalize", "characters");
      input.setAttribute("enterkeyhint", "go");
      input.setAttribute("aria-describedby", "intro-room-status");
      input.addEventListener("input", () => {
        input.removeAttribute("aria-invalid");
      });
      fields.push(input);
      const status = statusLine(null);
      status.id = "intro-room-status";
      // like a library game, the room is named in the address, which apps/web/src/main.ts
      // read before the launcher, so the page loads again
      const join = () => {
        if (working) return;
        const code = introRoomCode(input.value);
        input.setAttribute("aria-invalid", String(code === null));
        if (code === null) {
          status.textContent = INTRO_ROOM_CODE_RULE;
          input.focus?.();
          return;
        }
        started = true;
        // without LibreQuake the next page may still ask before it starts,
        // and a person who stops there hasn't played: their next visit still
        // starts on Icaro
        if (installed) env.set(INTRO_PLAYED_KEY, "1");
        env.navigate("?room=" + code);
      };
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        join();
      });
      padPress.set(input, () => {
        if (input.value.trim() !== "") join();
        else status.textContent = "Type the room code with a keyboard.";
      });
      button(section, "Join room", join);
      section.appendChild(status);
    } else if (
      // engine_start.ts reads the link's ?room= as written, and knows a
      // room's code in upper case only
      room !== null && params.get("room") === room
    ) {
      introEl(
        doc,
        "p",
        "Room code: " + room +
          (want.missing === true ?
            ". Joining it needs the files above." :
            ". The game joins it as soon as you start it from this page."),
        card("Multiplayer"),
      );
    }

    // a game's page, with or without its own words (icaro.json)
    const foot = small(
      pageSetting(PAGE_GAME_META, doc) === null && site === null ?
        "LibreQuake and your paks download when you press a button. " :
        "Nothing large downloads until you press a button. ",
      box,
    );
    introEl(doc, "a", "Privacy", foot).href = "privacy/";
    introEl(doc, "span", " · ", foot);
    // written by tools/client-build/licences.js
    introEl(doc, "a", "Licences", foot).href = "static/licences.txt";
    introEl(doc, "span", " · ", foot);
    introEl(doc, "a", "Source code", foot).href = ICARO_SOURCE_URL;

    setMain(wanted ?? buttons[0], false);

    // What the keys and the pad move through, in the page's order
    const controls = () =>
      [...page.querySelectorAll<IntroControl>("a, button, input")]
        .filter((el) => el.disabled !== true && el.hidden !== true);
    // a focus moved by a key or the pad shows its ring even after a click
    const focusOn = (el: IntroControl) => {
      page.className = "intro-nav";
      el.focus?.({ focusVisible: true } as FocusOptions);
    };
    page.addEventListener("pointerdown", () => page.className = "");
    page.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey || e.metaKey) return;
      const list = controls();
      const at = e.target as IntroControl;
      if (e.key === "Tab") {
        // the focus stays in the launcher: round from either end
        const [from, to] = e.shiftKey ?
          [list[0], list[list.length - 1]] :
          [list[list.length - 1], list[0]];
        // the progress bar takes the focus but isn't in the list
        if (to === undefined || (at !== from && list.includes(at))) return;
        e.preventDefault();
        focusOn(to);
        return;
      }
      const along = e.key === "ArrowLeft" || e.key === "ArrowRight";
      const forward = e.key === "ArrowDown" || e.key === "ArrowRight";
      const back = e.key === "ArrowUp" || e.key === "ArrowLeft";
      if (e.altKey || e.shiftKey) return;
      if (forward === false && back === false) return;
      // in a text field, left and right move the caret
      if (along && at.tagName === "INPUT" && at.type === "text") return;
      const next = introNextFocus(list, at, forward ? 1 : -1);
      if (next === null) return; // past the end, the page scrolls
      e.preventDefault();
      focusOn(next);
    });

    const pad: IntroPadState = { down: null, armed: 0, polls: 0 };
    // Polled while the page is up, a navigation included: coming back with
    // the Back button may show this same page again, with no new gate
    const poll = () => {
      if (up === false) return;
      const actions = introPadStep(pad, introFirstPad(env.gamepads()));
      if (actions !== 0) {
        const list = controls();
        const focused = doc.activeElement as IntroControl | null;
        const at = focused !== null && list.includes(focused) ? focused : null;
        if (actions & (INTRO_PAD_PREV | INTRO_PAD_NEXT)) {
          const step = actions & INTRO_PAD_NEXT ? 1 : -1;
          const next = introNextFocus(list, at, step);
          // past the end there may be text left to read
          if (next !== null) focusOn(next);
          else page.scrollBy?.(0, step * page.clientHeight / 2);
        }
        if (actions & INTRO_PAD_PRESS) {
          // with the focus nowhere, show where it goes before pressing it
          if (at === null) {
            if (main !== null) focusOn(main);
          } else {
            const own = padPress.get(at);
            if (own !== undefined) own();
            else at.click();
          }
        }
        if (actions & INTRO_PAD_BACK) padBack();
      }
      if (up) env.frame(poll);
    };
    poll();

    // Icaro's own paks ahead of Play: the engine pak, which every game
    // mounts, and the base's when its Play is on the page. Never LibreQuake or
    // anything of the player's.
    const offersBase = link === false || want.base === "icaro";
    env.afterPaint(() => {
      if (started || env.saveData()) return;
      env.prefetch(PAK_ENGINE_URL);
      if (offersBase) env.prefetch(PAK_BASE_URL);
    });
  });
}
