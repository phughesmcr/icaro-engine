/// <reference lib="dom" />
// Origin: Icaro
// The launcher's page (web-only, no C source), which intro.ts shows when it must
// ask what to play: the mark and one large button, Play, over three rows that open
// in place: LibreQuake, the player's own files, and joining a room by its code.
// A link's page has one large button for what the link starts, and only what it
// needs besides. Every control is reached by Tab, the arrow keys, or a gamepad's
// D-pad and left stick; A or Start presses it and B pauses a download
// (pad_nav.ts). The pad is polled only here, and the game's own input
// (input/gamepad.ts) takes it over once the page is gone. The look, the file picker
// and the list of games are shared with the Game data page (page_ui.ts).

import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
} from "../../../src/platform/pak_prefetch.ts";
import { productsGet } from "../../../src/platform/ports/products_port.ts";
import { ICARO_SOURCE_URL } from "../../../src/platform/source_url.ts";
import type {
  StorageStore,
  StorageStoreItem,
} from "../../../src/platform/ports/storage_port.ts";
import {
  LQ_RELEASES,
  type LQRelease,
} from "../../../src/platform/librequake_release.ts";
import {
  LQError,
  type LQInstallOpts,
} from "../../../src/platform/browser/librequake.ts";
import { modStoredItems } from "../../../src/platform/browser/mod_install.ts";
import {
  padAct,
  padFirst,
  type PadLike,
  padNeedsPress,
  padNextFocus,
  type PadPage,
  type PadState,
  padStep,
} from "../../../src/platform/browser/pad_nav.ts";
import { urlCfgGames } from "../../../src/platform/browser/url_config.ts";
import {
  PAGE_GAME_META,
  PAGE_NAME_META,
  pageHasRooms,
  pageSetting,
} from "../../../src/platform/page_settings.ts";
import {
  udErrorField,
  udGames,
  udHasGame,
  type UDImportOpts,
  udPakKey,
} from "../../../src/platform/browser/userdata.ts";
import {
  uiButton,
  uiControls,
  uiEl,
  uiFocus,
  uiGames,
  uiLetters,
  uiList,
  uiMark,
  type UIPicker,
  uiPicker,
  uiStatus,
  uiStyle,
} from "./page_ui.ts";

/** Whether static/ serves id's paks (introLocalPaks) */
export interface IntroPaks {
  readonly pak0: boolean;
  readonly pak1: boolean;
}

/** The content a launch wants (introWant) */
export interface IntroWanted {
  readonly base: string | null;
  readonly named: boolean;
  readonly missing?: boolean;
}

/** The browser as introGate uses it; tests pass their own */
export interface IntroEnv {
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
  gamepads(): ArrayLike<PadLike | null>;
  /** Calls fn on the next animation frame */
  frame(fn: () => void): void;
  /**
   * Whether the browser would let this press open a file picker or a new tab
   * (user activation, which a gamepad button doesn't give)
   */
  userActive(): boolean;
}

/** What the page is asked to show */
export interface LauncherRequest {
  readonly params: URLSearchParams;
  readonly want: IntroWanted;
  readonly store: StorageStore | null;
  /** LibreQuake can start without a download */
  readonly installed: boolean;
  /** Keys of id's paks that a development host serves, not stored */
  readonly served: readonly string[];
  readonly stored: readonly StorageStoreItem[];
}

/** localStorage key set once a person has pressed Play on this device. */
export const INTRO_PLAYED_KEY = "icaro_played";

// The game's viewport (index.html) forbids pinch-zoom; the launcher's text
// can be zoomed, and the game's is put back when it starts
const INTRO_VIEWPORT =
  "width=device-width, initial-scale=1.0, viewport-fit=cover";

// The pak that id's data needs first, as udPakKey takes it: id1's pak0.pak,
// or the rerelease's own for ?base=rerelease
export const INTRO_ID1_PAK = "id1/pak0";

export function introFirstPak(params: URLSearchParams): string {
  return params.get("base") === "rerelease" ?
    productsGet().play.rerelease.dir :
    INTRO_ID1_PAK;
}

// A room's code as the lobby gives it (rtc_lobby.ts RTCLOBBY_ROOM_CODE). Written
// here so that the entry chunk carries no net code.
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

// A game directory in words, or null for one that has no name of its own
function introGameLabel(dir: string): string | null {
  const { gameLabels } = productsGet().intro;
  return Object.hasOwn(gameLabels, dir) ? gameLabels[dir] : null;
}

// The content a URL names, in words: what a room's link needs, too
function introContent(
  params: URLSearchParams,
  site: IntroSite | null = null,
): string {
  const { intro } = productsGet();
  // the last directory is the one on top
  const game = urlCfgGames(params).at(-1) ?? null;
  const label = game !== null ? introGameLabel(game.dir) : null;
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
  if (base !== "librequake" && game !== null) return "the mod " + game.dir;
  if (
    base === "librequake" ||
    (base === null && params.has("map"))
  ) {
    return intro.titles.libreQuake;
  }
  return intro.titles.defaultGame;
}

