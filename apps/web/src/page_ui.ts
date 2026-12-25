/// <reference lib="dom" />
// Origin: Icaro
// What the launcher (launcher.ts) and the Game data page (game_data_panel.ts)
// share: their look, the file picker and the list of games. In the launcher's
// chunk, so nothing here may import the engine. The look is the game's own: the
// menu's letters (content/base/gen/webfont.js), gold on slate, the mark, and a
// still of where Play starts behind it all.

import { productsGet } from "../../../src/platform/ports/products_port.ts";
import { padNeedsPress } from "../../../src/platform/browser/pad_nav.ts";
import {
  UD_LQ_MANIFEST,
  UD_MOD_NAME_RULE,
  udErrorField,
  type UDGame,
  type UDImportOpts,
  udModName,
  udProgress,
} from "../../../src/platform/browser/userdata.ts";

// A game's own look (tools/client-build/game_settings.ts) arrives as the custom
// properties --g-still, --g-render, --g-smooth, --g-accent and --g-fill, which
// have Icaro's values as fallbacks here. index.html has the font. Its letters are 8 pixels tall, so text sizes are
// multiples of 8 px (in rem, to follow the browser's text size). The backdrop is
// a file for each orientation (content/base/gen/launcher_art.js, dimmed so the
// text on it stays readable).
// Buttons have real borders, which forced colours keep. No motion at all.
const UI_STYLE = `
.ui { --edge: #dbcb13; --line: #8383bb; --dim: #abaac4;
  --gold: linear-gradient(#fff31b 25%, #efdf17 25% 50%, #dbcb13 50% 62.5%,
    #cbb70f 62.5% 75%, #bba70f 75% 87.5%, #ab970b 87.5%);
  --cream: linear-gradient(#fff7c7 37.5%, #f7d38b 37.5% 62.5%,
    #efbf77 62.5% 75%, #e7ab5f 75% 87.5%, #e3974f 87.5%);
  --still: var(--g-still, url("static/backdrop-wide.png"));
  --shade: transparent;
  background: linear-gradient(var(--shade), var(--shade)),
    var(--still) center / cover no-repeat #0b0b0f;
  image-rendering: var(--g-render, pixelated); color: #ebebeb; color-scheme: dark;
  font: 1rem/1.5 Pixel, ui-monospace, monospace;
  -webkit-font-smoothing: var(--g-smooth, none); overflow-wrap: anywhere; overflow: auto;
  padding: max(16px, env(safe-area-inset-top))
    max(16px, env(safe-area-inset-right))
    max(16px, env(safe-area-inset-bottom))
    max(16px, env(safe-area-inset-left));
  -webkit-user-select: text; user-select: text;
  -webkit-touch-callout: default; }
.ui h1, .ui h2, .ui h3, .ui b { font-weight: 400; }
.ui a { color: #c9c8e6; text-underline-offset: 4px; min-height: 44px;
  min-width: 44px; display: inline-flex; align-items: center; }
.ui ul { list-style: none; }
.ui .ui-dim { color: var(--dim); }
.ui .ui-mark { display: block; width: 100%; height: auto; }
.ui img.ui-mark { image-rendering: auto; }
.ui-letters { display: inline-block; filter: drop-shadow(0.0625em 0 #2b1f00)
  drop-shadow(-0.0625em 0 #2b1f00) drop-shadow(0 0.0625em #2b1f00)
  drop-shadow(0 -0.0625em #2b1f00); }
.ui-letters span { background: var(--g-fill, var(--gold)); -webkit-background-clip: text;
  background-clip: text; color: transparent; line-height: 1;
  -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.ui button { font: inherit; min-height: 48px; min-width: 48px;
  padding: 6px 14px; color: #fff; background: #37374b;
  border: 2px solid var(--line); border-radius: 0; cursor: pointer;
  overflow-wrap: normal; flex-shrink: 0; max-width: 100%; }
.ui button.ui-main { border-color: var(--g-accent, var(--edge));
  color: var(--g-accent, #fff393); }
.ui button.ui-quiet { background: none; border-color: transparent;
  color: #c9c8e6; text-decoration: underline; text-underline-offset: 4px; }
.ui button:disabled { opacity: 0.5; cursor: default; }
@media (hover: hover) {
  .ui button:hover:not(:disabled) { background: #474767; }
  .ui summary:hover { background: #2b2b3b; }
}
.ui button:active:not(:disabled) { background: #1b1b27; }
.ui :focus-visible, .ui[data-nav] :focus { outline: 4px solid #fff;
  outline-offset: 2px; }
.ui summary { cursor: pointer; list-style: none; min-height: 48px;
  display: flex; align-items: center; }
.ui summary::-webkit-details-marker { display: none; }
.ui input[type="text"] { display: block; font: inherit; width: 100%;
  max-width: 16em; height: 48px; margin-top: 4px; padding: 0 12px;
  color: #fff; background: #000; border: 2px solid var(--line);
  border-radius: 0; }
.ui input[aria-invalid="true"] { border-color: #ff8b7b; }
.ui-acts { display: flex; flex-wrap: wrap; gap: 8px; }
.ui-status { white-space: pre-wrap; color: var(--g-accent, #fff393); }
/* out of the way, not hidden: a screen reader reads what is put in it */
.ui-status:empty { position: absolute; }
.ui-help summary { color: #c9c8e6; text-decoration: underline;
  text-underline-offset: 4px; }
.ui-help p { margin-bottom: 12px; max-width: 44em; }
.ui-list li { display: flex; align-items: center; gap: 8px 12px;
  padding: 8px 0 8px 12px; border-top: 2px solid #37374b; }
.ui-list li:last-child { border-bottom: 2px solid #37374b; }
.ui-name { flex: 1 1 0; min-width: 0; }
.ui-name b, .ui-name span { display: block; }
.ui-list .ui-acts { flex-wrap: nowrap; gap: 4px; }
@media (max-width: 700px) {
  .ui-list li { flex-wrap: wrap; }
  .ui-list button { padding: 6px 8px; }
  .ui-name.ui-wide { flex-basis: 100%; }
}
@media (orientation: portrait) {
  .ui { --still: var(--g-still, url("static/backdrop-tall.png")); }
}
@media (forced-colors: active), (prefers-contrast: more) {
  .ui { background-image: none; }
}
@media (forced-colors: active) {
  .ui-letters { filter: none; }
  .ui-letters span { background: none; color: inherit; }
  .ui button.ui-quiet { border-color: ButtonText; }
}
`;

