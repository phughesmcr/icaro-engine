// Origin: Ironwail Quake/common.c
// LOCALIZATION (2021 rerelease)
// Split out of common.ts (docs/archive/architecture-plan-2026-11.md step 12).

import { Sys_GetPreferredLanguages } from "../platform/sys.ts";
import { q_isspace } from "./sz.ts";
import { Con_DPrintf, Con_Printf } from "./com_args.ts";
import { Cvar_RegisterVariable, cvar_t } from "./console/cvar.ts";
import { COM_LoadFile } from "./pak.ts";
import { unicode_translit_src } from "./unicode_translit.ts";

export interface LocCvar {
  name: string;
  string: string;
  value: number;
  archive: boolean;
  server: boolean;
}

const QCHAR_BOX = 11;

// Quake character set to Unicode (Ironwail common.c qchar_to_unicode)
const qchar_to_unicode = new Uint32Array([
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

let unicode_translit: Uint8Array | null = null;

/** Transliterates a string to Quake encoding. */
export function UTF8_ToQuake(src: string): string {
  if (unicode_translit === null) {
    unicode_translit = new Uint8Array(65536 * 2);

    for (let i = 0; i < unicode_translit_src.length; i++) {
      const code = unicode_translit_src[i][0];
      const remap = unicode_translit_src[i][1];
      unicode_translit[code * 2] = remap.charCodeAt(0);
      unicode_translit[code * 2 + 1] = remap.length > 1 ?
        remap.charCodeAt(1) :
        0;
    }

    for (let i = qchar_to_unicode.length - 1; i > 0; i--) {
      const cp = qchar_to_unicode[i];
      if (cp >= 128 && cp < 65536) {
        unicode_translit[cp * 2] = i;
        unicode_translit[cp * 2 + 1] = 0;
      }
    }

    for (let i = 0; i < 128; i++) {
      unicode_translit[i * 2] = i;
      unicode_translit[i * 2 + 1] = 0;
    }

    for (let i = 0; i < 65536; i++) {
      if (unicode_translit[i * 2] === 0) {
        unicode_translit[i * 2] = QCHAR_BOX;
        unicode_translit[i * 2 + 1] = 0;
      }
    }
  }

  let dst = "";
  for (const ch of src) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp < 65536) {
      dst += String.fromCharCode(unicode_translit[cp * 2]);
      const c1 = unicode_translit[cp * 2 + 1];
      if (c1 !== 0) dst += String.fromCharCode(c1);
    } else {
      dst += String.fromCharCode(QCHAR_BOX);
    }
  }

  return dst;
}

let language: LocCvar | null = null; // cvar_t "language", registered by LOC_Init

const knownlangs: readonly (readonly [string, string])[] = [
  ["", "auto"],
  ["en", "english"],
  ["fr", "french"],
  ["de", "german"],
  ["it", "italian"],
  ["es", "spanish"],
];

let userlang = "english";

const loc_entries = new Map<string, string>();
let loc_initialized = false;
let loc_cvarstring: string | null = null;
let loc_argend = 0;
const loc_decoder = new TextDecoder("utf-8");

function q_isblank(c: number): boolean {
  return c === 0x20 || c === 0x09;
}

/** Clears existing localization entries and loads strings from `file`. */
export function LOC_LoadFile(file: string | null): boolean {
  loc_entries.clear();
  return LOC_ParseFile(file, loc_entries);
}

/** Merges mod localization overrides from `file` into the loaded table. */
export function LOC_LoadModFile(file: string | null): boolean {
  const entries = new Map<string, string>();
  if (!LOC_ParseFile(file, entries)) {
    return false;
  }
  for (const [key, value] of entries) {
    loc_entries.set(key, value);
  }
  return true;
}

function LOC_ParseFile(
  file: string | null,
  entries: Map<string, string>,
): boolean {
  if (file === null || file === "") {
    return false;
  }

  const buf = COM_LoadFile(file) as ArrayBuffer | Uint8Array | null;
  if (buf === null) {
    Con_DPrintf("Couldn't load '%s'\n", file);
    return false;
  }

  const text = loc_decoder.decode(buf);
  const len = text.length;
  let numentries = 0;
  let lineno = 0;
  let cursor = 0;

  while (cursor < len) {
    lineno++;

    while (cursor < len && q_isblank(text.charCodeAt(cursor))) {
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
        Con_DPrintf("LOC_LoadFile: malformed comment on line %d\n", lineno);
      }
    } else if (equals >= 0) {
      let key_end = equals;
      while (key_end !== line && q_isspace(text.charCodeAt(key_end - 1))) {
        key_end--;
      }
      const key = text.substring(line, key_end);

      let value = equals + 1;
      while (value !== cursor && q_isspace(text.charCodeAt(value))) {
        value++;
      }

      const leading_quote = value !== cursor && text.charCodeAt(value) === 0x22;
      let trailing_quote = false;
      if (leading_quote) value++;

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
              Con_Printf(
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
          trailing_quote = true;
          break;
        }

        out += c;
        src++;
      }

      if (!trailing_quote) {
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
    Con_Printf("No localized strings in file '%s'\n", file);
    return false;
  }

  Con_Printf("Loaded %d strings from '%s'\n", numentries, file);

  return true;
}

