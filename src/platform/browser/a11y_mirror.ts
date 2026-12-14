// Origin: Icaro
// The accessibility mirror. The game draws to a canvas, which a screen reader
// can't see, so this keeps a visually hidden copy of what it would need:
// - a polite live region (role="status") for level names, centerprints, the
//   server's messages and menu notes, written at most once a second;
// - an assertive one (role="alert") for the player's death and the y/n
//   questions;
// - the open menu as a listbox whose aria-activedescendant follows the menu
//   cursor. It takes the keyboard focus so that a screen reader reads the row;
//   keys still reach the game, which listens on the document.
//
// The engine is not imported: apps/web/src/engine_start.ts passes what is read
// (A11ySources) and calls a11yFrame once per browser frame. That call
// allocates nothing and touches no element while nothing changes; the menu,
// whose reading allocates, is read every A11Y_MENU_POLL_MS while it is open.
// No browser global is touched at import time.

/** Least time between two writes to the polite region. */
export const A11Y_ANNOUNCE_MS = 1000;
/** How often an open menu is read. */
export const A11Y_MENU_POLL_MS = 100;
/** A message said again within this time is dropped. */
export const A11Y_REPEAT_MS = 5000;
/** Messages that can wait for the next write. */
export const A11Y_QUEUE_MAX = 4;

// A server line that never ends is dropped past this length
const LINE_MAX = 1024;

/**
 * A menu row as the menu port has it (game_module.ts ClientMenuRow, whose
 * kinds say what value, min, max and caret mean).
 */
interface A11yRow {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly value: string | null;
  readonly min: number | null;
  readonly max: number | null;
  readonly caret: number | null;
}

/** The open menu, as the menu port has it (game_module.ts ClientMenuState). */
interface A11yMenu {
  /** the menu's name ("main", "options") */
  readonly name: string;
  /** index into rows, or -1 */
  readonly cursor: number;
  /** the next key is taken as the cursor row's binding */
  readonly grab: boolean;
  /** null for a menu that has no rows */
  readonly rows: readonly A11yRow[] | null;
}

/** The game as it is now. A11ySources.game fills one scratch object. */
export interface A11yGame {
  /** the loaded world once the client is in it, else null (also in a demo) */
  level: object | null;
  /** the level's title, "" if it has none */
  title: string;
  /** the world's model name ("maps/start.bsp") */
  map: string;
  health: number;
  intermission: number;
  kills: number;
  monsters: number;
  secrets: number;
  totalSecrets: number;
}

interface A11ySources {
  /** whether a menu has the keyboard; must not allocate */
  menuOpen(): boolean;
  /** the open menu; may allocate */
  menu(): A11yMenu;
  /** fill out; must not allocate */
  game(out: A11yGame): void;
  /** whether a demo is playing: its messages are not announced */
  demo(): boolean;
  /** Quake text as plain text */
  clean(text: string): string;
}

/** The slice of an element used here. */
interface A11yElementLike {
  id: string;
  textContent: string | null;
  hidden: boolean;
  tagName: string;
  style: { cssText: string };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  appendChild(child: A11yElementLike): unknown;
  remove(): void;
  focus(options?: { preventScroll?: boolean }): void;
  blur(): void;
}

/** The slice of Document used here. */
interface A11yDocumentLike {
  body: { appendChild(child: A11yElementLike): unknown };
  activeElement: unknown;
  createElement(tag: string): A11yElementLike;
}

type MessageKind = "event" | "print" | "menu";

interface Message {
  text: string;
  kind: MessageKind;
}

const MENU_TITLES: Record<string, string | undefined> = {
  singleplayer: "Single player menu",
  keys: "Customize controls menu",
  touch: "Touch controls menu",
  advanced_page: "Advanced settings page",
  net: "Network menu",
  lanconfig: "Network game menu",
  gameoptions: "Game options menu",
  search: "Server search",
  serverlist: "Server list menu",
  help: "Help",
  credits: "Credits",
  quit: "Quit? Press y to quit, n to stay",
};

function a11yMenuTitle(name: string): string {
  return MENU_TITLES[name] ??
    name.charAt(0).toUpperCase() + name.slice(1) + " menu";
}

/**
 * A row as it is read: its label, and its value if it shows one. A slider
 * reads as a percent of the way from min to max, a picture as its label
 * (the value is a pak path), and empty text as "blank".
 */
