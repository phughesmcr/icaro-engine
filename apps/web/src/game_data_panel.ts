/// <reference lib="dom" />
// Origin: Icaro
// The Game data panel (web-only, no C source): menu_gamedata's page over the
// game, where a player adds, removes, exports and plays the files kept in this
// browser's storage (src/platform/browser/userdata.ts), and menu_launcher.
// Loaded with the engine chunk, not the launcher's.

import {
  storageGetSetting,
  storageHasSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  type StorageStoreItem,
} from "../../../src/platform/ports/storage_port.ts";
import { UD_LQ_PREFIX } from "../../../src/platform/librequake_release.ts";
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
  padNeedsPress,
  type PadPage,
  type PadState,
  padStep,
  padUserActive,
} from "../../../src/platform/browser/pad_nav.ts";
import {
  DEMO_PREFIX,
  UD_DIR_KEY,
  UD_LQ_MANIFEST,
  UD_MOD_NAME_RULE,
  udErrorProp,
  udImport,
  udLauncherURL,
  udLaunchURL,
  udModName,
  udOpenStore,
  udPlayOptions,
  udProgress,
  udRememberChoice,
  udSaveFile,
} from "../../../src/platform/browser/userdata.ts";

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
.ud-panel { position: fixed; inset: 0; z-index: 10000; overflow: auto;
  background: rgba(0, 0, 0, 0.92); color: #ddd; font: 15px/1.4 system-ui,
  sans-serif; padding: max(16px, env(safe-area-inset-top))
  max(16px, env(safe-area-inset-right)) 16px max(16px, env(safe-area-inset-left));
  touch-action: pan-y; -webkit-user-select: text; user-select: text;
  -webkit-touch-callout: default;
  box-sizing: border-box; margin: 0; border: 0; width: 100%; height: 100%;
  max-width: 100%; max-height: 100%; }