// index.html's mark, or a game's own icon (tools/client-build/game_settings.ts):
// kept from the start, since the loading screen goes once the game runs
const uiLoadingMark =
  globalThis.document?.querySelector?.(".loading-mark")?.cloneNode(true) ??
    null;

/** Adds the pages' styles, and one page's own as id, if they aren't there. */
export function uiStyle(doc: Document, id: string, own: string): void {
  for (const [name, css] of [["ui-style", UI_STYLE], [id, own]]) {
    if (doc.getElementById(name) !== null) continue;
    uiEl(doc, "style", css, doc.head).id = name;
  }
}

/** A new element, with text and in parent unless those are null. */
export function uiEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text: string | null,
  parent: Node | null,
  className = "",
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (text !== null) el.textContent = text;
  if (className !== "") el.className = className;
  if (parent !== null) parent.appendChild(el);
  return el;
}

/** A button that isn't a form's. */
export function uiButton(
  doc: Document,
  parent: Node,
  text: string,
  onClick: () => void,
  className = "",
): HTMLButtonElement {
  const b = uiEl(doc, "button", text, parent, className);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/** Text in the menu's shaded letters, gold unless a style says otherwise. */
export function uiLetters(
  doc: Document,
  parent: Node,
  text: string,
  className = "",
): HTMLElement {
  const outer = uiEl(doc, "span", null, parent, "ui-letters " + className);
  return uiEl(doc, "span", text, outer);
}

/** The mark that index.html shows while it loads. */
export function uiMark(parent: Node): void {
  if (uiLoadingMark === null) return;
  const mark = uiLoadingMark.cloneNode(true) as Element;
  mark.setAttribute("class", "ui-mark");
  parent.appendChild(mark);
}

/** A line that a screen reader reads out when it changes. */
export function uiStatus(
  doc: Document,
  parent: Node,
  id: string,
): HTMLParagraphElement {
  const p = uiEl(doc, "p", null, parent, "ui-status");
  p.id = id;
  p.setAttribute("role", "status");
  p.setAttribute("aria-live", "polite");
  return p;
}

/** A size in the store. */
export function uiSize(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return (mb / 1024).toFixed(1) + " GB";
  return mb.toFixed(mb < 10 ? 1 : 0) + " MB";
}

/**
 * What the keys and a gamepad move through, in the page's order: not what is
 * disabled, hidden or in a closed <details>. tags adds to the usual ones.
 */
export function uiControls(root: HTMLElement, tags = ""): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>("a, button, input, summary" + tags),
  ].filter((el) => {
    if ((el as HTMLButtonElement).disabled === true) return false;
    // a closed <details> shows its summary alone
    let child: HTMLElement = el;
    while (child !== root) {
      if (child.hidden === true) return false;
      const parent = child.parentElement;
      if (parent === null) break;
      if (
        parent.tagName === "DETAILS" && child.tagName !== "SUMMARY" &&
        (parent as HTMLDetailsElement).open !== true
      ) return false;
      child = parent;
    }
    return true;
  });
}

