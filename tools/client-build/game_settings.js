// A game's settings, icaro.json (docs/design/shipping-a-game.md): checked
// whole, and the page's half applied to the files of a built client, which
// join.js writes. The page also carries name and lobby for the engine
// (src/platform/page_settings.ts), and the file goes into the game's last pak
// for the rest (src/platform/game_settings.ts). Some settings are checked so that a typing
// mistake shows, but nothing reads them yet (CLIENT_SETTINGS_UNUSED). Every value is
// untrusted: only the functions here put one into a page. All are pure.

import { Client_ReplaceOnce } from "./bundle.js";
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

const ICON_SIZE = 512;

const isObject = (v) =>
  v !== null && typeof v === "object" && Array.isArray(v) === false;

// Each check returns the value to keep, or throws what is wrong with it

function text(v) {
  // deno-lint-ignore no-control-regex
  if (typeof v !== "string" || v.trim() === "" || /[\x00-\x1f\x7f]/.test(v)) {
    throw new Error("must be a line of text");
  }
  return v;
}

function address(v, protocols) {
  let url = null;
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
function pageAddress(v) {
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
function lobby(v) {
  const href = sysParseLobbyURL(address(v, ["wss:"]).href);
  if (href === null || href.endsWith("/lobby") === false) {
    throw new Error(
      "must be a lobby's address ending in /lobby, with no user name, ? or #",
    );
  }
  return href;
}

function contact(v) {
  const url = address(v, ["https:", "mailto:"]);
  if (url.protocol === "mailto:" && url.pathname === "") {
    throw new Error("mailto: needs an address");
  }
  return url.href;
}

function fileName(v) {
  // deno-lint-ignore no-control-regex
  if (typeof v !== "string" || /^[^/\\\x00]+\.png$/i.test(v) === false) {
    throw new Error("must name a .png file beside " + CLIENT_SETTINGS_FILE);
  }
  return v;
}

function count(v, max) {
  if (Number.isInteger(v) === false || v < 1 || v > max) {
    throw new Error("must be a whole number from 1 to " + max);
  }
  return v;
}

function oneOf(v, choices) {
  if (choices.includes(v) === false) {
    throw new Error("must be one of " + choices.join(", "));
  }
  return v;
}

function list(v, max, item) {
  if (Array.isArray(v) === false || v.length > max) {
    throw new Error("must be a list of at most " + max);
  }
  return v.map(item);
}

// an object with only the keys of checks, each checked; errors name the key
function fields(v, checks, required = []) {
  if (isObject(v) === false) throw new Error("must be an object");
  const out = {};
  const errors = [];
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
      errors.push(key + ": " + e.message);
    }
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
  return out;
}

const CHECKS = {
  id: text,
  name: text,
  shortName: text,
  description: text,
  url: pageAddress,
  source: (v) => address(v, ["https:"]).href,
  contact,
  icon: fileName,
  shareImage: fileName,
  firstMap: (v) => {
    if (gameSettingsIsMapName(v) === false) {
      throw new Error(
        "must be a map's name of letters, digits and _, at most 32, without " +
          "maps/ or .bsp",
      );
    }
    return v;
  },
  players: (v) => {
    const players = fields(v, {
      default: (n) => count(n, GAME_SETTINGS_MAX_PLAYERS),
      max: (n) => count(n, GAME_SETTINGS_MAX_PLAYERS),
    });
    if (players.default > players.max) {
      throw new Error("default is over max");
    }
    return players;
  },
  rooms: (v) =>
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
  touch: (v) =>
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
        impulse: (n) => count(n, GAME_SETTINGS_IMPULSE_MAX),
        stat: (n) => {
          if (
            Number.isInteger(n) === false || n < 0 || n > GAME_SETTINGS_STAT_MAX
          ) {
            throw new Error(
              "must be a whole number from 0 to " + GAME_SETTINGS_STAT_MAX,
            );
          }
          return n;
        },
      }, ["label", "impulse"])),
};

/**
 * The settings in json, an icaro.json for game, with addresses normalized.
 * Throws naming everything wrong with it: not JSON, a required setting
 * missing, one that isn't a setting, a bad value, or an id that isn't game.
 */
export function Client_GameSettings(json, game) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error("not JSON: " + e.message);
  }
  const settings = fields(parsed, CHECKS, ["id", "name", "description", "url"]);
  if (settings.id !== game) {
    throw new Error(
      "id is " + JSON.stringify(settings.id) + ", but the game is " + game,
    );
  }
  return settings;
}

/** A PNG's { width, height }, from its header. Throws if it isn't one. */
export function Client_PngSize(bytes) {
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
export function Client_CheckIcon(bytes) {
  const { width, height } = Client_PngSize(bytes);
  if (width !== ICON_SIZE || height !== ICON_SIZE) {
    throw new Error(
      "an icon is " + ICON_SIZE + " pixels square, not " + width + "x" + height,
    );
  }
}

const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

// for element text and for quoted attributes
const escape = (s) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]);

// Replaces the one match of pattern (a global RegExp) with make(...groups);
// throws unless there is exactly one, so a changed page fails the build
// rather than keeping Icaro's text. A function's result is taken as it is, so
// a $ in a value stays a $.
function replaceOne(page, pattern, make) {
  if ([...page.matchAll(pattern)].length !== 1) {
    throw new Error("the built page has no single " + pattern.source);
  }
  return page.replace(pattern, (_, ...groups) => make(...groups));
}

// the value of attribute in the one tag that starts with start
function setAttribute(page, start, attribute, value) {
  return replaceOne(
    page,
    new RegExp("(" + start + "[^>]*? " + attribute + '=")[^"]*(")', "g"),
    (before, after) => before + escape(value) + after,
  );
}

/**
 * The built index.html with the game's title, description, address, share card
 * and icons, its name and lobby for the engine, and without Icaro's launch
 * images. share is the share picture's {
 * width, height }, or null for none; icon whether the game has one. With
 * neither, the card has no picture; without an icon, Icaro's mark stays.
 */
export function Client_SettingsPage(page, settings, { icon, share }) {
  const { name, description, url } = settings;
  let out = replaceOne(
    page,
    /<title>[^<]*<\/title>/g,
    () => "<title>" + escape(name) + "</title>",
  );
  const meta = (key, value) => {
    out = setAttribute(out, "<meta " + key + '"', "content", value);
  };
  const forEngine = [[PAGE_NAME_META, name]];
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
    (before, after) => before + escape(description) + after,
  );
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
export function Client_SettingsManifest(json, settings, { icon }) {
  const manifest = JSON.parse(json);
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
export function Client_SettingsPrivacy(page, settings) {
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

/** sw.js precaching only the icon of Icaro's that a game's icon replaces. */
export function Client_SettingsServiceWorker(sw, { icon }) {
  if (icon === false) return sw;
  return CLIENT_ICARO_ICONS.reduce(
    (out, path) =>
      Client_ReplaceOnce(
        out,
        '  "' + path + '",\n',
        "",
        "sw.js doesn't precache " + path + " once",
      ),
    sw,
  );
}
