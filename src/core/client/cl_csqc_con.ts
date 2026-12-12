// Origin: FTEQW engine/client/pr_menu.c; FTEQW engine/client/console.c; FTEQW engine/client/pr_csqc.c
/**
 * The client program's own consoles (`FTE_CSQC_ALTCONSOLES`: `con_getset`,
 * `con_printf`, `con_draw`, `con_input`) and `CSQC_ConsoleLink`, which the
 * engine calls when a link in one of them is clicked.
 *
 * A console the program makes is a scrolling text the program prints into
 * (`con_printf` takes `sprintf`'s format) and draws where it likes
 * (`con_draw`), as FTEQW's sub-consoles are. It takes no typed line: FTEQW's
 * `linebuffered` is null for a console a program makes, so `con_input`
 * handles scrolling and the mouse. Text inside `^[` and `^]` is a link:
 * `^[text\key\value^]` is drawn as `text`, and a click on it calls
 * `CSQC_ConsoleLink(text, "\key\value")`.
 *
 * Deviations from FTEQW:
 * - The main console (`""`) is not the program's to draw or read:
 *   `con_printf("", ...)` prints to it, and `con_getset` and `con_draw` with
 *   it find no console. The console has no links to click.
 * - A program holds at most 16 consoles of 1024 lines each, each line cut to
 *   512 characters; more is dropped from the old end.
 * - Markup is links and `^^` only: FTEQW's colour codes are drawn as
 *   written, and `markup` `2` (keep) shows the markup as written.
 *   `backimage`, `backvideomap`, `forceutf8` and `title` are kept and given
 *   back, with no effect (a program draws its own backdrop).
 * - The link text and info reach the program as written. The engine never
 *   runs a link itself (FTEQW opens URLs and runs commands in some), so a
 *   program's link can't make the engine do anything.
 *
 * @module
 */

import { conPrintf } from "../common/con_print.ts";
import { drawFillEx, drawRawStringEx } from "../draw/gl_draw.ts";
import {
  CSIE_KEYDOWN,
  CSIE_KEYUP,
  CSIE_MOUSEABS,
  K_MOUSE1,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PGDN,
  K_PGUP,
} from "../../platform/ports/input_port.ts";
import { keyQCToNative } from "../keys/key_qc.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import { pfSprintfInternal } from "../progs/pr_sprintf.ts";
import {
  prGlobalFloat,
  prGlobalString,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
} from "../progs/progs.ts";
import { type Builtin, qcvm } from "../progs/progs_state.ts";
import { csqcFontDraw, csqcFontWidth } from "./cl_csqc_font.ts";

/** Most consoles a program holds */
const MAX_CONSOLES = 16;
/** Most lines a console holds */
const MAX_LINES = 1024;
/** Most characters in a line */
const MAX_LINE = 512;
/** The size of `con_printf`'s output, as FTEQW's buffer */
const PRINT_SIZE = 4096;

/** The focus event type `con_input` takes (progs.h CSIE_FOCUS) */
const CSIE_FOCUS = 5;

/** A link of a line: the plain text from `start` to `end` */
interface LinkSpan {
  start: number;
  end: number;
  text: string;
  info: string;
}

/** A line, its markup taken out */
interface ConLine {
  plain: string;
  links: LinkSpan[];
}

/** Where a link was drawn, for the mouse */
interface LinkHit {
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  info: string;
}

interface SubConsole {
  name: string;
  title: string;
  lines: ConLine[];
  /** The unfinished last line, as written */
  tail: string;
  unseen: number;
  /** 0 none, 1 parsed, 2 kept as written */
  markup: number;
  forceutf8: boolean;
  hidden: boolean;
  backimage: string;
  backvideomap: string;
  /** Rows scrolled back from the newest */
  scroll: number;
  mouseX: number;
  mouseY: number;
  hits: LinkHit[];
  /** Rows the last draw fitted, for the page keys */
  rows: number;
}

const consoles = new Map<string, SubConsole>();

/** The hooks the program's loader gives: the entry point and the font */
const hooks = {
  link: null as ((text: string, info: string) => boolean) | null,
  drawfont: (): number => -1,
};

/** The scan code and character of the input event being handed to the program */
const event = { active: false, scan: 0, unicode: 0 };

/** Sets the hooks when a program loads: the link entry point and the font global */
export function csqcConLoad(
  link: ((text: string, info: string) => boolean) | null,
  drawfont: () => number,
): void {
  hooks.link = link;
  hooks.drawfont = drawfont;
}