// What a link that names its content starts, and why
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

function introMB(bytes: number): string {
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + " MB";
}

/** The store's files: none without one, or when it can't be listed. */
export async function introStored(
  store: StorageStore | null,
): Promise<StorageStoreItem[]> {
  if (store === null) return [];
  try {
    return await modStoredItems(store);
  } catch {
    return [];
  }
}

const LAUNCHER_STYLE = `
#intro { position: fixed; inset: 0; z-index: 200; --half: 320px; }
/* in the middle with every row closed, and not moved by one that opens */
.intro-box { margin: max(0px, calc(50vh - var(--half))) auto 0;
  max-width: 896px; display: grid; align-items: start;
  grid-template-columns: 200px minmax(0, 1fr); gap: 16px 32px; }
.intro-plaque { margin: 4px; padding: 32px 20px 28px; min-height: 500px;
  display: flex; flex-direction: column; align-items: center; gap: 18px;
  background: repeating-conic-gradient(#37374b 0 25%, #3f3f57 0 50%) 0 0 /
    8px 8px;
  box-shadow: 0 -4px var(--edge), 0 4px var(--edge), -4px 0 var(--edge),
    4px 0 var(--edge), inset 0 0 0 4px #1b1b27; }
.intro-plaque .ui-mark { width: 147px; }
.intro-plaque h1 { font-size: 2rem; line-height: 1.25; text-align: center;
  --gold: linear-gradient(#fff31b 37.5%, #efdf17 37.5% 75%, #dbcb13 75%); }
.intro-plaque h1.intro-tall { display: flex; flex-direction: column; gap: 8px;
  font-size: 3.5rem; line-height: 1; }
.intro-plaque h1.intro-mid { font-size: 1.5rem; }
.intro-plaque h1.intro-tiny { font-size: 1rem; }
.intro-rule { width: 100%; height: 4px; background: var(--edge);
  box-shadow: 0 4px #1b1b27; }
.intro-menu { display: grid; gap: 12px; align-content: start; min-width: 0; }
.ui button.intro-lead { display: block; width: 100%; min-height: 192px;
  padding: 20px 28px; text-align: left; background: #0b0b0f;
  border: 4px solid var(--g-accent, var(--edge)); color: #ebebeb; }
.intro-word { display: flex; align-items: center; gap: 24px;
  font-size: 6rem; line-height: 1; }
.intro-word.intro-long { font-size: 3rem; }
.intro-word::before { content: ""; flex: none; width: 66px; height: 66px;
  background: linear-gradient(#fff31b 27%, #efdf17 27% 45%, #dbcb13 45% 55%,
    #cbb70f 55% 73%, #bba70f 73% 82%, #ab970b 82% 91%, #8b7307 91%);
  clip-path: polygon(27% 0, 73% 0, 73% 9%, 91% 9%, 91% 27%, 100% 27%,
    100% 73%, 91% 73%, 91% 91%, 73% 91%, 73% 100%, 27% 100%, 27% 91%, 9% 91%,
    9% 73%, 0 73%, 0 27%, 9% 27%, 9% 9%, 27% 9%); }
.intro-word.intro-long::before { display: none; }
.intro-lead .intro-why { display: block; margin-top: 16px; }
.intro-why:empty { display: none; }
.intro-row, .intro-panel { background: rgba(5, 5, 10, 0.93); }
.intro-row > summary { min-height: 80px; padding: 8px 24px; gap: 16px; }
.intro-row > summary .ui-letters { font-size: 2rem; line-height: 1; }
.intro-row:not([open]) > summary .ui-letters span {
  background-image: var(--cream); }
.intro-row > summary .ui-dim { margin-left: auto; text-align: right; }
.intro-in { display: grid; gap: 16px; padding: 4px 24px 24px; }
.intro-panel { padding-top: 20px; }
.intro-in > button { justify-self: start; }
.intro-code { text-transform: uppercase; letter-spacing: 2px; }
.intro-bar { height: 12px; background: #000; border: 2px solid var(--line); }
.intro-bar div { height: 100%; width: 0; background: #efcb1f; }
.intro-sr { position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; }
.intro-foot { grid-column: 2; display: flex; flex-wrap: wrap; gap: 0 24px;
  padding-left: 24px; }
.intro-foot .ui-status { flex-basis: 100%; margin: 0; }
@media (max-width: 700px) {
  #intro { --half: 380px; }
  .intro-box { grid-template-columns: minmax(0, 1fr); }
  .intro-plaque { min-height: 0; padding: 24px 16px 16px; gap: 16px; }
  .intro-plaque .ui-mark { width: 196px; }
  .intro-plaque h1.intro-tall { flex-direction: row; gap: 12px;
    font-size: 3rem; }
  .intro-plaque h1.intro-mid, .intro-plaque h1.intro-tiny { font-size: 1.5rem; }
  .intro-rule { display: none; }
  .ui button.intro-lead { min-height: 136px; padding: 12px 16px; }
  .intro-word { font-size: 5rem; }
  .intro-word::before { width: 55px; height: 55px; }
  .intro-row > summary { min-height: 64px; padding: 8px 16px; }
  .intro-row > summary .ui-letters { font-size: 1.5rem; }
  .intro-in { padding: 4px 16px 20px; }
  .intro-panel { padding-top: 16px; }
  .intro-foot { grid-column: 1; padding: 0; justify-content: center; }
}
@media (max-width: 370px) {
  .intro-word { font-size: 4rem; gap: 16px; }
  .intro-word::before { width: 44px; height: 44px; }
  .intro-word.intro-long { font-size: 2rem; }
  .intro-row > summary { flex-wrap: wrap; gap: 4px 16px; }
  .intro-row > summary .ui-dim { margin-left: 0; text-align: left; }
}
/* a short, narrow frame, as inside another site's page: the name goes beside a
   small mark, so that all of the large button shows */
@media (max-width: 700px) and (max-height: 440px) {
  .intro-plaque { flex-direction: row; justify-content: center;
    padding: 12px 16px; }
  .intro-plaque .ui-mark { width: 64px; }
}
@media (forced-colors: active) {
  .intro-bar div { background: CanvasText; }
  .intro-row, .intro-panel { border: 1px solid CanvasText; }
}
`;