/** Loads the active language's localization table, falling back to English. */
export function LOC_Load(): void {
  let lang = userlang;
  if (
    !LOC_LoadFile("localization/loc_" + lang + ".txt") && lang !== "english"
  ) {
    lang = "english";
    LOC_LoadFile("localization/loc_english.txt");
  }

  LOC_LoadModFile("localization/loc_" + lang + "_mod.txt");
}

/** Detects the preferred Quake language name from system/browser preferences. */
export function LOC_GetSystemLanguage(): string {
  const langs = Sys_GetPreferredLanguages();
  if (!Array.isArray(langs) || langs.length === 0) {
    return "english";
  }

  for (const pref of langs) {
    const lang = String(pref).split("-")[0].toLowerCase();
    for (let j = 1; j < knownlangs.length; j++) {
      if (lang === knownlangs[j][0]) {
        return knownlangs[j][1];
      }
    }
  }

  return "english";
}

/** Updates the active language from the `language` cvar and reloads strings. */
export function LOC_Language_f(): void {
  if (language === null) return;
  loc_cvarstring = language.string;
  if (language.string.toLowerCase() === "auto") {
    userlang = LOC_GetSystemLanguage();
  } else {
    userlang = language.string;
  }
  LOC_Load();
}

function LOC_CheckLanguage(): void {
  if (
    loc_initialized && language !== null && language.string !== loc_cvarstring
  ) {
    LOC_Language_f();
  }
}

/** Registers the `language` cvar and loads the initial localization table. */
export function LOC_Init(): void {
  if (language === null) {
    language = new cvar_t("language", "auto", true) as LocCvar;
    Cvar_RegisterVariable(language);
  }

  loc_initialized = true;
  LOC_Language_f();
}

/** Clears loaded localization entries and resets initialization state. */
export function LOC_Shutdown(): void {
  loc_entries.clear();
  loc_initialized = false;
  loc_cvarstring = null;
}

/** Looks up a `$key` localization entry, returning `null` if absent. */
export function LOC_GetRawString(key: string | null): string | null {
  LOC_CheckLanguage();

  if (
    loc_entries.size === 0 || key === null || key.length === 0 ||
    key.charCodeAt(0) !== 0x24
  ) {
    return null;
  }

  const value = loc_entries.get(key.substring(1));
  return value !== undefined ? value : null;
}

/** Looks up a `$key` localization entry, falling back to `key` if absent. */
export function LOC_GetString(key: string): string {
  const value = LOC_GetRawString(key);
  return value !== null ? value : key;
}

function LOC_ParseArg(str: string, pos: number): number {
  if (str.charCodeAt(pos) !== 0x7B) {
    return -1;
  }
  let p = pos + 1;

  let arg = 0;
  let c = str.charCodeAt(p);
  while (c >= 0x30 && c <= 0x39) {
    arg = arg * 10 + c - 0x30;
    c = str.charCodeAt(++p);
  }

  if (c !== 0x7D) {
    return -1;
  }
  loc_argend = p + 1;

  return arg;
}

/** Returns true if `str` contains `{n}` localization placeholders while entries are loaded. */
export function LOC_HasPlaceholders(str: string): boolean {
  LOC_CheckLanguage();

  if (loc_entries.size === 0) {
    return false;
  }
  for (let i = 0; i < str.length; i++) {
    if (LOC_ParseArg(str, i) >= 0) {
      return true;
    }
  }

  return false;
}

/** Formats `format` by substituting `{n}` placeholders via `getarg_fn`. */
export function LOC_Format<T = unknown>(
  format: string,
  getarg_fn: (argindex: number, userdata: T) => string,
  userdata: T,
): string {
  let out = "";
  let run = 0;
  let i = 0;

  while (i < format.length) {
    const argindex = LOC_ParseArg(format, i);
    if (argindex < 0) {
      i++;
      continue;
    }

    out += format.substring(run, i) + getarg_fn(argindex, userdata);
    i = loc_argend;
    run = i;
  }

  return out + format.substring(run);
}
