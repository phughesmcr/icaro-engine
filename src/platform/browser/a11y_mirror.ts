// Web-only addition: no C equivalent.
//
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
// The engine is not imported: src/app/engine_start.ts passes what is read
// (A11ySources) and calls A11y_Frame once per browser frame. That call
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

/** A menu row as Agent_Menu reports it. */
export interface A11yRow {
  id: string;
  label: string;
  value: string | null;
}

/** The open menu. */
export interface A11yMenu {
  /** Agent_Menu's name for it */
  menu: string;
  /** index into rows, or -1 */
  cursor: number;
  /** the next key is taken as the cursor row's binding */
  grab: boolean;
  /** null for a menu that has no row labels */
  rows: readonly A11yRow[] | null;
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

export interface A11ySources {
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
export interface A11yElementLike {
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
export interface A11yDocumentLike {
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

function A11y_MenuTitle(name: string): string {
  return MENU_TITLES[name] ??
    name.charAt(0).toUpperCase() + name.slice(1) + " menu";
}

/** A row as it is read: its label, and its value if it shows one. */
export function A11y_RowText(row: A11yRow): string {
  return row.value === null ? row.label : row.label + ": " + row.value;
}

/** Cleaned Quake text on one line. */
export function A11y_OneLine(text: string): string {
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
let said_at = -Infinity;
let alert_text = "";
let server_line = "";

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
let prev_level: object | null = null;
let prev_health = 0;
let prev_intermission = 0;

// The menu as it is in the DOM
const items: A11yElementLike[] = [];
const item_ids: string[] = [];
const item_texts: string[] = [];
let menu_polled_at = -Infinity;
let menu_shown = false; // a menu was open at the last frame
let menu_name = "";
let menu_cursor = -1;
let menu_cursor_id = "";
let menu_grab = false;
let menu_active = ""; // aria-activedescendant

/** Creates the hidden elements. A second call does nothing. */
export function A11y_Init(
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
export function A11y_Shutdown(): void {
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
  said_at = -Infinity;
  alert_text = "";
  server_line = "";
  prev_level = game.level = null;
  prev_health = prev_intermission = 0;
  items.length = item_ids.length = item_texts.length = 0;
  menu_polled_at = -Infinity;
  A11y_ForgetMenu();
}

function A11y_Queue(text: string, kind: MessageKind): void {
  if (text === "") return;
  if (kind === "menu") {
    A11y_DropMenuNote(); // only the latest state of the menu is worth saying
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

function A11y_DropMenuNote(): void {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i]!.kind === "menu") queue.splice(i, 1);
  }
}

// Writes what has waited, once the last write is old enough
function A11y_Announce(now: number): void {
  if (queue.length === 0 || now - said_at < A11Y_ANNOUNCE_MS) return;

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
  said_at = now;
  status!.textContent = out;
}

function A11y_Alert(text: string): void {
  if (alert_text === text && text === "") return;
  alert_text = text;
  alert!.textContent = text;
}

/** A centerprint as SCR_CenterPrint takes it. */
export function A11y_CenterPrint(text: string): void {
  if (sources === null || sources.demo()) return;
  A11y_Queue(A11y_OneLine(sources.clean(text)), "event");
}

/**
 * A y/n question (SCR_ModalMessage), said at once: the game waits for the
 * answer. Also in a demo, which plays behind the menu that asks. "" once it is
 * answered, so that the same question asked again is a change.
 */
export function A11y_Prompt(text: string): void {
  if (sources === null) return;
  let out = A11y_OneLine(sources.clean(text));
  if (out !== "" && out.includes("y/n") === false) out += " Press y or n.";
  A11y_Alert(out);
}

/**
 * Text of a server print (svc_print): pickups, deaths, chat. A line may come in
 * several pieces and is queued once its newline has.
 */
export function A11y_ServerPrint(text: string): void {
  if (sources === null || sources.demo()) return;
  server_line += sources.clean(text);
  let nl = server_line.indexOf("\n");
  while (nl >= 0) {
    A11y_Queue(A11y_OneLine(server_line.substring(0, nl)), "print");
    server_line = server_line.substring(nl + 1);
    nl = server_line.indexOf("\n");
  }
  if (server_line.length > LINE_MAX) server_line = "";
}

// Level changes, the player's death and the intermission
function A11y_Game(now: number): void {
  sources!.game(game);
  const level = game.level;

  if (level === null) {
    prev_level = null;
    return;
  }

  if (level !== prev_level) {
    // A new level, or the same one loaded again
    prev_level = level;
    prev_health = game.health;
    prev_intermission = game.intermission;
    A11y_Alert("");
    // SV_SendServerinfo's "VERSION ... SERVER" has no newline: it would
    // join the level's first line
    server_line = "";
    const name = game.title !== "" ?
      A11y_OneLine(sources!.clean(game.title)) :
      game.map.replace(/^maps\//, "").replace(/\.bsp$/, "");
    A11y_Queue("Level: " + name, "event");
    return;
  }

  if (game.health <= 0 && prev_health > 0) {
    A11y_Alert("You died.");
    said_at = now; // don't talk over it
  } else if (game.health > 0 && prev_health <= 0) {
    A11y_Alert(""); // so that the next death is a change
  }
  prev_health = game.health;

  // 2 and 3 (finale, cutscene) come with their text as a centerprint
  if (game.intermission === 1 && prev_intermission === 0) {
    A11y_Queue(
      "Level complete. Kills " + game.kills + " of " + game.monsters +
        ", secrets " + game.secrets + " of " + game.totalSecrets + ".",
      "event",
    );
  }
  prev_intermission = game.intermission;
}

function A11y_ForgetMenu(): void {
  menu_shown = false;
  menu_name = "";
  menu_cursor = -1;
  menu_cursor_id = "";
  menu_grab = false;
  menu_active = "";
}

// Empties it too: a reader of the DOM may list hidden elements, and would
// show a closed menu
function A11y_HideList(): void {
  if (list!.hidden) return;
  if (doc!.activeElement === list) list!.blur();
  list!.removeAttribute("aria-activedescendant");
  list!.removeAttribute("aria-label");
  list!.hidden = true;
  A11y_SyncRows([]);
  menu_active = "";
}

// Takes the focus only when nothing else holds it: a text field (touch.ts's
// keyboard input) or a dialog keeps its own
function A11y_FocusList(): void {
  const focused = doc!.activeElement as A11yElementLike | null;
  if (focused === list) return;
  if (focused !== null) {
    const tag = focused.tagName;
    if (tag !== "BODY" && tag !== "CANVAS") return;
  }
  list!.focus({ preventScroll: true });
}

// Brings the options in line with rows; returns whether anything changed
function A11y_SyncRows(rows: readonly A11yRow[]): boolean {
  let changed = false;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const id = "a11y-row-" + row.id;
    const text = A11y_RowText(row);
    let item = items[i];
    if (item === undefined) {
      item = doc!.createElement("div");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      list!.appendChild(item);
      items.push(item);
      item_ids.push("");
      item_texts.push("");
    }
    if (item_ids[i] !== id) {
      item.id = item_ids[i] = id;
      changed = true;
    }
    if (item_texts[i] !== text) {
      item.textContent = item_texts[i] = text;
      changed = true;
    }
  }

  while (items.length > rows.length) {
    items.pop()!.remove();
    item_ids.pop();
    item_texts.pop();
    changed = true;
  }

  return changed;
}

function A11y_Select(cursor: number): void {
  const active = cursor >= 0 && cursor < items.length ? item_ids[cursor]! : "";
  for (let i = 0; i < items.length; i++) {
    items[i]!.setAttribute("aria-selected", i === cursor ? "true" : "false");
  }
  menu_active = active;
  if (active === "") list!.removeAttribute("aria-activedescendant");
  else list!.setAttribute("aria-activedescendant", active);
}

function A11y_Menu(now: number): void {
  if (sources!.menuOpen() === false) {
    if (menu_shown === false) return;
    A11y_ForgetMenu();
    A11y_DropMenuNote();
    A11y_HideList();
    menu_polled_at = -Infinity; // the next menu is read at once
    return;
  }

  if (now - menu_polled_at < A11Y_MENU_POLL_MS) return;
  menu_polled_at = now;

  const menu = sources!.menu();
  const opened = menu_shown === false || menu.menu !== menu_name;
  menu_shown = true;

  if (menu.rows === null) {
    if (opened) {
      A11y_HideList();
      A11y_Queue(
        A11y_MenuTitle(menu.menu) + ". Its contents are not read out.",
        "menu",
      );
    }
    menu_name = menu.menu;
    menu_cursor = menu.cursor;
    menu_cursor_id = "";
    menu_grab = false;
    return;
  }

  if (opened) A11y_DropMenuNote();

  // The row under the cursor before the rows are brought up to date
  const row = menu.rows[menu.cursor];
  const id = row !== undefined ? row.id : "";
  const before = menu.cursor >= 0 ? item_texts[menu.cursor] : undefined;

  const changed = A11y_SyncRows(menu.rows);
  const moved = opened || list!.hidden || menu.cursor !== menu_cursor ||
    id !== menu_cursor_id;

  if (opened) list!.setAttribute("aria-label", A11y_MenuTitle(menu.menu));
  if (list!.hidden) list!.hidden = false;
  if (moved || (changed && menu_active !== (item_ids[menu.cursor] ?? ""))) {
    A11y_Select(menu.cursor);
    A11y_FocusList();
  }

  // A screen reader reads a row when the cursor reaches it, but not reliably
  // when the row under an unmoved cursor changes: say that
  if (row !== undefined) {
    if (menu.grab && menu_grab === false) {
      A11y_Queue("Press a key for " + row.label, "menu");
    } else if (
      moved === false &&
      (before !== item_texts[menu.cursor] || menu.grab !== menu_grab)
    ) {
      A11y_Queue(A11y_RowText(row), "menu");
    } else if (moved) {
      A11y_DropMenuNote();
    }
  }

  menu_name = menu.menu;
  menu_cursor = menu.cursor;
  menu_cursor_id = id;
  menu_grab = menu.grab;
}

/**
 * Once per browser frame, with the frame's time in milliseconds. Does nothing
 * before A11y_Init.
 */
export function A11y_Frame(now: number): void {
  if (sources === null) return;
  A11y_Game(now);
  A11y_Menu(now);
  A11y_Announce(now);
}