/** Moves the focus to el with its ring showing, even after a click. */
export function uiFocus(root: HTMLElement, el: HTMLElement): void {
  root.setAttribute("data-nav", "");
  el.focus({ focusVisible: true } as FocusOptions);
}

/** A list, with its name for screen readers. */
export function uiList(
  doc: Document,
  parent: Node,
  name: string,
): HTMLUListElement {
  const list = uiEl(doc, "ul", null, parent, "ui-list");
  // list-style: none alone takes the list away from VoiceOver
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", name);
  return list;
}

/** A row's buttons, by the word on each; "Play" is the main one. */
type UIActions = Readonly<Record<string, () => void>>;

/** Adds a row: a name, a note under it, and its buttons, each named for it. */
export function uiRow(
  doc: Document,
  list: Node,
  name: string,
  note: string,
  actions: UIActions,
): HTMLButtonElement[] {
  const row = uiEl(doc, "li", null, list);
  const words = Object.entries(actions);
  const text = uiEl(
    doc,
    "span",
    null,
    row,
    words.length > 2 ? "ui-name ui-wide" : "ui-name",
  );
  uiEl(doc, "b", name, text);
  if (note !== "") uiEl(doc, "span", note, text, "ui-dim");
  const acts = uiEl(doc, "span", null, row, "ui-acts");
  return words.map(([word, act]) => {
    const kind = word === "Play" ?
      "ui-main" :
      word === "Remove" ?
      "ui-quiet" :
      "";
    const b = uiButton(doc, acts, word, act, kind);
    b.setAttribute("aria-label", word + " " + name);
    return b;
  });
}

// What a game's row says under its name: its files and their size
function gameNote(game: UDGame): string {
  const bytes = game.items.reduce((n, i) => n + i.size, 0);
  // a development host's own paks (intro.ts) have no size here
  const size = bytes > 0 ? ", " + uiSize(bytes) : "";
  if (game.dir === "librequake") {
    const whole = game.items.some((i) => i.key === UD_LQ_MANIFEST);
    return (whole ? "Installed" : "Part downloaded") + size;
  }
  const files = game.items.length > 2 ?
    game.items.length + " files" :
    game.items.map((i) => i.key.slice("static/".length)).join(", ");
  return files + size + (game.query === null ? ". Needs more files" : "");
}

/**
 * Adds a row for each game: Play where it can start, and Remove where remove is
 * given. Returns the Play buttons by the query each starts.
 */
export function uiGames(
  doc: Document,
  list: Node,
  games: readonly UDGame[],
  play: (query: string) => void,
  remove: ((game: UDGame) => void) | null,
): Map<string, HTMLButtonElement> {
  const buttons = new Map<string, HTMLButtonElement>();
  for (const game of games) {
    const { query } = game;
    const actions = {
      ...(query !== null ? { Play: () => play(query) } : {}),
      ...(remove !== null ? { Remove: () => remove(game) } : {}),
    };
    const [first] = uiRow(doc, list, game.label, gameNote(game), actions);
    if (query !== null) buttons.set(query, first);
  }
  return buttons;
}

interface UIPickerOpts {
  readonly doc: Document;
  /** Files dropped anywhere on it are added */
  readonly root: HTMLElement;
  readonly parent: HTMLElement;
  /** The status line's id */
  readonly statusId: string;
  /** The page's own button for it, which opens the picker by itself */
  readonly button?: HTMLButtonElement;
  /** Files that this page can't take, by name */
  readonly refuses?: RegExp;
  /** Whether files can be dragged here (a mouse or trackpad) */
  canDrop(): boolean;
  /**
   * While something else is running, which an import must wait for: says so where
   * that shows, and returns true
   */
  held?(text: string): boolean;
  /** Called before the status line says something of files that were chosen */
  showing?(): void;
  /** Called with true as an import starts and false once it is done */
  busy(on: boolean): void;
  importFiles(
    files: File[],
    mod: string | null,
    opts: UDImportOpts,
  ): Promise<{ lines: string[]; paks: number }>;
  /** Called after an import, with the focus back on the button */
  added(paks: number): Promise<void>;
}

