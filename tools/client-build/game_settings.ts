// A game's settings, icaro.json (docs/design/shipping-a-game.md): checked
// whole, and the page's half applied to the files of a built client, which
// join.ts writes. The page also carries name and lobby for the engine
// (src/platform/page_settings.ts), and the file goes into the game's last pak
// for the rest (src/platform/game_settings.ts). Some settings are checked so that a typing
// mistake shows, but nothing reads them yet (CLIENT_SETTINGS_UNUSED). Every value is
// untrusted: only the functions here put one into a page. All are pure.

import { Client_ReplaceOnce } from "./bundle.ts";
import {
  GAME_SETTINGS_IMPULSE_MAX,
  GAME_SETTINGS_MAX_PLAYERS,
  GAME_SETTINGS_ROOM_ROWS,
  GAME_SETTINGS_ROOM_TYPES,
  GAME_SETTINGS_STAT_MAX,
  GAME_SETTINGS_TOUCH_BUTTONS,
  GAME_SETTINGS_TOUCH_LABEL,
  gameSettingsIsMapName,
  gameSettingsIsTouchLabel,
} from "../../src/platform/game_settings.ts";
import {
  PAGE_LOBBY_META,
  PAGE_NAME_META,
  PAGE_SOLO_META,
} from "../../src/platform/page_settings.ts";
import { sysParseLobbyURL } from "../../src/platform/sys.ts";

/** The settings file's name, in the game's folder. */
export const CLIENT_SETTINGS_FILE = "icaro.json";

/** Settings that are checked but that nothing reads yet. */
export const CLIENT_SETTINGS_UNUSED = Object.freeze([
  "source",
]);

/** Where the game's icon and share picture go in a built client. */
export const CLIENT_GAME_ICON = "static/icon.png";
export const CLIENT_GAME_SHARE = "static/share.png";

/** Icaro's icons that a game with its own icon leaves out. */
export const CLIENT_ICARO_ICONS = Object.freeze([
  "static/icon.svg",
  "static/icon-192.png",
  "static/icon-maskable-512.png",
  "static/apple-touch-icon.png",
]);

/** Icaro's backdrops and font, which a game's own replace. */
export const CLIENT_ICARO_BACKDROPS = Object.freeze([
  "static/backdrop-wide.png",
  "static/backdrop-tall.png",
]);
export const CLIENT_ICARO_FONT = "static/icaro.woff";
const ICARO_BACKDROPS = CLIENT_ICARO_BACKDROPS;
const ICARO_FONT = CLIENT_ICARO_FONT;

type Rgb = [r: number, g: number, b: number];

// the launcher's own dark background (apps/web/src/page_ui.ts), which the
// accent's contrast is judged against
const LAUNCHER_BACKGROUND: Rgb = [0x0b, 0x0b, 0x0f];
const ACCENT_CONTRAST_MIN = 4.5;

const ICON_SIZE = 512;

const STYLE_IMAGES = ["png", "jpg"];
const STYLE_FONTS = ["woff2", "woff", "ttf", "otf"];

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && Array.isArray(v) === false;

/** The message of whatever was thrown. */
export function Client_ErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Each check returns the value to keep, or throws what is wrong with it

function text(v: unknown): string {
  // deno-lint-ignore no-control-regex
  if (typeof v !== "string" || v.trim() === "" || /[\x00-\x1f\x7f]/.test(v)) {
    throw new Error("must be a line of text");
  }
  return v;
}

function address(v: unknown, protocols: string[]): URL {
  let url: URL | null = null;
  try {
    url = new URL(text(v));
  } catch {
    // reported below
  }
  if (url === null || protocols.includes(url.protocol) === false) {
    throw new Error("must be a full " + protocols.join(" or ") + " address");
  }
  return url;
}

