// 2021 rerelease localisation, ported from Ironwail: LOC_LoadFile parses
// localization/loc_<language>.txt, and pfVarString and pfWriteString
// resolve "$key" strings (with "{}"/"{N}" placeholders) on the server. The
// fixture is hand-written, not the commercial file.

import type { SizeBuf } from "../../src/net/sizebuf.ts";
import { assert, assertEqual } from "../support/assert.ts";
import * as print from "../../src/console/print.ts";
import * as sizebuf from "../../src/net/sizebuf.ts";
import * as loc from "../../src/console/loc.ts";
import { sysSetPreferredLanguagesProvider } from "../../src/platform/sys.ts";
import { cvarSet, cvarVariableString } from "../../src/console/cvar.ts";
import { comAddPack } from "../../src/fs/game_files.ts";
import { prInitBuiltins } from "../../src/server/builtins/server_builtins.ts";
import { OFS_PARM0 } from "../../src/vm/opcodes.ts";
import {
  prAppendString,
  prClearZoneStrings,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../src/vm/progs_strings.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { Edict } from "../../src/vm/edict_mem.ts";
import { Client, Server, svs } from "../../src/server/state.ts";
import { svc_centerprint, svc_print } from "../../src/games/shared/protocol.ts";
import { serverState } from "../support/server_state.ts";
import { handPack, type HandPackEntry } from "../support/hand_pack.ts";

// %s and %d are the only conversions these messages use
const format = (fmt: string, args: unknown[]) =>
  String(fmt).replace(/%[sd]/g, () => String(args.shift()));
const printed: string[] = [];
const dprinted: string[] = [];
print.conSetPrintFunctions(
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

function fixtureBytes(lines: string[]): Uint8Array {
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

function addPack(
  filename: string,
  files: [name: string, data: Uint8Array][],
): void {
  let size = 0;
  for (const [, data] of files) size += data.length;
  const data = new Uint8Array(size);
  const dir: HandPackEntry[] = [];
  let pos = 0;
  for (const [name, bytes] of files) {
    data.set(bytes, pos);
    dir.push({ name, filepos: pos, filelen: bytes.length });
    pos += bytes.length;
  }

  comAddPack(handPack({ filename, files: dir, data: data.buffer }));
}

// Loads the fixture through locInit; returns a restore function
function useLanguage(lang: string): () => void {
  mountFixtures();
  loc.locInit();
  const saved = cvarVariableString("language");
  cvarSet("language", lang);
  printed.length = 0;
  dprinted.length = 0;
  loc.locGetRawString("$"); // loads the new language now

  return () => {
    cvarSet("language", saved);
    loc.locShutdown();
  };
}

// Fresh globals, string table and builtins; returns a restore function
function setupProgs() {
  const saved = {
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prStringsData: qcvm.prStringsData,
    prStringTempOfs: qcvm.prStringTempOfs,
    prArgc: qcvm.prArgc,
    sv: serverState.sv,
  };

  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.prStringTempOfs = 1;
  prClearZoneStrings();
  prInitBuiltins();

  return () => {
    qcvm.prBuiltins = saved.prBuiltins;
    qcvm.prNumbuiltins = saved.prNumbuiltins;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    prSetStringsData(saved.prStringsData);
    qcvm.prStringTempOfs = saved.prStringTempOfs;
    qcvm.prArgc = saved.prArgc;
    serverState.sv = saved.sv;
    prClearZoneStrings();
  };
}

// Calls builtin n with numbers (floats), strings or { ent } as parameters
function call(n: number, ...parms: (number | string | { ent: number })[]) {
  qcvm.prArgc = parms.length;
  parms.forEach((p, i) => {
    const o = OFS_PARM0 + i * 3;
    if (typeof p === "string") {
      qcvm.prGlobalsInt[o] = prAppendString(p);
    } else if (typeof p === "object") {
      qcvm.prGlobalsInt[o] = p.ent;
    } else {
      qcvm.prGlobalsFloat[o] = p;
    }
  });
  qcvm.prBuiltins[n]();
}

// dprint (#25) runs pfVarString( 0 ) and hands the result to conDPrintf
function dprint(...strings: string[]): string {
  dprinted.length = 0;
  call(25, ...strings);
  return dprinted.join("");
}

// The strings a sizebuf holds after a one-byte svc
function readSvcString(buf: SizeBuf, svc: number): string {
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
    const get = loc.locGetRawString;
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
      loc.locGetString("$qc_missing"),
      "$qc_missing",
      "GetString passes unknown keys through",
    );
    assertEqual(
      loc.locGetString("You got $qc_name"),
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
  assertEqual(loc.utf8ToQuake("abc"), "abc", "ASCII");
  assertEqual(loc.utf8ToQuake("Æ"), "AE", "two characters");
  assertEqual(
    loc.utf8ToQuake("←"),
    String.fromCharCode(127),
    "Quake glyph, uncoloured copy wins",
  );
  assertEqual(
    loc.utf8ToQuake("•"),
    String.fromCharCode(133),
    "coloured-only Quake glyph",
  );
  assertEqual(
    loc.utf8ToQuake("\u{1F600}"),
    String.fromCharCode(11),
    "outside the BMP",
  );
  assertEqual(loc.utf8ToQuake("Ж"), "Zh", "Cyrillic");
});

Deno.test("UTF8_ToQuake keeps pure ASCII, maps embedded NUL to QCHAR_BOX, and handles BMP and surrogate pairs", () => {
  const box = String.fromCharCode(11);

  const ascii = "Hello, Quake!\t\n\x01\x7f";
  assertEqual(loc.utf8ToQuake(ascii), ascii, "ASCII unchanged");
  assertEqual(loc.utf8ToQuake(""), "", "empty string");

  assertEqual(loc.utf8ToQuake("\0"), box, "bare NUL -> QCHAR_BOX");
  assertEqual(
    loc.utf8ToQuake("a\0b"),
    "a" + box + "b",
    "embedded NUL -> QCHAR_BOX",
  );

  // Mixed ASCII prefix + BMP non-ASCII + astral surrogate pair + ASCII suffix
  assertEqual(
    loc.utf8ToQuake("ok Café \u{1F600}\u{1F680}!"),
    "ok Cafe " + box + box + "!",
    "mixed ASCII, BMP non-ASCII, and consecutive astral surrogate pairs",
  );
  assertEqual(
    loc.utf8ToQuake("Æ\0←\u{1D11E}z"),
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
    const message = new sizebuf.SizeBuf();
    sizebuf.szAlloc(message, 256);
    const datagram = new sizebuf.SizeBuf();
    sizebuf.szAlloc(datagram, 256);
    svs.maxclients = 1;
    svs.clients = [Object.assign(new Client(), { message })];
    serverState.sv = Object.assign(new Server(), {
      edicts: [0, 1].map((index) => new Edict(index, 105)),
      numEdicts: 2,
      datagram,
    });

    // sprint(client, s, ...): pfVarString( 1 ) takes its arguments after the format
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
      loc.locGetRawString("$qc_item_health"),
      null,
      "nothing loaded",
    );
    assertEqual(
      loc.locHasPlaceholders("a{}b"),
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
      loc.locGetString("$qc_item_health"),
      "You receive {0} health\n",
      "first language",
    );
    cvarSet("language", "zzother");
    assertEqual(
      loc.locGetString("$qc_item_health"),
      "Other {0}",
      "second language",
    );
    assertEqual(
      loc.locGetString("$qc_name"),
      "$qc_name",
      "old strings dropped",
    );
    cvarSet("language", "zzempty");
    assertEqual(
      loc.locGetString("$qc_item_health"),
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
    const get = loc.locGetRawString;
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
    cvarSet("language", "zzother");
    assertEqual(get("$qc_new"), null, "mod strings dropped on change");
    assertEqual(get("$qc_item_health"), "Other {0}", "other language");
    assertEqual(
      dprinted.some((s) =>
        s.includes("Couldn't load 'localization/loc_zzother_mod.txt'")
      ),
      true,
      "missing _mod file is a developer message only",
    );

    cvarSet("language", "zzmod");
    assertEqual(get("$qc_shared"), "From mod", "reloaded with the language");
  } finally {
    restore();
  }
});

Deno.test("the browser's languages pick the strings, else English", () => {
  mountFixtures();
  addPack("zz_langs.pak", [
    [
      "localization/loc_french.txt",
      new TextEncoder().encode('greeting = "Bonjour"\n'),
    ],
    [
      "localization/loc_english.txt",
      new TextEncoder().encode(
        'greeting = "Hello"\nesc = "Bad \\q escape"\n',
      ),
    ],
  ]);
  const saved = cvarVariableString("language");
  const setPreferred = (prefs: string[]) => {
    sysSetPreferredLanguagesProvider(() => prefs);
    cvarSet("language", "auto");
    loc.locShutdown();
    printed.length = 0;
    loc.locInit();
  };
  try {
    for (
      const [prefs, language] of [
        [["ja-JP", "fr-CA"], "french"],
        [["", "it-IT"], "italian"],
        [["DE-at"], "german"],
        [["es-419"], "spanish"],
        [["ja-JP", "ko-KR"], "english"],
        [[], "english"],
      ] satisfies [prefs: string[], language: string][]
    ) {
      sysSetPreferredLanguagesProvider(() => prefs);
      assertEqual(loc.locGetSystemLanguage(), language, prefs.join());
    }
    setPreferred(["fr-CA"]);
    assertEqual(loc.locGetString("$greeting"), "Bonjour", "French");
    setPreferred(["it-IT"]); // no Italian file
    assertEqual(loc.locGetString("$greeting"), "Hello", "English instead");
    assertEqual(loc.locGetString("$esc"), "Bad q escape", "unknown escape");
    assert(
      printed.some((s) => s.includes("unrecognized escape sequence \\q")),
      "escape reported",
    );
  } finally {
    sysSetPreferredLanguagesProvider(null);
    cvarSet("language", saved);
    loc.locShutdown();
  }
});

Deno.test("placeholder edge cases", () => {
  mountFixtures();
  addPack("zz_edge.pak", [
    ["localization/loc_zzedge.txt", new TextEncoder().encode('k = "v"\n')],
  ]);

  try {
    loc.locShutdown();
    // Before loading any strings, hasPlaceholders is false
    assertEqual(
      loc.locHasPlaceholders("{0}"),
      false,
      "unloaded table has no placeholders",
    );
    assertEqual(
      loc.locLoadFile("localization/loc_zzedge.txt"),
      true,
      "loaded file",
    );

    assertEqual(loc.locHasPlaceholders("{}"), true, "empty braces is arg 0");
    assertEqual(loc.locHasPlaceholders("{12}"), true, "multi-digit arg");
    assertEqual(loc.locHasPlaceholders("{x}"), false, "non-digit rejected");
    assertEqual(
      loc.locHasPlaceholders("{"),
      false,
      "trailing open brace rejected",
    );
    assertEqual(
      loc.locHasPlaceholders("{12"),
      false,
      "unclosed digits rejected",
    );

    // Multi-digit indices, empty braces and malformed braces
    const text = loc.locFormat(
      "A={} B={12} C={x} D={1 E={0}",
      (idx) => `arg${idx}`,
      0,
    );
    assertEqual(
      text,
      "A=arg0 B=arg12 C={x} D={1 E=arg0",
      "only well-formed placeholders are filled",
    );
  } finally {
    loc.locShutdown();
  }
});