/** Drops every console, when the program unloads */
export function csqcConClear(): void {
  consoles.clear();
  hooks.link = null;
  hooks.drawfont = () => -1;
  event.active = false;
}

/**
 * Runs fn with the scan code and character of the key event it hands to the
 * program: `con_input` takes a key only when it is the one being handed.
 * @see FTEQW engine/client/pr_menu.c PF_SubConInput (qcinput_scan)
 */
export function csqcConEvent<T>(scan: number, unicode: number, fn: () => T): T {
  const was = { ...event };
  event.active = true;
  event.scan = scan;
  event.unicode = unicode;
  try {
    return fn();
  } finally {
    event.active = was.active;
    event.scan = was.scan;
    event.unicode = was.unicode;
  }
}

/**
 * `text` taken apart: the plain text, and where its links are. A link is
 * `^[text\key\value^]`: the text up to the first backslash is shown, and the
 * rest of it, from that backslash, is the info.
 */
function parseLine(text: string, markup: number): ConLine {
  if (markup === 2 || text.indexOf("^") === -1) {
    return { plain: text, links: [] };
  }
  const links: LinkSpan[] = [];
  let plain = "";
  let body: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = i + 1 < text.length ? text[i + 1] : "";
    let out = c;
    if (c === "^" && n === "^") {
      out = "^";
      i++;
    } else if (c === "^" && n === "[" && markup === 1 && body === null) {
      body = "";
      i++;
      continue;
    } else if (c === "^" && n === "]" && body !== null) {
      const cut = body.indexOf("\\");
      const shown = cut === -1 ? body : body.slice(0, cut);
      links.push({
        start: plain.length,
        end: plain.length + shown.length,
        text: shown,
        info: cut === -1 ? "" : body.slice(cut),
      });
      plain += shown;
      body = null;
      i++;
      continue;
    }
    if (body !== null) body += out;
    else plain += out;
  }
  // a link left open is shown as written
  if (body !== null) plain += "^[" + body;
  return { plain, links };
}

function find(name: string): SubConsole | null {
  return name === "" ? null : consoles.get(name) ?? null;
}

function create(name: string): SubConsole | null {
  if (consoles.size >= MAX_CONSOLES) return null;
  const con: SubConsole = {
    name,
    title: "",
    lines: [],
    tail: "",
    unseen: 0,
    markup: 1,
    forceutf8: false,
    hidden: false,
    backimage: "",
    backvideomap: "",
    scroll: 0,
    mouseX: -1,
    mouseY: -1,
    hits: [],
    rows: 1,
  };
  consoles.set(name, con);
  return con;
}

/** Appends text, finishing a line at each newline */
function print(con: SubConsole, text: string): void {
  let rest = text;
  for (;;) {
    const nl = rest.indexOf("\n");
    if (nl === -1) {
      con.tail = (con.tail + rest).slice(0, MAX_LINE);
      return;
    }
    const line = (con.tail + rest.slice(0, nl)).slice(0, MAX_LINE);
    con.tail = "";
    con.lines.push(parseLine(line, con.markup));
    if (con.lines.length > MAX_LINES) con.lines.shift();
    con.unseen++;
    rest = rest.slice(nl + 1);
  }
}

const lineCount = (con: SubConsole): number =>
  con.lines.length + (con.tail !== "" ? 1 : 0);

/**
 * con_getset(console, field, [value]): the old value of a field, as a string,
 * and sets it when a value is given; the null string for a console that
 * doesn't exist.
 * @see FTEQW engine/client/pr_menu.c PF_SubConGetSet
 */