// the folder the page is served from, ending in "/": the share picture's
// address is made from it
function pageAddress(v: unknown): string {
  const url = address(v, ["https:"]);
  if (url.username !== "" || url.password !== "" || /[?#]/.test(url.href)) {
    throw new Error("must have no user name, ? or #");
  }
  if (url.pathname.endsWith("/") === false) {
    // /index.html would become the folder /index.html/
    if (/\.[^/]*$/.test(url.pathname)) {
      throw new Error("must be the folder's address, not a file's");
    }
    url.pathname += "/";
  }
  return url.href;
}

// The lobby's socket address. The engine names a lobby without the final
// /lobby, as ?server= does, and adds it to connect (websocket.ts wsLobbyURL),
// so an address without it couldn't be reached.
function lobby(v: unknown): string {
  const href = sysParseLobbyURL(address(v, ["wss:"]).href);
  if (href === null || href.endsWith("/lobby") === false) {
    throw new Error(
      "must be a lobby's address ending in /lobby, with no user name, ? or #",
    );
  }
  return href;
}

function contact(v: unknown): string {
  const url = address(v, ["https:", "mailto:"]);
  if (url.protocol === "mailto:" && url.pathname === "") {
    throw new Error("mailto: needs an address");
  }
  return url.href;
}

function fileName(v: unknown, kinds = ["png"]): string {
  const ends = new RegExp("\\.(" + kinds.join("|") + ")$", "i");
  if (
    typeof v !== "string" ||
    // deno-lint-ignore no-control-regex
    /^[^/\\\x00]+$/.test(v) === false || ends.test(v) === false
  ) {
    throw new Error(
      "must name a ." + kinds.join(", .") + " file beside " +
        CLIENT_SETTINGS_FILE,
    );
  }
  return v;
}

// exactly #rrggbb, kept in lower case: it goes into the page's CSS
function accent(v: unknown): string {
  if (typeof v !== "string" || /^#[0-9a-fA-F]{6}$/.test(v) === false) {
    throw new Error("must be a colour written #rrggbb");
  }
  return v.toLowerCase();
}

function whole(v: unknown, min: number, max: number): number {
  if (
    typeof v !== "number" || Number.isInteger(v) === false || v < min || v > max
  ) {
    throw new Error("must be a whole number from " + min + " to " + max);
  }
  return v;
}

function oneOf<T extends string>(v: unknown, choices: readonly T[]): T {
  const found = choices.find((choice) => choice === v);
  if (found === undefined) {
    throw new Error("must be one of " + choices.join(", "));
  }
  return found;
}

function list<T>(v: unknown, max: number, item: (v: unknown) => T): T[] {
  if (Array.isArray(v) === false || v.length > max) {
    throw new Error("must be a list of at most " + max);
  }
  return v.map((value: unknown) => item(value));
}

type Checks = Record<string, (v: unknown) => unknown>;

/** What fields returns: a value for each check, those of R always there. */
type Fields<C extends Checks, R extends keyof C> =
  & { [K in R]: ReturnType<C[K]> }
  & { [K in Exclude<keyof C, R>]?: ReturnType<C[K]> };

// an object with only the keys of checks, each checked; errors name the key
function fields<C extends Checks, R extends keyof C & string = never>(
  v: unknown,
  checks: C,
  required: readonly R[] = [],
): Fields<C, R> {
  if (isObject(v) === false) throw new Error("must be an object");
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const key of required) {
    if (Object.hasOwn(v, key) === false) errors.push(key + " is required");
  }
  for (const [key, value] of Object.entries(v)) {
    if (Object.hasOwn(checks, key) === false) {
      errors.push(key + " isn't a setting");
      continue;
    }
    try {
      out[key] = checks[key](value);
    } catch (e) {
      errors.push(key + ": " + Client_ErrorMessage(e));
    }
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
  // each key has its check's result, and the required ones are there
  return out as Fields<C, R>;
}

const CHECKS = {
  id: text,
  name: text,
  shortName: text,
  description: text,
  url: pageAddress,
  source: (v: unknown) => address(v, ["https:"]).href,
  contact,
  icon: (v: unknown) => fileName(v),
  shareImage: (v: unknown) => fileName(v),
  firstMap: (v: unknown) => {
    if (gameSettingsIsMapName(v) === false) {
      throw new Error(
        "must be a map's name of letters, digits and _, at most 32, without " +
          "maps/ or .bsp",
      );
    }
    return v;
  },
  players: (v: unknown) => {
    const players = fields(v, {
      default: (n) => whole(n, 1, GAME_SETTINGS_MAX_PLAYERS),
      max: (n) => whole(n, 1, GAME_SETTINGS_MAX_PLAYERS),
    });
    if (
      players.default !== undefined && players.max !== undefined &&
      players.default > players.max
    ) {
      throw new Error("default is over max");
    }
    return players;
  },
  rooms: (v: unknown) =>
    fields(v, {
      type: (t) => oneOf(t, GAME_SETTINGS_ROOM_TYPES),
      hide: (rows) =>
        list(
          rows,
          GAME_SETTINGS_ROOM_ROWS.length,
          (row) => oneOf(row, GAME_SETTINGS_ROOM_ROWS),
        ),
    }),
  lobby,
  style: (v: unknown) =>
    fields(v, {
      backdropWide: (n) => fileName(n, STYLE_IMAGES),
      backdropTall: (n) => fileName(n, STYLE_IMAGES),
      accent,
      font: (n) => fileName(n, STYLE_FONTS),
      loadingText: text,
    }),
  touch: (v: unknown) =>
    list(v, GAME_SETTINGS_TOUCH_BUTTONS, (button) =>
      fields(button, {
        label: (t) => {
          if (gameSettingsIsTouchLabel(t) === false) {
            throw new Error(
              "must be a line of text of at most " +
                GAME_SETTINGS_TOUCH_LABEL + " characters",
            );
          }
          return t;
        },
        impulse: (n) => whole(n, 1, GAME_SETTINGS_IMPULSE_MAX),
        stat: (n) => whole(n, 0, GAME_SETTINGS_STAT_MAX),
      }, ["label", "impulse"])),
} satisfies Checks;

const REQUIRED = ["id", "name", "description", "url"] as const;

/** A checked icaro.json. */
export type ClientGameSettings = Fields<
  typeof CHECKS,
  typeof REQUIRED[number]
>;

/** A game's look (icaro.json's style). */
export type GameStyle = NonNullable<ClientGameSettings["style"]>;

/**
 * The settings in json, an icaro.json for game, with addresses normalized.
 * Throws naming everything wrong with it: not JSON, a required setting
 * missing, one that isn't a setting, a bad value, or an id that isn't game.
 */
export function Client_GameSettings(
  json: string,
  game: string,
): ClientGameSettings {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error("not JSON: " + Client_ErrorMessage(e), { cause: e });
  }
  const settings = fields(parsed, CHECKS, REQUIRED);
  if (settings.id !== game) {
    throw new Error(
      "id is " + JSON.stringify(settings.id) + ", but the game is " + game,
    );
  }
  return settings;
}