export function a11yRowText(row: A11yRow): string {
  if (row.kind === "pic" || row.value === null) return row.label;
  if (row.kind === "slider" && row.min !== null && row.max !== null) {
    const r = (Number(row.value) - row.min) / (row.max - row.min);
    if (Number.isFinite(r)) {
      const percent = Math.round(Math.min(Math.max(r, 0), 1) * 100);
      return row.label + ": " + percent + "%";
    }
  }
  if (row.kind === "text" && row.value === "") return row.label + ": blank";
  return row.label + ": " + row.value;
}

// Each row's text after a stop, for a menu read out whole
function a11yRowsText(rows: readonly A11yRow[]): string {
  let s = "";
  for (let i = 0; i < rows.length; i++) {
    const text = a11yRowText(rows[i]!);
    if (text.trim() !== "") s += ". " + text.replace(/[.\s]+$/, "");
  }
  return s + ".";
}

/** Cleaned Quake text on one line. */
function a11yOneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

let sources: A11ySources | null = null;
let doc: A11yDocumentLike | null = null;
let root: A11yElementLike | null = null;
let status: A11yElementLike | null = null;
let alert: A11yElementLike | null = null;
let list: A11yElementLike | null = null;

// Live regions
const queue: Message[] = [];
const said = new Map<string, number>(); // message -> when it was written
let saidAt = -Infinity;
let alertText = "";
let serverLine = "";

// The game at the last frame
const game: A11yGame = {
  level: null,
  title: "",
  map: "",
  health: 0,
  intermission: 0,
  kills: 0,
  monsters: 0,
  secrets: 0,
  totalSecrets: 0,
};
let prevLevel: object | null = null;
let prevHealth = 0;
let prevIntermission = 0;

// The menu as it is in the DOM
const items: A11yElementLike[] = [];
const itemIds: string[] = [];
const itemTexts: string[] = [];
let menuPolledAt = -Infinity;
let menuShown = false; // a menu was open at the last frame
let menuName = "";
let menuCursor = -1;
let menuCursorId = "";
let menuGrab = false;
let menuActive = ""; // aria-activedescendant

/** Creates the hidden elements. A second call does nothing. */
export function a11yInit(
  src: A11ySources,
  target: A11yDocumentLike = document as unknown as A11yDocumentLike,
): void {
  if (root !== null) return;
  sources = src;
  doc = target;

  root = doc.createElement("div");
  root.id = "a11y-mirror";
  // Off screen to the eye, still in the accessibility tree
  root.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;" +
    "overflow:hidden;clip-path:inset(50%);white-space:nowrap";

  // The live regions are in the page, empty, before anything is written:
  // screen readers watch regions they have already seen
  status = doc.createElement("div");
  status.id = "a11y-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  alert = doc.createElement("div");
  alert.id = "a11y-alert";
  alert.setAttribute("role", "alert");
  alert.setAttribute("aria-atomic", "true");
  list = doc.createElement("div");
  list.id = "a11y-menu";
  list.setAttribute("role", "listbox");
  list.setAttribute("tabindex", "-1");
  list.hidden = true;

  root.appendChild(status);
  root.appendChild(alert);
  root.appendChild(list);
  doc.body.appendChild(root);
}

/** Removes the elements and forgets everything (tests). */
export function a11yShutdown(): void {
  if (root !== null) root.remove();
  sources = null;
  doc = null;
  root =
    status =
    alert =
    list =
      null;
  queue.length = 0;
  said.clear();
  saidAt = -Infinity;
  alertText = "";
  serverLine = "";
  prevLevel = game.level = null;
  prevHealth = prevIntermission = 0;
  items.length = itemIds.length = itemTexts.length = 0;
  menuPolledAt = -Infinity;
  a11yForgetMenu();
}

function a11yQueue(text: string, kind: MessageKind): void {
  if (text === "") return;
  if (kind === "menu") {
    a11yDropMenuNote(); // only the latest state of the menu is worth saying
  } else {
    for (let i = 0; i < queue.length; i++) {
      if (queue[i]!.text === text) return;
    }
  }
  queue.push({ text: text, kind: kind });
  if (queue.length > A11Y_QUEUE_MAX) {
    // Server chatter goes first, then the oldest
    const print = queue.findIndex((m) => m.kind === "print");
    queue.splice(print >= 0 ? print : 0, 1);
  }
}

