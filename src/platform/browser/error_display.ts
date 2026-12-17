// Origin: Icaro
// The browser's crash screen for sys.ts, which itself stays free of DOM
// access. apps/web/src/error_display_install.ts installs it.
//
// It may be all that still works, so it is plain DOM with inline styles, and
// sends nothing anywhere: Copy details only fills the player's clipboard.
//
// An error nobody catches shows it only if main.ts never got to run (a module
// threw while the page's scripts were evaluated). Once main() runs, a failed
// start reaches its catch, a failed frame reaches host_guard.ts, and anything
// else leaves the game running, so it is only noted for Copy details.
//
// Console lines are not copied: the game's console mixes in chat, player
// names and room codes.

/// <reference lib="dom" />

import { sysIsFatalError } from "../sys.ts";
import { vidState } from "../vid_state.ts";

export const CRASH_ISSUES_URL =
  "https://github.com/phughesmcr/icaro-engine/issues";

const CRASH_MAX_NOTES = 5;
const CRASH_MAX_STACK_LINES = 8;
const CRASH_MAX_LENGTH = 2000;

// events the game listens for on window and document: it may still be running
// behind the screen, and would take Tab, clicks and touches for itself. Not
// "click", which the screen's own buttons need
const CRASH_GAME_EVENTS = [
  "keydown",
  "keyup",
  "keypress",
  "pointerdown",
  "pointerup",
  "pointermove",
  "mousedown",
  "mouseup",
  "mousemove",
  "touchstart",
  "touchmove",
  "touchend",
  "wheel",
  "contextmenu",
];

const CRASH_BUTTON = "font:inherit;min-height:44px;padding:8px 16px;" +
  "border:1px solid #888;border-radius:4px;background:#222;color:#eee;" +
  "cursor:pointer;text-decoration:none;box-sizing:border-box;";

/** errors seen so far, oldest first, for Copy details */
const crashNotes: string[] = [];
let crashStarted = false;
let crashScreen: HTMLElement | null = null;

/**
 * Removes what names a player or a game from text that may be pasted in
 * public: addresses, URL queries, room codes, and what `search` (the page's
 * URL query) gives as the room, server or name.
 */
export function crashScrub(text: string, search: string): string {
  let out = text;
  const params = new URLSearchParams(search);
  for (const key of ["room", "connect", "server", "name"]) {
    for (const value of params.getAll(key)) {
      if (value.length < 3) continue;
      out = out.replaceAll(value, "<removed>")
        .replaceAll(encodeURIComponent(value), "<removed>");
    }
  }
  return out
    // a URL keeps its path (stack traces need it), not its host or query
    .replace(
      /\b(?:https?|wss?|blob:https?):\/\/[^/\s"'()]+(\/[^\s"'()?#]*)?(?:[?#][^\s"'():]*)?/gi,
      (_url, path) => path === undefined || path === "/" ? "<address>" : path,
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "<address>")
    .replace(/\[[\da-f.]*:[\da-f.]*:[\da-f:.]*\](?::\d+)?/gi, "<address>")
    .replace(/\b(?:[\da-f]{1,4}:){3,7}[\da-f]{1,4}\b/gi, "<address>")
    .replace(
      /(?:\b[\da-f]{1,4})?(?::[\da-f]{1,4})*::[\da-f:]*[\da-f]\b/gi,
      "<address>",
    )
    // host:port; not file.js:line
    .replace(
      /\b(?:localhost|(?:[a-z\d-]+\.)+(?!(?:m?js|ts)\b)[a-z]{2,}):\d{2,5}\b/gi,
      "<address>",
    )
    // the lobby's room codes (rtc_lobby.ts RTCLOBBY_ROOM_CODE)
    .replace(/\b[A-HJ-NP-Z2-9]{8}\b/g, "<room>");
}