/** A picture's size, in pixels. */
export interface PictureSize {
  width: number;
  height: number;
}

/** A PNG's size, from its header. Throws if it isn't one. */
export function Client_PngSize(bytes: Uint8Array): PictureSize {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    bytes.byteLength < 24 || signature.some((b, i) => bytes[i] !== b) ||
    String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR"
  ) {
    throw new Error("not a PNG");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, 24);
  const size = { width: view.getUint32(16), height: view.getUint32(20) };
  if (size.width === 0 || size.height === 0) throw new Error("an empty PNG");
  return size;
}

/** Throws unless bytes is a PNG fit to be a game's icon. */
export function Client_CheckIcon(bytes: Uint8Array): void {
  const { width, height } = Client_PngSize(bytes);
  if (width !== ICON_SIZE || height !== ICON_SIZE) {
    throw new Error(
      "an icon is " + ICON_SIZE + " pixels square, not " + width + "x" + height,
    );
  }
}

const isKeyOf = <T extends object>(
  table: T,
  key: PropertyKey,
): key is keyof T => Object.hasOwn(table, key);

const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

// for element text and for quoted attributes
const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => isKeyOf(ENTITIES, c) ? ENTITIES[c] : c);

// Replaces the one match of pattern (a global RegExp) with make(...groups);
// throws unless there is exactly one, so a changed page fails the build
// rather than keeping Icaro's text.
function replaceOne(
  page: string,
  pattern: RegExp,
  make: (...groups: string[]) => string,
): string {
  const [match, ...others] = page.matchAll(pattern);
  if (match === undefined || others.length > 0) {
    throw new Error("the built page has no single " + pattern.source);
  }
  const [found, ...groups] = match;
  return page.slice(0, match.index) + make(...groups) +
    page.slice(match.index + found.length);
}