function a11yDropMenuNote(): void {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i]!.kind === "menu") queue.splice(i, 1);
  }
}

// Writes what has waited, once the last write is old enough
function a11yAnnounce(now: number): void {
  if (queue.length === 0 || now - saidAt < A11Y_ANNOUNCE_MS) return;

  for (const [text, at] of said) {
    if (now - at >= A11Y_REPEAT_MS) said.delete(text);
  }

  let out = "";
  for (let i = 0; i < queue.length; i++) {
    const m = queue[i]!;
    // A menu note says what is so now, so a repeat of it is news
    if (m.kind !== "menu") {
      if (said.has(m.text)) continue;
      said.set(m.text, now);
    }
    if (out !== "") out += /[.!?:]$/.test(out) ? " " : ". ";
    out += m.text;
  }
  queue.length = 0;
  if (out === "") return;
  saidAt = now;
  status!.textContent = out;
}

function a11yAlert(text: string): void {
  if (alertText === text && text === "") return;
  alertText = text;
  alert!.textContent = text;
}

/** A centerprint as scrCenterPrint takes it. */
export function a11yCenterPrint(text: string): void {
  if (sources === null || sources.demo()) return;
  a11yQueue(a11yOneLine(sources.clean(text)), "event");
}

/**
 * A y/n question (scrModalMessage), said at once: the game waits for the
 * answer. Also in a demo, which plays behind the menu that asks. "" once it is
 * answered, so that the same question asked again is a change.
 */
export function a11yPrompt(text: string): void {
  if (sources === null) return;
  let out = a11yOneLine(sources.clean(text));
  if (out !== "" && out.includes("y/n") === false) out += " Press y or n.";
  a11yAlert(out);
}

/**
 * Text of a server print (svc_print): pickups, deaths, chat. A line may come in
 * several pieces and is queued once its newline has.
 */
export function a11yServerPrint(text: string): void {
  if (sources === null || sources.demo()) return;
  serverLine += sources.clean(text);
  let nl = serverLine.indexOf("\n");
  while (nl >= 0) {
    a11yQueue(a11yOneLine(serverLine.substring(0, nl)), "print");
    serverLine = serverLine.substring(nl + 1);
    nl = serverLine.indexOf("\n");
  }
  if (serverLine.length > LINE_MAX) serverLine = "";
}

// Level changes, the player's death and the intermission
function a11yGame(now: number): void {
  sources!.game(game);
  const level = game.level;

  if (level === null) {
    prevLevel = null;
    return;
  }

  if (level !== prevLevel) {
    // A new level, or the same one loaded again
    prevLevel = level;
    prevHealth = game.health;
    prevIntermission = game.intermission;
    a11yAlert("");
    // svSendServerinfo's "VERSION ... SERVER" has no newline: it would
    // join the level's first line
    serverLine = "";
    const name = game.title !== "" ?
      a11yOneLine(sources!.clean(game.title)) :
      game.map.replace(/^maps\//, "").replace(/\.bsp$/, "");
    a11yQueue("Level: " + name, "event");
    return;
  }

  if (game.health <= 0 && prevHealth > 0) {
    a11yAlert("You died.");
    saidAt = now; // don't talk over it
  } else if (game.health > 0 && prevHealth <= 0) {
    a11yAlert(""); // so that the next death is a change
  }
  prevHealth = game.health;

  // 2 and 3 (finale, cutscene) come with their text as a centerprint
  if (game.intermission === 1 && prevIntermission === 0) {
    a11yQueue(
      "Level complete. Kills " + game.kills + " of " + game.monsters +
        ", secrets " + game.secrets + " of " + game.totalSecrets + ".",
      "event",
    );
  }
  prevIntermission = game.intermission;
}

function a11yForgetMenu(): void {
  menuShown = false;
  menuName = "";
  menuCursor = -1;
  menuCursorId = "";
  menuGrab = false;
  menuActive = "";
}

// Empties it too: a reader of the DOM may list hidden elements, and would
// show a closed menu
function a11yHideList(): void {
  if (list!.hidden) return;
  if (doc!.activeElement === list) list!.blur();
  list!.removeAttribute("aria-activedescendant");
  list!.removeAttribute("aria-label");
  list!.hidden = true;
  a11ySyncRows([]);
  menuActive = "";
}

// Takes the focus only when nothing else holds it: a text field (touch.ts's
// keyboard input) or a dialog keeps its own
function a11yFocusList(): void {
  const focused = doc!.activeElement as A11yElementLike | null;
  if (focused === list) return;
  if (focused !== null) {
    const tag = focused.tagName;
    if (tag !== "BODY" && tag !== "CANVAS") return;
  }
  list!.focus({ preventScroll: true });
}

// Brings the options in line with rows; returns whether anything changed
function a11ySyncRows(rows: readonly A11yRow[]): boolean {
  let changed = false;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const id = "a11y-row-" + row.id;
    const text = a11yRowText(row);
    let item = items[i];
    if (item === undefined) {
      item = doc!.createElement("div");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      list!.appendChild(item);
      items.push(item);
      itemIds.push("");
      itemTexts.push("");
    }
    if (itemIds[i] !== id) {
      item.id = itemIds[i] = id;
      changed = true;
    }
    if (itemTexts[i] !== text) {
      item.textContent = itemTexts[i] = text;
      changed = true;
    }
  }

  while (items.length > rows.length) {
    items.pop()!.remove();
    itemIds.pop();
    itemTexts.pop();
    changed = true;
  }

  return changed;
}