/** The launcher while it is up, as each part of it is given it */
interface Launcher {
  readonly env: IntroEnv;
  readonly doc: Document;
  readonly root: HTMLElement;
  readonly box: HTMLElement;
  /** Where the large button and what is under it go */
  readonly menu: HTMLElement;
  /** The button that has the focus, and Enter, when the page opens */
  main: HTMLButtonElement | null;
  /** While a download or an import runs, nothing else can be started */
  working: boolean;
  /** Once a launch has started, its own loaders fetch what is left */
  started: boolean;
  /** Still on the page: the pad is polled until it isn't */
  up: boolean;
  /** What a gamepad's A does where a click isn't enough */
  readonly padPress: Map<Element, () => void>;
  /** What its B does */
  padBack: () => void;
  /** Says beside a download's progress that something must wait for it */
  sayWait: (text: string) => void;
  /** Leaves the page to start a base; the click counts as having played */
  finish(base: string | null): void;
}

/** Shows the launcher; resolves with the base to start once a person picks. */
export function launcherShow(
  env: IntroEnv,
  request: LauncherRequest,
): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const page = openPage(env, request, resolve);
    const main = request.want.named === false ?
      mainMenu(page, request) :
      request.want.missing === true ?
      missingMenu(page, request) :
      linkMenu(page, request);
    addFooter(page);
    setMain(page, main, false);
    watchKeys(page);
    pollPad(page);
    prefetch(page, request.want);
  });
}

// The page with the mark and the name on it, and nothing in its menu yet
function openPage(
  env: IntroEnv,
  { want }: LauncherRequest,
  resolve: (base: string | null) => void,
): Launcher {
  const doc = env.document;
  uiStyle(doc, "intro-style", LAUNCHER_STYLE);
  const viewport = doc.querySelector('meta[name="viewport"]');
  const gameViewport = viewport?.getAttribute("content") ?? null;
  viewport?.setAttribute("content", INTRO_VIEWPORT);

  // no aria-modal: nothing behind can be focused. The loading shell is
  // covered, so it leaves the tree until the launcher does.
  const loading = doc.getElementById("loading");
  if (loading !== null) loading.setAttribute("aria-hidden", "true");
  const root = uiEl(doc, "div", null, doc.body, "ui");
  root.id = "intro";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-labelledby", "intro-title");
  const box = uiEl(doc, "main", null, root, "intro-box");

  const plaque = uiEl(doc, "header", null, box, "intro-plaque");
  uiMark(plaque);
  uiEl(doc, "div", null, plaque, "intro-rule");
  const title = uiEl(doc, "h1", null, plaque);
  title.id = "intro-title";
  // a game's own name (icaro.json), set as text
  const name = introSite(doc)?.name ?? "Icaro";
  title.setAttribute("aria-label", name);
  if (name === "Icaro") {
    title.className = "intro-tall";
    for (const letter of "ICARO") uiLetters(doc, title, letter);
  } else {
    // the plaque is 152 px wide, and a letter up to 7/8 of the text's size
    const longest = Math.max(...name.split(/\s+/).map((word) => word.length));
    if (longest > 6) title.className = longest > 8 ? "intro-tiny" : "intro-mid";
    uiLetters(doc, title, name);
  }
  uiEl(doc, "div", null, plaque, "intro-rule");

  const page: Launcher = {
    env,
    doc,
    root,
    box,
    menu: uiEl(doc, "div", null, box, "intro-menu"),
    main: null,
    working: false,
    started: false,
    up: true,
    padPress: new Map(),
    padBack: () => {},
    sayWait: () => {},
    finish(base) {
      page.started = true;
      env.set(INTRO_PLAYED_KEY, "1");
      if (want.named === false) env.remember(base === null ? "id1" : base);
      if (gameViewport !== null) {
        viewport?.setAttribute("content", gameViewport);
      }
      page.up = false;
      if (loading !== null) loading.removeAttribute("aria-hidden");
      root.remove();
      resolve(base);
    },
  };
  return page;
}