// the value of attribute in the one tag that starts with start
function setAttribute(
  page: string,
  start: string,
  attribute: string,
  value: string,
): string {
  return replaceOne(
    page,
    new RegExp("(" + start + "[^>]*? " + attribute + '=")[^"]*(")', "g"),
    (before, after) => before + escape(value) + after,
  );
}

/**
 * The built index.html with the game's title, description, address, share card
 * and icons, its name and lobby for the engine, and without Icaro's launch
 * images. share is the share picture's size, or null for none; icon whether
 * the game has one. With neither, the card has no picture; without an icon,
 * Icaro's mark stays. style is the game's Client_StylePlan, or null for
 * Icaro's look.
 */
export function Client_SettingsPage(
  page: string,
  settings: ClientGameSettings,
  { icon, share, style = null }: {
    icon: boolean;
    share: PictureSize | null;
    style?: StylePlan | null;
  },
): string {
  const { name, description, url } = settings;
  let out = replaceOne(
    page,
    /<title>[^<]*<\/title>/g,
    () => "<title>" + escape(name) + "</title>",
  );
  const meta = (key: string, value: string) => {
    out = setAttribute(out, "<meta " + key + '"', "content", value);
  };
  const forEngine: [string, string][] = [[PAGE_NAME_META, name]];
  if (settings.lobby !== undefined) {
    // as ?server= writes it, so a link to it isn't asked about
    forEngine.push([PAGE_LOBBY_META, settings.lobby.replace(/\/lobby$/, "")]);
  }
  // a game for one player offers no rooms (page_settings.ts pageHasRooms)
  if (settings.players?.max === 1) forEngine.push([PAGE_SOLO_META, "1"]);
  out = Client_ReplaceOnce(
    out,
    "</head>",
    forEngine.map(([key, value]) =>
      '<meta name="' + key + '" content="' + escape(value) + '">\n'
    ).join("") + "</head>",
    "index.html has no single </head>",
  );
  meta('name="description', description);
  meta('property="og:url', url);
  meta('property="og:title', name);
  meta('property="og:description', description);
  meta(
    'name="apple-mobile-web-app-title',
    settings.shortName ?? name,
  );
  out = setAttribute(out, '<link rel="canonical"', "href", url);

  const picture = share ??
    (icon ? { width: ICON_SIZE, height: ICON_SIZE } : null);
  if (picture === null) {
    for (const key of ["", ":type", ":width", ":height", ":alt"]) {
      out = replaceOne(
        out,
        new RegExp('[ \\t]*<meta property="og:image' + key + '"[^>]*>\\n', "g"),
        () => "",
      );
    }
  } else {
    const path = share === null ? CLIENT_GAME_ICON : CLIENT_GAME_SHARE;
    meta('property="og:image', new URL(path, url).href);
    meta('property="og:image:type', "image/png");
    meta('property="og:image:width', String(picture.width));
    meta('property="og:image:height', String(picture.height));
    meta('property="og:image:alt', name);
    meta(
      'name="twitter:card',
      picture.width > picture.height ? "summary_large_image" : "summary",
    );
  }

  out = replaceOne(
    out,
    /[ \t]*<!-- splash:[\s\S]*?<!-- \/splash -->\n/g,
    () => "",
  );
  out = replaceOne(
    out,
    /(<p class="loading-name">)[^<]*(<\/p>)/g,
    (before, after) => before + escape(name) + after,
  );
  out = replaceOne(
    out,
    /(<p class="loading-line">)[^<]*(<\/p>)/g,
    (before, after) =>
      before + escape(settings.style?.loadingText ?? description) + after,
  );
  if (style !== null) out = applyStyle(out, style);
  if (icon === false) return out;

  out = replaceOne(
    out,
    /<link rel="icon"[^>]*>/g,
    () => '<link rel="icon" type="image/png" href="' + CLIENT_GAME_ICON + '">',
  );
  out = setAttribute(
    out,
    '<link rel="apple-touch-icon"',
    "href",
    CLIENT_GAME_ICON,
  );
  return replaceOne(
    out,
    /<svg class="loading-mark"[\s\S]*?<\/svg>/g,
    () => '<img class="loading-mark" src="' + CLIENT_GAME_ICON + '" alt="">',
  );
}