/** An error as text, with the top of its stack. Anything can be thrown. */
function crashDescribe(error: unknown): string {
  try {
    if (error instanceof Error === false) return String(error);
    const title = error.name + ": " + error.message;
    // Chrome's stack starts with the title, Firefox's and Safari's don't
    const stack = (error.stack ?? "").replace(title, "").trim();
    if (stack === "") return title;
    return title + "\n" +
      stack.split("\n", CRASH_MAX_STACK_LINES).join("\n");
  } catch {
    return "unprintable error";
  }
}

/** Keeps an error for Copy details. */
export function crashNote(error: unknown): void {
  crashNotes.push(crashDescribe(error).slice(0, CRASH_MAX_LENGTH));
  if (crashNotes.length > CRASH_MAX_NOTES) crashNotes.shift();
}

/** main() has started: an uncaught error no longer means the page is dead. */
export function crashPageStarted(): void {
  crashStarted = true;
}

/** Listens for the errors nobody catches (see the file comment). */
export function crashWatchPage(page: EventTarget): void {
  page.addEventListener("error", (event) => {
    const { error } = event as ErrorEvent;
    // null: another origin's "Script error.", or a ResizeObserver notice
    if (error === null || error === undefined || sysIsFatalError(error)) {
      return;
    }
    crashNote(error);
    if (crashStarted) return;
    // main() runs in the same task as the modules, unless one of them threw
    setTimeout(() => {
      if (crashStarted) return;
      sysBrowserErrorDisplay(
        error instanceof Error ? error.message : String(error),
      );
    }, 0);
  });
  page.addEventListener("unhandledrejection", (event) => {
    const { reason } = event as PromiseRejectionEvent;
    if (sysIsFatalError(reason) === false) crashNote(reason);
  });
}

/** The build, from the entry script's content-hashed name (tools/client-build). */
function crashBuildId(): string {
  const src = document.querySelector('script[type="module"][src]')
    ?.getAttribute("src") ?? "";
  const hashed = /assets\/([\w.-]+-[\w-]{8})\.js$/.exec(src);
  return hashed === null ? "not known" : hashed[1];
}

function crashRenderer(): string {
  const backend = vidState.renderer?.backend;
  if (backend === undefined) return "none";
  return backend.isWebGPUBackend === true ? "WebGPU" : "WebGL2";
}

/**
 * What Copy details copies. The browser line is not scrubbed: its version
 * numbers look like addresses.
 */
function crashDetails(message: string): string {
  const scrub = (text: string) => crashScrub(text, location.search);
  const lines = [
    "Icaro crash details",
    "Message: " + scrub(message),
    "Build: " + crashBuildId(),
    "Renderer: " + crashRenderer(),
    "Browser: " + navigator.userAgent,
  ];
  if (crashNotes.length > 0) {
    lines.push("Errors:", scrub(crashNotes.join("\n")));
  }
  return lines.join("\n");
}

/** The stack of the sysError call, which says where the game gave up. */
function crashRaisedAt(): string {
  return (new Error().stack ?? "").split("\n", CRASH_MAX_STACK_LINES)
    // the first lines are these two functions themselves
    .filter((l) =>
      l !== "Error" && /crashRaisedAt|sysBrowserErrorDisplay/.test(l) === false
    )
    .join("\n");
}

function crashElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  style: string,
  text: string,
  parent: HTMLElement,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.style.cssText = style;
  element.textContent = text;
  parent.append(element);
  return element;
}

function crashStopEvent(event: Event): void {
  event.stopPropagation();
}