// Makes b the page's one main button (the class is for tools/browser/, too)
function setMain(page: Launcher, b: HTMLButtonElement, scroll = true): void {
  page.main?.classList.remove("intro-main");
  page.main = b;
  b.classList.add("intro-main");
  b.focus({ preventScroll: scroll === false });
}

function setBusy(page: Launcher, on: boolean): void {
  page.working = on;
  const list = page.root.querySelectorAll<HTMLButtonElement>("button, input");
  for (const el of list) el.disabled = on;
}

// The page starts again for a game named in the address, which
// apps/web/src/main.ts read before the launcher
function navigate(page: Launcher, query: string, played: boolean): void {
  page.started = true;
  if (played) page.env.set(INTRO_PLAYED_KEY, "1");
  page.env.navigate(query);
}

/** The page's large button: a word, and what it starts under it */
interface Lead {
  readonly button: HTMLButtonElement;
  say(word: string, why: string): void;
}

function addLead(
  page: Launcher,
  word: string,
  why: string,
  onClick: () => void,
): Lead {
  const { doc } = page;
  const button = uiButton(doc, page.menu, "", onClick, "intro-lead");
  const outer = uiEl(doc, "span", null, button);
  outer.id = "intro-word";
  const letters = uiLetters(doc, outer, "");
  const note = uiEl(doc, "span", null, button, "intro-why");
  note.id = "intro-why";
  button.setAttribute("aria-labelledby", outer.id);
  button.setAttribute("aria-describedby", note.id);
  const lead: Lead = {
    button,
    say(word, why) {
      letters.textContent = word;
      outer.className = word.length > 4 ?
        "intro-word intro-long" :
        "intro-word";
      note.textContent = why;
    },
  };
  lead.say(word, why);
  return lead;
}

/** A row that opens in place */
interface Row {
  readonly details: HTMLDetailsElement;
  readonly inside: HTMLElement;
  readonly note: HTMLElement;
}

function addRow(page: Launcher, title: string, note: string): Row {
  const { doc } = page;
  const details = uiEl(doc, "details", null, page.menu, "intro-row");
  details.setAttribute("name", "intro-row"); // one open at a time
  const summary = uiEl(doc, "summary", null, details);
  uiLetters(doc, summary, title);
  const right = uiEl(doc, "span", note, summary, "ui-dim");
  // a download's or an import's progress stays in view
  summary.addEventListener("click", (e) => {
    if (page.working) e.preventDefault();
  });
  return {
    details,
    inside: uiEl(doc, "div", null, details, "intro-in"),
    note: right,
  };
}

const BASE_NOTE = "A short course. Starts at once.";

// A visit with nothing in the address: Play, and a row for each other thing
function mainMenu(page: Launcher, r: LauncherRequest): HTMLButtonElement {
  const play = addLead(page, "Play", BASE_NOTE, () => page.finish("icaro"));
  const { titles } = productsGet().intro;
  const quake = addRow(
    page,
    titles.libreQuake,
    r.installed ? "Installed" : "Free, " + introMB(LQ_RELEASES.full.size),
  );
  const download = addLibreQuake(page, quake.inside, r, null);
  const files = addRow(page, "Your files", "");
  const own = addFiles(page, files, r);
  addJoin(page, addRow(page, "Join a room", "By code").inside, r.installed);

  // a row whose button has the focus is open, as is the player's own list
  if (r.want.base === "librequake") {
    quake.details.open = true;
    return download;
  }
  files.details.open = own.size > 0;
  return (r.want.base === null ? own.get("?base=id1") : undefined) ??
    play.button;
}

// The code of the room a link joins, or null. engine_start.ts reads the link's
// ?room= as written, and knows a room's code in upper case only
function linkRoom(params: URLSearchParams): string | null {
  const room = introRoomCode(params.get("room"));
  return params.get("room") === room ? room : null;
}

