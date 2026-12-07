/**
 * 2021 rerelease localization (`LocalizationStore`, `defaultLocalization`,
 * `LOC_*` facade, and `UTF8_ToQuake` transliteration).
 *
 * Origin: Ironwail Quake/common.c
 *
 * @module
 */

import { Sys_GetPreferredLanguages } from "../platform/sys.ts";
import { Con_DPrintf, Con_Printf, type PrintFn } from "./common/con_print.ts";
import { q_isspace } from "./common/parse.ts";
import { Cvar_RegisterVariable, cvar_t } from "./console/cvar.ts";
import { COM_LoadFile } from "./pak.ts";
import { unicode_translit_src } from "./unicode_translit.ts";

const QCHAR_BOX = 11;

// Quake character set to Unicode (Ironwail common.c qchar_to_unicode)
const qcharToUnicode = new Uint32Array([
  0x00B7,
  0x0000,
  0x0000,
  0x0000,
  0x0000,
  0x00B7,
  0x0000,
  0x0000,
  0x0000,
  0x0000,
  0x000A,
  0x25A0,
  0x0020,
  0x25B6,
  0x00B7,
  0x00B7, // 0
  0x301A,
  0x301B,
  0x0030,
  0x0031,
  0x0032,
  0x0033,
  0x0034,
  0x0035,
  0x0036,
  0x0037,
  0x0038,
  0x0039,
  0x00B7,
  0x002D,
  0x002D,
  0x002D, // 1
  0x0020,
  0x0021,
  0x0022,
  0x0023,
  0x0024,
  0x0025,
  0x0026,
  0x0027,
  0x0028,
  0x0029,
  0x002A,
  0x002B,
  0x002C,
  0x002D,
  0x002E,
  0x002F, // 2
  0x0030,
  0x0031,
  0x0032,
  0x0033,
  0x0034,
  0x0035,
  0x0036,
  0x0037,
  0x0038,
  0x0039,
  0x003A,
  0x003B,
  0x003C,
  0x003D,
  0x003E,
  0x003F, // 3
  0x0040,
  0x0041,
  0x0042,
  0x0043,
  0x0044,
  0x0045,
  0x0046,
  0x0047,
  0x0048,
  0x0049,
  0x004A,
  0x004B,
  0x004C,
  0x004D,
  0x004E,
  0x004F, // 4
  0x0050,
  0x0051,
  0x0052,
  0x0053,
  0x0054,
  0x0055,
  0x0056,
  0x0057,
  0x0058,
  0x0059,
  0x005A,
  0x005B,
  0x005C,
  0x005D,
  0x005E,
  0x005F, // 5
  0x0060,
  0x0061,
  0x0062,
  0x0063,
  0x0064,
  0x0065,
  0x0066,
  0x0067,
  0x0068,
  0x0069,
  0x006A,
  0x006B,
  0x006C,
  0x006D,
  0x006E,
  0x006F, // 6
  0x0070,
  0x0071,
  0x0072,
  0x0073,
  0x0074,
  0x0075,
  0x0076,
  0x0077,
  0x0078,
  0x0079,
  0x007A,
  0x007B,
  0x007C,
  0x007D,
  0x007E,
  0x2190, // 7
  0x002D,
  0x002D,
  0x002D,
  0x002D,
  0x0000,
  0x2022,
  0x0000,
  0x0000,
  0x0000,
  0x0000,
  0x000A,
  0x25A0,
  0x0020,
  0x25B6,
  0x2022,
  0x2022, // 8
  0x301A,
  0x301B,
  0x0030,
  0x0031,
  0x0032,
  0x0033,
  0x0034,
  0x0035,
  0x0036,
  0x0037,
  0x0038,
  0x0039,
  0x2022,
  0x002D,
  0x002D,
  0x002D, // 9
  0x0020,
  0x0021,
  0x0022,
  0x0023,
  0x0024,
  0x0025,
  0x0026,
  0x0027,
  0x0028,
  0x0029,
  0x002A,
  0x002B,
  0x002C,
  0x002D,
  0x002E,
  0x002F, // 10
  0x0030,
  0x0031,
  0x0032,
  0x0033,
  0x0034,
  0x0035,
  0x0036,
  0x0037,
  0x0038,
  0x0039,
  0x003A,
  0x003B,
  0x003C,
  0x003D,
  0x003E,
  0x003F, // 11
  0x0040,
  0x0041,
  0x0042,
  0x0043,
  0x0044,
  0x0045,
  0x0046,
  0x0047,
  0x0048,
  0x0049,
  0x004A,
  0x004B,
  0x004C,
  0x004D,
  0x004E,
  0x004F, // 12
  0x0050,
  0x0051,
  0x0052,
  0x0053,
  0x0054,
  0x0055,
  0x0056,
  0x0057,
  0x0058,
  0x0059,
  0x005A,
  0x005B,
  0x005C,
  0x005D,
  0x005E,
  0x005F, // 13
  0x0060,
  0x0061,
  0x0062,
  0x0063,
  0x0064,
  0x0065,
  0x0066,
  0x0067,
  0x0068,
  0x0069,
  0x006A,
  0x006B,
  0x006C,
  0x006D,
  0x006E,
  0x006F, // 14
  0x0070,
  0x0071,
  0x0072,
  0x0073,
  0x0074,
  0x0075,
  0x0076,
  0x0077,
  0x0078,
  0x0079,
  0x007A,
  0x007B,
  0x007C,
  0x007D,
  0x007E,
  0x2190, // 15
]);

