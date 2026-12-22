/// <reference lib="dom" />
// Origin: Icaro
// The Game data panel (web-only, no C source): menu_gamedata's page over the
// game, where a player adds, removes, exports and plays the files kept in this
// browser's storage (src/platform/browser/userdata.ts), and menu_launcher.
// Loaded with the engine chunk, not the launcher's; what the two share (the
// look, the file picker and the list of games) is page_ui.ts.

import {
  storageGetSetting,
  storageHasSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  type StorageStore,
  type StorageStoreItem,
} from "../../../src/platform/ports/storage_port.ts";
import { saveDir, saveKeyParts } from "../../../src/platform/save_names.ts";
import { saveDecode } from "../../../src/platform/save_store.ts";
import { autosaveForget } from "../../../src/platform/browser/autosave.ts";
import {
  modRemove,
  modStoredItems,
} from "../../../src/platform/browser/mod_install.ts";
import {
  padAct,
  padNav,
  type PadPage,
  type PadState,
  padStep,
  padUserActive,
} from "../../../src/platform/browser/pad_nav.ts";
import {
  DEMO_PREFIX,
  UD_LQ_MANIFEST,
  udErrorProp,
  udGames,
  udImport,
  udLauncherURL,
  udLaunchURL,
  udOpenStore,
  udRememberChoice,
  udSaveFile,
} from "../../../src/platform/browser/userdata.ts";
import { pageOnItch } from "../../../src/platform/page_settings.ts";
import {
  uiButton,
  uiControls,
  uiEl,
  uiFocus,
  uiGames,
  uiLetters,
  uiList,
  uiMark,
  uiPicker,
  uiRow,
  uiSize,
  uiStyle,
} from "./page_ui.ts";

/** What the panel asks of the engine (engine_start.ts). */
export interface UDEngine {
  addCommand: (name: string, fn: () => void) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  /** Queues console commands */
  addText: (text: string) => void;
  /** Whether a menu is open behind the panel */
  menuOpen: () => boolean;
  /** Saves the running game's config, and returns it */
  saveConfig: () => string;
  /** Forgets slot as the running server's last save, which autoload loads */
  invalidateSave: (slot: string) => void;
}

let udEngine: UDEngine; // set by udInit, which registers all that opens the panel

/**
 * Hands a file to the player: the share sheet where the browser can share
 * that file (phones), else a download. Returns how.
 */