/** The file picker on a page (uiPicker) */
export interface UIPicker {
  readonly button: HTMLButtonElement;
  readonly status: HTMLElement;
  readonly help: HTMLDetailsElement;
  /** Opens the browser's file picker */
  open(): void;
  /** What a gamepad's A does where a click isn't enough */
  readonly pad: ReadonlyMap<Element, (active: boolean) => void>;
}

/**
 * Adds the file picker: its button, Cancel, a status line, and a disclosure with
 * what to add and the folder name that a mod's paks need.
 */
export function uiPicker(opts: UIPickerOpts): UIPicker {
  const { doc, parent } = opts;
  // no accept attribute: some phones grey out files whose type they don't know
  const input = uiEl(doc, "input", null, parent);
  input.type = "file";
  input.multiple = true;
  input.hidden = true;
  const open = () => input.click();

  const acts = uiEl(doc, "div", null, parent, "ui-acts");
  const button = opts.button ??
    uiButton(doc, acts, "Add files", open, "ui-main");
  let controller: AbortController | null = null;
  const cancel = uiButton(doc, acts, "Cancel", () => controller?.abort());
  cancel.hidden = true;
  const status = uiStatus(doc, parent, opts.statusId);

  const help = uiEl(doc, "details", null, parent, "ui-help");
  uiEl(doc, "summary", "Which files, and how to add a mod", help);
  for (const text of productsGet().intro.filesHelp) uiEl(doc, "p", text, help);
  uiEl(doc, "p", "A map: a .bsp, or a .zip of it.", help);
  uiEl(
    doc,
    "p",
    "A mod: a .zip of its folder. Or type the folder's name here, then add " +
      "its paks.",
    help,
  );
  if (opts.canDrop()) {
    uiEl(doc, "p", "You can drop files anywhere on this page.", help);
  }
  const label = uiEl(doc, "label", "Mod folder name", help);
  const mod = uiEl(doc, "input", null, label);
  mod.type = "text";
  mod.maxLength = 32;
  mod.autocomplete = "off";
  mod.spellcheck = false;
  mod.setAttribute("autocapitalize", "none");
  mod.addEventListener("input", () => {
    mod.removeAttribute("aria-invalid");
    mod.removeAttribute("aria-errormessage");
  });

  const add = async (chosen: File[]) => {
    if (chosen.length === 0) return;
    const wait = "Wait for this to finish, then drop the files again.";
    if (controller !== null) {
      status.textContent = wait;
      return;
    }
    if (opts.held?.(wait) === true) return;
    opts.showing?.();
    const files = chosen.filter((f) => opts.refuses?.test(f.name) !== true);
    if (files.length === 0) {
      status.textContent = "Choose .pak, .zip or .bsp files.";
      return;
    }
    const name = mod.value.trim();
    const bad = name !== "" && udModName(name) === null;
    mod.setAttribute("aria-invalid", String(bad));
    if (bad) {
      mod.setAttribute("aria-errormessage", status.id);
      status.textContent = UD_MOD_NAME_RULE;
      help.open = true;
      mod.focus();
      return;
    }
    mod.removeAttribute("aria-errormessage");
    status.textContent = "Adding…";
    controller = new AbortController();
    opts.busy(true);
    cancel.disabled = false;
    cancel.hidden = false;
    cancel.focus(); // a disabled button can't keep it
    let paks = -1;
    try {
      const result = await opts.importFiles(files, name !== "" ? name : null, {
        signal: controller.signal,
        onProgress: (file, done, total) => {
          const text = udProgress(file, done, total);
          if (status.textContent !== text) status.textContent = text;
        },
      });
      status.textContent = result.lines.join("\n");
      paks = result.paks;
    } catch (e) {
      status.textContent = "Couldn't add them: " +
        (udErrorField(e, "message") ?? String(e));
    }
    controller = null;
    opts.busy(false);
    if (doc.activeElement === cancel) button.focus();
    cancel.hidden = true;
    if (paks >= 0) await opts.added(paks);
  };
  input.addEventListener("change", () => {
    const chosen = [...input.files ?? []];
    input.value = ""; // the same file can be picked again
    return add(chosen);
  });
  // a file dropped outside a handler would replace the page
  opts.root.addEventListener("dragover", (e) => e.preventDefault());
  opts.root.addEventListener("drop", (e) => {
    e.preventDefault();
    return add([...e.dataTransfer?.files ?? []]);
  });

  const say = (text: string) => status.textContent = text;
  return {
    button,
    status,
    help,
    open,
    pad: new Map<Element, (active: boolean) => void>([
      [button, (active) => padNeedsPress(button, active, say, "choose files")],
      [mod, () => say("Type the folder name with a keyboard.")],
    ]),
  };
}