let unicodeTranslit: Uint8Array | null = null;

/** Transliterates a UTF-8 string to Quake's 8-bit character encoding. */
export function UTF8_ToQuake(src: string): string {
  if (unicodeTranslit === null) {
    unicodeTranslit = new Uint8Array(65536 * 2);

    for (let i = 0; i < unicode_translit_src.length; i++) {
      const code = unicode_translit_src[i][0];
      const remap = unicode_translit_src[i][1];
      unicodeTranslit[code * 2] = remap.charCodeAt(0);
      unicodeTranslit[code * 2 + 1] = remap.length > 1 ?
        remap.charCodeAt(1) :
        0;
    }

    for (let i = qcharToUnicode.length - 1; i > 0; i--) {
      const cp = qcharToUnicode[i];
      if (cp >= 128 && cp < 65536) {
        unicodeTranslit[cp * 2] = i;
        unicodeTranslit[cp * 2 + 1] = 0;
      }
    }

    for (let i = 0; i < 128; i++) {
      unicodeTranslit[i * 2] = i;
      unicodeTranslit[i * 2 + 1] = 0;
    }

    for (let i = 0; i < 65536; i++) {
      if (unicodeTranslit[i * 2] === 0) {
        unicodeTranslit[i * 2] = QCHAR_BOX;
        unicodeTranslit[i * 2 + 1] = 0;
      }
    }
  }

  let dst = "";
  for (const ch of src) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp < 65536) {
      dst += String.fromCharCode(unicodeTranslit[cp * 2]);
      const c1 = unicodeTranslit[cp * 2 + 1];
      if (c1 !== 0) dst += String.fromCharCode(c1);
    } else {
      dst += String.fromCharCode(QCHAR_BOX);
    }
  }

  return dst;
}

const knownLanguages: ReadonlyMap<string, string> = new Map([
  ["en", "english"],
  ["fr", "french"],
  ["de", "german"],
  ["it", "italian"],
  ["es", "spanish"],
]);

const locDecoder = new TextDecoder("utf-8");

interface ArgParseScratch {
  arg: number;
  end: number;
}

function isBlank(c: number): boolean {
  return c === 0x20 || c === 0x09;
}

function parseArg(str: string, pos: number, out: ArgParseScratch): boolean {
  if (str.charCodeAt(pos) !== 0x7B) {
    out.arg = -1;
    out.end = pos;
    return false;
  }
  let p = pos + 1;

  let arg = 0;
  let c = str.charCodeAt(p);
  while (c >= 0x30 && c <= 0x39) {
    arg = arg * 10 + c - 0x30;
    c = str.charCodeAt(++p);
  }

  if (c !== 0x7D) {
    out.arg = -1;
    out.end = pos;
    return false;
  }
  out.arg = arg;
  out.end = p + 1;
  return true;
}