/** manifest.webmanifest's text for the installed app of a game. */
export function Client_SettingsManifest(
  json: string,
  settings: ClientGameSettings,
  { icon }: { icon: boolean },
): string {
  const manifest: Record<string, unknown> = JSON.parse(json);
  manifest.name = settings.name;
  manifest.short_name = settings.shortName ?? settings.name;
  manifest.description = settings.description;
  if (icon) {
    // not "maskable": nothing says the game's icon has room to be cropped
    manifest.icons = [{
      src: CLIENT_GAME_ICON,
      sizes: ICON_SIZE + "x" + ICON_SIZE,
      type: "image/png",
      purpose: "any",
    }];
  }
  return JSON.stringify(manifest, null, 2) + "\n";
}

/**
 * privacy/index.html naming the game, with its contact in place of Icaro's, or
 * with no contact section when it gives none.
 */
export function Client_SettingsPrivacy(
  page: string,
  settings: ClientGameSettings,
): string {
  const name = escape(settings.name);
  let section = "";
  if (settings.contact !== undefined) {
    const href = escape(settings.contact);
    const label = escape(settings.contact.replace(/^mailto:/, ""));
    section = "<h2>Contact</h2>\n\t<p>For questions about privacy on this " +
      "site, " + (settings.contact.startsWith("mailto:") ? "write to" : "see") +
      '\n\t\t<a href="' + href + '" rel="noopener">' + label + "</a>.</p>\n";
  }
  // Icaro's contact out first, then its name, then the game's contact in: a
  // contact or name holding "Icaro" is left as written
  const marker = "<!-- contact -->";
  const without = replaceOne(
    page,
    /<h2>Contact<\/h2>[\s\S]*?<\/p>\n/g,
    () => marker,
  );
  return Client_ReplaceOnce(
    without.split(/\bIcaro\b/).join(name),
    marker,
    section,
    "privacy/index.html has a " + marker + " of its own",
  );
}

/**
 * sw.js precaching a game's own icon, backdrops and font in place of the
 * Icaro files they replace. style is the game's Client_StylePlan, or null.
 */