// A link's page, with its content here or free to download
function linkMenu(page: Launcher, r: LauncherRequest): HTMLButtonElement {
  const { params, want } = r;
  const site = introSite(page.doc);
  if (want.base === "librequake") {
    const main = addLibreQuake(
      page,
      page.menu,
      r,
      introWhy(params, want, site),
    );
    const quake = udGames(allFiles(r)).games.find((g) =>
      g.query === "?base=id1"
    );
    if (quake !== undefined) {
      const section = uiEl(page.doc, "div", null, page.menu, "ui-acts");
      uiButton(
        page.doc,
        section,
        "Play " + quake.label,
        () => page.finish(null),
      );
    }
    return main;
  }

  const room = linkRoom(params);
  const content = introDescribe(params, site);
  const why = introJoins(params) ?
    (room !== null ? "Room " + room + "." : introWhy(params, want, site)) :
    site !== null && content === site.name ?
    site.description ?? "" :
    want.base === "icaro" && urlCfgGames(params).length === 0 ?
    BASE_NOTE :
    introWhy(params, want, site);
  const play = addLead(
    page,
    introJoins(params) ? "Join" : "Play",
    why,
    () => page.finish(want.base),
  ).button;
  // a game's own page is all its player sees, so a room's code goes in here.
  // Its content comes with the build: joining counts as having played
  const own = pageSetting(PAGE_GAME_META, page.doc);
  if (
    introJoins(params) === false && own !== null && want.base === "icaro" &&
    urlCfgGames(params).at(-1)?.dir === own && pageHasRooms(page.doc)
  ) {
    addJoin(page, addRow(page, "Join a room", "By code").inside, true);
  }
  return play;
}

// What a link's content still needs before it can start
function missingFor(
  params: URLSearchParams,
  keys: ReadonlySet<string>,
): string[] {
  const { needs } = productsGet().intro;
  const rerelease = params.get("base") === "rerelease";
  const games = urlCfgGames(params);
  const out: string[] = [];
  if (linkMod(params) !== null && keys.has(udPakKey("id1")) === false) {
    out.push(needs.registered);
  } else if (keys.has(udPakKey(introFirstPak(params))) === false) {
    out.push(rerelease ? needs.rerelease : needs.base);
  }
  // a mission pack or a mod needs its own pak0.pak too. The page's own game
  // directory is spelled as the store's keys are
  const parent = rerelease ? "rerelease/" : "";
  for (const { dir } of games) {
    if (udHasGame(keys, parent + dir.toLowerCase())) continue;
    out.push("the files of " + (introGameLabel(dir) ?? "the mod " + dir));
  }
  return out;
}

// The folder of the mod a link names. An add-on of the rerelease isn't a mod:
// its pak is known by its files
function linkMod(params: URLSearchParams): string | null {
  if (params.get("base") === "rerelease") return null;
  return urlCfgGames(params).findLast((g) => g.mission === false)?.dir ?? null;
}

// A link to id's data that isn't here: it takes the player's files, then plays
function missingMenu(page: Launcher, r: LauncherRequest): HTMLButtonElement {
  const { doc } = page;
  const { params } = r;
  const room = linkRoom(params);
  const what =
    (room !== null ?
      "Room " + room + " runs " :
      params.has("room") ?
      "This link's room runs " :
      params.has("connect") ?
      "This link's game runs " :
      "This link starts ") + introContent(params) + ". ";
  const why = (missing: readonly string[]) =>
    what +
    (missing.length === 0 ?
      "Everything it needs is here." :
      "It needs " + missing.join(", and ") + ".");
  const keysOf = (items: readonly StorageStoreItem[]) =>
    new Set(items.map((i) => i.key));

  let missing = missingFor(params, keysOf(allFiles(r)));
  const lead = addLead(page, "Add files", why(missing), () => {
    if (missing.length > 0) picker.open();
    else page.finish(params.get("base") === "rerelease" ? "rerelease" : null);
  });
  const section = uiEl(doc, "div", null, page.menu, "intro-in intro-panel");
  uiEl(doc, "p", "Your files stay on this device.", section);
  const mod = linkMod(params);
  if (mod !== null) {
    uiEl(
      doc,
      "p",
      "For this link's mod, the folder name is " + mod + ".",
      section,
    );
  }
  const picker = addPicker(page, section, r, lead.button, (items) => {
    missing = missingFor(params, keysOf(items));
    lead.say(
      missing.length > 0 ? "Add files" : introJoins(params) ? "Join" : "Play",
      why(missing),
    );
    // the large button has the focus by now, so its new words aren't read out
    picker.status.textContent += missing.length > 0 ?
      "\nStill needed: " + missing.join(", and ") + "." :
      "\nEverything it needs is here.";
  });
  picker.help.open = mod !== null;
  const choose = page.padPress.get(lead.button);
  page.padPress.set(lead.button, () => {
    if (missing.length > 0) choose?.();
    else lead.button.click();
  });

  const { titles } = productsGet().intro;
  const instead = addRow(
    page,
    titles.libreQuake,
    r.installed ? "Play it instead" : "Free, " + introMB(LQ_RELEASES.full.size),
  );
  addLibreQuake(page, instead.inside, r, null);
  return lead.button;
}