/** File loader hook returning UTF-8 localization bytes or `null` if absent. */
export type LocFileLoader = (
  file: string,
) => ArrayBuffer | Uint8Array | null;

/** Optional dependency hooks for an isolated `LocalizationStore` instance. */
export interface LocalizationStoreOptions {
  /** Reads a localization file by virtual path (defaults to `COM_LoadFile`). */
  loadFile?: LocFileLoader;
  /** Returns preferred BCP-47 language tags in priority order (defaults to `Sys_GetPreferredLanguages`). */
  preferredLanguages?: () => readonly string[];
  /** Prints normal console messages (defaults to `Con_Printf`). */
  conPrintf?: PrintFn;
  /** Prints developer console messages (defaults to `Con_DPrintf`). */
  conDPrintf?: PrintFn;
  /** Registers the `"language"` cvar on `init` (defaults to `null` for isolated instances). */
  registerCvar?: ((variable: cvar_t) => void) | null;
  /** Pre-created `"language"` cvar to bind instead of creating one on `init`. */
  languageCvar?: cvar_t | null;
}

/**
 * Instantiable 2021 rerelease localization table (`Ironwail Quake/common.c`).
 * Holds its own string map, active language, and parser scratch so tests can
 * run isolated instances without touching global state, `pak`, or `navigator`.
 */
export class LocalizationStore {
  readonly #entries = new Map<string, string>();
  readonly #argScratch: ArgParseScratch = { arg: 0, end: 0 };
  readonly #loadFile: LocFileLoader;
  readonly #preferredLanguages: () => readonly string[];
  readonly #conPrintf: PrintFn;
  readonly #conDPrintf: PrintFn;
  readonly #registerCvar: ((variable: cvar_t) => void) | null;
  #languageVar: cvar_t | null;
  #userLang = "english";
  #initialized = false;
  #cvarString: string | null = null;

  /** Creates a `LocalizationStore` with optional injected file, language, and print hooks. */
  constructor(options: LocalizationStoreOptions = {}) {
    this.#loadFile = options.loadFile !== undefined ?
      options.loadFile :
      COM_LoadFile;
    this.#preferredLanguages = options.preferredLanguages !== undefined ?
      options.preferredLanguages :
      Sys_GetPreferredLanguages;
    this.#conPrintf = options.conPrintf !== undefined ?
      options.conPrintf :
      Con_Printf;
    this.#conDPrintf = options.conDPrintf !== undefined ?
      options.conDPrintf :
      Con_DPrintf;
    this.#registerCvar = options.registerCvar !== undefined ?
      options.registerCvar :
      null;
    this.#languageVar = options.languageCvar !== undefined ?
      options.languageCvar :
      null;
  }

  /** Returns the `"language"` cvar owned by this store, or `null` before `init`. */
  get languageCvar(): cvar_t | null {
    return this.#languageVar;
  }

  /** Returns the currently resolved Quake language name (e.g. `"english"`). */
  get currentLanguage(): string {
    return this.#userLang;
  }

  /** Returns the number of loaded localization entries. */
  get size(): number {
    return this.#entries.size;
  }

  /** Clears existing localization entries and loads strings from `file`. */
  loadFile(file: string | null): boolean {
    this.#entries.clear();
    return this.#parseFile(file, this.#entries);
  }

  /** Merges mod localization overrides from `file` into the loaded table. */
  loadModFile(file: string | null): boolean {
    const modEntries = new Map<string, string>();
    if (!this.#parseFile(file, modEntries)) {
      return false;
    }
    for (const [key, value] of modEntries) {
      this.#entries.set(key, value);
    }
    return true;
  }