.ud-panel h2 { margin: 0 0 8px; font-size: 20px; color: #fc8; }
.ud-panel h3 { margin: 16px 0 6px; font-size: 16px; color: #fc8; }
.ud-panel p { margin: 6px 0; max-width: 40em; }
.ud-panel button { font: inherit; min-height: 44px; min-width: 44px;
  padding: 6px 14px; margin: 3px 6px 3px 0; color: #fff; background: #533;
  border: 1px solid #a76; border-radius: 6px; }
@media (hover: hover) { .ud-panel button:hover:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
.ud-panel button:active:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
.ud-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px;
  padding: 2px 0; }
.ud-row span { flex: 1 1 12em; }
.ud-status { white-space: pre-wrap; color: #cfc; }
.ud-panel input[type="text"] { font: inherit; min-height: 44px; padding: 0 8px;
  color: #fff; background: #222; border: 1px solid #a76; border-radius: 6px; }
.ud-panel.ud-nav :focus { outline: 3px solid #fff; outline-offset: 2px; }
`;

let udPanel: HTMLDialogElement | null = null;
let udOpener: Element | null = null; // focused when the panel opened

function udEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string | null,
  parent: Node | null,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (text !== null) el.textContent = text;
  if (parent !== null) parent.appendChild(el);
  return el;
}

function udButton(
  text: string,
  parent: Node,
  onClick: () => void,
): HTMLButtonElement {
  const b = udEl("button", text, parent);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

// A row's button, named for its row as well as its visible word
function udRowButton(
  text: string,
  item: string,
  parent: Node,
  onClick: () => void,
): void {
  udButton(text, parent, onClick).setAttribute(
    "aria-label",
    text + " " + item,
  );
}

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
  body: HTMLElement,
  status: HTMLElement,
  section: string,
  name: string,
  remove: () => Promise<void>,
  done = "Removed " + name + ". Restart the game to stop using it.",
): Promise<void> {
  try {
    await remove();
    status.textContent = done;
  } catch (e) {
    status.textContent = "";
    udStorageFailed(status, "Could not remove " + name + ".", e);
  }
  await udRefill(body, status, section);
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
async function udRefill(
  body: HTMLElement,
  status: HTMLElement,
  section: string,
): Promise<void> {
  await udFill(body, status);
  const headings = [...body.querySelectorAll("h3")];
  const heading = headings.find((h) => h.textContent === section) ??
    headings[0];
  if (heading === undefined) return;
  heading.tabIndex = -1;
  heading.focus();
}

function udSize(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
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

async function udFill(body: HTMLElement, status: HTMLElement): Promise<void> {
  body.replaceChildren();
  const store = await udOpenStore();
  let items: StorageStoreItem[] = [];
  let unread = false;
  try {
    if (store !== null) items = await modStoredItems(store);
  } catch (e) {
    unread = true;
    udStorageFailed(status, "Could not read the stored files.", e);
  }
  const none = unread ? "Not known." : "None yet."; // what an empty list says
  items.sort((a, b) => a.key < b.key ? -1 : 1);
  const keys = new Set(items.map((i) => i.key));

  const isLq = (key: string) =>
    key.startsWith(UD_LQ_PREFIX) || key.startsWith("librequake/");
  const lqItems = items.filter((i) => isLq(i.key));
  if (lqItems.length > 0) {
    udEl("h3", "LibreQuake", body);
    const row = udEl("div", null, body);
    row.className = "ud-row";
    const bytes = lqItems.reduce((n, i) => n + i.size, 0);
    udEl(
      "span",
      (keys.has(UD_LQ_MANIFEST) ? "Installed" : "Part downloaded") + " (" +
        udSize(bytes) + ")",
      row,
    );
    udRowButton(
      "Remove",
      "LibreQuake",
      row,
      () =>
        udRemove(body, status, "LibreQuake", "LibreQuake", async () => {
          // the manifest first, so a removal cut short leaves nothing mounted
          // items is empty without a store
          await store!.remove(UD_LQ_MANIFEST);
          for (const item of lqItems) await store!.remove(item.key);
        }),
    );
  }

  udEl("h3", "Your paks, mods and maps", body);
  const paks = items.filter((i) =>
    !i.key.startsWith(DEMO_PREFIX) && !isLq(i.key)
  );
  if (store === null) {
    udEl("p", "This browser has no storage for game data.", body);
  } else if (paks.length === 0) {
    udEl("p", none, body);
  }
  // a mod with loose files is one row, whatever it holds
  const loose = new Set<string>();
  for (const { key } of paks) {
    const m = UD_DIR_KEY.exec(key);
    if (m !== null && m[1] !== "maps" && key.endsWith(".pak") === false) {
      loose.add(m[1]);
    }
  }
  const rows = new Map<string, StorageStoreItem[]>();
  for (const item of paks) {
    const dir = UD_DIR_KEY.exec(item.key)?.[1];
    const name = dir !== undefined && loose.has(dir) ? dir : item.key.slice(7);
    const row = rows.get(name);
    if (row === undefined) rows.set(name, [item]);
    else row.push(item);
  }
  for (const [name, held] of rows) {
    const row = udEl("div", null, body);
    row.className = "ud-row";
    const bytes = held.reduce((n, i) => n + i.size, 0);
    udEl(
      "span",
      name + " (" + (held.length > 1 ? held.length + " files, " : "") +
        udSize(bytes) + ")",
      row,
    );
    udRowButton("Remove", name, row, () =>
      udRemove(
        body,
        status,
        "Your paks, mods and maps",
        name,
        // items is empty without a store
        () => modRemove(store!, held.map((i) => i.key)),
      ));
  }

  udEl("h3", "Play", body);
  udEl("p", "Restarts the game with these paks.", body);
  const play = udEl("div", null, body);
  play.className = "ud-row";
  for (const opt of udPlayOptions(keys)) {
    udButton(opt.label, play, () => {
      // a plain launch plays this from now on (apps/web/src/intro.ts)
      const base = new URLSearchParams(opt.query).get("base");
      if (base === "librequake" || base === "id1") udRememberChoice(base);
      location.href = udLaunchURL(
        location.pathname,
        location.search,
        opt.query,
      );
    });
  }

  udEl("h3", "Saves", body);
  // every game directory's, each file named for its own
  const saves = storageListSettingKeys().filter((k) =>
    saveKeyParts(k) !== null
  );
  saves.sort();
  if (saves.length === 0) udEl("p", "None yet.", body);
  for (const k of saves) {
    const { dir, slot } = saveKeyParts(k)!;
    const name = udSaveFile(dir, slot);
    const row = udEl("div", null, body);
    row.className = "ud-row";
    udEl("span", name, row);
    // deno-lint-ignore icaro/unhandled-async -- udExport does not reject
    udRowButton("Export", name, row, async () => {
      const stored = storageGetSetting(k);
      const text = stored === null ? null : saveDecode(stored);
      if (text === null) {
        status.textContent = name + " couldn't be read";
        return;
      }
      status.textContent = name + " " + await udExport(name, text);
    });
    udRowButton("Remove", name, row, () =>
      udRemove(
        body,
        status,
        "Saves",
        name,
        () => udRemoveSave(k, dir, slot),
        "Removed " + name + ".",
      ));
  }

  udEl("h3", "Config", body);
  // deno-lint-ignore icaro/unhandled-async -- udExport does not reject
  udButton("Export config.cfg", body, async () => {
    status.textContent = "config.cfg " +
      await udExport("config.cfg", udEngine.saveConfig());
  });

  udEl("h3", "Demos", body);
  const demos = items.filter((i) => i.key.startsWith(DEMO_PREFIX));
  if (demos.length === 0) {
    const hint = unread ? "" : " Record one with the record command.";
    udEl("p", none + hint, body);
  }
  for (const item of demos) {
    const name = item.key.slice(DEMO_PREFIX.length);
    const row = udEl("div", null, body);
    row.className = "ud-row";
    udEl("span", name + " (" + udSize(item.size) + ")", row);
    udRowButton(
      "Play",
      name,
      row,
      () => udCloseAndRun('playdemo "' + name + '"\n'),
    );
    // deno-lint-ignore icaro/unhandled-async -- udExport does not reject
    udRowButton("Export", name, row, async () => {
      let blob: Blob | null;
      try {
        blob = await store!.get(item.key); // items is empty without a store
      } catch (e) {
        status.textContent = "";
        udStorageFailed(status, "Could not export " + name + ".", e);
        return;
      }
      if (blob === null) return;
      status.textContent = name + " " + await udExport(name, blob);
    });
    udRowButton("Remove", name, row, () =>
      udRemove(
        body,
        status,
        "Demos",
        name,
        () => store!.remove(item.key), // items is empty without a store
        "Removed " + name + ".",
      ));
  }

  if (store !== null) {
    try {
      const est = await navigator.storage.estimate();
      udEl(
        "p",
        "Stored on this device: " + udSize(est.usage ?? 0) + " used of " +
          udSize(est.quota ?? 0) + " for this site.",
        body,
      );
    } catch {
      // no estimate
    }
  }
}

/** Opens the Game data panel (the menu_gamedata command). */
function udOpenPanel(): void {
  if (udPanel !== null || typeof document === "undefined") return;

  if (document.getElementById("ud-style") === null) {
    const style = udEl("style", UD_STYLE, document.head);
    style.id = "ud-style";
  }

  // a modal <dialog> where there is showModal, else a dialog by role
  udOpener = document.activeElement;
  const panel = udEl("dialog", null, document.body);
  panel.className = "ud-panel";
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

  udEl("h2", "Game data", panel);
  udEl(
    "p",
    "Add your own Quake files: pak0.pak and pak1.pak from Quake's id1 " +
      "folder, a mission pack's pak0.pak, or the 2021 rerelease's paks " +
      "(Quake and the mission packs need id1's pak0.pak). For a mod, type " +
      "its folder name first, unless you add the folder as a .zip; it needs " +
      "the registered Quake. A map (.bsp, or a .zip of it) needs no name. " +
      "All are copied into this browser's storage on this device and are never uploaded. " +
      "Saves (.sav), configs (.cfg) and demos (.dem) can be added too.",
    panel,
  );

  // no accept attribute: some phones grey out files whose type they don't know
  const input = udEl("input", null, panel);
  input.type = "file";
  input.multiple = true;
  input.hidden = true;

  const modLabel = udEl("label", "Mod folder name (only for a mod) ", panel);
  const mod = udEl("input", null, modLabel);
  mod.type = "text";
  mod.maxLength = 32;
  mod.autocomplete = "off";
  mod.spellcheck = false;
  mod.setAttribute("autocapitalize", "none");

  const top = udEl("div", null, panel);
  top.className = "ud-row";
  const add = udButton("Add files…", top, () => input.click());
  let controller: AbortController | null = null;
  const cancel = udButton("Cancel", top, () => controller?.abort());
  cancel.hidden = true;
  udButton("Close", top, udClose);

  const status = udEl("div", null, panel);
  status.className = "ud-status";
  status.setAttribute("aria-live", "polite");
  status.id = "ud-status";
  mod.setAttribute("aria-describedby", status.id);
  mod.addEventListener("input", () => mod.removeAttribute("aria-invalid"));
  const body = udEl("div", null, panel);

  // deno-lint-ignore icaro/unhandled-async -- udImport puts failures in its lines
  input.addEventListener("change", async () => {
    const files = [...input.files!]; // a file input always has a FileList
    input.value = "";
    if (files.length === 0) return;
    const name = mod.value.trim();
    const bad = name !== "" && udModName(name) === null;
    mod.setAttribute("aria-invalid", String(bad));
    if (bad) {
      status.textContent = UD_MOD_NAME_RULE;
      mod.focus();
      return;
    }
    controller = new AbortController();
    cancel.hidden = false;
    cancel.focus(); // a disabled button can't keep it
    add.disabled = true;
    status.textContent = "Copying " + files.length +
      (files.length === 1 ? " file…" : " files…");
    const result = await udImport(files, name !== "" ? name : null, {
      signal: controller.signal,
      onProgress: (file, done, total) => {
        const text = udProgress(file, done, total);
        if (status.textContent !== text) status.textContent = text;
      },
    });
    add.disabled = false;
    if (document.activeElement === cancel) add.focus();
    cancel.hidden = true;
    status.textContent = result.lines.join("\n") +
      (result.paks > 0 ? "\nPick a game under Play to start with them." : "");
    void udFill(body, status);
  });

  void udFill(body, status); // it says itself what it could not read
  add.focus();

  // a gamepad moves through the panel, not the menu behind it
  const nav: PadPage<HTMLElement> = {
    root: panel,
    // Remove leaves the focus on a heading (udRefill): go on from there
    controls: () =>
      [...panel.querySelectorAll<HTMLButtonElement>("button, input, h3")]
        .filter((el) =>
          el.tagName === "H3" ?
            el === document.activeElement :
            el.disabled !== true && el.hidden !== true
        ),
    focused: () => document.activeElement,
    focusOn: (el) => {
      // the ring shows even after a click
      panel.className = "ud-panel ud-nav";
      el.focus();
    },
    main: () => add,
    press: (el) => {
      const say = (text: string) => status.textContent = text;
      if (el === mod) say("Type the folder name with a keyboard.");
      else if (el === add) {
        padNeedsPress(add, padUserActive(), say, "choose files");
      } else el.click();
    },
    back: udClose,
  };
  panel.addEventListener("pointerdown", () => panel.className = "ud-panel");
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