function crashBuild(error: string): void {
  const message = "Sys_Error: " + error;
  // read the page before replacing it
  const details = crashDetails(message.slice(0, CRASH_MAX_LENGTH));

  const screen = document.createElement("div");
  screen.style.cssText = "position:fixed;inset:0;z-index:2147483647;" +
    "overflow:auto;box-sizing:border-box;padding:24px 16px;" +
    "background:#111;color:#eee;color-scheme:dark;" +
    "font:16px/1.5 system-ui,sans-serif;text-align:left;" +
    "user-select:text;-webkit-user-select:text;touch-action:auto;";

  const panel = crashElement(
    "main",
    "max-width:40rem;margin:0 auto;",
    "",
    screen,
  );
  panel.setAttribute("role", "alertdialog");
  panel.setAttribute("aria-labelledby", "crash-title");
  panel.setAttribute("aria-describedby", "crash-text crash-message");

  crashElement(
    "h1",
    "font-size:1.5rem;margin:0 0 8px;",
    "The game stopped",
    panel,
  ).id = "crash-title";
  crashElement(
    "p",
    "margin:0 0 12px;",
    "Something went wrong and the game can't carry on. Reload the page to " +
      "try again, or go back to the launcher.",
    panel,
  ).id = "crash-text";
  crashElement(
    "pre",
    "color:#ff8a80;margin:0 0 16px;white-space:pre-wrap;" +
      "overflow-wrap:anywhere;",
    message,
    panel,
  ).id = "crash-message";

  const row = crashElement(
    "div",
    "display:flex;flex-wrap:wrap;gap:8px;",
    "",
    panel,
  );
  const reload = crashElement("button", CRASH_BUTTON, "Reload", row);
  reload.type = "button";
  reload.addEventListener("click", () => location.reload());
  // without the query, so the room or map that failed isn't tried again
  const launcher = crashElement(
    "a",
    CRASH_BUTTON + "display:inline-flex;align-items:center;",
    "Back to the launcher",
    row,
  );
  launcher.href = location.pathname + "?launcher=1";
  const copy = crashElement("button", CRASH_BUTTON, "Copy details", row);
  copy.type = "button";

  const status = crashElement("p", "min-height:1.5em;margin:8px 0;", "", panel);
  status.setAttribute("role", "status");

  crashElement(
    "p",
    "margin:0 0 12px;",
    "Nothing is sent anywhere by itself. Copy details puts the text below on " +
      "your clipboard, for you to paste if you choose to report this.",
    panel,
  );
  const more = crashElement("details", "", "", panel);
  crashElement("summary", "cursor:pointer;", "What gets copied", more);
  const text = crashElement(
    "textarea",
    "width:100%;box-sizing:border-box;margin-top:8px;background:#000;" +
      "color:#eee;font:12px/1.4 monospace;",
    "",
    more,
  );
  text.value = details;
  text.readOnly = true;
  text.rows = 10;
  text.setAttribute("aria-label", "Crash details");

  const link = crashElement("p", "margin:16px 0 0;", "", panel);
  const issues = crashElement(
    "a",
    "color:#8ab4f8;",
    "Icaro's issues on GitHub",
    link,
  );
  issues.href = CRASH_ISSUES_URL;
  issues.target = "_blank";
  issues.rel = "noopener noreferrer";

  const byHand = () => {
    more.open = true;
    text.focus();
    text.select();
    status.textContent =
      "Couldn't reach the clipboard. The details are selected below: copy " +
      "them by hand.";
  };
  copy.addEventListener("click", () => {
    status.textContent = "";
    // no clipboard outside a secure context
    if (navigator.clipboard === undefined) return byHand();
    navigator.clipboard.writeText(details).then(
      () => status.textContent = "Copied.",
      byHand,
    );
  });

  for (const type of CRASH_GAME_EVENTS) {
    globalThis.addEventListener(type, crashStopEvent, true);
  }
  document.body.replaceChildren(screen);
  crashScreen = screen;
  document.exitPointerLock?.();
  reload.focus();
}

/**
 * Displays a fatal error on the page, its message as plain text. The first one
 * stays: later ones follow from it.
 */
export function sysBrowserErrorDisplay(error: string): void {
  if (typeof document === "undefined" || document.body === null) return;
  if (crashScreen?.isConnected === true) return;
  try {
    crashNotes.push("raised at:\n" + crashRaisedAt());
    crashBuild(error);
  } catch (e) {
    console.error("Couldn't show the crash screen:", e);
    const pre = document.createElement("pre");
    pre.style.cssText = "color:red;padding:20px;font-size:16px;";
    pre.setAttribute("role", "alert");
    pre.textContent = "Sys_Error: " + error;
    document.body.replaceChildren(pre);
  }
}