export function Client_SettingsServiceWorker(
  sw: string,
  { icon, style = null }: { icon: boolean; style?: StylePlan | null },
): string {
  const swap = (out: string, path: string, paths: string[]) =>
    Client_ReplaceOnce(
      out,
      '  "' + path + '",\n',
      paths.map((p) => '  "' + p + '",\n').join(""),
      "sw.js doesn't precache " + path + " once",
    );
  let out = sw;
  if (icon) {
    for (const path of CLIENT_ICARO_ICONS) out = swap(out, path, []);
  }
  if (style !== null && style.backdrop !== null) {
    const { wide, tall } = style.backdrop;
    // the Game data page shows the same backdrop, so neither of Icaro's is used
    out = swap(out, ICARO_BACKDROPS[0], [
      ...new Set([wide, tall]),
    ]);
    out = swap(out, ICARO_BACKDROPS[1], []);
  }
  if (style !== null && style.font !== null) {
    out = swap(out, ICARO_FONT, [style.font.path]);
  }
  return out;
}

// What each file of a game's style must start with, by extension: a name that
// says .png is no proof, and the page serves the file under its own name
const STYLE_MAGIC: Record<string, number[][] | undefined> = {
  png: [[137, 80, 78, 71, 13, 10, 26, 10]],
  jpg: [[0xff, 0xd8, 0xff]],
  woff2: [[0x77, 0x4f, 0x46, 0x32]],
  woff: [[0x77, 0x4f, 0x46, 0x46]],
  ttf: [[0, 1, 0, 0], [0x74, 0x72, 0x75, 0x65]],
  otf: [[0x4f, 0x54, 0x54, 0x4f]],
};

// how the page names each font: its MIME type, and its @font-face format()
const FONT_KINDS = {
  woff2: { type: "font/woff2", format: "woff2" },
  woff: { type: "font/woff", format: "woff" },
  ttf: { type: "font/ttf", format: "truetype" },
  otf: { type: "font/otf", format: "opentype" },
} as const;

const styleExt = (name: string) =>
  name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/** Throws unless bytes begin as a file called name (by its extension) does. */
export function Client_CheckStyleFile(
  name: string,
  bytes: Uint8Array,
): void {
  const ext = styleExt(name);
  const heads = STYLE_MAGIC[ext];
  if (
    heads === undefined ||
    heads.some((head) => head.every((b, i) => bytes[i] === b)) === false
  ) {
    throw new Error("isn't a ." + ext + " file, whatever its name says");
  }
}

/** The bytes of each file a style can name, or null if it doesn't name one. */
export interface StyleFiles {
  backdropWide: Uint8Array<ArrayBuffer> | null;
  backdropTall: Uint8Array<ArrayBuffer> | null;
  font: Uint8Array<ArrayBuffer> | null;
}

/** Where a style's files go in a built client, and how the page names them. */
export interface StylePlan {
  files: [path: string, bytes: Uint8Array<ArrayBuffer>][];
  /** the pictures' paths; given one, it is both */
  backdrop: { wide: string; tall: string } | null;
  font:
    | { path: string } & (typeof FONT_KINDS)[keyof typeof FONT_KINDS]
    | null;
  accent: string | null;
  loadingText: string | null;
}

/**
 * The plan for a game's style, given the bytes of the files it names. A game's
 * file names never reach the page: the paths are fixed, with a checked
 * extension.
 */
export function Client_StylePlan(
  style: GameStyle,
  files: StyleFiles,
): StylePlan {
  const plan: StylePlan = {
    files: [],
    backdrop: null,
    font: null,
    accent: style.accent ?? null,
    loadingText: style.loadingText ?? null,
  };
  const put = (
    path: string,
    name: string,
    bytes: Uint8Array<ArrayBuffer> | null,
  ) => {
    if (bytes === null) throw new Error("no bytes for " + name);
    plan.files.push([path, bytes]);
    return path;
  };
  const picture = (
    side: "wide" | "tall",
    name: string | undefined,
    bytes: Uint8Array<ArrayBuffer> | null,
  ) =>
    name === undefined ? null : put(
      "static/game-backdrop-" + side + "." + styleExt(name),
      name,
      bytes,
    );
  const wide = picture("wide", style.backdropWide, files.backdropWide);
  const tall = picture("tall", style.backdropTall, files.backdropTall);
  if (wide !== null) plan.backdrop = { wide, tall: tall ?? wide };
  else if (tall !== null) plan.backdrop = { wide: tall, tall };
  if (style.font !== undefined) {
    const ext = styleExt(style.font);
    if (isKeyOf(FONT_KINDS, ext) === false) {
      throw new Error(style.font + " is no font");
    }
    plan.font = {
      path: put("static/game-font." + ext, style.font, files.font),
      ...FONT_KINDS[ext],
    };
  }
  return plan;
}