  #parseFile(
    file: string | null,
    entries: Map<string, string>,
  ): boolean {
    if (file === null || file === "") {
      return false;
    }

    const buf = this.#loadFile(file);
    if (buf === null) {
      this.#conDPrintf("Couldn't load '%s'\n", file);
      return false;
    }

    const text = locDecoder.decode(buf);
    const len = text.length;
    let numentries = 0;
    let lineno = 0;
    let cursor = 0;

    while (cursor < len) {
      lineno++;

      while (cursor < len && isBlank(text.charCodeAt(cursor))) {
        cursor++;
      }

      const line = cursor;
      let equals = -1;
      while (cursor < len && text.charCodeAt(cursor) !== 0x0A) {
        if (text.charCodeAt(cursor) === 0x3D && equals < 0) {
          equals = cursor;
        }
        cursor++;
      }

      if (text.charCodeAt(line) === 0x2F) {
        if (text.charCodeAt(line + 1) !== 0x2F) {
          this.#conDPrintf(
            "LOC_LoadFile: malformed comment on line %d\n",
            lineno,
          );
        }
      } else if (equals >= 0) {
        let keyEnd = equals;
        while (keyEnd !== line && q_isspace(text.charCodeAt(keyEnd - 1))) {
          keyEnd--;
        }
        const key = text.substring(line, keyEnd);

        let value = equals + 1;
        while (value !== cursor && q_isspace(text.charCodeAt(value))) {
          value++;
        }

        const leadingQuote = value !== cursor &&
          text.charCodeAt(value) === 0x22;
        let trailingQuote = false;
        if (leadingQuote) value++;

        let out = "";
        let src = value;
        while (src !== cursor) {
          const c = text[src];
          if (c === "\\" && src + 1 !== cursor) {
            const e = text[src + 1];
            src += 2;
            switch (e) {
              case "n":
                out += "\n";
                break;
              case "t":
                out += "\t";
                break;
              case "v":
                out += "\v";
                break;
              case "b":
                out += "\b";
                break;
              case "f":
                out += "\f";
                break;

              case '"':
              case "'":
                out += e;
                break;

              default:
                this.#conPrintf(
                  "LOC_LoadFile: unrecognized escape sequence \\%s on line %d\n",
                  e,
                  lineno,
                );
                out += e;
                break;
            }

            continue;
          }

          if (c === '"') {
            trailingQuote = true;
            break;
          }

          out += c;
          src++;
        }

        if (!trailingQuote) {
          let end = out.length;
          while (end > 0 && q_isspace(out.charCodeAt(end - 1))) {
            end--;
          }
          out = out.substring(0, end);
        }

        numentries++;
        if (!entries.has(key)) {
          entries.set(key, UTF8_ToQuake(out));
        }
      }

      cursor++;
    }

    if (numentries === 0) {
      this.#conPrintf("No localized strings in file '%s'\n", file);
      return false;
    }

    this.#conPrintf("Loaded %d strings from '%s'\n", numentries, file);

    return true;
  }

  /** Loads the active language's localization table, falling back to English. */
  load(): void {
    let lang = this.#userLang;
    if (
      !this.loadFile("localization/loc_" + lang + ".txt") && lang !== "english"
    ) {
      lang = "english";
      this.loadFile("localization/loc_english.txt");
    }

    this.loadModFile("localization/loc_" + lang + "_mod.txt");
  }

  /** Detects the preferred Quake language name from system/browser preferences. */
  getSystemLanguage(): string {
    const langs = this.#preferredLanguages();
    if (!Array.isArray(langs) || langs.length === 0) {
      return "english";
    }

    for (const pref of langs) {
      const code = String(pref).split("-")[0].toLowerCase();
      const matched = knownLanguages.get(code);
      if (matched !== undefined) {
        return matched;
      }
    }

    return "english";
  }

  /** Updates the active language from the `"language"` cvar and reloads strings. */
  languageChanged(): void {
    if (this.#languageVar === null) return;
    this.#cvarString = this.#languageVar.string;
    if (this.#languageVar.string.toLowerCase() === "auto") {
      this.#userLang = this.getSystemLanguage();
    } else {
      this.#userLang = this.#languageVar.string;
    }
    this.load();
  }

  #checkLanguage(): void {
    if (
      this.#initialized && this.#languageVar !== null &&
      this.#languageVar.string !== this.#cvarString
    ) {
      this.languageChanged();
    }
  }

  /** Registers the `"language"` cvar (if configured) and loads the initial localization table. */
  init(): void {
    if (this.#languageVar === null) {
      this.#languageVar = new cvar_t("language", "auto", true);
      if (this.#registerCvar !== null) {
        this.#registerCvar(this.#languageVar);
      }
    }

    this.#initialized = true;
    this.languageChanged();
  }

  /** Clears loaded localization entries and resets initialization state. */
  shutdown(): void {
    this.#entries.clear();
    this.#initialized = false;
    this.#cvarString = null;
  }

  /** Looks up a `$key` localization entry, returning `null` if absent. */
  getRawString(key: string | null): string | null {
    this.#checkLanguage();

    if (
      this.#entries.size === 0 || key === null || key.length === 0 ||
      key.charCodeAt(0) !== 0x24
    ) {
      return null;
    }

    const value = this.#entries.get(key.substring(1));
    return value !== undefined ? value : null;
  }

  /** Looks up a `$key` localization entry, falling back to `key` if absent. */
  getString(key: string): string {
    const value = this.getRawString(key);
    return value !== null ? value : key;
  }

  /** Returns true if `str` contains `{n}` localization placeholders while entries are loaded. */
  hasPlaceholders(str: string): boolean {
    this.#checkLanguage();

    if (this.#entries.size === 0) {
      return false;
    }
    for (let i = 0; i < str.length; i++) {
      if (parseArg(str, i, this.#argScratch)) {
        return true;
      }
    }

    return false;
  }

  /** Formats `format` by substituting `{n}` placeholders via `getarg_fn`. */
  format<T = unknown>(
    format: string,
    getarg_fn: (argindex: number, userdata: T) => string,
    userdata: T,
  ): string {
    let out = "";
    let run = 0;
    let i = 0;

    while (i < format.length) {
      if (!parseArg(format, i, this.#argScratch)) {
        i++;
        continue;
      }

      const argIndex = this.#argScratch.arg;
      const argEnd = this.#argScratch.end;
      out += format.substring(run, i) + getarg_fn(argIndex, userdata);
      i = argEnd;
      run = i;
    }

    return out + format.substring(run);
  }
}

/**
 * Single default `LocalizationStore` instance backing the C-named `LOC_*`
 * facade functions.
 */
export const defaultLocalization: LocalizationStore = new LocalizationStore({
  loadFile: COM_LoadFile,
  preferredLanguages: Sys_GetPreferredLanguages,
  conPrintf: Con_Printf,
  conDPrintf: Con_DPrintf,
  registerCvar: Cvar_RegisterVariable,
});

/** Clears existing localization entries and loads strings from `file`. */
export function LOC_LoadFile(file: string | null): boolean {
  return defaultLocalization.loadFile(file);
}

/** Merges mod localization overrides from `file` into the loaded table. */
export function LOC_LoadModFile(file: string | null): boolean {
  return defaultLocalization.loadModFile(file);
}

/** Loads the active language's localization table, falling back to English. */
export function LOC_Load(): void {
  defaultLocalization.load();
}

/** Detects the preferred Quake language name from system/browser preferences. */
export function LOC_GetSystemLanguage(): string {
  return defaultLocalization.getSystemLanguage();
}

/** Updates the active language from the `language` cvar and reloads strings. */
export function LOC_Language_f(): void {
  defaultLocalization.languageChanged();
}

/** Registers the `language` cvar and loads the initial localization table. */
export function LOC_Init(): void {
  defaultLocalization.init();
}

/** Clears loaded localization entries and resets initialization state. */
export function LOC_Shutdown(): void {
  defaultLocalization.shutdown();
}

/** Looks up a `$key` localization entry, returning `null` if absent. */
export function LOC_GetRawString(key: string | null): string | null {
  return defaultLocalization.getRawString(key);
}

/** Looks up a `$key` localization entry, falling back to `key` if absent. */
export function LOC_GetString(key: string): string {
  return defaultLocalization.getString(key);
}

/** Returns true if `str` contains `{n}` localization placeholders while entries are loaded. */
export function LOC_HasPlaceholders(str: string): boolean {
  return defaultLocalization.hasPlaceholders(str);
}

/** Formats `format` by substituting `{n}` placeholders via `getarg_fn`. */
export function LOC_Format<T = unknown>(
  format: string,
  getarg_fn: (argindex: number, userdata: T) => string,
  userdata: T,
): string {
  return defaultLocalization.format(format, getarg_fn, userdata);
}
