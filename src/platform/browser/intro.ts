// The launcher (web-only, no C source): the first screen, drawn by the entry
// chunk before the engine. main.js waits on Intro_Gate before it loads any
// game data. Once it is painted it fetches Icaro's own two paks, about 100 kB
// compressed, so that Play is quick (platform/pak_prefetch.ts), unless the
// browser asks to save data. LibreQuake and a player's own data are never
// fetched until a person presses a button here, so crawlers, link previews
// and other bots that load the page don't download them (and sw.js fetches no
// pak on install). Play starts
// Icaro's own base (docs/base-content.md); beside it are LibreQuake,
// downloaded on first use (librequake.ts), and "Your Quake data": the player's
// own paks and mods, added with a file picker or dropped on the page, and a
// list of the games what is stored can start (userdata.ts). The Multiplayer
// card joins a room by its code, through ?room=, and shows the code of a room
// link; hosting and browsing rooms stay in the game's menus. The site serves no
// id pak, so id's data is never started without the player's pak0.pak. The one exception is a local development host
// (Intro_IsDevHost), where the page asks with HEAD whether static/ serves
// id1's paks, so a developer's own copies start without being added, and
// whether it serves LibreQuake (deno task fetch-data), so it isn't downloaded
// into each new origin's storage (every dev-server port is one): on any other
// host nothing is asked.
//
// A person who has pressed Play on this device before skips the page when
// what they start needs no download: that state (localStorage) is only ever
// written by a click here or in the Game data panel, so a bot loading the
// page fresh still stops here. ?launcher=1 shows it anyway.
// docs/intro-design-2026-12.md has the design, docs/librequake-content.md the
// rules.

/// <reference lib="dom" />

import { PAK_BASE_URL, PAK_ENGINE_URL, Pak_Prefetch } from "../pak_prefetch.ts";
import {
  Storage_GetSetting,
  Storage_SetSetting,
  type StorageStore,
} from "../storage_port.ts";
import {
  LQ_Error,
  LQ_Install,
  LQ_Installed,
  type LQ_InstallOpts,
  type LQ_Release,
  LQ_RELEASES,
} from "./librequake.ts";
import { URLCfg_Game, URLCfg_Launcher } from "./url_config.ts";
import {
  UD_CHOICE_KEY,
  UD_ErrorField,
  UD_Import,
  UD_LaunchURL,
  UD_LQ_PREFIX,
  UD_MOD_NAME_RULE,
  UD_ModName,
  UD_OpenStore,
  UD_PakKey,
  type UD_PlayOption,
  UD_PlayOptions,
  UD_RememberChoice,
} from "./userdata.ts";

/** Whether static/ serves id1's paks (Intro_LocalPaks) */
export interface Intro_Paks {
  readonly pak0: boolean;
  readonly pak1: boolean;
}

/** The content a launch wants (Intro_Want) */
export interface Intro_Wanted {
  readonly base: string | null;
  readonly named: boolean;
  readonly missing?: boolean;
}

/** Intro_Decide's inputs */
export interface Intro_DecideArgs {
  readonly params: URLSearchParams;
  readonly played: boolean;
  readonly choice: string | null;
  readonly installed: boolean;
  readonly id1?: boolean;
  /**
   * The page may be skipped on a first visit too: a ?map= link on a local
   * development host that serves LibreQuake (see Intro_Gate)
   */
  readonly devMap?: boolean;
}

/** Intro_Decide's answer: start at once, or ask */
export type Intro_Decision =
  | { readonly start: string | null }
  | { readonly ask: Intro_Wanted };

/** The browser as Intro_Gate uses it; tests pass their own */
export interface Intro_Env {
  readonly document: Document;
  get(key: string): string | null;
  set(key: string, value: string): void;
  remember(base: string): void;
  openStore(): Promise<StorageStore | null>;
  readonly localPaks?: (() => Promise<Intro_Paks>) | undefined;
  readonly localLibreQuake?: (() => Promise<boolean>) | undefined;
  install(release: LQ_Release, opts: LQ_InstallOpts): Promise<unknown>;
  /** Copies the player's own paks into the store (userdata.ts UD_Import) */
  importPaks(
    files: File[],
    mod: string | null,
  ): Promise<{ lines: string[]; paks: number }>;
  /** Loads the page again to start a UD_PlayOptions query */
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
}

