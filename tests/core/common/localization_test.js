// 2021 rerelease localisation, ported from Ironwail: LOC_LoadFile parses
// localization/loc_<language>.txt, and PF_VarString and PF_WriteString
// resolve "$key" strings (with "{}"/"{N}" placeholders) on the server. The
// fixture is hand-written, not the commercial file.

import { assertEqual } from "../../support/assert.js";
import * as common from "../../../src/core/common/common.ts";
import * as loc from "../../../src/core/common/loc.ts";
import {
  LocalizationStore,
  UTF8_ToQuake,
} from "../../../src/core/common/loc_store.ts";
import {
  Cvar_Set,
  Cvar_VariableString,
} from "../../../src/core/console/cvar.ts";
import { COM_AddPack } from "../../../src/core/pak/pak.ts";
import { PR_InitBuiltins } from "../../../src/core/server/pr_cmds.ts";
import { OFS_PARM0 } from "../../../src/core/progs/pr_comp.ts";
import {
  PR_AppendString,
  PR_ClearZoneStrings,
  PR_SetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/core/progs/progs.ts";
import { svs } from "../../../src/core/server/server.ts";
import {
  svc_centerprint,
  svc_print,
} from "../../../src/games/shared/protocol.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { server_context } from "../../../src/core/host/server_context.ts";

// %s and %d are the only conversions these messages use
const format = (fmt, args) =>
  String(fmt).replace(/%[sd]/g, () => String(args.shift()));
const printed = [];
const dprinted = [];
common.Con_SetPrintFunctions(
  (fmt, ...args) => printed.push(format(fmt, args)),
  (fmt, ...args) => dprinted.push(format(fmt, args)),
);

// UTF-8 with a BOM and CRLF line ends, as the rerelease files are
const FIXTURE_LINES = [
  "// generic menu",
  'qc_item_health = "You receive {0} health\\n"',
  'qc_exited = "{} exited the level\\n" // trailing comment',
  'qc_swap = "{1} then {0}{2}"',
  'qc_quote = "Say \\"hi\\""',
  '  qc_spaced   =   "spaced"  ',
  "qc_unquoted = plain value   ",
  'qc_accent = "Café ’quoted’ Quake™"',
  'qc_dup = "first"',
  'qc_dup = "second"',
  'qc_name = "Ranger"',
  'qc_finale_end = "Congratulations\\nwell done"',
  '/ malformed comment = "skipped"',
  'qc_braces = "{x} {"',
];

function fixtureBytes(lines) {
  const body = new TextEncoder().encode(lines.join("\r\n") + "\r\n");
  const bytes = new Uint8Array(body.length + 3);
  bytes.set([0xEF, 0xBB, 0xBF]);
  bytes.set(body, 3);
  return bytes;
}

// Mounts the files once; a pak can't be removed from the search path again
let mounted = false;
function mountFixtures() {
  if (mounted) return;
  mounted = true;

  addPack("zz_loc.pak", [
    ["localization/loc_zztest.txt", fixtureBytes(FIXTURE_LINES)],
    [
      "localization/loc_zzother.txt",
      fixtureBytes(['qc_item_health = "Other {0}"']),
    ],
    ["localization/loc_zzempty.txt", fixtureBytes(["// nothing here"])],
    // KEX layout: the base pak ships a placeholder _mod file for mods to
    // override; a later pak (the mod's) replaces it
    [
      "localization/loc_zzmod.txt",
      fixtureBytes(['qc_base = "Base"', 'qc_shared = "From base"']),
    ],
    [
      "localization/loc_zzmod_mod.txt",
      fixtureBytes(['zz_placeholder_mod = "Placeholder"']),
    ],
  ]);
  addPack("zz_mod.pak", [
    [
      "localization/loc_zzmod_mod.txt",
      // no trailing newline, as the rerelease's placeholder has none
      new TextEncoder().encode(
        'qc_shared = "From mod"\nqc_new = "Mod only"\nqc_new = "Second"',
      ),
    ],
  ]);
}

function addPack(filename, files) {
  let size = 0;
  for (const [, data] of files) size += data.length;
  const data = new Uint8Array(size);
  const dir = [];
  let pos = 0;
  for (const [name, bytes] of files) {
    data.set(bytes, pos);
    dir.push({ name, filepos: pos, filelen: bytes.length });
    pos += bytes.length;
  }

  COM_AddPack({ filename, files: dir, data: data.buffer });
}

// Loads the fixture through LOC_Init; returns a restore function
function useLanguage(lang) {
  mountFixtures();
  loc.LOC_Init();
  const saved = Cvar_VariableString("language");
  Cvar_Set("language", lang);
  printed.length = 0;
  dprinted.length = 0;
  loc.LOC_GetRawString("$"); // loads the new language now

  return () => {
    Cvar_Set("language", saved);
    loc.LOC_Shutdown();
  };
}

// Fresh globals, string table and builtins; returns a restore function
function setupProgs() {
  const saved = {
    pr_builtins: qcvm.pr_builtins,
    pr_numbuiltins: qcvm.pr_numbuiltins,
    pr_globals_float: qcvm.pr_globals_float,
    pr_globals_int: qcvm.pr_globals_int,
    pr_strings_data: qcvm.pr_strings_data,
    pr_string_temp_ofs: qcvm.pr_string_temp_ofs,
    pr_argc: qcvm.pr_argc,
    sv: server_context.sv,
  };

  const buffer = new ArrayBuffer(64 * 4);
  qcvm.pr_globals_float = new Float32Array(buffer);
  qcvm.pr_globals_int = new Int32Array(buffer);
  PR_SetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.pr_string_temp_ofs = 1;
  PR_ClearZoneStrings();
  PR_InitBuiltins();

  return () => {
    qcvm.pr_builtins = saved.pr_builtins;
    qcvm.pr_numbuiltins = saved.pr_numbuiltins;
    qcvm.pr_globals_float = saved.pr_globals_float;
    qcvm.pr_globals_int = saved.pr_globals_int;
    PR_SetStringsData(saved.pr_strings_data);
    qcvm.pr_string_temp_ofs = saved.pr_string_temp_ofs;
    qcvm.pr_argc = saved.pr_argc;
    server_context.sv = saved.sv;
    PR_ClearZoneStrings();
  };
}

// Calls builtin n with numbers (floats), strings or { ent } as parameters
function call(n, ...parms) {
  qcvm.pr_argc = parms.length;
  parms.forEach((p, i) => {
    const o = OFS_PARM0 + i * 3;
    if (typeof p === "string") {
      qcvm.pr_globals_int[o] = PR_AppendString(p);
    } else if (typeof p === "object") {
      qcvm.pr_globals_int[o] = p.ent;
    } else {
      qcvm.pr_globals_float[o] = p;
    }
  });
  qcvm.pr_builtins[n]();
}

// dprint (#25) runs PF_VarString( 0 ) and hands the result to Con_DPrintf
function dprint(...strings) {
  dprinted.length = 0;
  call(25, ...strings);
  return dprinted.join("");
}

// The strings a sizebuf holds after a one-byte svc
function readSvcString(buf, svc) {
  assertEqual(buf.data[0], svc, "svc byte");
  let s = "";
  for (let i = 1; i < buf.cursize && buf.data[i] !== 0; i++) {
    s += String.fromCharCode(buf.data[i]);
  }
  return s;
}

Deno.test("LOC_LoadFile parses quotes, escapes, comments, BOM and CRLF as Ironwail does", () => {
  const restore = useLanguage("zztest");

  try {
    const get = loc.LOC_GetRawString;
    assertEqual(
      get("$qc_item_health"),
      "You receive {0} health\n",
      "\\n escape, BOM skipped on the first key",
    );
    assertEqual(
      get("$qc_exited"),
      "{} exited the level\n",
      "text after the closing quote ignored",
    );
    assertEqual(get("$qc_quote"), 'Say "hi"', '\\" escape');
    assertEqual(get("$qc_spaced"), "spaced", "blanks around key and value");
    assertEqual(
      get("$qc_unquoted"),
      "plain value",
      "unquoted value trimmed, \\r included",
    );
    assertEqual(
      get("$qc_accent"),
      "Cafe 'quoted' Quake" + String.fromCharCode(11),
      "transliterated, unknown is QCHAR_BOX",
    );
    assertEqual(get("$qc_dup"), "first", "first duplicate wins");
    assertEqual(get("$"), null, "empty key");
    assertEqual(get("$qc_missing"), null, "unknown key");
    assertEqual(get("qc_name"), null, "needs the $");
    assertEqual(get("$QC_NAME"), null, "case-sensitive");
    assertEqual(get("/ malformed comment"), null, "malformed comment skipped");
    assertEqual(
      loc.LOC_GetString("$qc_missing"),
      "$qc_missing",
      "GetString passes unknown keys through",
    );
    assertEqual(
      loc.LOC_GetString("You got $qc_name"),
      "You got $qc_name",
      "only whole strings are keys",
    );
    assertEqual(
      printed.some((s) =>
        s.includes("Loaded 12 strings from 'localization/loc_zztest.txt'")
      ),
      true,
      "load message counts every entry",
    );
    assertEqual(
      dprinted.some((s) => s.includes("malformed comment on line 13")),
      true,
      "malformed comment reported",
    );
  } finally {
    restore();
  }
});

Deno.test("UTF8_ToQuake maps Quake glyphs, two-character transliterations and astral code points", () => {
  assertEqual(UTF8_ToQuake("abc"), "abc", "ASCII");
  assertEqual(UTF8_ToQuake("Æ"), "AE", "two characters");
  assertEqual(
    UTF8_ToQuake("←"),
    String.fromCharCode(127),
    "Quake glyph, uncoloured copy wins",
  );
  assertEqual(
    UTF8_ToQuake("•"),
    String.fromCharCode(133),
    "coloured-only Quake glyph",
  );
  assertEqual(
    UTF8_ToQuake("\u{1F600}"),
    String.fromCharCode(11),
    "outside the BMP",
  );
  assertEqual(UTF8_ToQuake("Ж"), "Zh", "Cyrillic");
});

Deno.test("UTF8_ToQuake fast-paths pure ASCII, maps embedded NUL to QCHAR_BOX, and handles BMP and surrogate pairs", () => {
  const box = String.fromCharCode(11);

  // Pure ASCII (code units 1..127) returns the exact input string unchanged
  const ascii = "Hello, Quake!\t\n\x01\x7f";
  assertEqual(
    Object.is(UTF8_ToQuake(ascii), ascii),
    true,
    "ASCII fast path returns input",
  );
  assertEqual(UTF8_ToQuake(""), "", "empty string");

  // Embedded NUL (code point 0) bypasses the fast path and maps to QCHAR_BOX
  assertEqual(UTF8_ToQuake("\0"), box, "bare NUL -> QCHAR_BOX");
  assertEqual(
    UTF8_ToQuake("a\0b"),
    "a" + box + "b",
    "embedded NUL -> QCHAR_BOX",
  );

  // Mixed ASCII prefix + BMP non-ASCII + astral surrogate pair + ASCII suffix
  assertEqual(
    UTF8_ToQuake("ok Café \u{1F600}\u{1F680}!"),
    "ok Cafe " + box + box + "!",
    "mixed ASCII, BMP non-ASCII, and consecutive astral surrogate pairs",
  );
  assertEqual(
    UTF8_ToQuake("Æ\0←\u{1D11E}z"),
    "AE" + box + String.fromCharCode(127) + box + "z",
    "two-char translit, NUL, Quake glyph, astral musical symbol, trailing ASCII",
  );
});

Deno.test("PF_VarString resolves keys, fills placeholders and localises the arguments", () => {
  const restoreLoc = useLanguage("zztest");
  const restore = setupProgs();

  try {
    assertEqual(
      dprint("$qc_item_health", "25"),
      "You receive 25 health\n",
      "{0}",
    );
    assertEqual(
      dprint("$qc_exited", "$qc_name"),
      "Ranger exited the level\n",
      "{} is argument 0, localised",
    );
    assertEqual(
      dprint("$qc_swap", "a", "b"),
      "b then a",
      "{N} order, missing argument is empty",
    );
    assertEqual(
      dprint("$qc_name", " and ", "$qc_dup"),
      "Ranger and first",
      "no placeholders: concatenate, each localised",
    );
    assertEqual(
      dprint("$qc_braces", "x"),
      "{x} {x",
      "malformed braces are not placeholders, so arguments concatenate",
    );
    assertEqual(
      dprint("plain {} text", "arg"),
      "plain arg text",
      "Ironwail formats any string with placeholders once loaded",
    );
    assertEqual(
      dprint("$qc_missing", "!"),
      "$qc_missing!",
      "unknown key passes through",
    );
    assertEqual(dprint(), "", "no arguments");
  } finally {
    restore();
    restoreLoc();
  }
});

Deno.test("sprint, centerprint and WriteString send the resolved text", () => {
  const restoreLoc = useLanguage("zztest");
  const restore = setupProgs();
  const savedMax = svs.maxclients;
  const savedClients = svs.clients;

  try {
    const message = new common.sizebuf_t();
    common.SZ_Alloc(message, 256);
    const datagram = new common.sizebuf_t();
    common.SZ_Alloc(datagram, 256);
    svs.maxclients = 1;
    svs.clients = [{ message }];
    server_context.sv = {
      edicts: [0, 1].map((index) => ({ index })),
      num_edicts: 2,
      datagram,
    };

    // sprint(client, s, ...): PF_VarString( 1 ) takes its arguments after the format
    call(24, { ent: 1 }, "$qc_item_health", "15");
    assertEqual(
      readSvcString(message, svc_print),
      "You receive 15 health\n",
      "sprint",
    );

    message.cursize = 0;
    call(73, { ent: 1 }, "$qc_exited", "$qc_name");
    assertEqual(
      readSvcString(message, svc_centerprint),
      "Ranger exited the level\n",
      "centerprint",
    );

    // WriteString(MSG_BROADCAST, "$qc_finale_end"), as svc_finale is sent
    call(58, 0, "$qc_finale_end");
    let s = "";
    for (let i = 0; i < datagram.cursize && datagram.data[i] !== 0; i++) {
      s += String.fromCharCode(datagram.data[i]);
    }
    assertEqual(s, "Congratulations\nwell done", "WriteString");
  } finally {
    svs.maxclients = savedMax;
    svs.clients = savedClients;
    restore();
    restoreLoc();
  }
});

Deno.test("With no strings loaded, prints are unchanged (shareware)", () => {
  const restoreLoc = useLanguage("zzmissing"); // no such file, nor loc_english.txt
  const restore = setupProgs();

  try {
    assertEqual(
      loc.LOC_GetRawString("$qc_item_health"),
      null,
      "nothing loaded",
    );
    assertEqual(
      loc.LOC_HasPlaceholders("a{}b"),
      false,
      "no placeholders without strings",
    );
    assertEqual(
      dprint("$qc_item_health", "25"),
      "$qc_item_health25",
      "key and argument concatenated",
    );
    assertEqual(dprint("a{}b", "c"), "a{}bc", "braces left alone");
    assertEqual(printed.length, 0, "no console line for the missing file");
  } finally {
    restore();
    restoreLoc();
  }
});

Deno.test('Changing "language" reloads the strings at the next lookup', () => {
  const restore = useLanguage("zztest");

  try {
    assertEqual(
      loc.LOC_GetString("$qc_item_health"),
      "You receive {0} health\n",
      "first language",
    );
    Cvar_Set("language", "zzother");
    assertEqual(
      loc.LOC_GetString("$qc_item_health"),
      "Other {0}",
      "second language",
    );
    assertEqual(
      loc.LOC_GetString("$qc_name"),
      "$qc_name",
      "old strings dropped",
    );
    Cvar_Set("language", "zzempty");
    assertEqual(
      loc.LOC_GetString("$qc_item_health"),
      "$qc_item_health",
      "a file with no entries loads nothing",
    );
    assertEqual(
      printed.some((s) => s.includes("No localized strings in file")),
      true,
      "empty file reported",
    );
  } finally {
    restore();
  }
});

Deno.test("LOC_Load adds the mod's loc_<language>_mod.txt to the base strings", () => {
  const restore = useLanguage("zzmod");

  try {
    const get = loc.LOC_GetRawString;
    assertEqual(get("$qc_base"), "Base", "base strings kept");
    assertEqual(get("$qc_shared"), "From mod", "the mod's string wins");
    assertEqual(get("$qc_new"), "Mod only", "first duplicate in the mod wins");
    assertEqual(
      get("$zz_placeholder_mod"),
      null,
      "the later pak's _mod file replaces the placeholder",
    );
    assertEqual(
      printed.some((s) =>
        s.includes("Loaded 3 strings from 'localization/loc_zzmod_mod.txt'")
      ),
      true,
      "mod file load reported",
    );

    // a language with no _mod file keeps only its base strings
    Cvar_Set("language", "zzother");
    assertEqual(get("$qc_new"), null, "mod strings dropped on change");
    assertEqual(get("$qc_item_health"), "Other {0}", "other language");
    assertEqual(
      dprinted.some((s) =>
        s.includes("Couldn't load 'localization/loc_zzother_mod.txt'")
      ),
      true,
      "missing _mod file is a developer message only",
    );

    Cvar_Set("language", "zzmod");
    assertEqual(get("$qc_shared"), "From mod", "reloaded with the language");
  } finally {
    restore();
  }
});

Deno.test("LocalizationStore runs multiple isolated instances with zero global cross-talk", () => {
  const enc = new TextEncoder();
  const filesA = new Map([
    [
      "localization/loc_french.txt",
      enc.encode('greeting = "Bonjour {0}"\nonly_a = "Alpha"\n'),
    ],
    [
      "localization/loc_french_mod.txt",
      enc.encode('greeting = "Salut {0}!"\n'),
    ],
    [
      "localization/loc_german.txt",
      enc.encode('greeting = "Hallo {0}"\n'),
    ],
  ]);
  const filesB = new Map([
    [
      "localization/loc_english.txt",
      enc.encode('greeting = "Hello {1}, {0}"\nonly_b = "Beta"\n'),
    ],
    [
      "localization/loc_spanish.txt",
      enc.encode('greeting = "Hola {0}"\nesc = "Bad \\q escape"\n'),
    ],
  ]);

  const logsA = [];
  const dlogsA = [];
  const logsB = [];
  const dlogsB = [];

  const storeA = new LocalizationStore({
    loadFile: (path) => filesA.get(path) ?? null,
    preferredLanguages: () => ["ja-JP", "fr-CA"],
    conPrintf: (fmt, ...args) => logsA.push(format(fmt, args)),
    conDPrintf: (fmt, ...args) => dlogsA.push(format(fmt, args)),
  });
  const storeB = new LocalizationStore({
    loadFile: (path) => filesB.get(path) ?? null,
    preferredLanguages: () => ["", "it-IT"],
    conPrintf: (fmt, ...args) => logsB.push(format(fmt, args)),
    conDPrintf: (fmt, ...args) => dlogsB.push(format(fmt, args)),
  });

  // defaultLocalization stays untouched throughout
  const defaultBeforeSize = loc.defaultLocalization.size;
  const globalLangBefore = Cvar_VariableString("language");

  assertEqual(storeA.getSystemLanguage(), "french", "fr-CA resolves to french");
  assertEqual(
    storeB.getSystemLanguage(),
    "italian",
    "empty tag skipped; it-IT resolves to italian",
  );

  storeA.init();
  // storeB prefers italian, which is absent in filesB -> falls back to english
  storeB.init();

  assertEqual(storeA.currentLanguage, "french", "storeA active language");
  assertEqual(
    storeA.getRawString("$greeting"),
    "Salut {0}!",
    "storeA mod override",
  );
  assertEqual(storeA.getRawString("$only_a"), "Alpha", "storeA entry");
  assertEqual(
    storeA.getRawString("$only_b"),
    null,
    "storeA isolated from storeB",
  );

  assertEqual(
    storeB.getRawString("$greeting"),
    "Hello {1}, {0}",
    "storeB english fallback",
  );
  assertEqual(storeB.getRawString("$only_b"), "Beta", "storeB entry");
  assertEqual(
    storeB.getRawString("$only_a"),
    null,
    "storeB isolated from storeA",
  );

  // Mutating storeA's language cvar reloads only storeA on next lookup
  storeA.languageCvar.string = "german";
  assertEqual(
    storeA.getString("$greeting"),
    "Hallo {0}",
    "storeA reloaded german",
  );
  assertEqual(
    storeA.getRawString("$only_a"),
    null,
    "storeA dropped french entries",
  );
  assertEqual(
    storeB.getString("$greeting"),
    "Hello {1}, {0}",
    "storeB unaffected",
  );

  // Switching storeB to spanish exercises unrecognized escape logging on storeB only
  storeB.languageCvar.string = "spanish";
  assertEqual(
    storeB.getString("$esc"),
    "Bad q escape",
    "unrecognized escape preserved",
  );
  assertEqual(
    logsB.some((s) => s.includes("unrecognized escape sequence \\q")),
    true,
    "storeB logged escape warning to its own conPrintf",
  );
  assertEqual(
    logsA.some((s) => s.includes("unrecognized escape sequence")),
    false,
    "storeA logs clean",
  );

  // Language map edge cases
  const langProbe = (prefs) =>
    new LocalizationStore({ preferredLanguages: () => prefs })
      .getSystemLanguage();
  assertEqual(langProbe([]), "english", "empty list falls back to english");
  assertEqual(
    langProbe(["ja-JP", "ko-KR"]),
    "english",
    "unknown tags fall back",
  );
  assertEqual(langProbe(["DE-at"]), "german", "uppercase DE-at");
  assertEqual(langProbe(["es-419"]), "spanish", "es-419");
  assertEqual(langProbe(["en-GB"]), "english", "en-GB");

  // Global state untouched
  assertEqual(
    loc.defaultLocalization.size,
    defaultBeforeSize,
    "defaultLocalization size untouched",
  );
  assertEqual(
    Cvar_VariableString("language"),
    globalLangBefore,
    "global language cvar untouched",
  );
});

Deno.test("LocalizationStore placeholder and re-entrant format edge cases", () => {
  const enc = new TextEncoder();
  const store = new LocalizationStore({
    loadFile: () => enc.encode('k = "v"\n'),
    conPrintf: () => {},
    conDPrintf: () => {},
  });

  // Before loading any strings, hasPlaceholders is false
  assertEqual(
    store.hasPlaceholders("{0}"),
    false,
    "unloaded store has no placeholders",
  );
  assertEqual(store.loadFile("any.txt"), true, "loaded file");

  assertEqual(store.hasPlaceholders("{}"), true, "empty braces is arg 0");
  assertEqual(store.hasPlaceholders("{12}"), true, "multi-digit arg");
  assertEqual(store.hasPlaceholders("{x}"), false, "non-digit rejected");
  assertEqual(
    store.hasPlaceholders("{"),
    false,
    "trailing open brace rejected",
  );
  assertEqual(store.hasPlaceholders("{12"), false, "unclosed digits rejected");

  // Multi-digit indices, empty braces, malformed braces, and re-entrant format()
  const outer = store.format(
    "A={} B={12} C={x} D={1 E={0}",
    (idx, depth) => {
      if (idx === 12 && depth === 0) {
        return store.format("[inner:{1}:{0}]", (i) => `v${i}`, 1);
      }
      return `arg${idx}`;
    },
    0,
  );
  assertEqual(
    outer,
    "A=arg0 B=[inner:v1:v0] C={x} D={1 E=arg0",
    "placeholder parsing and re-entrant format preserve outer cursor",
  );

  store.shutdown();
  assertEqual(store.size, 0, "shutdown clears entries");
  assertEqual(
    store.hasPlaceholders("{0}"),
    false,
    "shutdown disables placeholders",
  );
});