function pfConGetset(): void {
  const con = find(prGlobalString(OFS_PARM0));
  prSetGlobalInt(OFS_RETURN, 0);
  if (con === null) return;
  const field = prGlobalString(OFS_PARM1);
  const set = qcvm.prArgc > 2;
  const value = set ? prGlobalString(OFS_PARM2) : "";
  const flag = (): number => (parseInt(value, 10) | 0);
  const ret = (s: string): void => {
    prSetGlobalInt(OFS_RETURN, prSetTempString(s));
  };
  switch (field) {
    case "title":
      ret(con.title);
      if (set) con.title = value.slice(0, 64);
      break;
    case "name":
      ret(con.name);
      if (set && value !== "" && consoles.has(value) === false) {
        consoles.delete(con.name);
        con.name = value.slice(0, 64);
        consoles.set(con.name, con);
      }
      break;
    case "next": {
      let next = false;
      for (const c of consoles.values()) {
        if (next) {
          ret(c.name);
          return;
        }
        if (c === con) next = true;
      }
      break;
    }
    case "unseen":
      ret(String(con.unseen));
      if (set) con.unseen = flag();
      break;
    case "markup":
      ret(String(con.markup));
      if (set) con.markup = Math.max(0, Math.min(2, flag()));
      break;
    case "forceutf8":
      ret(con.forceutf8 ? "1" : "0");
      if (set) con.forceutf8 = flag() !== 0;
      break;
    case "close":
      ret("0");
      if (set && flag() !== 0) consoles.delete(con.name);
      break;
    case "clear":
      ret(lineCount(con) === 0 ? "1" : "0");
      if (set && flag() !== 0) {
        con.lines.length = 0;
        con.tail = "";
        con.scroll = 0;
      }
      break;
    case "hidden":
      ret(con.hidden ? "1" : "0");
      if (set) con.hidden = flag() !== 0;
      break;
    case "linecount":
      ret(String(lineCount(con)));
      if (set) con.unseen = flag();
      break;
    case "backimage":
      ret(con.backimage);
      if (set) con.backimage = value.slice(0, 64);
      break;
    case "backvideomap":
      ret(con.backvideomap);
      if (set) con.backvideomap = value.slice(0, 64);
      break;
  }
}

/**
 * con_printf(console, format, ...): prints into a console, which it makes
 * when there is none; `""` is the main console.
 * @see FTEQW engine/client/pr_menu.c PF_SubConPrintf
 */
function pfConPrintf(): void {
  const name = prGlobalString(OFS_PARM0);
  const text = pfSprintfInternal(prGlobalString(OFS_PARM1), 2, PRINT_SIZE);
  if (name === "") {
    conPrintf("%s", text);
    return;
  }
  const con = find(name) ?? create(name);
  if (con === null) return;
  print(con, text);
}

// the colours of a row

const PLAIN_COLOUR = [1, 1, 1];
const LINK = [0.45, 0.65, 1];
const LINK_HOT = [1, 1, 0.4];

function textWidth(text: string, size: number): number {
  const w = csqcFontWidth(hooks.drawfont(), size, size, text, 0);
  return w >= 0 ? w : text.length * size;
}

function drawText(
  x: number,
  y: number,
  size: number,
  text: string,
  rgb: ArrayLike<number>,
): void {
  if (text === "") return;
  if (
    csqcFontDraw(hooks.drawfont(), x, y, size, size, text, rgb, 1, 0)
  ) return;
  drawRawStringEx(x, y, size, size, text, rgb, 1);
}

/** How many characters of line.plain from `from` fit in `width` */
function fit(plain: string, from: number, width: number, size: number): number {
  let used = 0;
  let i = from;
  while (i < plain.length) {
    const w = textWidth(plain[i], size);
    if (used + w > width && i > from) break;
    used += w;
    i++;
  }
  // break at a space when the row ends mid-word
  if (i < plain.length) {
    const sp = plain.lastIndexOf(" ", i - 1);
    if (sp > from) return sp + 1;
  }
  return i;
}

/**
 * con_draw(console, pos, size, fontsize): draws the newest lines that fit in
 * the rectangle, bottom up, scrolled back by what `con_input` was told.
 * @see FTEQW engine/client/pr_menu.c PF_SubConDraw
 */
function pfConDraw(): void {
  const con = find(prGlobalString(OFS_PARM0));
  if (con === null || con.hidden) return;
  const pos = prGlobalVector(OFS_PARM1);
  const size = prGlobalVector(OFS_PARM2);
  const x = pos[0];
  const y = pos[1];
  const w = size[0];
  const h = size[1];
  let fs = prGlobalFloat(OFS_PARM3);
  if (!(fs > 0)) fs = 8;
  if (!(w > 0) || !(h > 0)) return;
  const rows = Math.max(1, Math.floor(h / fs));
  con.rows = rows;
  con.hits.length = 0;
  con.unseen = 0;

  // the rows to show, newest last: wrap lines from the end until enough
  const want = rows + con.scroll;
  const picked: { line: ConLine; from: number; to: number }[] = [];
  const total = lineCount(con);
  for (let li = total - 1; li >= 0 && picked.length < want; li--) {
    const line = li < con.lines.length ?
      con.lines[li] :
      parseLine(con.tail, con.markup);
    const spans: { from: number; to: number }[] = [];
    let from = 0;
    do {
      const to = fit(line.plain, from, w, fs);
      spans.push({ from, to });
      from = to;
    } while (from < line.plain.length);
    for (let s = spans.length - 1; s >= 0 && picked.length < want; s--) {
      picked.push({ line, from: spans[s].from, to: spans[s].to });
    }
  }
  // picked[0] is the newest row; the visible ones start `scroll` in
  con.scroll = Math.min(con.scroll, Math.max(0, picked.length - rows));
  const shown = Math.min(rows, picked.length - con.scroll);
  for (let r = 0; r < shown; r++) {
    const row = picked[con.scroll + r];
    const ry = y + h - fs * (r + 1);
    drawRow(row.line, row.from, row.to, x, ry, fs, con);
  }
}