/** Where a download's progress shows, and its Pause */
interface Progress {
  tell(text: string, aloud?: string): void;
  /** value: percent. aloud changes rarely, or a reader hears every percent */
  mark(text: string, aloud: string, value: number): void;
  readonly bar: HTMLElement;
  readonly fill: HTMLElement;
  readonly pause: HTMLButtonElement;
}

function addProgress(page: Launcher, parent: HTMLElement): Progress {
  const { doc } = page;
  const bar = uiEl(doc, "div", null, parent, "intro-bar");
  bar.hidden = true;
  bar.setAttribute("role", "progressbar");
  bar.setAttribute(
    "aria-label",
    productsGet().intro.titles.libreQuake + " download",
  );
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("tabindex", "-1"); // it takes the focus once Pause hides
  const fill = uiEl(doc, "div", null, bar);
  // the text changes up to ten times a second, so what is read out is a coarser
  // line of its own, off screen
  const status = uiEl(doc, "p", null, parent, "ui-status");
  const spoken = uiStatus(doc, parent, "intro-spoken");
  spoken.className = "intro-sr";
  const pause = uiButton(doc, parent, "Pause download", () => {});
  pause.hidden = true;
  const tell = (text: string, aloud = text) => {
    status.textContent = text;
    if (spoken.textContent !== aloud) spoken.textContent = aloud;
  };
  return {
    tell,
    mark(text, aloud, value) {
      tell(text, aloud);
      if (bar.getAttribute("aria-valuetext") === aloud) return;
      bar.setAttribute("aria-valuenow", String(value));
      bar.setAttribute("aria-valuetext", aloud);
    },
    bar,
    fill,
    pause,
  };
}

// Downloads and starts LibreQuake; pressed has the focus back if it stops
async function download(
  page: Launcher,
  store: StorageStore | null,
  release: LQRelease,
  pressed: HTMLButtonElement,
  { tell, mark, bar, fill, pause }: Progress,
): Promise<void> {
  const name = productsGet().intro.titles.libreQuake;
  const controller = new AbortController();
  setBusy(page, true);
  page.env.persist();
  pause.disabled = false;
  pause.hidden = false;
  pause.onclick = () => controller.abort();
  pause.focus(); // the pressed button can't keep it while disabled
  bar.hidden = false;
  tell("Starting the download…");
  let last = 0;
  try {
    await page.env.install(release, {
      store: store ?? undefined,
      signal: controller.signal,
      onProgress: (phase, done, total) => {
        const percent = total > 0 ? done / total * 100 : 0;
        const value = Math.floor(percent);
        fill.style.width = percent + "%";
        // the width every time; the text, and the bar's value, at most every
        // 100 ms
        const now = Date.now();
        if (phase === "download" && now - last < 100 && done < total) return;
        last = now;
        if (phase === "download") {
          const downloading = "Downloading " + name + ": ";
          mark(
            downloading + introMB(done) + " of " + introMB(total),
            downloading + Math.floor(percent / 25) * 25 + "%",
            value,
          );
        } else if (phase === "verify") {
          // Pause goes away: don't let the focus go with it
          if (page.doc.activeElement === pause) bar.focus();
          pause.hidden = true;
          mark("Checking the download…", "Checking the download…", value);
        } else {
          mark("Unpacking: " + value + "%", "Unpacking " + name + "…", value);
        }
      },
    });
    page.finish("librequake");
  } catch (e) {
    pause.hidden = true;
    page.sayWait("");
    setBusy(page, false);
    pressed.focus();
    if (udErrorField(e, "name") === "AbortError") {
      tell(
        "Paused. Press the download button again to carry on where it stopped.",
      );
      return;
    }
    const reason = e instanceof LQError ?
      e.message :
      udErrorField(e, "message") ?? String(e);
    tell(
      "Couldn't get " + name + ": " + reason +
        ". Press the download button again to retry.",
    );
  }
}