/** Calls fn after the next paint: never in a tab that isn't shown. */
export function Intro_AfterPaint(fn: () => void): void {
  // a frame's callbacks run before its paint, and a task they queue after it
  globalThis.requestAnimationFrame(() => setTimeout(fn, 0));
}

/** Whether the browser's Save-Data setting is on (Network Information API). */
export function Intro_SaveData(): boolean {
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
// add-ons), read through url_config.ts as main.js reads it: a name it
// ignores (?game=../x) asks for nothing here either. Lobby rooms (?room) and
// links to a map (?map, as agents use) start LibreQuake, which the rooms run.

// The hosts Intro_LocalPaks asks: this machine, as location.hostname writes
// it. Not *.localhost or LAN addresses.
/** How long a local pak's HEAD may take before it counts as absent. */
const INTRO_LOCAL_TIMEOUT_MS = 2000;

const INTRO_DEV_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether hostname (location.hostname) is a local development host. */
export function Intro_IsDevHost(hostname: string): boolean {
  return INTRO_DEV_HOSTS.has(hostname);
}

// Whether a local server answers a HEAD for path with a file: a 2xx that
// isn't HTML (a server's fallback page for a missing file)
async function Intro_Served(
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
 * On a local development host only, whether static/ serves id1's paks where
 * main.js fetches them when none is stored (static/pak0.pak, then pak1.pak):
 * { pak0, pak1 }. Each is one HEAD request, so nothing is downloaded. A 2xx
 * that is HTML (a server's fallback page) doesn't count. Any other host gets
 * { pak0: false, pak1: false } without a request.
 */
export async function Intro_LocalPaks(
  hostname: string,
  doFetch: typeof fetch = globalThis.fetch,
): Promise<Intro_Paks> {
  if (Intro_IsDevHost(hostname) === false || typeof doFetch !== "function") {
    return { pak0: false, pak1: false };
  }
  const pak0 = await Intro_Served(UD_PakKey("id1/pak0"), doFetch);
  const pak1 = pak0 && await Intro_Served(UD_PakKey("id1"), doFetch);
  return { pak0, pak1 };
}

/**
 * On a local development host only, whether static/ serves LibreQuake where
 * ?base=librequake fetches it when it isn't stored (its pak0.pak under
 * static/librequake/id1/, which deno task fetch-data and worktree-setup put
 * there): one HEAD request, as Intro_LocalPaks. Any other host gets false
 * without a request, so the site's visitors still download it.
 */
export async function Intro_LocalLibreQuake(
  hostname: string,
  doFetch: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  if (Intro_IsDevHost(hostname) === false || typeof doFetch !== "function") {
    return false;
  }
  return await Intro_Served(UD_LQ_PREFIX + "pak0.pak", doFetch);
}

// A room's code as the lobby gives it: 6 characters for its own rooms
// (server/lobby_server.js ROOM_ID_PATTERN), 8 for a room hosted in a browser
// (net_rtclobby.ts RTCLOBBY_ROOM_CODE). Written here so that the entry chunk
// carries no net code.
const INTRO_ROOM_CODE = /^(?:[A-Z0-9]{6}|[A-HJ-NP-Z2-9]{8})$/;

const INTRO_ROOM_CODE_RULE = "A room code is 6 or 8 letters and digits; " +
  "an 8-character one has no 0, 1, I or O.";

/**
 * The room code in raw (typed, or a link's ?room=), upper-cased as the lobby
 * writes it, or null when it can't be one.
 */
export function Intro_RoomCode(raw: string | null): string | null {
  const code = (raw ?? "").trim().toUpperCase();
  return INTRO_ROOM_CODE.test(code) ? code : null;
}

const INTRO_GAME_LABELS: Readonly<Record<string, string>> = {
  hipnotic: "Scourge of Armagon",
  rogue: "Dissolution of Eternity",
  quoth: "Quoth",
  mg1: "Dimension of the Machine",
  mg3: "Add-on mg3",
  dopa: "Dimension of the Past",
  ctf: "Capture the Flag",
};

/**
 * The content a launch wants, from its URL, the person's last pick, whether
 * they have played here before (played) and whether id1's pak0.pak is stored
 * here (id1): { base, named, missing } where base is what main.js reads as
 * ?base (null for id's data in static/, "librequake", "rerelease", "icaro", or
 * an unknown value main.js reports), named is true when the URL chose it, and
 * missing is true when the URL asked for id's data but none is stored: base is
 * then "librequake", since id's data would 404. ?base=id1 asks for id's data
 * by name.
 *
 * With nothing in the URL: the last pick; else LibreQuake for someone who has
 * played before (an update doesn't move them), Icaro's base on a first visit.
 * A pick of id's data with none stored counts as no pick by someone who has
 * played.
 */
export function Intro_Want(
  params: URLSearchParams,
  choice: string | null,
  id1 = false,
  played = false,
): Intro_Wanted {
  const base = params.get("base");
  if (base !== null && base !== "id1") return { base, named: true };
  if (base === "id1" || URLCfg_Game(params.get("game")) !== null) {
    if (id1) return { base: null, named: true, missing: false };
    return { base: "librequake", named: true, missing: true };
  }
  if (params.has("room") || params.has("map")) {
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
 * { ask: want } (see Intro_Want). It asks unless a person pressed Play on
 * this device before (played), or the URL is a devMap link to LibreQuake,
 * and the content is there without a download; a URL that asked for id's
 * data it can't have always shows its page, as ?launcher=1 does.
 */
export function Intro_Decide(
  { params, played, choice, installed, id1, devMap }: Intro_DecideArgs,
): Intro_Decision {
  const want = Intro_Want(params, choice, id1 === true, played);
  const download = want.base === "librequake" && installed === false;
  const known = played || (devMap === true && want.base === "librequake");
  if (
    known && download === false && want.missing !== true &&
    URLCfg_Launcher(params) === false
  ) {
    return { start: want.base };
  }
  return { ask: want };
}

/** What a URL that names its content starts, in words. */
export function Intro_Describe(params: URLSearchParams): string {
  const game = URLCfg_Game(params.get("game"));
  const label = game !== null && Object.hasOwn(INTRO_GAME_LABELS, game.dir) ?
    INTRO_GAME_LABELS[game.dir] :
    null;
  const base = params.get("base");
  if (params.has("room")) return "a multiplayer game";
  if (base === "rerelease") {
    return "Quake (2021 rerelease)" + (label !== null ? ": " + label : "");
  }
  if (base === "icaro") return "Icaro's own base content";
  if (label !== null) return label;
  if (base === "librequake" || params.has("map")) return "LibreQuake";
  return "Quake";
}

// The backdrop is a placeholder gradient until the art
// (intro-design-2026-12.md, step 9). No animation or transition.
const INTRO_STYLE = `
#intro { position: fixed; inset: 0; z-index: 200; overflow: auto;
  background: linear-gradient(#1d1410, #000 70%) #000; color: #ddd;
  font: 1rem/1.45 system-ui, sans-serif; display: flex;
  padding: max(16px, env(safe-area-inset-top))
  max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom))
  max(16px, env(safe-area-inset-left));
  -webkit-user-select: text; user-select: text; }
#intro .intro-box { margin: auto; width: 100%; max-width: 46em; }
#intro h1 { font-size: 1.75rem; line-height: 1.2; color: #fc8; }
#intro h2 { font-size: 1.1rem; color: #fc8; }
#intro p { margin: 8px 0; }
#intro .intro-small { font-size: 0.8125rem; color: #aaa; }
#intro a { color: #fc8; }
#intro .intro-cards { display: grid; gap: 12px; margin: 12px 0;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17em), 1fr)); }
#intro section { border: 1px solid #543; border-radius: 8px; padding: 12px;
  background: rgba(0, 0, 0, 0.5); }
#intro button { font: inherit; min-height: 44px; min-width: 44px;
  padding: 8px 16px; margin: 4px 8px 4px 0; color: #fff; background: #533;
  border: 1px solid #a76; border-radius: 6px; cursor: pointer; }
#intro button.intro-main { background: #842; border-color: #fc8; }
#intro button:disabled { opacity: 0.5; cursor: default; }
#intro :focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
#intro label { display: block; margin: 8px 0; }
#intro input { font: inherit; min-height: 44px; max-width: 100%; }
#intro input[type="text"] { display: block; padding: 0 8px; color: #fff;
  background: #222; border: 1px solid #a76; border-radius: 6px; }
#intro h3 { font-size: 1rem; margin: 12px 0 4px; }
#intro input.intro-code { text-transform: uppercase; width: 12em; }
#intro .intro-bar { height: 4px; background: #333; margin: 12px 0 4px; }
#intro .intro-bar div { height: 100%; width: 0%; background: #fc8; }
#intro .intro-status { min-height: 1.45em; white-space: pre-wrap; }
`;

function Intro_MB(bytes: number): string {
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + " MB";
}

/** The persistent settings, store and installer, as Intro_Gate uses them. */
function Intro_BrowserEnv(): Intro_Env {
  return {
    document: globalThis.document,
    get: (key) => Storage_GetSetting(key),
    set: (key, value) => {
      Storage_SetSetting(key, value);
    },
    remember: UD_RememberChoice,
    openStore: UD_OpenStore,
    localPaks: () => Intro_LocalPaks(globalThis.location?.hostname ?? ""),
    localLibreQuake: () =>
      Intro_LocalLibreQuake(globalThis.location?.hostname ?? ""),
    install: LQ_Install,
    importPaks: UD_Import,
    navigate: (query) => {
      const page = globalThis.location;
      page.href = UD_LaunchURL(page.pathname, page.search, query);
    },
    canDrop: () =>
      globalThis.matchMedia?.("(any-pointer: fine)").matches ===
        true,
    persist: () => globalThis.navigator?.storage?.persist?.().catch(() => {}),
    afterPaint: Intro_AfterPaint,
    saveData: Intro_SaveData,
    prefetch: Pak_Prefetch,
  };
}

/**
 * Called by main.js before any game data loads: resolves to the ?base value
 * main.js should use (see Intro_Want) once a person has picked what to play,
 * or at once when Intro_Decide says the launcher can be skipped. env stands in
 * for the browser in tests.
 */
export async function Intro_Gate(
  params: URLSearchParams,
  env: Intro_Env = Intro_BrowserEnv(),
): Promise<string | null> {
  let store: StorageStore | null = null;
  try {
    store = await env.openStore();
  } catch {
    // no storage: LibreQuake can't be kept, id's data still plays
  }
  let installed = (await LQ_Installed(store)) !== null;
  // id1's pak0.pak is what a player adds, here or in Options, Game data;
  // pak1.pak makes it registered Quake
  const stored = await Intro_StoredKeys(store);
  let id1 = stored.has(UD_PakKey("id1/pak0"));
  let registered = id1 && stored.has(UD_PakKey("id1"));
  // id's paks that a development host's static/ serves, not stored
  const served: string[] = [];
  // a developer's own paks in static/, on a local development host only
  // (only when the URL names no base or id1's: another base never needs it)
  const base = params.get("base");
  if (
    id1 === false && typeof env.localPaks === "function" &&
    (base === null || base === "id1")
  ) {
    const local = await env.localPaks();
    id1 = local.pak0 === true;
    registered = id1 && local.pak1 === true;
    if (id1) served.push(UD_PakKey("id1/pak0"));
    if (registered) served.push(UD_PakKey("id1"));
  }
  // LibreQuake served by a local development host's static/ plays from
  // there, as if installed (Intro_LocalLibreQuake). Icaro deviation, dev
  // hosts only: a ?map= link (as agents use) then starts without the page on
  // a first visit too, since each dev-server port is a new origin with no
  // Play remembered; it writes no "played" state
  let devMap = false;
  if (
    installed === false && typeof env.localLibreQuake === "function" &&
    (base === null || base === "librequake")
  ) {
    installed = await env.localLibreQuake();
    devMap = installed && params.has("map");
  }
  const decision = Intro_Decide({
    params,
    played: env.get(INTRO_PLAYED_KEY) === "1",
    choice: env.get(UD_CHOICE_KEY),
    installed,
    id1,
    devMap,
  });
  if ("start" in decision) return decision.start;

  return await Intro_Show(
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
async function Intro_StoredKeys(
  store: StorageStore | null,
): Promise<Set<string>> {
  if (store === null) return new Set();
  try {
    return new Set((await store.list()).map((i) => i.key));
  } catch {
    return new Set();
  }
}

/**
 * The launcher's library: what the stored keys can start (UD_PlayOptions),
 * but LibreQuake, which has its own card.
 */
export function Intro_Library(keys: ReadonlySet<string>): UD_PlayOption[] {
  return UD_PlayOptions(keys).filter((o) => o.query !== "?base=librequake");
}

function Intro_El<K extends keyof HTMLElementTagNameMap>(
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
function Intro_Why(params: URLSearchParams, want: Intro_Wanted): string {
  if (params.has("base") === false && want.base === "librequake") {
    if (params.has("room")) {
      return "This link starts a multiplayer game, which runs LibreQuake: " +
        "lobby rooms use its maps.";
    }
    if (params.has("map")) {
      return "This link starts a map by name, and the name is one of " +
        "LibreQuake's.";
    }
  }
  return "This link starts " + Intro_Describe(params) + ".";
}

// The launcher itself; resolves with the base to start once a person picks.
// A bare launch shows every card; a link shows only what can start it.
function Intro_Show(
  env: Intro_Env,
  params: URLSearchParams,
  want: Intro_Wanted,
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
      const style = Intro_El(doc, "style", INTRO_STYLE, doc.head);
      style.id = "intro-style";
    }
    const viewport = doc.querySelector('meta[name="viewport"]');
    const gameViewport = viewport?.getAttribute("content") ?? null;
    viewport?.setAttribute("content", INTRO_VIEWPORT);

    const page = Intro_El(doc, "div", null, doc.body);
    page.id = "intro";
    page.setAttribute("role", "dialog");
    page.setAttribute("aria-label", "Icaro Engine");
    const box = Intro_El(doc, "main", null, page);
    box.className = "intro-box";

    Intro_El(doc, "h1", "Icaro Engine", box);
    Intro_El(
      doc,
      "p",
      "A web game engine grown from Quake. Plays Quake, its mods and the " +
        "rerelease with your files.",
      box,
    );

    // a link to LibreQuake (a room, a map, ?base=librequake, or id's data
    // that isn't here)
    const link = want.named === true;
    let why: HTMLParagraphElement | null = null;
    if (link) {
      why = Intro_El(
        doc,
        "p",
        want.missing === true ?
          "This link starts Quake from id Software's own files, which aren't " +
          "in this browser. Add them below, or play LibreQuake, a free and " +
          "open replacement, instead." :
          Intro_Why(params, want),
        box,
      );
    }

    const cards = Intro_El(doc, "div", null, box);
    cards.className = "intro-cards";
    const card = (title: string) => {
      const section = Intro_El(doc, "section", null, cards);
      Intro_El(doc, "h2", title, section);
      return section;
    };
    const small = (text: string, parent: Node) => {
      const p = Intro_El(doc, "p", text, parent);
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
    const finish = (base: string | null) => {
      started = true;
      env.set(INTRO_PLAYED_KEY, "1");
      if (want.named === false) env.remember(base === null ? "id1" : base);
      if (gameViewport !== null) {
        viewport?.setAttribute("content", gameViewport);
      }
      page.remove();
      resolve(base);
    };

    const button = (parent: Node, label: string, onClick: () => void) => {
      const b = Intro_El(doc, "button", label, parent);
      b.type = "button";
      b.addEventListener("click", onClick);
      buttons.push(b);
      return b;
    };
    // The one button that has the focus, and Enter, when the page opens
    let main: HTMLButtonElement | null = null;
    const setMain = (b: HTMLButtonElement) => {
      if (main !== null) main.className = "";
      main = b;
      b.className = "intro-main";
      b.focus?.();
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
      const section = card(
        base === "icaro" ? "Icaro" : Intro_Describe(params),
      );
      if (base === "icaro") {
        Intro_El(
          doc,
          "p",
          "Icaro's own base content: a few small rooms. Nothing large to " +
            "download.",
          section,
        );
      }
      const play = button(section, "Play", () => finish(base));
      if (want.base === base) wanted = play;
    }

    if (want.base === "librequake" || link === false) {
      const section = card("LibreQuake");
      const about = Intro_El(
        doc,
        "p",
        "A free and open replacement for Quake's game data, made by its own " +
          "community. " +
          (installed ?
            "It is ready to play. " :
            "It downloads once and stays in this browser. "),
        section,
      );
      const more = Intro_El(doc, "a", "About LibreQuake", about);
      more.href = "https://github.com/lavenderdotpet/LibreQuake";
      more.rel = "noopener";
      more.target = "_blank";

      const actions = Intro_El(doc, "div", null, section);
      const bar = Intro_El(doc, "div", null, section);
      bar.className = "intro-bar";
      bar.hidden = true;
      const fill = Intro_El(doc, "div", null, bar);
      const status = Intro_El(doc, "p", null, section);
      status.className = "intro-status";
      status.setAttribute("aria-live", "polite");
      let controller: AbortController | null = null;
      const cancel = Intro_El(doc, "button", "Pause download", section);
      cancel.type = "button";
      cancel.hidden = true;
      cancel.addEventListener("click", () => controller?.abort());
      small(
        "LibreQuake's art is under the BSD 3-clause licence and its QuakeC " +
          "under the GPL-2.",
        section,
      );

      const download = async (
        release: LQ_Release,
        pressed: HTMLButtonElement,
      ) => {
        busy(true);
        env.persist();
        controller = new AbortController();
        cancel.hidden = false;
        cancel.focus?.(); // the pressed button can't keep it while disabled
        bar.hidden = false;
        status.textContent = "Starting the download…";
        let last = 0;
        try {
          await env.install(release, {
            store: store ?? undefined,
            signal: controller.signal,
            onProgress: (phase, done, total) => {
              fill.style.width = (total > 0 ? done / total * 100 : 0) + "%";
              // the text at most every 100 ms; the bar every time
              const now = Date.now();
              if (phase === "download" && now - last < 100 && done < total) {
                return;
              }
              last = now;
              if (phase === "download") {
                status.textContent = "Downloading LibreQuake: " +
                  Intro_MB(done) + " of " + Intro_MB(total);
              } else if (phase === "verify") {
                cancel.hidden = true;
                status.textContent = "Checking the download…";
              } else {
                status.textContent = "Unpacking: " +
                  Math.floor(done / total * 100) + "%";
              }
            },
          });
          finish("librequake");
        } catch (e) {
          cancel.hidden = true;
          busy(false);
          pressed.focus?.();
          if (UD_ErrorField(e, "name") === "AbortError") {
            status.textContent = "Paused. Press the download button again to " +
              "carry on where it stopped.";
          } else if (e instanceof LQ_Error) {
            status.textContent = "Couldn't get LibreQuake: " + e.message +
              ". Press the download button again to retry.";
          } else {
            status.textContent = "Couldn't get LibreQuake: " +
              (UD_ErrorField(e, "message") ?? String(e)) +
              ". Press the download button again to retry.";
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
        first = button(
          actions,
          "Download LibreQuake (" + Intro_MB(full.size) + ") and play",
          () => download(full, first),
        );
        const second = button(
          actions,
          "First episode only (" + Intro_MB(lite.size) + ")",
          () => download(lite, second),
        );
      }
      if (want.base === "librequake") wanted = first;
    }

    // The player's own files: the picker, the mod's folder name and, where
    // there is a mouse, drag and drop on the whole page. Paks only: a save,
    // config or demo needs the running game (Options, Game data). added runs
    // after each import, with what is then stored.
    const adder = (
      section: Node,
      added: (keys: Set<string>) => void,
    ): HTMLInputElement => {
      Intro_El(
        doc,
        "p",
        "Add .pak files: your copy's pak0.pak and pak1.pak, a mission " +
          "pack's, the 2021 rerelease's or a mod's. They stay on this device.",
        section,
      );
      const modLabel = Intro_El(
        doc,
        "label",
        "Mod folder name (only for a mod) ",
        section,
      );
      const mod = Intro_El(doc, "input", null, modLabel);
      mod.type = "text";
      mod.maxLength = 32;
      mod.autocomplete = "off";
      mod.spellcheck = false;
      mod.setAttribute("autocapitalize", "none");
      const fileLabel = Intro_El(doc, "label", "Pak files ", section);
      // no accept attribute: some phones grey out files whose type they
      // don't know
      const input = Intro_El(doc, "input", null, fileLabel);
      input.type = "file";
      input.multiple = true;
      fields.push(mod, input);
      if (env.canDrop()) small("Or drop them anywhere on this page.", section);
      const status = Intro_El(doc, "p", null, section);
      status.className = "intro-status";
      status.setAttribute("aria-live", "polite");

      const add = async (chosen: File[]) => {
        if (working || chosen.length === 0) return;
        const picked = chosen.filter((f) =>
          f.name.toLowerCase().endsWith(".pak")
        );
        if (picked.length === 0) {
          status.textContent = "Choose .pak files.";
          return;
        }
        const name = (mod.value ?? "").trim();
        if (name !== "" && UD_ModName(name) === null) {
          status.textContent = UD_MOD_NAME_RULE;
          mod.focus?.();
          return;
        }
        status.textContent = "Adding…";
        busy(true);
        env.persist();
        try {
          const { lines } = await env.importPaks(
            picked,
            name !== "" ? name : null,
          );
          status.textContent = lines.join("\n");
          const keys = await Intro_StoredKeys(store);
          for (const key of served) keys.add(key);
          busy(false);
          input.focus?.(); // it lost the focus while disabled
          added(keys);
        } catch (e) {
          busy(false);
          status.textContent = "Couldn't add them: " +
            (UD_ErrorField(e, "message") ?? String(e));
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
      const game = URLCfg_Game(params.get("game"));
      const mod = game !== null && game.mission === false ? game.dir : null;
      if (mod !== null) {
        small("For this link's mod, the folder name is " + mod + ".", section);
      }
      let play: HTMLButtonElement | null = null;
      const missing = Intro_El(doc, "p", null, section);
      missing.className = "intro-status";
      missing.setAttribute("aria-live", "polite");
      adder(section, (keys) => {
        missing.textContent = "";
        const base = keys.has(UD_PakKey("id1/pak0"));
        // the page's own game directory, as the store's keys spell it
        const needed = game !== null &&
            keys.has(UD_PakKey(game.dir.toLowerCase())) === false ?
          "the pak for " + Intro_Describe(params) :
          null;
        const full = mod !== null && keys.has(UD_PakKey("id1")) === false ?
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
            Intro_Describe(params) + ".";
        }
        play ??= button(section, "", () => finish(null));
        play.textContent = keys.has(UD_PakKey("id1")) ?
          "Play Quake (registered)" :
          "Play Quake";
        setMain(play);
      });
    } else if (link === false) {
      const section = card("Your Quake data");
      // id's data from the library starts in this page; the rest name their
      // game in the address, which main.js read before the launcher, so the
      // page loads again
      const start = (option: UD_PlayOption) => {
        if (option.query === "?base=id1") {
          finish(null);
          return;
        }
        started = true;
        env.set(INTRO_PLAYED_KEY, "1");
        env.navigate(option.query);
      };
      Intro_El(doc, "h3", "Your games", section);
      const list = Intro_El(doc, "div", null, section);
      let listed: HTMLButtonElement[] = [];
      // returns the buttons for games the list didn't have before
      let known = new Set<string>();
      const fill = (keys: Set<string>) => {
        for (const old of listed) buttons.splice(buttons.indexOf(old), 1);
        listed = [];
        list.replaceChildren();
        const fresh: HTMLButtonElement[] = [];
        const options = Intro_Library(keys);
        if (options.length === 0) {
          small("Nothing of yours to play is stored here yet.", list);
        }
        for (const option of options) {
          const b = button(
            list,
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
    const room = Intro_RoomCode(params.get("room"));
    if (link === false) {
      const section = card("Multiplayer");
      Intro_El(
        doc,
        "p",
        "Join a room by its code, or host and browse rooms from the game's " +
          "Multiplayer menu. Lobby rooms use LibreQuake" +
          (installed ?
            "." :
            ", which isn't here yet: joining offers the download first."),
        section,
      );
      const label = Intro_El(doc, "label", "Room code ", section);
      const input = Intro_El(doc, "input", null, label);
      input.type = "text";
      input.className = "intro-code";
      input.maxLength = 12;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("autocapitalize", "characters");
      input.setAttribute("enterkeyhint", "go");
      fields.push(input);
      const status = Intro_El(doc, "p", null, null);
      status.className = "intro-status";
      status.setAttribute("aria-live", "polite");
      // like a library game, the room is named in the address, which main.js
      // read before the launcher, so the page loads again
      const join = () => {
        if (working) return;
        const code = Intro_RoomCode(input.value);
        if (code === null) {
          status.textContent = INTRO_ROOM_CODE_RULE;
          input.focus?.();
          return;
        }
        started = true;
        // without LibreQuake the next page asks for it, and a person who
        // stops there hasn't played: their next visit still starts on Icaro
        if (installed) env.set(INTRO_PLAYED_KEY, "1");
        env.navigate("?room=" + code);
      };
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        join();
      });
      button(section, "Join room", join);
      section.appendChild(status);
    } else if (
      // engine_start.js reads the link's ?room= as written, and knows a
      // browser-hosted room's code in upper case only
      room !== null && (room.length === 6 || params.get("room") === room)
    ) {
      Intro_El(
        doc,
        "p",
        "Room code: " + room + ". The game joins it as soon as you start it " +
          "from this page.",
        card("Multiplayer"),
      );
    }

    small("Nothing large is downloaded until you press a button.", box);

    setMain(wanted ?? buttons[0]);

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