function a11ySelect(cursor: number): void {
  const active = cursor >= 0 && cursor < items.length ? itemIds[cursor]! : "";
  for (let i = 0; i < items.length; i++) {
    items[i]!.setAttribute("aria-selected", i === cursor ? "true" : "false");
  }
  menuActive = active;
  if (active === "") list!.removeAttribute("aria-activedescendant");
  else list!.setAttribute("aria-activedescendant", active);
}

function a11yMenu(now: number): void {
  if (sources!.menuOpen() === false) {
    if (menuShown === false) return;
    a11yForgetMenu();
    a11yDropMenuNote();
    a11yHideList();
    menuPolledAt = -Infinity; // the next menu is read at once
    return;
  }

  if (now - menuPolledAt < A11Y_MENU_POLL_MS) return;
  menuPolledAt = now;

  const menu = sources!.menu();
  const opened = menuShown === false || menu.name !== menuName;
  menuShown = true;

  if (menu.rows === null) {
    if (opened) {
      a11yHideList();
      a11yQueue(
        a11yMenuTitle(menu.name) + ". Its contents are not read out.",
        "menu",
      );
    }
    menuName = menu.name;
    menuCursor = menu.cursor;
    menuCursorId = "";
    menuGrab = false;
    return;
  }

  if (opened) a11yDropMenuNote();

  // The row under the cursor before the rows are brought up to date
  const row = menu.rows[menu.cursor];
  const id = row !== undefined ? row.id : "";
  const before = menu.cursor >= 0 ? itemTexts[menu.cursor] : undefined;

  const changed = a11ySyncRows(menu.rows);
  const moved = opened || list!.hidden || menu.cursor !== menuCursor ||
    id !== menuCursorId;

  if (opened) list!.setAttribute("aria-label", a11yMenuTitle(menu.name));
  if (list!.hidden) list!.hidden = false;
  if (moved || (changed && menuActive !== (itemIds[menu.cursor] ?? ""))) {
    a11ySelect(menu.cursor);
    a11yFocusList();
  }

  // With no row under the cursor (the credits, the video note, quit) a screen
  // reader has no option to read: say the menu and its rows as it opens and
  // as they change
  if (menu.cursor < 0 && (moved || changed)) {
    a11yQueue(a11yMenuTitle(menu.name) + a11yRowsText(menu.rows), "menu");
  }

  // A screen reader reads a row when the cursor reaches it, but not reliably
  // when the row under an unmoved cursor changes: say that
  if (row !== undefined) {
    if (menu.grab && menuGrab === false) {
      a11yQueue("Press a key for " + row.label, "menu");
    } else if (
      moved === false &&
      (before !== itemTexts[menu.cursor] || menu.grab !== menuGrab)
    ) {
      a11yQueue(a11yRowText(row), "menu");
    } else if (moved) {
      a11yDropMenuNote();
    }
  }

  menuName = menu.name;
  menuCursor = menu.cursor;
  menuCursorId = id;
  menuGrab = menu.grab;
}

/**
 * Once per browser frame, with the frame's time in milliseconds. Does nothing
 * before a11yInit.
 */
export function a11yFrame(now: number): void {
  if (sources === null) return;
  a11yGame(now);
  a11yMenu(now);
  a11yAnnounce(now);
}