// LibreQuake's buttons and words, in parent: a row's, or with why (a link that
// needs it) the page's own, whose large button starts it. Returns its main button
function addLibreQuake(
  page: Launcher,
  parent: HTMLElement,
  { params, store, installed }: LauncherRequest,
  why: string | null,
): HTMLButtonElement {
  const { doc } = page;
  const { titles, libreQuake } = productsGet().intro;
  if (installed && why !== null) {
    const word = introJoins(params) ? "Join" : "Play";
    return addLead(page, word, why, () => page.finish("librequake")).button;
  }

  const { full, lite } = LQ_RELEASES;
  const get = (release: LQRelease, pressed: HTMLButtonElement) =>
    void download(page, store, release, pressed, progress);
  let main: HTMLButtonElement | null = null;
  let section = parent;
  if (why !== null) {
    main = addLead(
      page,
      "Download",
      why + " Free, " + introMB(full.size) + ".",
      () => get(full, main!), // set before it can be pressed
    ).button;
    section = uiEl(doc, "div", null, parent, "intro-in intro-panel");
  }
  uiEl(
    doc,
    "p",
    libreQuake.about +
      (installed ?
        "" :
        " It downloads once and stays in this browser, where it takes " +
        introMB(full.unpacked) + "."),
    section,
  );
  const acts = uiEl(doc, "div", null, section, "ui-acts");
  if (installed) {
    main = uiButton(
      doc,
      acts,
      "Play " + titles.libreQuake,
      () => page.finish("librequake"),
      "ui-main",
    );
  } else {
    main ??= uiButton(
      doc,
      acts,
      "Download and play, " + introMB(full.size),
      () => get(full, main!),
      "ui-main",
    );
    const episode: HTMLButtonElement = uiButton(
      doc,
      acts,
      "First episode, " + introMB(lite.size),
      () => get(lite, episode),
    );
  }
  const progress = addProgress(page, section);
  page.padBack = () => {
    if (progress.pause.hidden === false) progress.pause.click();
  };

  uiEl(doc, "p", libreQuake.licence, section, "ui-dim");
  const about = uiEl(doc, "p", null, section);
  addNewTabLink(
    page,
    about,
    "About " + titles.libreQuake,
    libreQuake.url,
    (text) => aside.textContent = text,
  );
  // a line of its own, which a download's progress doesn't overwrite
  const aside = uiStatus(doc, section, "intro-aside");
  page.sayWait = (text) => aside.textContent = text;
  return main;
}

const allFiles = (r: LauncherRequest, stored = r.stored) => [
  ...stored,
  // a host's own files, whose size isn't known
  ...r.served.map((key) => ({ key, size: 0 })),
];

// The shared file picker, without saves, configs and demos: those need the
// running game (Options, Game data)
function addPicker(
  page: Launcher,
  parent: HTMLElement,
  r: LauncherRequest,
  button: HTMLButtonElement | undefined,
  added: (items: StorageStoreItem[]) => void,
  showing = () => {},
): UIPicker {
  const { env } = page;
  const picker = uiPicker({
    doc: page.doc,
    root: page.root,
    parent,
    statusId: "intro-add-status",
    button,
    refuses: /\.(?:cfg|sav|dem)$/i,
    canDrop: () => env.canDrop(),
    held: (text) => {
      if (page.working) page.sayWait(text);
      return page.working;
    },
    showing,
    busy: (on) => {
      if (on) env.persist();
      setBusy(page, on);
    },
    importFiles: (files, mod, opts) => env.importPaks(files, mod, opts),
    added: async () => added(allFiles(r, await introStored(r.store))),
  });
  for (const [el, press] of picker.pad) {
    page.padPress.set(el, () => press(env.userActive()));
  }
  return picker;
}

// The player's own files and the games they start: the Play buttons by query
function addFiles(
  page: Launcher,
  row: Row,
  r: LauncherRequest,
): Map<string, HTMLButtonElement> {
  const { doc } = page;
  const list = uiList(doc, row.inside, "Your games");
  // LibreQuake has a row of its own, and what can't start yet is in Game data
  const fill = (items: readonly StorageStoreItem[]) => {
    list.replaceChildren();
    const games = udGames(items).games.filter((g) =>
      g.query !== null && g.dir !== "librequake"
    );
    list.hidden = games.length === 0;
    row.note.textContent = games.length === 0 ?
      "Paks and mods" :
      games.length + (games.length === 1 ? " game" : " games");
    return uiGames(doc, list, games, (query) => {
      // id's own data starts in this page
      if (query === "?base=id1") page.finish(null);
      else navigate(page, query, true);
    }, null);
  };
  const first = fill(allFiles(r));
  uiEl(
    doc,
    "p",
    "Add a .pak, .zip or .bsp. Files stay on this device.",
    row.inside,
  );
  let known = first;
  addPicker(page, row.inside, r, undefined, (items) => {
    const now = fill(items);
    const fresh = [...now.keys()].find((query) => known.has(query) === false);
    known = now;
    if (fresh !== undefined) setMain(page, now.get(fresh)!);
  }, () => row.details.open = true);
  return first;
}