/** One row: the plain text with its links coloured, which the mouse can hit */
function drawRow(
  line: ConLine,
  from: number,
  to: number,
  x: number,
  y: number,
  fs: number,
  con: SubConsole,
): void {
  let pen = x;
  let at = from;
  for (const l of line.links) {
    if (l.end <= from || l.start >= to) continue;
    const s = Math.max(l.start, from);
    const e = Math.min(l.end, to);
    if (s > at) {
      const t = line.plain.slice(at, s);
      drawText(pen, y, fs, t, PLAIN_COLOUR);
      pen += textWidth(t, fs);
    }
    const t = line.plain.slice(s, e);
    const tw = textWidth(t, fs);
    const hot = con.mouseX >= pen && con.mouseX < pen + tw &&
      con.mouseY >= y && con.mouseY < y + fs;
    drawText(pen, y, fs, t, hot ? LINK_HOT : LINK);
    drawFillEx(pen, y + fs - 1, tw, 1, hot ? LINK_HOT : LINK, 1);
    con.hits.push({ x: pen, y, w: tw, h: fs, text: l.text, info: l.info });
    pen += tw;
    at = e;
  }
  if (at < to) drawText(pen, y, fs, line.plain.slice(at, to), PLAIN_COLOUR);
}

/**
 * con_input(console, type, a, b): the scrolling keys, the mouse position and
 * a click on a link, for a console; true for what it took. A key counts only
 * when it is the one the program is being handed now.
 * @see FTEQW engine/client/pr_menu.c PF_SubConInput
 */
function pfConInput(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
  const con = find(prGlobalString(OFS_PARM0));
  if (con === null) return;
  const type = Math.trunc(prGlobalFloat(OFS_PARM1));
  const a = prGlobalFloat(OFS_PARM2);
  const b = prGlobalFloat(OFS_PARM3);
  switch (type) {
    case CSIE_KEYDOWN: {
      if (
        event.active === false || (a !== 0 && a !== event.scan) ||
        (b !== 0 && b !== event.unicode)
      ) return;
      const key = keyQCToNative(a);
      const page = Math.max(1, con.rows - 1);
      if (key === K_PGUP) con.scroll += page;
      else if (key === K_PGDN) con.scroll = Math.max(0, con.scroll - page);
      else if (key === K_MWHEELUP) con.scroll += 3;
      else if (key === K_MWHEELDOWN) con.scroll = Math.max(0, con.scroll - 3);
      else if (key === K_MOUSE1) {
        const hit = con.hits.find((l) =>
          con.mouseX >= l.x && con.mouseX < l.x + l.w && con.mouseY >= l.y &&
          con.mouseY < l.y + l.h
        );
        if (hit === undefined) return;
        if (hooks.link !== null) hooks.link(hit.text, hit.info);
      } else return;
      con.scroll = Math.min(con.scroll, MAX_LINES);
      prSetGlobalFloat(OFS_RETURN, 1);
      break;
    }
    case CSIE_KEYUP:
      break;
    case CSIE_MOUSEABS:
      con.mouseX = a;
      con.mouseY = b;
      prSetGlobalFloat(OFS_RETURN, 1);
      break;
    case CSIE_FOCUS:
      break;
  }
}

/** The builtins of this module, bound by number where FTEQW has one */
export const csqcConRows: [string, Builtin, number][] = [
  ["con_getset", pfConGetset, 391],
  ["con_printf", pfConPrintf, 392],
  ["con_draw", pfConDraw, 393],
  ["con_input", pfConInput, 394],
];