// the colour's relative luminance, as WCAG 2 has it
function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The contrast ratio of an accent (#rrggbb) against the launcher's background. */
export function Client_AccentContrast(hex: string): number {
  const part = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  const rgb: Rgb = [part(1), part(3), part(5)];
  const [hi, lo] = [luminance(rgb), luminance(LAUNCHER_BACKGROUND)].sort((
    a,
    b,
  ) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/** What a build should warn about in the settings, which are still valid. */
export function Client_StyleWarnings(
  settings: Pick<ClientGameSettings, "style">,
): string[] {
  const accent = settings.style?.accent;
  if (accent === undefined) return [];
  const ratio = Client_AccentContrast(accent);
  if (ratio >= ACCENT_CONTRAST_MIN) return [];
  return [
    "style.accent " + accent + " has a contrast of " + ratio.toFixed(1) +
    ":1 against the launcher's dark background, under " + ACCENT_CONTRAST_MIN +
    ":1: its text may be hard to read",
  ];
}

// The one <style> block with what the game sets, as custom properties that
// page_ui.ts and index.html read with Icaro's values as fallbacks, so the
// launcher's markup and CSS can change without breaking a game. Only plan's
// checked paths and colour are written. A url() here is relative to the page,
// as the CSS that reads it is, in this page and in a folder on itch.io's CDN.
function styleBlock(plan: StylePlan): string {
  const rules: string[] = [];
  if (plan.accent !== null) {
    rules.push(
      "--g-accent: " + plan.accent + ";",
      "--g-fill: linear-gradient(" + plan.accent + ", " + plan.accent + ");",
    );
  }
  // a game's own picture and font are not pixel art
  if (plan.font !== null) rules.push("--g-smooth: auto;");
  const media: string[] = [];
  if (plan.backdrop !== null) {
    const { wide, tall } = plan.backdrop;
    rules.push('--g-still: url("' + wide + '");', "--g-render: auto;");
    if (tall !== wide) {
      media.push(
        '@media (orientation: portrait) {\n\t\t\t:root { --g-still: url("' +
          tall + '"); }\n\t\t}',
      );
    }
  }
  if (rules.length === 0) return "";
  return '<style id="game-style">\n\t\t:root { ' + rules.join(" ") + " }\n" +
    media.map((m) => "\t\t" + m + "\n").join("") + "\t</style>\n";
}

// the game's look in the built page: its properties, and its font in place of
// Icaro's (a font's src can't be a custom property). Vite minifies the page's
// CSS, so the rule is matched as it is written there too.
function applyStyle(page: string, plan: StylePlan): string {
  let out = page;
  const block = styleBlock(plan);
  if (block !== "") {
    out = Client_ReplaceOnce(
      out,
      "</head>",
      block + "</head>",
      "index.html has no single </head>",
    );
  }
  const { font } = plan;
  if (font === null) return out;
  out = replaceOne(
    out,
    /<link rel="preload" href="static\/icaro\.woff" as="font" type="font\/woff" crossorigin>/g,
    () =>
      '<link rel="preload" href="' + font.path + '" as="font" type="' +
      font.type + '" crossorigin>',
  );
  return replaceOne(
    out,
    /src:\s*url\("?static\/icaro\.woff"?\)\s*format\("woff"\);?/g,
    () => 'src: url("' + font.path + '") format("' + font.format + '");',
  );
}