function addJoin(
  page: Launcher,
  parent: HTMLElement,
  played: boolean,
): void {
  const { doc } = page;
  const label = uiEl(doc, "label", "Room code", parent);
  const input = uiEl(doc, "input", null, label, "intro-code");
  input.type = "text";
  input.maxLength = 12;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("autocapitalize", "characters");
  input.setAttribute("enterkeyhint", "go");
  input.setAttribute("aria-describedby", "intro-room-status");
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
  });
  const acts = uiEl(doc, "div", null, parent, "ui-acts");
  const join = () => {
    if (page.working) return;
    const code = introRoomCode(input.value);
    input.setAttribute("aria-invalid", String(code === null));
    if (code === null) {
      status.textContent = INTRO_ROOM_CODE_RULE;
      input.focus();
      return;
    }
    // without LibreQuake the next page may still ask before it starts, and a
    // person who stops there hasn't played: their next visit still starts on
    // Icaro
    navigate(page, "?room=" + code, played);
  };
  uiButton(doc, acts, "Join", join, "ui-main");
  const status = uiStatus(doc, parent, "intro-room-status");
  uiEl(
    doc,
    "p",
    "To host a room, open Multiplayer in the game's menu.",
    parent,
    "ui-dim",
  );
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    join();
  });
  page.padPress.set(input, () => {
    if (input.value.trim() !== "") join();
    else status.textContent = "Type the room code with a keyboard.";
  });
}

// A link off the launcher opens in a new tab: in another site's frame GitHub
// refuses to load, and any page there takes the game's place
function addNewTabLink(
  page: Launcher,
  parent: HTMLElement,
  text: string,
  href: string,
  say: (text: string) => void,
): void {
  const a = uiEl(page.doc, "a", text, parent);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.setAttribute("aria-label", text + " (opens in a new tab)");
  // a gamepad's A can't open a tab by itself
  page.padPress.set(a, () => {
    padNeedsPress(a, page.env.userActive(), say, "open that page");
  });
}

function addFooter(page: Launcher): void {
  const { doc } = page;
  const foot = uiEl(doc, "footer", null, page.box, "intro-foot");
  let status: HTMLElement | null = null;
  const link = (text: string, href: string) =>
    addNewTabLink(page, foot, text, href, (t) => status!.textContent = t);
  // index.html by name: not every host has a directory index
  link("Privacy", "privacy/index.html");
  // written by tools/client-build/licences.js
  link("Licences", "static/licences.txt");
  link("Source code", ICARO_SOURCE_URL);
  status = uiStatus(doc, foot, "intro-foot-status");
}

function watchKeys({ root }: Launcher): void {
  root.addEventListener("pointerdown", () => root.removeAttribute("data-nav"));
  root.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.ctrlKey || e.metaKey) return;
    const list = uiControls(root);
    const at = e.target as HTMLElement;
    if (e.key === "Tab") {
      // the focus stays in the launcher: round from either end
      const [from, to] = e.shiftKey ?
        [list[0], list[list.length - 1]] :
        [list[list.length - 1], list[0]];
      // the progress bar takes the focus but isn't in the list
      if (to === undefined || (at !== from && list.includes(at))) return;
      e.preventDefault();
      uiFocus(root, to);
      return;
    }
    const along = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const forward = e.key === "ArrowDown" || e.key === "ArrowRight";
    const back = e.key === "ArrowUp" || e.key === "ArrowLeft";
    if (e.altKey || e.shiftKey) return;
    if (forward === false && back === false) return;
    // in a text field, left and right move the caret
    if (along && at.tagName === "INPUT") return;
    const next = padNextFocus(list, at, forward ? 1 : -1);
    if (next === null) return; // past the end, the page scrolls
    e.preventDefault();
    uiFocus(root, next);
  });
}

// Polled while the page is up, a navigation included: coming back with the Back
// button may show this same page again, with no new gate
function pollPad(page: Launcher): void {
  const { env, root } = page;
  const pad: PadState = { down: null, armed: 0, polls: 0 };
  const nav: PadPage<HTMLElement> = {
    root,
    controls: () => uiControls(root),
    focused: () => page.doc.activeElement,
    focusOn: (el) => uiFocus(root, el),
    main: () => page.main,
    press: (el) => {
      const own = page.padPress.get(el);
      if (own !== undefined) own();
      else el.click();
    },
    back: () => page.padBack(),
  };
  const poll = () => {
    if (page.up === false) return;
    padAct(padStep(pad, padFirst(env.gamepads())), nav);
    if (page.up) env.frame(poll);
  };
  poll();
}

// Icaro's own paks ahead of Play: the engine pak, which every game mounts, and
// the base's when its Play is on the page. Never LibreQuake or anything of the
// player's.
function prefetch(page: Launcher, want: IntroWanted): void {
  const { env } = page;
  env.afterPaint(() => {
    if (page.started || env.saveData()) return;
    env.prefetch(PAK_ENGINE_URL);
    if (want.named === false || want.base === "icaro") {
      env.prefetch(PAK_BASE_URL);
    }
  });
}