async function udExport(
  name: string,
  data: BlobPart,
): Promise<string> {
  const file = new File([data], name, { type: "application/octet-stream" });
  if (navigator.canShare?.({ files: [file] }) === true) {
    try {
      await navigator.share({ files: [file] });
      return "shared";
    } catch (e) {
      if (udErrorProp(e, "name") === "AbortError") return "cancelled";
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return "downloaded";
}
const UD_STYLE = `
.ud-panel { position: fixed; inset: 0; z-index: 10000; margin: 0; border: 0;
  width: 100%; height: 100%; max-width: 100%; max-height: 100%;
  touch-action: pan-y; --shade: rgba(5, 5, 12, 0.7); }
.ud-box { max-width: 1136px; margin: auto; display: grid; gap: 24px; }
.ud-head { display: flex; align-items: center; gap: 20px; }
.ud-head .ui-mark { width: 98px; }
.ud-head h2 { font-size: 3rem; line-height: 1; margin-right: auto; }
.ud-add { background: #1b1b27; border: 4px solid var(--edge);
  padding: 16px 20px; display: grid; grid-template-columns: auto 1fr auto;
  gap: 8px 24px; align-items: center; }
.ud-add > .ui-acts { order: -1; }
.ud-add > .ui-status, .ud-add > .ui-help { grid-column: 1 / -1; }
.ud-meter { width: 232px; }
.ud-meter div { height: 12px; margin-top: 6px; background: #000;
  border: 2px solid var(--line); }
.ud-meter div div { height: 100%; margin: 0; border: 0; background: #efcb1f; }
.ud-cols { display: grid; gap: 32px 40px; align-items: start;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
.ud-cols > div { display: grid; gap: 28px; min-width: 0; }
.ud-cols h3 { font-size: 1.5rem; margin-bottom: 8px; }
.ud-cols .ui-list { background: rgba(11, 11, 15, 0.6); }
@media (max-width: 700px) {
  .ud-head { gap: 12px; }
  .ud-head .ui-mark { width: 49px; }
  .ud-head h2 { font-size: 2rem; }
  .ud-add { grid-template-columns: minmax(0, 1fr); padding: 12px; }
  .ud-meter { width: 100%; }
}
@media (forced-colors: active) {
  .ud-meter div div { background: CanvasText; }
}
`;

/** The panel's parts that change while it is open */
interface UDParts {
  readonly columns: HTMLElement;
  readonly status: HTMLElement;
  /** How much of the browser's storage is used */
  readonly meter: HTMLElement;
}

let udPanel: HTMLDialogElement | null = null;
let udOpener: Element | null = null; // focused when the panel opened

// The console has why storage refused; status says what, under what it says
function udStorageFailed(
  status: HTMLElement,
  what: string,
  e: unknown,
): void {
  udEngine.conPrintf("Game data: %s\n", udErrorProp(e, "message"));
  status.textContent += (status.textContent === "" ? "" : "\n") + what;
}

// A Remove button's work, then the list as it is stored now, done or not
async function udRemove(
  parts: UDParts,
  section: string,
  name: string,
  remove: () => Promise<void>,
  done = "Removed " + name + ". Restart the game to stop using it.",
): Promise<void> {
  const { status } = parts;
  try {
    await remove();
    status.textContent = done;
  } catch (e) {
    status.textContent = "";
    udStorageFailed(status, "Could not remove " + name + ".", e);
  }
  await udRefill(parts, section);
}

// Removes the save at key, dir's slot, and what would load it again
function udRemoveSave(key: string, dir: string, slot: string): Promise<void> {
  storageRemoveSetting(key);
  // the port passes over a refusal
  if (storageHasSetting(key)) {
    return Promise.reject(new Error("storage kept " + key));
  }
  autosaveForget(dir, slot, Date.now());
  // the last save is a slot of the running game's
  if (dir === saveDir()) udEngine.invalidateSave(slot);
  return Promise.resolve();
}

// A Remove button goes with its row: the focus moves to the section's heading
async function udRefill(parts: UDParts, section: string): Promise<void> {
  await udFill(parts);
  const headings = [...parts.columns.querySelectorAll("h3")];
  const heading = headings.find((h) => h.id === udSectionId(section)) ??
    headings[0];
  if (heading === undefined) return;
  heading.tabIndex = -1;
  heading.focus();
}

// While the panel is open, keys aimed anywhere else (focus falls to <body>
// when a clicked button is rebuilt) go no further than the window: the
// game's handlers are on document. Escape closes the panel from anywhere.
function udKeyGuard(e: KeyboardEvent): void {
  const target = e.target;
  if (
    udPanel === null || (target instanceof Node && udPanel.contains(target))
  ) return;
  e.stopPropagation();
  if (e.type === "keydown" && e.key === "Escape") udClose();
}

function udClose(): void {
  if (udPanel === null) return;
  const panel = udPanel;
  udPanel = null;
  padNav.take = null;
  if (typeof panel.close === "function") panel.close();
  panel.remove();
  if (udOpener instanceof HTMLElement && udOpener.isConnected) {
    udOpener.focus();
  }
  udOpener = null;
  window.removeEventListener("keydown", udKeyGuard, true);
  window.removeEventListener("keyup", udKeyGuard, true);
}

// Closes the panel and the menu behind it, for a command that starts play
function udCloseAndRun(text: string): void {
  udClose();
  if (udEngine.menuOpen()) udEngine.addText("togglemenu\n");
  udEngine.addText(text);
}

const udSectionId = (title: string) => "ud-" + title.toLowerCase();

// A section with its list; empty is what it says with nothing in it
function udSection(
  column: Node,
  title: string,
  count: number,
  empty: string,
): HTMLElement {
  const section = uiEl(document, "section", null, column);
  const heading = uiEl(document, "h3", null, section);
  heading.id = udSectionId(title);
  uiLetters(document, heading, title);
  if (count === 0) uiEl(document, "p", empty, section, "ui-dim");
  const list = uiList(document, section, title);
  list.hidden = count === 0;
  return list;
}

// Restarts the page with a game
function udPlay(query: string): void {
  // a plain launch plays this from now on (apps/web/src/intro.ts)
  const base = new URLSearchParams(query).get("base");
  if (base === "librequake" || base === "id1") udRememberChoice(base);
  location.href = udLaunchURL(location.pathname, location.search, query);
}

// The panel's lists, as things are stored now. Resolves to whether one of the
// games can start
async function udFill(parts: UDParts): Promise<boolean> {
  const { columns, status, meter } = parts;
  const store = await udOpenStore();
  let items: StorageStoreItem[] = [];
  let none = "None yet."; // what an empty list says
  try {
    if (store !== null) items = await modStoredItems(store);
  } catch (e) {
    none = "Not known.";
    udStorageFailed(status, "Could not read the stored files.", e);
  }
  if (store === null) none = "This browser has no storage for game data.";
  items.sort((a, b) => a.key < b.key ? -1 : 1);

  columns.replaceChildren();
  const left = uiEl(document, "div", null, columns);
  const right = uiEl(document, "div", null, columns);
  const playable = udFillGames(parts, left, store, items, none);
  udFillSaves(parts, right);
  udFillDemos(parts, right, store, items, none);
  const settings = udSection(right, "Settings", 1, "");
  uiRow(document, settings, "config.cfg", "Your keys and options", {
    Export: async () => {
      status.textContent = "config.cfg " +
        await udExport("config.cfg", udEngine.saveConfig());
    },
  });
  await udFillMeter(meter, store);
  return playable;
}

// Returns whether one of the games can start
function udFillGames(
  parts: UDParts,
  column: Node,
  store: StorageStore | null,
  items: readonly StorageStoreItem[],
  none: string,
): boolean {
  const { games, maps } = udGames(items);
  const playable = games.some((g) => g.query !== null);
  const list = udSection(column, "Games", games.length, none);
  uiGames(document, list, games, udPlay, ({ dir, label, items }) => {
    const keys = items.map((i) => i.key);
    void udRemove(parts, "Games", label, async () => {
      // items is empty without a store
      if (dir !== "librequake") return await modRemove(store!, keys);
      // the manifest first, so a removal cut short leaves nothing mounted
      await store!.remove(UD_LQ_MANIFEST);
      for (const key of keys) await store!.remove(key);
    });
  });
  if (maps.length === 0) return playable;
  const loose = udSection(column, "Maps", maps.length, none);
  for (const { key, size } of maps) {
    const name = key.slice("static/".length);
    uiRow(document, loose, name, uiSize(size), {
      Remove: () =>
        void udRemove(
          parts,
          "Maps",
          name,
          () => modRemove(store!, [key]), // items is empty without a store
        ),
    });
  }
  return playable;
}

function udFillSaves(parts: UDParts, column: Node): void {
  const { status } = parts;
  // every game directory's, each file named for its own
  const saves = storageListSettingKeys().filter((k) =>
    saveKeyParts(k) !== null
  );
  saves.sort();
  const list = udSection(column, "Saves", saves.length, "None yet.");
  for (const k of saves) {
    const { dir, slot } = saveKeyParts(k)!;
    const name = udSaveFile(dir, slot);
    uiRow(document, list, name, "", {
      Export: async () => {
        const stored = storageGetSetting(k);
        const text = stored === null ? null : saveDecode(stored);
        if (text === null) {
          status.textContent = name + " couldn't be read";
          return;
        }
        status.textContent = name + " " + await udExport(name, text);
      },
      Remove: () =>
        void udRemove(
          parts,
          "Saves",
          name,
          () => udRemoveSave(k, dir, slot),
          "Removed " + name + ".",
        ),
    });
  }
}

function udFillDemos(
  parts: UDParts,
  column: Node,
  store: StorageStore | null,
  items: readonly StorageStoreItem[],
  none: string,
): void {
  const { status } = parts;
  const demos = items.filter((i) => i.key.startsWith(DEMO_PREFIX));
  const hint = none === "None yet." ?
    " Record one with the record command." :
    "";
  const list = udSection(column, "Demos", demos.length, none + hint);
  for (const { key, size } of demos) {
    const name = key.slice(DEMO_PREFIX.length);
    uiRow(document, list, name, uiSize(size), {
      Play: () => udCloseAndRun('playdemo "' + name + '"\n'),
      Export: async () => {
        let blob: Blob | null;
        try {
          blob = await store!.get(key); // items is empty without a store
        } catch (e) {
          status.textContent = "";
          udStorageFailed(status, "Could not export " + name + ".", e);
          return;
        }
        if (blob === null) return;
        status.textContent = name + " " + await udExport(name, blob);
      },
      Remove: () =>
        void udRemove(
          parts,
          "Demos",
          name,
          () => store!.remove(key), // items is empty without a store
          "Removed " + name + ".",
        ),
    });
  }
}

async function udFillMeter(
  meter: HTMLElement,
  store: StorageStore | null,
): Promise<void> {
  if (store === null) return;
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    meter.replaceChildren();
    uiEl(
      document,
      "span",
      uiSize(usage) + " of " + uiSize(quota) + " used",
      meter,
    );
    const bar = uiEl(document, "div", null, meter);
    const used = quota > 0 ? Math.min(100, usage / quota * 100) : 0;
    uiEl(document, "div", null, bar).style.width = used + "%";
  } catch {
    // no estimate
  }
}

/** Opens the Game data panel (the menu_gamedata command). */
function udOpenPanel(): void {
  if (udPanel !== null || typeof document === "undefined") return;
  // itch.io's games share one origin, so no player's files are kept there
  if (pageOnItch()) {
    udEngine.conPrintf("Game data: not on itch.io\n");
    return;
  }

  uiStyle(document, "ud-style", UD_STYLE);

  // a modal <dialog> where there is showModal, else a dialog by role
  udOpener = document.activeElement;
  const panel = uiEl(document, "dialog", null, document.body, "ui ud-panel");
  if (typeof panel.showModal !== "function") {
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
  }
  panel.setAttribute("aria-label", "Game data");
  udPanel = panel;
  window.addEventListener("keydown", udKeyGuard, true);
  window.addEventListener("keyup", udKeyGuard, true);

  // keep the game's handlers (keys, touch look, pointer lock) out of it
  for (
    const type of [
      "keydown",
      "keyup",
      "mousedown",
      "mouseup",
      "touchstart",
      "touchmove",
      "touchend",
      "wheel",
      "contextmenu",
    ]
  ) {
    panel.addEventListener(type, (e) => {
      e.stopPropagation();
      if (
        type === "keydown" && e instanceof KeyboardEvent && e.key === "Escape"
      ) {
        e.preventDefault();
        udClose();
      }
    });
  }
  // closed by the browser (Android's back gesture); close comes late, so
  // only for the panel still open. The file input's own cancel, when its picker
  // is dismissed, bubbles here
  const closed = (e: Event) => {
    if (e.target !== panel) return;
    e.preventDefault();
    if (udPanel === panel) udClose();
  };
  panel.addEventListener("cancel", closed);
  panel.addEventListener("close", closed);
  if (typeof panel.showModal === "function") panel.showModal();

  const box = uiEl(document, "div", null, panel, "ud-box");
  const head = uiEl(document, "header", null, box, "ud-head");
  uiMark(head);
  uiLetters(document, uiEl(document, "h2", null, head), "Game data");
  uiButton(document, head, "Close", udClose);

  const add = uiEl(document, "div", null, box, "ud-add");
  const about = uiEl(
    document,
    "p",
    "Paks, mods, maps, saves, configs and demos. ",
    add,
  );
  uiEl(
    document,
    "span",
    "Copied to this browser, never uploaded.",
    about,
    "ui-dim",
  );
  const meter = uiEl(document, "div", null, add, "ud-meter");
  const picker = uiPicker({
    doc: document,
    root: panel,
    parent: add,
    statusId: "ud-status",
    canDrop: () => matchMedia("(any-pointer: fine)").matches,
    busy: (on) => {
      picker.button.disabled = on;
    },
    importFiles: udImport,
    added: async (paks) => {
      const playable = await udFill(parts);
      // a map alone, or a mod without its game, has no Play
      if (paks > 0 && playable) {
        picker.status.textContent += "\nPress Play beside a game to start it.";
      }
    },
  });
  const parts: UDParts = {
    columns: uiEl(document, "div", null, box, "ud-cols"),
    status: picker.status,
    meter,
  };
  void udFill(parts); // it says itself what it could not read
  picker.button.focus();

  // a gamepad moves through the panel, not the menu behind it
  const nav: PadPage<HTMLElement> = {
    root: panel,
    // Remove leaves the focus on a heading (udRefill): go on from there
    controls: () =>
      uiControls(panel, ", h3").filter((el) =>
        el.tagName !== "H3" || el === document.activeElement
      ),
    focused: () => document.activeElement,
    focusOn: (el) => uiFocus(panel, el),
    main: () => picker.button,
    press: (el) => {
      const own = picker.pad.get(el);
      if (own !== undefined) own(padUserActive());
      else el.click();
    },
    back: udClose,
  };
  panel.addEventListener("pointerdown", () => {
    panel.removeAttribute("data-nav");
  });
  const pad: PadState = { down: null, armed: 0, polls: 0 };
  padNav.take = (gp) => padAct(padStep(pad, gp), nav);
}
// Leaves the game for the launcher (the main menu's Launcher row); the page
// loads again there. No remote server may run it (no SERVER_OK flag).
function udOpenLauncher(): void {
  if (typeof location === "undefined") return;
  location.href = udLauncherURL(location.pathname, location.search);
}
/** Registers menu_gamedata and menu_launcher (engine_start.ts, after hostInit). */
export function udInit(engine: UDEngine): void {
  udEngine = engine;
  engine.addCommand("menu_gamedata", udOpenPanel);
  engine.addCommand("menu_launcher", udOpenLauncher);
  udOpenStore();
}
