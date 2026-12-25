// game_files.ts: game dirs and loose files, lazy paks, .lit rejection and pak
// order.

import { handPack } from "../support/hand_pack.ts";
import {
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertRejects,
  assertThrows,
} from "../support/assert.ts";
import { stubGlobal } from "../support/stub_global.ts";
import {
  comAddGameDirectory,
  comAddPack,
  comAddPakSequence,
  comAddVirtualFile,
  comAllFiles,
  comEnsureFile,
  comFileExists,
  comFileOrigin,
  comFindFile,
  comLoadFileAsString,
  comLoadPackFile,
  comPakEntryIsDeferred,
  comReadHead,
  comReleaseFile,
  comReleaseOtherMaps,
  comSetDeferSounds,
  comSetLazyPakSize,
  comSetLooseFileBasePath,
  comSetLooseFileBasePaths,
  comSetUserFiles,
} from "../../src/fs/game_files.ts";
import {
  BASE_PATH_ID,
  decodeLatin1,
  GAME_MODULE_FILE,
  loadPackFile,
  LOOSE_LISTING_FILE,
  Pack,
  Packfile,
  PakError,
  type PakReader,
  pakValidationMessage,
  validatePack,
} from "../../src/fs/pak_format.ts";
import {
  COM_LAZY_PAK_SIZE,
  createBlobReader,
  createFileReader,
  createRangeReader,
  openBlobPak,
  openLazyPack,
  type PakFetchFn,
} from "../../src/fs/readers.ts";
import { PakFileSystem } from "../../src/fs/virtual_fs.ts";
import { comGameDirIsValid, SysError } from "../../src/platform/sys.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { comInit } from "../../src/host/content_check.ts";
import { comInitArgv, comSetContent } from "../../src/console/args.ts";
import { quakeContent } from "../../src/games/quake/content.ts";
import { crcInit, crcProcessByte } from "../../src/util/crc.ts";
import "../../src/server/physics.ts";
import "../../src/host/startup.ts";
import { GD_PAK_PATH } from "../../src/platform/deno/game_data.ts";
import { cvarSet } from "../../src/console/cvar.ts";

comSetContent(quakeContent);

/** A file of a pak */
type PakEntry = [name: string, body: Uint8Array];

/** Files by name, as text */
type TextFiles = Record<string, string>;

/** What a stub server has at a URL */
type ServedFile = string | Uint8Array<ArrayBuffer>;

/** The Range header of a request, null without one */
function rangeOf(init?: RequestInit): string | null {
  return new Headers(init?.headers).get("range");
}

// A game directory's loose files come before its own paks, then the directory
// below (Quakespasm-Spiked common.c COM_AddGameDirectory, COM_FindFile). The
// directories are built in a temp directory: no pak may be tracked.
// A pack of files, a map of name to text
function makePak(files: TextFiles): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const entries = Object.entries(files).map((
    [name, text],
  ): PakEntry => [name, enc.encode(text)]);
  const dirofs = entries.reduce((size, [, data]) => size + data.length, 12);
  const out = new Uint8Array(dirofs + entries.length * 64);
  const view = new DataView(out.buffer);
  out.set(enc.encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, entries.length * 64, true);
  let pos = 12;
  entries.forEach(([name, data], i) => {
    const entry = dirofs + i * 64;
    out.set(data, pos);
    out.set(enc.encode(name), entry);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, data.length, true);
    pos += data.length;
  });
  return out;
}

const tmp = await Deno.makeTempDir({ prefix: "pak_gamedir_loose_" });
globalThis.addEventListener("unload", () => {
  Deno.removeSync(tmp, { recursive: true });
});

/**
 * Writes <tmp>/<name>/pak0.pak holding packed (none when null), and the loose
 * files beside it
 */
async function gameDir(
  name: string,
  packed: TextFiles | null,
  loose: TextFiles = {},
): Promise<string> {
  const dir = tmp + "/" + name;
  await Deno.mkdir(dir);
  if (packed !== null) await Deno.writeFile(dir + "/pak0.pak", makePak(packed));
  for (const [file, text] of Object.entries(loose)) {
    await Deno.writeTextFile(dir + "/" + file, text);
  }
  return dir;
}

/** The search path's progs.dat and csprogs.dat, as text */
function progs() {
  return [
    comLoadFileAsString("progs.dat"),
    comLoadFileAsString("csprogs.dat"),
  ].join(", ");
}

// Test paks are not the original pak0
const wasModified = comArgsState.comModified;

// The search path only grows, so the tests run in order

Deno.test("search order: a directory's loose file beats its own paks", async () => {
  const id1 = await gameDir("id1", {
    "progs.dat": "id1 pak",
    "gfx/palette.lmp": "id1 pak palette",
  }, {
    "progs.dat": "id1 loose",
    "other.dat": "id1 other",
  });
  await comAddPakSequence(id1 + "/pak0.pak");
  assertEqual(progs(), "id1 loose, ", "id1");
  assertEqual(
    comLoadFileAsString("gfx/palette.lmp"),
    "id1 pak palette",
    "the pak still has what the directory lacks",
  );
});

Deno.test("search order: a mod's loose files beat the paks below", async () => {
  const mod = await gameDir("mod", { "a.txt": "mod" }, {
    "progs.dat": "mod loose",
    "csprogs.dat": "mod hud",
  });
  await comAddGameDirectory(mod);
  assertEqual(progs(), "mod loose, mod hud", "mod");
  assertEqual(
    comFileExists("progs.dat"),
    comFileExists("a.txt"),
    "the loose file has its directory's path_id",
  );
  // a loose file outside any game directory still comes after every pak
  comAddVirtualFile("a.txt", new TextEncoder().encode("loose"));
  assertEqual(comLoadFileAsString("a.txt"), "mod", "virtual files last");
});

Deno.test("search order: a higher directory's pak beats a lower loose file", async () => {
  const upper = await gameDir("upper", { "progs.dat": "upper pak" });
  await comAddGameDirectory(upper);
  assertEqual(progs(), "upper pak, mod hud", "upper");
});

Deno.test("search order: a directory with no pak0.pak is mounted with its loose files", async () => {
  const bare = await gameDir("bare", null, { "csprogs.dat": "bare hud" });
  assertEqual(await comAddGameDirectory(bare), 0, "no paks");
  assertEqual(progs(), "upper pak, bare hud", "bare");
});

Deno.test("search order: the player's stored file is read first", async () => {
  const stored = await gameDir("stored", { "c.txt": "stored" });
  comSetUserFiles(
    new Map([[
      (stored + "/csprogs.dat").toLowerCase(),
      new Blob(["stored hud"]),
    ]]),
  );
  try {
    await comAddGameDirectory(stored);
    assertEqual(progs(), "upper pak, stored hud", "stored");
    assertEqual(
      comFileExists("csprogs.dat"),
      comFileExists("c.txt"),
      "a stored file has its directory's path_id",
    );
  } finally {
    comSetUserFiles(new Map());
    comArgsState.comModified = wasModified; // the last loose progs test
  }
});

// Lazily opened paks: comFetchPak reads only the directory of a pak bigger
// than com_lazypaksize, then reads entries from disk (Deno) or with HTTP
// Range requests (browser).
const MAP_SIZE = 40000;

// over the 32k that keeps b_*.bsp item models eager

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePakLazy(entries: PakEntry[]): Uint8Array<ArrayBuffer> {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

function testEntries(prefix: string): PakEntry[] {
  const map = new Uint8Array(MAP_SIZE).fill(7);
  return [
    [prefix + "/progs.dat", new TextEncoder().encode("progs")],
    ["maps/" + prefix + ".bsp", map],
    ["maps/b_" + prefix + ".bsp", new TextEncoder().encode("item")],
    [prefix + "/sound/a.wav", new TextEncoder().encode("wav")],
  ];
}

function text(name: string): string | null {
  const file = comFindFile(name);
  return file === null ? null : new TextDecoder().decode(file.data);
}

// Stub fetch serving files by URL; honourRange false acts like
// python3 -m http.server, which ignores Range.
function stubFetch(
  files: Map<string, Uint8Array<ArrayBuffer>>,
  honourRange: boolean,
  log: string[],
): PakFetchFn {
  return (url, init) => {
    const body = files.get(url);
    const range = rangeOf(init);
    log.push(range === null ? "GET" : range);
    if (body === undefined) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }
    if (range === null || !honourRange) {
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-length": String(body.length) },
        }),
      );
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    assertExists(m);
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), body.length - 1);
    return Promise.resolve(
      new Response(body.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${body.length}` },
      }),
    );
  };
}

async function withLazyPaks(fn: () => Promise<void>): Promise<void> {
  const wasModified = comArgsState.comModified;
  comSetLazyPakSize(0);
  try {
    await fn();
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    comArgsState.comModified = wasModified; // test paks are not the original pak0
  }
}

Deno.test("COM_PakEntryIsDeferred: maps and unread rerelease files are deferred, engine files are not", () => {
  assertEqual(comPakEntryIsDeferred("maps/e1m1.bsp", 500000), true, "map");
  assertEqual(
    comPakEntryIsDeferred("maps/b_shell0.bsp", 2000),
    false,
    "item model",
  );
  // LibreQuake's b_bh100.bsp is 42004 bytes
  assertEqual(
    comPakEntryIsDeferred("maps/b_bh100.bsp", 42004),
    false,
    "item model over 32k",
  );
  assertEqual(
    comPakEntryIsDeferred("maps/bigmap.bsp", 42004),
    true,
    "map over 32k that isn't an item model",
  );
  assertEqual(
    comPakEntryIsDeferred("maps/ad_brk/rock25.bsp", 89516),
    false,
    "brush model in a subdirectory",
  );
  assertEqual(
    comPakEntryIsDeferred("maps/test/test_door.bsp", 99580),
    true,
    "rerelease test map",
  );
  assertEqual(
    comPakEntryIsDeferred("maps/vault/tim14.bsp", 5364724),
    true,
    "rerelease vault map",
  );
  assertEqual(comPakEntryIsDeferred("maps/e1m1.lit", 100), true, ".lit");
  assertEqual(
    comPakEntryIsDeferred("gfx/medieval.wad", 100),
    true,
    "texture wad",
  );
  assertEqual(comPakEntryIsDeferred("gfx.wad", 100), false, "gfx.wad");
  assertEqual(comPakEntryIsDeferred("gfx/palette.lmp", 768), false, "palette");
  assertEqual(
    comPakEntryIsDeferred("sound/misc/menu1.wav", 100),
    false,
    "sound",
  );
  assertEqual(comPakEntryIsDeferred("progs/player.mdl", 100), false, "model");
  assertEqual(comPakEntryIsDeferred("progs/player.md5mesh", 100), true, "md5");
  assertEqual(comPakEntryIsDeferred("vault/x.png", 100), true, "vault");
  assertEqual(
    comPakEntryIsDeferred("archive/Worldcraft/ctf.wad", 100),
    true,
    "ctf archive",
  );
  assertEqual(
    comPakEntryIsDeferred("archive/ctf1.bsp", 100),
    true,
    "ctf archive map",
  );
});

Deno.test("COM_FetchPak in Deno reads a big pak's entries from disk on demand", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await withLazyPaks(async () => {
      await Deno.writeFile(
        dir + "/pak0.pak",
        makePakLazy(testEntries("lazyfs")),
      );
      assertEqual(await comAddPakSequence(dir + "/pak0.pak"), 1, "pak added");
      assertEqual(
        text("lazyfs/progs.dat"),
        "progs",
        "progs read synchronously",
      );
      assertEqual(
        comFindFile("maps/lazyfs.bsp")?.size,
        MAP_SIZE,
        "map read synchronously too",
      );
      assertEqual(
        comFindFile("maps/lazyfs.bsp")?.data[MAP_SIZE - 1],
        7,
        "map bytes",
      );
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_FetchPak over HTTP with Range: directory and engine files at load, maps on COM_EnsureFile", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const files = new Map([[
      "http://pak.test/a/pak0.pak",
      makePakLazy(testEntries("lazyhttp")),
    ]]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, log));

    assertEqual(
      await comAddPakSequence("http://pak.test/a/pak0.pak"),
      1,
      "pak added",
    );
    assertEqual(text("lazyhttp/progs.dat"), "progs", "progs fetched at load");
    assertEqual(
      text("maps/b_lazyhttp.bsp"),
      "item",
      "item model fetched at load",
    );
    assertEqual(text("lazyhttp/sound/a.wav"), "wav", "sound fetched at load");
    comReleaseFile("lazyhttp/progs.dat");
    assertEqual(
      text("lazyhttp/progs.dat"),
      "progs",
      "a file read at mount stays: nothing fetches it on demand",
    );
    assertEqual(
      comFindFile("maps/lazyhttp.bsp"),
      null,
      "map not fetched yet; requests: " + log.join(", "),
    );
    // the directory's listing of loose files, header, directory, one coalesced range for the three engine files (the
    // 40000-byte map between them is under RANGE_GAP), then the 404s for
    // pak1.pak and PAK1.PAK and, without a listing, its loose progs.dat and
    // csprogs.dat
    assertEqual(log.length, 8, "requests at load: " + log.join(", "));
    assertEqual(log[1], "bytes=0-11", "header after the listing");

    assertEqual(await comEnsureFile("maps/lazyhttp.bsp"), true, "map fetched");
    assertEqual(
      comFindFile("maps/lazyhttp.bsp")?.size,
      MAP_SIZE,
      "map available",
    );
    comReleaseFile("maps/lazyhttp.bsp");
    assertEqual(comFindFile("maps/lazyhttp.bsp"), null, "map let go");
  });
});

Deno.test("COM_ReadHead reads the first bytes of a lazy pak's entry with one range, and what is read already with none", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const entries = testEntries("headhttp");
    entries[1][1][0] = 42;
    using _fetch = stubGlobal(
      "fetch",
      stubFetch(
        new Map([["http://pak.test/h/pak0.pak", makePakLazy(entries)]]),
        true,
        log,
      ),
    );
    await comAddPakSequence("http://pak.test/h/pak0.pak");
    const before = log.length;

    const head = await comReadHead("maps/headhttp.bsp", 32);
    assertExists(head);
    assertEqual(head.length, 32, "the first 32 bytes");
    assertEqual(head[0], 42, "of the entry");
    assertEqual(log.length, before + 1, "one request: " + log.join(", "));
    assertEqual(comFindFile("maps/headhttp.bsp"), null, "the rest not fetched");

    const small = await comReadHead("headhttp/sound/a.wav", 32);
    assertExists(small);
    assertEqual(new TextDecoder().decode(small), "wav", "a short file whole");
    assertEqual(await comReadHead("maps/__none.bsp", 32), null, "none");

    await comEnsureFile("maps/headhttp.bsp");
    const requests = log.length;
    assertEqual(
      (await comReadHead("maps/headhttp.bsp", 8))?.length,
      8,
      "bytes",
    );
    assertEqual(log.length, requests, "none for a file in memory");
  });
});

Deno.test("COM_SetDeferSounds leaves a lazy pak's sounds and demos until asked for", async () => {
  await withLazyPaks(async () => {
    const wav = new TextEncoder().encode("wav");
    const files = new Map([[
      "http://pak.test/s/pak0.pak",
      makePakLazy([
        ["defer/progs.dat", new TextEncoder().encode("progs")],
        ["sound/defer.wav", wav],
        ["defer.dem", wav],
      ]),
    ]]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, []));
    comSetDeferSounds(true);
    try {
      await comAddPakSequence("http://pak.test/s/pak0.pak");
    } finally {
      comSetDeferSounds(false);
    }
    assertEqual(text("defer/progs.dat"), "progs", "progs fetched at load");
    assertEqual(text("sound/defer.wav"), null, "sound not fetched");
    assertEqual(text("defer.dem"), null, "demo not fetched");
    assertEqual(comFileExists("sound/defer.wav") >= 0, true, "still listed");
    assertEqual(await comEnsureFile("sound/defer.wav"), true, "asked for");
    assertEqual(text("sound/defer.wav"), "wav", "fetched then");
  });
});

Deno.test("COM_ReleaseOtherMaps lets go of every map's files but the loaded one's", async () => {
  await withLazyPaks(async () => {
    const map = new Uint8Array(MAP_SIZE).fill(7);
    const small = new TextEncoder().encode("small");
    const files = new Map([[
      "http://pak.test/r/pak0.pak",
      makePakLazy([
        ["maps/rel1.bsp", map],
        ["maps/rel1.lit", small],
        ["maps/rel1@v2.bsp", map],
        ["maps/rel10.bsp", map],
        ["maps/rel10@12ab.ent", small],
        ["maps/b_rel.bsp", small],
        ["maps/b_rel.ent", small],
      ]),
    ]]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, []));
    await comAddPakSequence("http://pak.test/r/pak0.pak");
    const names = ["maps/rel1.bsp", "maps/rel1.lit", "maps/rel10.bsp"];
    for (const name of [...names, "maps/b_rel.bsp"]) await comEnsureFile(name);
    assertEqual(text("maps/rel10@12ab.ent"), "small", "a map's .ent comes");

    comReleaseOtherMaps("maps/rel1.bsp");
    assertEqual(text("maps/rel1.lit"), "small", "the loaded map's .lit stays");
    assertEqual(comFindFile("maps/rel1.bsp")?.size, MAP_SIZE, "and its .bsp");
    assertEqual(comFindFile("maps/rel10.bsp"), null, "another map's goes");
    assertEqual(text("maps/rel10@12ab.ent"), null, "with its .ent");
    // changelevel fetches nothing for a .bsp it can already read
    assertEqual(text("maps/b_rel.bsp"), "small", "a small .bsp stays");
    assertEqual(text("maps/b_rel.ent"), "small", "and so does its .ent");

    assertEqual(await comEnsureFile("maps/rel10.bsp"), true, "fetched again");
    comReleaseOtherMaps("maps/rel10.bsp");
    assertEqual(text("maps/rel1.lit"), null, "the last map's .lit goes");

    await comEnsureFile("maps/rel1@v2.bsp");
    comReleaseOtherMaps("maps/rel1@v2.bsp");
    assertEqual(
      comFindFile("maps/rel1@v2.bsp")?.size,
      MAP_SIZE,
      "a loaded map with an @ in its name stays",
    );
  });
});

Deno.test("COM_FetchPak over HTTP falls back to the whole pak when Range is ignored", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const files = new Map([[
      "http://pak.test/b/pak0.pak",
      makePakLazy(testEntries("norange")),
    ]]);
    using _fetch = stubGlobal("fetch", stubFetch(files, false, log));

    assertEqual(
      await comAddPakSequence("http://pak.test/b/pak0.pak"),
      1,
      "pak added",
    );
    assertEqual(
      comFindFile("maps/norange.bsp")?.size,
      MAP_SIZE,
      "whole pak loaded, map included",
    );
    assertEqual(
      log.length,
      6,
      "one request for pak0, two for pak1 (both cases), three for the " +
        "loose files: " + log.join(", "),
    );
  });
});

Deno.test("COM_FetchPak over HTTP treats an optional non-PACK 206 body as missing", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const files = new Map([
      ["http://pak.test/c/pak0.pak", makePakLazy(testEntries("html"))],
      [
        "http://pak.test/c/pak1.pak",
        new TextEncoder().encode("<!doctype html><html></html>"),
      ],
    ]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, log));

    assertEqual(
      await comAddPakSequence("http://pak.test/c/pak0.pak"),
      1,
      "only pak0 added",
    );
  });
});

Deno.test("A deferred map in a later lazy pak shadows an earlier copy until COM_EnsureFile fetches it", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const id1 = new Uint8Array(MAP_SIZE).fill(1);
    const game = new Uint8Array(MAP_SIZE).fill(2);
    const files = new Map([
      ["http://pak.test/d/pak0.pak", makePakLazy([["maps/shadow.bsp", id1]])],
      [
        "http://pak.test/d/game/pak0.pak",
        makePakLazy([["maps/shadow.bsp", game]]),
      ],
    ]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, log));

    assertEqual(
      await comAddPakSequence("http://pak.test/d/pak0.pak"),
      1,
      "id1",
    );
    assertEqual(
      await comEnsureFile("maps/shadow.bsp"),
      true,
      "id1 copy fetched",
    );
    assertEqual(
      await comAddGameDirectory("http://pak.test/d/game"),
      1,
      "game dir",
    );
    assertEqual(
      comFindFile("maps/shadow.bsp"),
      null,
      "game copy not fetched: no fall-through to id1",
    );
    const [a, b] = await Promise.all([
      comEnsureFile("maps/shadow.bsp"),
      comEnsureFile("maps/shadow.bsp"),
    ]);
    assertEqual(a && b, true, "both callers succeed");
    assertEqual(
      log.filter((r) => r === "bytes=12-" + (11 + MAP_SIZE)).length,
      2,
      "one fetch per pak, not per caller",
    );
    assertEqual(comFindFile("maps/shadow.bsp")?.data[0], 2, "game copy wins");
  });
});

Deno.test("COM_EnsureFile returns false when the Range fetch fails", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const files = new Map([[
      "http://pak.test/e/pak0.pak",
      makePakLazy([["maps/gone.bsp", new Uint8Array(MAP_SIZE)]]),
    ]]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, log));
    assertEqual(
      await comAddPakSequence("http://pak.test/e/pak0.pak"),
      1,
      "pak added",
    );
    // the server lost the pak
    using _lost = stubGlobal("fetch", stubFetch(new Map(), true, log));
    assertEqual(await comEnsureFile("maps/gone.bsp"), false, "fetch failed");
    assertEqual(comFindFile("maps/gone.bsp"), null, "still not available");
  });
});

Deno.test("COM_FetchPak splits eager entries farther apart than RANGE_GAP and reports progress to 1", async () => {
  await withLazyPaks(async () => {
    const log: string[] = [];
    const progress: number[] = [];
    const files = new Map([[
      "http://pak.test/f/pak0.pak",
      makePakLazy([
        ["gapa/progs.dat", new Uint8Array(10)],
        ["maps/gap.bsp", new Uint8Array(300 * 1024)], // deferred, wider than RANGE_GAP
        ["gapa/b.wav", new Uint8Array(10)],
        ["gapa/empty.cfg", new Uint8Array(0)],
      ]),
    ]]);
    using _fetch = stubGlobal("fetch", stubFetch(files, true, log));

    assertEqual(
      await comAddPakSequence(
        "http://pak.test/f/pak0.pak",
        (v) => progress.push(v),
      ),
      1,
      "pak added",
    );
    // header, directory, two entry ranges, pak1.pak and PAK1.PAK probes, the
    // listing and the two loose progs
    assertEqual(log.length, 9, "requests: " + log.join(", "));
    assertEqual(comFindFile("gapa/b.wav")?.size, 10, "second range");
    assertEqual(comFindFile("gapa/empty.cfg")?.size, 0, "empty entry found");
    assertEqual(progress[progress.length - 1], 1, "progress ends at 1");
  });
});

// comEnsureFile starts maps/<name>.lit's fetch before the map's. A failure of
// the .lit fetch must never surface as an unhandled rejection, even when the
// map's own load throws first (not in id's C; web-only fetch).
const LIT_SIZE = 1000;

const MAP_START = 12;

const LIT_START = 12 + MAP_SIZE;

// A pack of [ name, Uint8Array ]: header, bodies, then the directory
function makePakLitRejection(entries: PakEntry[]): Uint8Array<ArrayBuffer> {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

// Serves the pak with Range support. A Range starting at an offset in
// `failing` rejects with null after that many ms. A null rejection value makes
// COM_EnsureOneFile's `e.message` throw inside its catch, so the rejection
// escapes it.
function stubFetchLitRejection(
  pakurl: string,
  body: Uint8Array<ArrayBuffer>,
  failing: Map<number, number>,
): PakFetchFn {
  return (url, init) => {
    // only pak0.pak exists; the pak1.pak probes get a 404
    if (url !== pakurl) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }

    const range = rangeOf(init);
    const m = range === null ? null : /^bytes=(\d+)-(\d+)$/.exec(range);
    if (m === null) {
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-length": String(body.length) },
        }),
      );
    }
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), body.length - 1);
    const delay = failing.get(start);
    if (delay !== undefined) {
      return new Promise((_res, rej) => setTimeout(() => rej(null), delay));
    }
    return Promise.resolve(
      new Response(body.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${body.length}` },
      }),
    );
  };
}

async function run(
  name: string,
  failing: Map<number, number>,
  check: () => Promise<void>,
  extra: PakEntry[] = [],
): Promise<void> {
  const wasModified = comArgsState.comModified;
  const unhandled: unknown[] = [];
  const onUnhandled = (ev: PromiseRejectionEvent) => {
    ev.preventDefault();
    unhandled.push(ev.reason);
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  comSetLazyPakSize(0);
  try {
    const body = makePakLitRejection([
      ["maps/" + name + ".bsp", new Uint8Array(MAP_SIZE)],
      ["maps/" + name + ".lit", new Uint8Array(LIT_SIZE)],
      ...extra,
    ]);
    const pakurl = "http://pak.test/" + name + "/pak0.pak";
    using _fetch = stubGlobal(
      "fetch",
      stubFetchLitRejection(pakurl, body, new Map()),
    );
    assertEqual(await comAddPakSequence(pakurl), 1, "pak added");
    using _failing = stubGlobal(
      "fetch",
      stubFetchLitRejection(pakurl, body, failing),
    );
    await check();
    // let a late rejection settle
    await new Promise((r) => setTimeout(r, 100));
    assertEqual(unhandled.length, 0, "unhandled rejections");
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    comArgsState.comModified = wasModified;
  }
}

Deno.test("A .lit fetch that rejects after the map load threw is not an unhandled rejection", async () => {
  await run("litrej1", new Map([[MAP_START, 0], [LIT_START, 30]]), async () => {
    let threw = false;
    try {
      await comEnsureFile("maps/litrej1.bsp");
    } catch {
      threw = true;
    }
    assertEqual(threw, true, "the map load failure reaches the caller");
  });
});

Deno.test("A .lit fetch that rejects does not fail a map that loaded", async () => {
  await run("litrej2", new Map([[LIT_START, 0]]), async () => {
    assertEqual(await comEnsureFile("maps/litrej2.bsp"), true, "map fetched");
  });
});

Deno.test("comEnsureFile fetches a map's bots/navigation .nav with it", async () => {
  const nav = new TextEncoder().encode("NAV2 graph");
  await run("navmap", new Map(), async () => {
    const navname = "bots/navigation/navmap.nav";
    assertEqual(comFindFile(navname), null, "a .nav waits for its map");
    assertEqual(await comEnsureFile("maps/navmap.bsp"), true, "map fetched");
    const file = comFindFile(navname);
    assertExists(file, "the .nav came with its map");
    assertEqual(new TextDecoder().decode(file.data), "NAV2 graph", "its bytes");
  }, [["bots/navigation/navmap.nav", nav]]);
});

// comAddPakSequence: pak0.pak, pak1.pak, ... as comAddGameDirectory loads them
// A pack with one file: 12-byte header, the file's bytes, then a 64-byte
// directory entry (56-byte name, filepos, filelen).
function makePakSequence(
  name: string,
  text: string,
): Uint8Array<ArrayBuffer> {
  const body = new TextEncoder().encode(text);
  const dirofs = 12 + body.length;
  const bytes = new Uint8Array(dirofs + 64);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64, true);
  bytes.set(body, 12);
  bytes.set(new TextEncoder().encode(name), dirofs);
  view.setInt32(dirofs + 56, 12, true);
  view.setInt32(dirofs + 60, body.length, true);
  return bytes;
}

function readText(name: string): string | null {
  const file = comFindFile(name);
  return file === null ? null : new TextDecoder().decode(file.data);
}

Deno.test("COM_AddPakSequence loads pak0 then pak1, pak1 first in the search path, and stops at a gap", async () => {
  const dir = await Deno.makeTempDir();
  const wasModified = comArgsState.comModified;
  try {
    await Deno.writeFile(
      dir + "/pak0.pak",
      makePakSequence("pakseq/a.txt", "shareware"),
    );
    await Deno.writeFile(
      dir + "/pak1.pak",
      makePakSequence("pakseq/a.txt", "registered"),
    );
    await Deno.writeFile(
      dir + "/pak3.pak",
      makePakSequence("pakseq/b.txt", "after a gap"),
    );

    const count = await comAddPakSequence(dir + "/pak0.pak");
    assertEqual(count, 3, "pak0 and pak1, then pak3 past the gap by name");
    assertEqual(readText("pakseq/a.txt"), "registered", "pak1 overrides pak0");
    assertEqual(readText("pakseq/b.txt"), "after a gap", "pak3 loaded");
  } finally {
    comArgsState.comModified = wasModified; // test paks are not the original pak0
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_AddPakSequence treats a pak1 that is not a PACK (e.g. an index.html fallback) as missing", async () => {
  const dir = await Deno.makeTempDir();
  const wasModified = comArgsState.comModified;
  try {
    await Deno.writeFile(
      dir + "/pak0.pak",
      makePakSequence("pakseq/d.txt", "pak0"),
    );
    await Deno.writeFile(
      dir + "/pak1.pak",
      new TextEncoder().encode("<!doctype html><html></html>"),
    );
    assertEqual(
      await comAddPakSequence(dir + "/pak0.pak"),
      1,
      "only pak0 added, no Sys_Error",
    );
    assertEqual(readText("pakseq/d.txt"), "pak0", "pak0 loaded");
  } finally {
    comArgsState.comModified = wasModified;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_AddPakSequence loads a URL not named pak0.pak on its own", async () => {
  const dir = await Deno.makeTempDir();
  const wasModified = comArgsState.comModified;
  try {
    await Deno.writeFile(
      dir + "/quake.pak",
      makePakSequence("pakseq/e.txt", "other name"),
    );
    await Deno.writeFile(
      dir + "/pak1.pak",
      makePakSequence("pakseq/f.txt", "not probed"),
    );
    assertEqual(
      await comAddPakSequence(dir + "/quake.pak"),
      1,
      "one pak added",
    );
    assertEqual(readText("pakseq/e.txt"), "other name", "quake.pak loaded");
    assertEqual(readText("pakseq/f.txt"), null, "no sequence probe");
  } finally {
    comArgsState.comModified = wasModified;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("without a pak0, a pak1 mounts only as a pak by name", async () => {
  const dir = await Deno.makeTempDir();
  const wasModified = comArgsState.comModified;
  try {
    await Deno.writeFile(
      dir + "/pak1.pak",
      makePakSequence("pakseq/c.txt", "orphan"),
    );
    // Quakespasm-Spiked: the pakN run ends at pak0; pak1.pak is then found
    // among the folder's other paks
    assertEqual(await comAddPakSequence(dir + "/pak0.pak"), 1, "pak1 added");
    assertEqual(readText("pakseq/c.txt"), "orphan", "pak1 loaded");
  } finally {
    comArgsState.comModified = wasModified;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_AddPakSequence finds upper-case PAK0.PAK and PAK1.PAK, as copied from a Windows install", async () => {
  const dir = await Deno.makeTempDir();
  const wasModified = comArgsState.comModified;
  try {
    await Deno.writeFile(
      dir + "/PAK0.PAK",
      makePakSequence("pakseq/upper0.txt", "upper pak0"),
    );
    await Deno.writeFile(
      dir + "/PAK1.PAK",
      makePakSequence("pakseq/upper1.txt", "upper pak1"),
    );
    assertEqual(
      await comAddPakSequence(dir + "/pak0.pak"),
      2,
      "both paks added",
    );
    assertEqual(readText("pakseq/upper1.txt"), "upper pak1", "pak1 loaded");
  } finally {
    comArgsState.comModified = wasModified;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_AddPakSequence does not ask for Icaro's base pak in upper case", async () => {
  await withLazyPaks(async () => {
    const dir = "http://pak.test/static/icaro/icaro/";
    const asked: string[] = [];
    // as a case-insensitive disk would answer, with an older build
    const stub = stubFetch(
      new Map([[dir + "PAK0.PAK", makePakLazy(testEntries("stale"))]]),
      true,
      [],
    );
    using _fetch = stubGlobal("fetch", (url: string, init?: RequestInit) => {
      asked.push(url);
      return stub(url, init);
    });

    assertEqual(await comAddPakSequence(dir + "pak0.pak"), 0, "no pak added");
    assertEqual(asked.includes(dir + "PAK0.PAK"), false, asked.join(", "));
  });
});

Deno.test("COM_AddPakSequence: a pak0.pak that is not a PACK is an error, not a PAK0.PAK probe", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeFile(
      dir + "/pak0.pak",
      new TextEncoder().encode("<!doctype html><html></html>"),
    );
    let error: string | null = null;
    try {
      await comAddPakSequence(dir + "/pak0.pak");
    } catch (e) {
      assertInstanceOf(e, Error);
      error = e.message;
    }

    assertEqual(
      error !== null && error.includes("is not a packfile"),
      true,
      "Sys_Error: " + error,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_EnsureFile looks for loose files in each base path in order", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(dir + "/game/maps", { recursive: true });
    await Deno.mkdir(dir + "/id1/maps", { recursive: true });
    await Deno.writeTextFile(dir + "/game/maps/loosea.bsp", "game");
    await Deno.writeTextFile(dir + "/id1/maps/loosea.bsp", "id1");
    await Deno.writeTextFile(dir + "/id1/maps/looseb.bsp", "id1 only");
    comSetLooseFileBasePaths([dir + "/game/", dir + "/id1/"]);
    assertEqual(await comEnsureFile("maps/loosea.bsp"), true, "a found");
    assertEqual(readText("maps/loosea.bsp"), "game", "game dir first");
    assertEqual(await comEnsureFile("maps/looseb.bsp"), true, "b found");
    assertEqual(
      readText("maps/looseb.bsp"),
      "id1 only",
      "falls through to id1",
    );
    assertEqual(
      await comEnsureFile("maps/loosec.bsp"),
      false,
      "missing everywhere",
    );
  } finally {
    comSetLooseFileBasePath("static/");
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("COM_CheckRegistered sets registered from gfx/pop.lmp", () => {
  // big-endian dump of the pop[] table from common.c, as stored in pak1
  // A table kept in rows: deno fmt would give each entry its own line
  // deno-fmt-ignore
  const popShorts = [
		0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
		0x0000, 0x0000, 0x6600, 0x0000, 0x0000, 0x0000, 0x6600, 0x0000,
		0x0000, 0x0066, 0x0000, 0x0000, 0x0000, 0x0000, 0x0067, 0x0000,
		0x0000, 0x6665, 0x0000, 0x0000, 0x0000, 0x0000, 0x0065, 0x6600,
		0x0063, 0x6561, 0x0000, 0x0000, 0x0000, 0x0000, 0x0061, 0x6563,
		0x0064, 0x6561, 0x0000, 0x0000, 0x0000, 0x0000, 0x0061, 0x6564,
		0x0064, 0x6564, 0x0000, 0x6469, 0x6969, 0x6400, 0x0064, 0x6564,
		0x0063, 0x6568, 0x6200, 0x0064, 0x6864, 0x0000, 0x6268, 0x6563,
		0x0000, 0x6567, 0x6963, 0x0064, 0x6764, 0x0063, 0x6967, 0x6500,
		0x0000, 0x6266, 0x6769, 0x6a68, 0x6768, 0x6a69, 0x6766, 0x6200,
		0x0000, 0x0062, 0x6566, 0x6666, 0x6666, 0x6666, 0x6562, 0x0000,
		0x0000, 0x0000, 0x0062, 0x6364, 0x6664, 0x6362, 0x0000, 0x0000,
		0x0000, 0x0000, 0x0000, 0x0062, 0x6662, 0x0000, 0x0000, 0x0000,
		0x0000, 0x0000, 0x0000, 0x0061, 0x6661, 0x0000, 0x0000, 0x0000,
		0x0000, 0x0000, 0x0000, 0x0000, 0x6500, 0x0000, 0x0000, 0x0000,
		0x0000, 0x0000, 0x0000, 0x0000, 0x6400, 0x0000, 0x0000, 0x0000
	];
  const data = new Uint8Array(256);
  for (let i = 0; i < 128; i++) {
    data[2 * i] = popShorts[i] >> 8;
    data[2 * i + 1] = popShorts[i] & 0xff;
  }

  const pack = handPack({ files: [], data: data.buffer });

  try {
    comInit(); // shareware: no pop.lmp
    assertExists(comArgsState.registered);
    assertEqual(comArgsState.registered.value, 0, "shareware");

    comAddPack(pack);
    pack.files = handPack({
      files: [{ name: "gfx/pop.lmp", filepos: 0, filelen: 256 }],
    }).files;
    comInitArgv(["quake", "-game", "x"]);
    comInit();
    assertEqual(comArgsState.registered.value, 1, "registered");
    // QuakeSpasm common.c: CVAR_ROM
    cvarSet("registered", "0");
    assertEqual(comArgsState.registered.value, 1, "read-only");
    assertEqual(
      comArgsState.cmdline?.string,
      "quake -game x ",
      "cmdline cvar",
    );

    data[21] ^= 1;
    assertThrows(
      () => comInit(),
      /Corrupted data file/,
      "corrupted pop.lmp is a Sys_Error",
    );
  } finally {
    pack.files = [];
    comInitArgv([]);
  }
});

Deno.test("content with no registered version runs modified and stays at 0", () => {
  const modified = comArgsState.comModified;
  assertExists(comArgsState.registered);
  const registered = comArgsState.registered.value;
  try {
    comArgsState.registered.value = 0; // an earlier test's check sets it
    comArgsState.comModified = true;
    for (const content of [null, { ...quakeContent, registeredPic: null }]) {
      comSetContent(content);
      comInit(); // a sysError with Quake's content
      assertEqual(comArgsState.registered.value, 0, "registered");
      assertEqual(comArgsState.staticRegistered, 0, "static_registered");
    }
  } finally {
    comSetContent(quakeContent);
    comArgsState.comModified = modified;
    comArgsState.registered.value = registered;
  }
});

Deno.test("a modified pak is a Sys_Error on shareware (common.c com_modified)", () => {
  try {
    comArgsState.comModified = false;
    comInit(); // shareware (no gfx/pop.lmp), unmodified: fine

    // any pak that isn't the id1 pak0.pak sets comModified
    const buf = new ArrayBuffer(12 + 64);
    const view = new DataView(buf);
    view.setUint32(0, 0x5041434b); // "PACK"
    view.setInt32(4, 12, true);
    view.setInt32(8, 64, true);
    comLoadPackFile("mod.pak", buf);
    assertEqual(comArgsState.comModified, true, "mod pak sets com_modified");

    assertThrows(
      () => comInit(),
      /registered version to use modified games/,
      "shareware + modified is a Sys_Error",
    );
  } finally {
    comArgsState.comModified = false;
  }
});

// id1's pak0.pak isn't in the repository, so build a directory with its file
// count and directory CRC (game_files.ts PAK0_COUNT 339 and PAK0_CRC 32981, from
// common.c). Two name bytes of the last entry are chosen to reach the CRC;
// the names are otherwise empty. A player's own id1 pak0 must not count as
// modified, or the registered check refuses it.
Deno.test("a pak with id1 pak0's directory is not modified", () => {
  const count = 339;
  const dirlen = count * 64;
  const buf = new Uint8Array(12 + dirlen);
  const view = new DataView(buf.buffer);
  buf.set([0x50, 0x41, 0x43, 0x4b], 0); // "PACK"
  view.setInt32(4, 12, true);
  view.setInt32(8, dirlen, true);
  const at = buf.length - 64 + 54; // the last entry's name bytes 54 and 55
  let prefix = crcInit();
  for (let i = 12; i < at; i++) prefix = crcProcessByte(prefix, buf[i]);
  let found = false;
  for (let v = 0; v < 65536 && found === false; v++) {
    let crc = crcProcessByte(crcProcessByte(prefix, v >> 8), v & 255);
    for (let i = at + 2; i < buf.length; i++) {
      crc = crcProcessByte(crc, buf[i]);
    }
    if (crc === 32981) {
      buf[at] = v >> 8;
      buf[at + 1] = v & 255;
      found = true;
    }
  }
  assertEqual(found, true, "a directory with the CRC exists");
  comArgsState.comModified = false;
  try {
    comLoadPackFile("pak0.pak", buf.buffer);
    assertEqual(
      comArgsState.comModified,
      false,
      "pak0.pak count and directory CRC",
    );
  } finally {
    comArgsState.comModified = false;
  }
});

// The repository has no id1 pak, so the pak0 count and directory CRC check
// is shown from the other side: the data's pak0.pak (LibreQuake) has its
// own directory, so it counts as modified, as in Quake. Icaro's base can't
// stand in: its marker file exempts its pak from this check.
const haveLibreQuake = (() => {
  try {
    return Deno.statSync(GD_PAK_PATH).isFile;
  } catch {
    return false;
  }
})();

Deno.test({
  name: "LibreQuake's pak0.pak is not id1's (com_modified)",
  ignore: !haveLibreQuake,
}, () => {
  comArgsState.comModified = false;
  try {
    comLoadPackFile("pak0.pak", Deno.readFileSync(GD_PAK_PATH).buffer);
    assertEqual(
      comArgsState.comModified,
      true,
      "pak0.pak count and directory CRC",
    );
  } finally {
    comArgsState.comModified = false;
  }
});

Deno.test("PakFileSystem: O(1) pack index keeps first-entry-wins duplicates and supports hand-built packs + post-mount mutation", () => {
  const fs = new PakFileSystem();

  // Duplicate entries inside one pak: first entry must win
  const dupBytes = makePakLazy([
    ["dup.txt", new TextEncoder().encode("first")],
    ["dup.txt", new TextEncoder().encode("second")],
  ]);
  fs.addPack(fs.loadPackFile("dup.pak", dupBytes.buffer));
  assertEqual(fs.loadFileAsString("dup.txt"), "first", "first duplicate wins");

  // Hand-built pack with real Pack/Packfile fields: data in memory, no reader,
  // entries without their own data.
  const entry = (name: string, filepos: number, filelen: number): Packfile => {
    const f = new Packfile();
    f.name = name;
    f.filepos = filepos;
    f.filelen = filelen;
    return f;
  };
  const payload = new TextEncoder().encode("mock-one|mock-two");
  const mockPack = new Pack();
  mockPack.filename = "mock.pak";
  mockPack.files = [entry("mock1.txt", 0, 8)];
  mockPack.data = payload.buffer;
  fs.addPack(mockPack);
  assertEqual(
    fs.loadFileAsString("mock1.txt"),
    "mock-one",
    "hand-built pack lookup",
  );

  // Mutating pack.files via push after mount invalidates cached index
  mockPack.files.push(entry("mock2.txt", 9, 8));
  assertEqual(
    fs.loadFileAsString("mock2.txt"),
    "mock-two",
    "post-mount push visible",
  );

  // Reassigning pack.files after mount invalidates cached index
  mockPack.files = [entry("mock3.txt", 0, 4)];
  assertEqual(
    fs.findFile("mock1.txt"),
    null,
    "removed entry gone after reassign",
  );
  assertEqual(
    fs.loadFileAsString("mock3.txt"),
    "mock",
    "reassigned entry visible",
  );
});

Deno.test("PakFileSystem: a game directory's loose files of any name come before its paks", async () => {
  const dir = await Deno.makeTempDir({ prefix: "pak_fs_iso_order_" });
  try {
    const mkDir = async (
      name: string,
      packed: TextFiles | null,
      loose: TextFiles = {},
    ) => {
      const p = dir + "/" + name;
      await Deno.mkdir(p, { recursive: true });
      if (packed !== null) {
        await Deno.writeFile(p + "/pak0.pak", makePak(packed));
      }
      for (const [k, v] of Object.entries(loose)) {
        await Deno.mkdir(p + "/" + k.slice(0, k.lastIndexOf("/") + 1), {
          recursive: true,
        });
        await Deno.writeTextFile(p + "/" + k, v);
      }
      return p;
    };

    const fs = new PakFileSystem();
    const base = await mkDir("id1", {
      "progs.dat": "base-pak-progs",
      "maps/start.bsp": "base-pak-map",
      "normal.txt": "base-pak-normal",
    }, {
      "progs.dat": "base-loose-progs",
      "maps/start.lit": "base-loose-lit",
    });
    const mod = await mkDir("mod", { "mod_only.txt": "mod-pak" }, {
      "normal.txt": "mod-loose-normal",
    });
    const bare = await mkDir("bare", null, { "maps/bare.bsp": "bare-map" });

    await fs.addPakSequence(base + "/pak0.pak");
    assertEqual(
      fs.loadFileAsString("progs.dat"),
      "base-loose-progs",
      "loose progs.dat beats its own pak",
    );
    // Quakespasm-Spiked gl_model.c Mod_LoadLighting takes a .lit from the
    // map's directory or above: the loose one beside the pak's map is
    assertEqual(
      fs.fileExists("maps/start.lit"),
      fs.fileExists("maps/start.bsp"),
      "a loose .lit beside a map in a pak has the map's path_id",
    );
    assertEqual(
      fs.fileSource("maps/start.lit"),
      base + "/maps/start.lit",
      "the .lit is the loose file",
    );
    assertEqual(
      fs.fileSource("maps/start.bsp"),
      base + "/pak0.pak",
      "the map is the pak's",
    );

    await fs.addGameDirectory(mod);
    assertEqual(
      fs.loadFileAsString("normal.txt"),
      "mod-loose-normal",
      "a mod's loose file beats the paks below",
    );
    assertEqual(
      fs.fileExists("normal.txt"),
      fs.fileExists("mod_only.txt"),
      "a loose file shares its directory's path_id",
    );

    // A loose file outside every game directory comes after every pak
    fs.addVirtualFile("mod_only.txt", new TextEncoder().encode("virtual"));
    assertEqual(fs.loadFileAsString("mod_only.txt"), "mod-pak", "pak first");
    fs.addVirtualFile("loose_only.txt", new TextEncoder().encode("only"));
    assertEqual(fs.fileExists("loose_only.txt"), 0, "virtual path_id 0");

    // A game directory needs no pak0.pak (Quakespasm-Spiked
    // comAddGameDirectory); on disk any directory is one
    assertEqual(await fs.gameDirPathExists(bare), true, "pak-less directory");
    assertEqual(await fs.gameDirExists("bare"), true, "beside the base");
    assertEqual(await fs.gameDirExists("typo"), false, "missing directory");
    assertEqual(fs.listGameDirs().includes("bare"), true, "listed");
    assertEqual(await fs.addGameDirectory(bare), 0, "mounted without paks");
    assertEqual(fs.loadFileAsString("maps/bare.bsp"), "bare-map", "its map");
    assertEqual(
      fs.loadFileAsString("progs.dat"),
      "base-loose-progs",
      "the directories below still answer",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("PakFileSystem: the base's own game directory is id1, or Icaro's icaro/icaro", async () => {
  const dir = await Deno.makeTempDir({ prefix: "pak_fs_base_dir_" });
  try {
    const mkDir = async (name: string, packed: TextFiles) => {
      const p = dir + "/" + name;
      await Deno.mkdir(p, { recursive: true });
      if (packed) await Deno.writeFile(p + "/pak0.pak", makePak(packed));
      return p;
    };
    const icaro = await mkDir("icaro/icaro", { "maps/start.bsp": "base" });
    const mod = await mkDir("icaro/mymod", { "maps/mod.bsp": "mod" });
    const lq = await mkDir("librequake/id1", { "maps/start.bsp": "lq" });
    const plain = await mkDir("plain", { "maps/start.bsp": "plain" });
    const twice = await mkDir("quake/quake", { "maps/start.bsp": "quake" });

    // as game_files.ts's: the base names are no mod's
    const fs = new PakFileSystem({ isValidGameDir: comGameDirIsValid });
    await fs.addPakSequence(icaro + "/pak0.pak");
    assertEqual(fs.baseGameDirName(), "icaro", "Icaro's base");
    assertEqual(fs.gameDirName(), "icaro", "com_gamedir with no mod");
    assertEqual(fs.baseDirectory(), dir + "/icaro", "its basedir");
    assertEqual(fs.listGameDirs().join(), "mymod", "its mods, not itself");
    assertEqual(await fs.gameDirExists("mymod"), true, "a mod beside it");
    await fs.addGameDirectory(mod);
    assertEqual(fs.gameDirName(), "mymod", "com_gamedir with a mod");
    assertEqual(fs.baseGameDirName(), "icaro", "the base's stays");
    assertEqual(
      fs.modDirs().map((d) => d.name).join(),
      "mymod",
      "the mod only",
    );

    for (
      const [root, basedir] of [[lq, dir + "/librequake"], [plain, plain], [
        twice,
        twice,
      ]]
    ) {
      const other = new PakFileSystem();
      await other.addPakSequence(root + "/pak0.pak");
      assertEqual(other.baseGameDirName(), "id1", root);
      assertEqual(other.gameDirName(), "id1", root + " com_gamedir");
      assertEqual(other.baseDirectory(), basedir, root + " basedir");
    }
    assertEqual(
      new PakFileSystem().baseGameDirName(),
      "id1",
      "nothing mounted",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// A web server with listings of loose files (LOOSE_LISTING_FILE): url -> body
function listedServer(
  files: Map<string, ServedFile>,
  log: string[],
): PakFetchFn {
  return (url, init) => {
    const range = rangeOf(init);
    log.push(
      url.replace("http://h.test/", "") +
        (range === null ? "" : " " + range),
    );
    let body = files.get(url);
    // a single-page host answers every missing name but a pak with its page
    if (
      body === undefined && url.startsWith("http://h.test/spa/") &&
      !url.toLowerCase().endsWith(".pak")
    ) {
      body = "<!doctype html><title>app</title>";
    }
    if (body === undefined) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }
    const bytes = typeof body === "string" ?
      new TextEncoder().encode(body) :
      body;
    if (range !== null) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      assertExists(m);
      const start = parseInt(m[1], 10);
      const end = Math.min(parseInt(m[2], 10), bytes.length - 1);
      return Promise.resolve(
        new Response(bytes.slice(start, end + 1), {
          status: 206,
          headers: {
            "content-range": `bytes ${start}-${end}/${bytes.length}`,
          },
        }),
      );
    }
    return Promise.resolve(new Response(bytes, { status: 200 }));
  };
}

function listing(files: Record<string, number>): string {
  return JSON.stringify({ files: Object.entries(files) });
}

Deno.test("PakFileSystem readHead reads a listed loose file's first bytes: a 206 reply keeps nothing, a 200 that ignored the range keeps the file", async () => {
  const body = new Uint8Array(100).map((_, i) => i);
  const files = new Map<string, ServedFile>([
    [
      "http://h.test/id1/" + LOOSE_LISTING_FILE,
      listing({
        "textures/a.tga": 100,
        "textures/b.tga": 100,
        "textures/small.tga": 10,
        [GAME_MODULE_FILE]: 6,
      }),
    ],
    ["http://h.test/id1/textures/a.tga", body],
    ["http://h.test/id1/textures/b.tga", body],
    ["http://h.test/id1/textures/small.tga", body.subarray(0, 10)],
    ["http://h.test/id1/" + GAME_MODULE_FILE, "icaro\n"],
  ]);
  const log: string[] = [];
  const ranged = listedServer(files, log);
  // a server that doesn't do ranges answers 200 with the whole file
  const ignoring: PakFetchFn = (url, init) =>
    ranged(url, url.endsWith("b.tga") ? undefined : init);
  const fs = new PakFileSystem({ fetchFn: ignoring });
  await fs.addPakSequence("http://h.test/id1/pak0.pak");
  log.length = 0;

  const a = await fs.readHead("textures/a.tga", 32);
  assertExists(a);
  assertEqual(a.length, 32, "32 bytes");
  assertEqual(a[31], 31, "the first");
  assertEqual(
    log.join(),
    "id1/textures/a.tga bytes=0-31",
    "one ranged request",
  );
  assertEqual(fs.findFile("textures/a.tga"), null, "the rest not kept");

  log.length = 0;
  const b = await fs.readHead("textures/b.tga", 32);
  assertExists(b);
  assertEqual(b.length, 32, "a 200 gives the first 32 bytes");
  assertEqual(b[31], 31, "of the file");
  assertEqual(log.length, 1, "one request");
  assertEqual(fs.findFile("textures/b.tga")?.data.length, 100, "and keeps it");
  await fs.readHead("textures/b.tga", 32);
  assertEqual(log.length, 1, "asked for once");

  log.length = 0;
  const small = await fs.readHead("textures/small.tga", 32);
  assertExists(small);
  assertEqual(small.length, 10, "a short file whole");
  assertEqual(log.join(), "id1/textures/small.tga", "without a range");

  assertEqual(await fs.readHead("textures/none.tga", 32), null, "none");
});

Deno.test("comReadHead reads a stored (blob) file's first bytes", async () => {
  const stored = await gameDir("storedhead", { "c.txt": "stored" });
  const bytes = new Uint8Array(100).map((_, i) => i);
  comSetUserFiles(
    new Map([[
      (stored + "/textures/blob.tga").toLowerCase(),
      new Blob([bytes]),
    ]]),
  );
  try {
    await comAddGameDirectory(stored);
    const head = await comReadHead("textures/blob.tga", 32);
    assertExists(head);
    assertEqual(head.length, 32, "32 bytes");
    assertEqual(head[31], 31, "the first");
    assertEqual(await comReadHead("textures/none.tga", 32), null, "none");
  } finally {
    comSetUserFiles(new Map());
    comArgsState.comModified = wasModified;
  }
});

Deno.test("PakFileSystem over HTTP: a listed loose file beats its pak, fetched at mount unless deferred", async () => {
  const log: string[] = [];
  const files = new Map<string, ServedFile>([
    [
      "http://h.test/id1/pak0.pak",
      makePak({
        "progs.dat": "pak progs",
        "maps/e1m1.bsp": "pak map",
        [GAME_MODULE_FILE]: "quake\n",
      }),
    ],
    [
      "http://h.test/id1/" + LOOSE_LISTING_FILE,
      listing({
        "progs.dat": 11,
        "maps/E1M1.lit": 9,
        "demos/a.dem": 4,
        [GAME_MODULE_FILE]: 6,
      }),
    ],
    ["http://h.test/id1/progs.dat", "loose progs"],
    ["http://h.test/id1/maps/E1M1.lit", "loose lit"],
    ["http://h.test/id1/demos/a.dem", "demo"],
    ["http://h.test/id1/" + GAME_MODULE_FILE, "icaro\n"],
  ]);
  const fs = new PakFileSystem({ fetchFn: listedServer(files, log) });
  assertEqual(await fs.addPakSequence("http://h.test/id1/pak0.pak"), 1, "pak");

  assertEqual(fs.loadFileAsString("progs.dat"), "loose progs", "loose first");
  assertEqual(fs.findFile("maps/e1m1.lit"), null, "a .lit waits for its map");
  assertEqual(await fs.ensureFile("maps/e1m1.bsp"), true, "map ensured");
  assertEqual(
    fs.loadFileAsString("maps/e1m1.lit"),
    "loose lit",
    "a listed .lit beside the pak's map is fetched with it",
  );
  assertEqual(
    fs.fileExists("maps/e1m1.lit"),
    fs.fileExists("maps/e1m1.bsp"),
    "the .lit has the map's path_id",
  );
  assertEqual(fs.findFile("demos/a.dem"), null, "a demo waits");
  assertEqual(fs.unfetchedSize("demos/a.dem"), 4, "with its listed size");
  assertEqual(
    log.some((line) => line.startsWith("id1/csprogs.dat")),
    false,
    "nothing unlisted is asked for: " + log.join(", "),
  );
  assertEqual(await fs.ensureFile("demos/a.dem"), true, "demo fetched");
  assertEqual(fs.loadFileAsString("demos/a.dem"), "demo", "demo read");
  assertEqual(fs.unfetchedSize("demos/a.dem"), -1, "nothing left to fetch");
  fs.releaseFile("demos/a.dem");
  assertEqual(fs.findFile("demos/a.dem"), null, "let go");
  assertEqual(await fs.ensureFile("demos/a.dem"), true, "and fetched again");
  fs.releaseFile("progs.dat");
  assertEqual(
    fs.loadFileAsString("progs.dat"),
    "loose progs",
    "a file read at mount stays: nothing fetches it on demand",
  );
  assertEqual(
    fs.gameModuleName(),
    "quake",
    "icaro-module.txt is read from the paks only",
  );
});

Deno.test("PakFileSystem over HTTP: a listed loose .ent beside a pak's map is fetched with it", async () => {
  const log: string[] = [];
  const files = new Map<string, ServedFile>([
    [
      "http://h.test/id1/pak0.pak",
      makePak({ "maps/e1m1.bsp": "pak map", [GAME_MODULE_FILE]: "quake\n" }),
    ],
    [
      "http://h.test/id1/" + LOOSE_LISTING_FILE,
      listing({
        "maps/e1m1.ent": 5,
        "maps/E1M1@abcd.ent": 6,
        "maps/e1m2.ent": 5,
        [GAME_MODULE_FILE]: 6,
      }),
    ],
    ["http://h.test/id1/maps/e1m1.ent", "plain"],
    ["http://h.test/id1/maps/E1M1@abcd.ent", "crc"],
    ["http://h.test/id1/maps/e1m2.ent", "other"],
    ["http://h.test/id1/" + GAME_MODULE_FILE, "icaro\n"],
  ]);
  const fs = new PakFileSystem({ fetchFn: listedServer(files, log) });
  await fs.addPakSequence("http://h.test/id1/pak0.pak");
  assertEqual(fs.findFile("maps/e1m1.ent"), null, "a .ent waits for its map");

  assertEqual(await fs.ensureFile("maps/e1m1.bsp"), true, "map ensured");
  assertEqual(fs.loadFileAsString("maps/e1m1.ent"), "plain", "plain .ent");
  assertEqual(fs.loadFileAsString("maps/e1m1@abcd.ent"), "crc", "@crc .ent");
  assertEqual(fs.findFile("maps/e1m2.ent"), null, "another map's stays");
  assertEqual(
    log.some((line) => line.includes("e1m2.ent")),
    false,
    "and isn't asked for: " + log.join(", "),
  );
});

Deno.test("csprogs.dat: another game module's is passed over, a game directory's own isn't", async () => {
  const module = (name: string) => ({ [GAME_MODULE_FILE]: name + "\n" });
  const base = { "csprogs.dat": "base hud", ...module("icaro") };
  const hud = async (...paks: TextFiles[]) => {
    const files = new Map(
      paks.map((pak, i) => [`http://h.test/g${i}/pak0.pak`, makePak(pak)]),
    );
    const fs = new PakFileSystem({ fetchFn: listedServer(files, []) });
    for (const url of files.keys()) await fs.addPakSequence(url);
    const data = fs.loadCsprogs();
    return data === null ? null : new TextDecoder().decode(data);
  };
  assertEqual(await hud(base), "base hud", "the base");
  assertEqual(await hud(base, { "a.txt": "" }), "base hud", "a game on it");
  assertEqual(
    await hud(base, { "csprogs.dat": "own hud" }),
    "own hud",
    "a game with its own",
  );
  assertEqual(await hud(base, module("quake")), null, "another module");
  assertEqual(
    await hud(base, { "csprogs.dat": "own hud", ...module("quake") }),
    "own hud",
    "another module's own",
  );
  assertEqual(
    await hud({ "csprogs.dat": "mod hud" }),
    "mod hud",
    "content that names no module",
  );
});

Deno.test("csprogsGameDir: the game directory whose own content holds the program, never a stored or loose one", async () => {
  const hud = { "csprogs.dat": "hud" };
  const mount = async (url: string | null, userPaks?: Map<string, Blob>) => {
    const files = new Map([
      [
        "http://h.test/icaro/pak0.pak",
        makePak({ [GAME_MODULE_FILE]: "icaro\n" }),
      ],
      ["http://h.test/mine/pak0.pak", makePak(hud)],
      ["http://h.test/other/pak0.pak", makePak(hud)],
    ]);
    const fs = new PakFileSystem({
      fetchFn: listedServer(files, []),
      userPaks,
    });
    await fs.addPakSequence("http://h.test/icaro/pak0.pak");
    if (url !== null) await fs.addPakSequence(url);
    return fs;
  };
  assertEqual((await mount(null, undefined)).csprogsGameDir(), null, "none");
  assertEqual(
    (await mount("http://h.test/mine/pak0.pak")).csprogsGameDir(),
    "mine",
    "the site's own pak of a game directory",
  );
  // an added game directory is another name, so it is not the page's
  const fs = await mount("http://h.test/mine/pak0.pak");
  await fs.addPakSequence("http://h.test/other/pak0.pak");
  assertEqual(fs.csprogsGameDir(), "other", "the one added last wins, by name");
  // the player's stored pak in the same game directory wins by name, but is stored
  const stored = new Map([
    ["http://h.test/mine/pak1.pak", new Blob([makePak({ "a.txt": "" })])],
  ]);
  assertEqual(
    (await mount("http://h.test/mine/pak0.pak", stored)).csprogsGameDir(),
    "mine",
    "a stored pak that no program is in changes nothing",
  );
  const own = new Map([
    [
      "http://h.test/mine/pak0.pak",
      new Blob([makePak({ "csprogs.dat": "evil" })]),
    ],
  ]);
  assertEqual(
    (await mount("http://h.test/mine/pak0.pak", own)).csprogsGameDir(),
    null,
    "the player's stored pak in the page's own directory",
  );
  // a loose file kept by the player
  const looseStored = new PakFileSystem({
    fetchFn: listedServer(
      new Map([["http://h.test/mine/pak0.pak", makePak({ "a.txt": "" })]]),
      [],
    ),
    userFiles: new Map([["http://h.test/mine/csprogs.dat", new Blob(["x"])]]),
  });
  await looseStored.addPakSequence("http://h.test/mine/pak0.pak");
  assertEqual(looseStored.csprogsGameDir(), null, "a stored loose file");
});

Deno.test("PakFileSystem over HTTP: a game directory needs a pak0.pak, a listing or a progs.dat", async () => {
  const log: string[] = [];
  const files = new Map<string, ServedFile>([
    [
      "http://h.test/id1/pak0.pak",
      makePak({ "gfx.wad": "wad", [GAME_MODULE_FILE]: "icaro\n" }),
    ],
    [
      "http://h.test/bare/" + LOOSE_LISTING_FILE,
      listing({ "maps/bare.bsp": 8, [GAME_MODULE_FILE]: 6 }),
    ],
    ["http://h.test/bare/maps/bare.bsp", "bare map"],
    ["http://h.test/bare/" + GAME_MODULE_FILE, "quake\n"],
    ["http://h.test/progsonly/progs.dat", "progs"],
    ["http://h.test/spa/pak0.pak", makePak({ "a.txt": "spa pak" })],
  ]);
  const fs = new PakFileSystem({ fetchFn: listedServer(files, log) });
  assertEqual(await fs.addPakSequence("http://h.test/id1/pak0.pak"), 1, "id1");

  assertEqual(await fs.gameDirExists("bare"), true, "a listing");
  assertEqual(await fs.gameDirExists("progsonly"), true, "a progs.dat");
  assertEqual(await fs.gameDirExists("typo"), false, "nothing");
  assertEqual(await fs.gameDirExists("spa"), true, "a pak0.pak");
  assertEqual(
    await fs.gameDirPathExists("http://h.test/spa/sub"),
    false,
    "a single-page host's fallback page is no game directory",
  );

  assertEqual(await fs.addGameDirectory("http://h.test/bare"), 0, "no paks");
  assertEqual(fs.loadFileAsString("maps/bare.bsp"), "bare map", "its map");
  assertEqual(fs.gameModuleName(), "icaro", "the paks' module still plays");
  assertEqual(fs.baseIsOwnData(), true, "the base's pak0.pak still decides");

  // Without a listing, a page for a missing name is no loose file
  assertEqual(await fs.addGameDirectory("http://h.test/spa"), 1, "spa pak");
  assertEqual(fs.findFile("progs.dat"), null, "no progs.dat in a page");
  assertEqual(fs.loadFileAsString("a.txt"), "spa pak", "its pak");
});

Deno.test("probes: a name that leaves its base path reads nothing", async () => {
  const root = await Deno.makeTempDir({ prefix: "pak_traversal_" });
  try {
    await Deno.mkdir(root + "/data/maps", { recursive: true });
    await Deno.writeFile(root + "/secret.bsp", new Uint8Array([1, 2, 3]));
    await Deno.writeFile(root + "/data/maps/ok.bsp", new Uint8Array([4, 5]));
    const requested: string[] = [];
    const fs = new PakFileSystem({
      fetchFn: (url) => {
        requested.push(url);
        return Promise.resolve(new Response("missing", { status: 404 }));
      },
      looseFileBasePaths: [root + "/data/", "http://h.test/x/"],
    });
    assertEqual(await fs.ensureFile("maps/ok.bsp"), true, "inside the base");
    for (
      const name of [
        "../secret.bsp",
        "maps/../../secret.bsp",
        "maps/..\\..\\secret.bsp",
        "/etc/hosts",
      ]
    ) {
      assertEqual(await fs.ensureFile(name), false, name + " is refused");
      assertEqual(fs.findFile(name), null, name + " is not stored");
    }
    assertEqual(fs.findFile("secret.bsp"), null, "the outside file isn't read");
    assertEqual(
      requested.some((u) => u.includes("..")),
      false,
      "and none is requested",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("probes: a single-page host's fallback page or an empty body is no loose file", async () => {
  const log: string[] = [];
  const files = new Map([
    ["http://h.test/spa/pak0.pak", makePak({ "a.txt": "spa pak" })],
    ["http://h.test/real/maps/real.bsp", new Uint8Array([29, 0, 0, 0, 1, 2])],
    ["http://h.test/real/progs.dat", new Uint8Array([6, 0, 0, 0])],
    // a real file may start with '<' (a 60-wide .lmp): fine when typed binary
    ["http://h.test/real/gfx/a.lmp", new Uint8Array([0x3c, 0, 0, 0])],
    ["http://h.test/empty/progs.dat", new Uint8Array(0)],
    ["http://h.test/empty/pak0.pak", makePak({ "a.txt": "empty pak" })],
  ]);
  const server = listedServer(files, log);
  const fetchFn: PakFetchFn = (url, init) =>
    server(url, init).then((r) =>
      url.endsWith("a.lmp") ?
        new Response(r.body, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }) :
        r
    );

  // a mounted game directory with no listing
  const fs = new PakFileSystem({ fetchFn });
  assertEqual(await fs.addGameDirectory("http://h.test/spa"), 1, "spa pak");
  for (const name of ["maps/typo.bsp", "progs/beam.mdl", "progs.dat"]) {
    assertEqual(await fs.ensureFile(name), false, name + " is not ensured");
    assertEqual(fs.findFile(name), null, name + " is not stored");
  }

  // a loose base path that is no game directory
  const bare = new PakFileSystem({
    fetchFn,
    looseFileBasePaths: ["http://h.test/spa/"],
  });
  for (const name of ["maps/typo.bsp", "progs/beam.mdl", "progs.dat"]) {
    assertEqual(await bare.ensureFile(name), false, name + " base path");
    assertEqual(bare.findFile(name), null, name + " base path stored");
  }
  assertEqual(await bare.preloadMaps(["typo"], "http://h.test/spa/"), 0);

  // the same, mounted as a game directory
  const mounted = new PakFileSystem({
    fetchFn,
    looseFileBasePaths: ["http://h.test/spa/"],
  });
  assertEqual(await mounted.addGameDirectory("http://h.test/spa"), 1, "mount");
  for (const name of ["maps/typo.bsp", "progs/beam.mdl", "progs.dat"]) {
    assertEqual(await mounted.ensureFile(name), false, name + " mounted");
    assertEqual(mounted.findFile(name), null, name + " mounted stored");
  }

  // an empty body doesn't override the pak's progs.dat
  const empty = new PakFileSystem({ fetchFn });
  assertEqual(await empty.addGameDirectory("http://h.test/empty"), 1, "pak");
  assertEqual(empty.findFile("progs.dat"), null, "an empty progs.dat");
  assertEqual(await empty.gameDirPathExists("http://h.test/empty"), true);

  // real files are still found
  const real = new PakFileSystem({
    fetchFn,
    looseFileBasePaths: ["http://h.test/real/"],
  });
  assertEqual(await real.ensureFile("maps/real.bsp"), true, "a real map");
  assertEqual(await real.ensureFile("progs.dat"), true, "a real progs.dat");
  assertEqual(await real.ensureFile("gfx/a.lmp"), true, "a '<' lmp");
  assertEqual(real.findFile("gfx/a.lmp")?.size, 4, "its bytes");
});

Deno.test("PakFileSystem: baseIsOwnData only checks base pak0.pak (BASE_PATH_ID)", async () => {
  const fs = new PakFileSystem();
  assertEqual(fs.baseIsOwnData(), false, "empty fs");

  // Engine pak (path_id 0) with marker must NOT lift check
  const engineBytes = makePak({ [GAME_MODULE_FILE]: "icaro\n" });
  const engineFs = new PakFileSystem({
    fetchFn: () => Promise.resolve(new Response(engineBytes)),
  });
  assertEqual(await engineFs.addEnginePak("https://pak.test/engine.pak"), true);
  assertEqual(
    engineFs.baseIsOwnData(),
    false,
    "engine pak cannot lift base check",
  );

  // Base pak0 without marker, followed by base pak1 and mod pak WITH marker: still false
  const plainBase0 = fs.loadPackFile(
    "pak0.pak",
    makePak({ "a.txt": "a" }).buffer,
  );
  const markedBase1 = fs.loadPackFile(
    "pak1.pak",
    makePak({ [GAME_MODULE_FILE]: "icaro\n" }).buffer,
  );
  const markedMod = fs.loadPackFile(
    "mod.pak",
    makePak({ [GAME_MODULE_FILE]: "icaro\n" }).buffer,
  );
  fs.addPack(plainBase0, BASE_PATH_ID);
  fs.addPack(markedBase1, BASE_PATH_ID);
  fs.addPack(markedMod, BASE_PATH_ID + 1);
  assertEqual(
    fs.baseIsOwnData(),
    false,
    "pak1 or mod pak with marker does not lift base check",
  );

  // Base pak0 WITH GAME_MODULE_FILE lifts check
  const ownFs = new PakFileSystem();
  ownFs.addPack(
    ownFs.loadPackFile(
      "pak0.pak",
      makePak({ [GAME_MODULE_FILE]: "icaro\n" }).buffer,
    ),
    BASE_PATH_ID,
  );
  assertEqual(ownFs.baseIsOwnData(), true, "base pak0 with GAME_MODULE_FILE");
  assertEqual(ownFs.gameModuleName(), "icaro", "module name read from base");
});

Deno.test("decodeLatin1 and loadFileAsString preserve raw 0x80..0xFF Quake charset bytes", () => {
  // All 256 byte values (0..255)
  const all256 = new Uint8Array(256);
  for (let i = 0; i < 256; i++) all256[i] = i;
  const decoded = decodeLatin1(all256);
  assertEqual(decoded.length, 256, "length 256");
  for (let i = 0; i < 256; i++) {
    assertEqual(decoded.charCodeAt(i), i, "byte " + i);
  }

  // Multi-chunk (> 8192 bytes) preserving high-bit Quake bytes
  const big = new Uint8Array(20000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 7 + 0x80) & 0xff;
  const fs = new PakFileSystem();
  fs.addVirtualFile("high.cfg", big);
  const str = fs.loadFileAsString("high.cfg");
  assertExists(str);
  assertEqual(str.length, big.length, "chunked length");
  for (let i = 0; i < big.length; i++) {
    if (str.charCodeAt(i) !== big[i]) {
      throw new Error(`mismatch at ${i}: ${str.charCodeAt(i)} !== ${big[i]}`);
    }
  }
});

// A pak whose second entry, bad.txt, reaches past the end of the file
function makePakBadEntry() {
  const enc = new TextEncoder();
  const bytes = makePakLazy([
    ["good.txt", enc.encode("good")],
    ["bad.txt", enc.encode("bad")],
  ]);
  const view = new DataView(bytes.buffer);
  view.setInt32(view.getInt32(4, true) + 64 + 60, 9999, true);
  return bytes;
}

Deno.test("a pak entry outside the pak is skipped with a warning and the rest mount, whole or lazy", async () => {
  const printed: string[] = [];
  const conPrintf = (fmt: string, ...args: unknown[]) => {
    let i = 0;
    printed.push(String(fmt).replace(/%s/g, () => String(args[i++])));
  };
  const warning = (name: string) =>
    "Warning: " + name + ": bad.txt is outside the pak, skipped\n";
  const check = (fs: PakFileSystem, pack: Pack | null, name: string) => {
    assertExists(pack, name + " mounted");
    fs.addPack(pack);
    assertEqual(fs.loadFileAsString("good.txt"), "good", name + " good.txt");
    assertEqual(fs.findFile("bad.txt"), null, name + " bad.txt dropped");
    assertEqual(printed.includes(warning(name)), true, name + " warning");
  };
  const bytes = makePakBadEntry();

  // Whole, in memory
  const whole = new PakFileSystem({ conPrintf });
  check(
    whole,
    whole.loadPackFile("whole.pak", bytes.slice().buffer),
    "whole.pak",
  );

  // Lazy, from a file on disk
  const path = tmp + "/bad_entry.pak";
  await Deno.writeFile(path, bytes);
  const disk = new PakFileSystem({ conPrintf, lazyPakSize: 0 });
  check(disk, await disk.fetchPak(path, path), path);

  // Lazy, over HTTP Range
  const url = "https://pak.test/bad_entry.pak";
  const range = new PakFileSystem({
    conPrintf,
    lazyPakSize: 0,
    fetchFn: stubFetch(new Map([[url, bytes]]), true, []),
  });
  check(range, await range.fetchPak(url, "range.pak"), "range.pak");

  // Lazy, from a Blob (a player's own pak)
  const blob = new PakFileSystem({ conPrintf });
  check(
    blob,
    await openBlobPak(new Blob([bytes]), "blob.pak", {
      conPrintf,
      lazyPakSize: 0,
    }),
    "blob.pak",
  );
});

Deno.test("a Worker reads the player's files when asked for, and lets go of them once a map has loaded", async () => {
  // Deno has no FileReaderSync; this one reads a Blob that keeps its bytes
  const reads: number[] = [];
  let gone = false;
  class HeldBlob extends Blob {
    readonly held: Uint8Array<ArrayBuffer>;
    constructor(held: Uint8Array<ArrayBuffer>) {
      super([held]);
      this.held = held;
    }
    override slice(start?: number, end?: number): HeldBlob {
      return new HeldBlob(this.held.slice(start, end));
    }
  }
  class FileReaderSync {
    readAsArrayBuffer(blob: HeldBlob): ArrayBuffer {
      if (gone) throw new Error("gone");
      reads.push(blob.size);
      return blob.held.slice().buffer;
    }
  }
  Object.assign(globalThis, { FileReaderSync });
  try {
    const printed: string[] = [];
    const fs = new PakFileSystem({
      conPrintf: (fmt, ...args) => {
        let i = 0;
        printed.push(String(fmt).replace(/%s/g, () => String(args[i++])));
      },
      fetchFn: () => Promise.resolve(new Response(null, { status: 404 })),
    });
    const map = new Uint8Array(MAP_SIZE).fill(7);
    const pak = makePakLazy([
      ["maps/a.bsp", map],
      ["progs/m.mdl", new Uint8Array(5)],
    ]);
    fs.setUserPaks(new Map([["static/own/pak0.pak", new HeldBlob(pak)]]));
    fs.setUserFiles(
      new Map([["static/own/progs/l.mdl", new HeldBlob(new Uint8Array(6))]]),
    );
    assertEqual(await fs.addGameDirectory("static/own"), 1, "the pak mounts");
    assertEqual(reads.join(), "", "nothing is read at mount");

    const sizes = () =>
      ["maps/a.bsp", "progs/m.mdl", "progs/l.mdl"].map((name) =>
        fs.findFile(name)?.data.length ?? "none"
      ).join();
    const all = MAP_SIZE + ",5,6";
    assertEqual(sizes(), all, "each is read without a fetch");
    sizes();
    assertEqual(reads.join(), all, "and once");

    fs.releaseOtherMaps("maps/a.bsp");
    assertEqual(sizes(), all, "readable after the release");
    assertEqual(reads.length, 6, "which reads them again");

    // the player replaced or removed them in another tab
    fs.releaseOtherMaps("maps/a.bsp");
    gone = true;
    assertEqual(sizes(), "none,none,none", "a lost file isn't found");
    assertEqual(
      printed.includes("Couldn't read maps/a.bsp from pak0.pak: gone\n"),
      true,
      "and the console says why",
    );
    assertEqual(await fs.ensureFile("maps/a.bsp"), true, "the async read runs");
  } finally {
    Reflect.deleteProperty(globalThis, "FileReaderSync");
  }
});

Deno.test("a pak directory outside the pak is a PakError, as QuakeSpasm's COM_LoadPackFile errors", () => {
  const bytes = makePak({ "a.txt": "a" });
  const view = new DataView(bytes.buffer);
  view.setInt32(4, bytes.length, true); // directory starts at the end
  assertThrows(
    () => loadPackFile("far.pak", bytes.buffer),
    /^Error reading far\.pak$/,
    "past the end",
  );
  view.setInt32(4, -64, true);
  assertThrows(
    () => loadPackFile("neg.pak", bytes.buffer),
    /^Invalid packfile neg\.pak \(dirlen: 64, dirofs: -64\)$/,
    "negative",
  );
});

Deno.test("PakError carries structured codes and validatePack / readers throw PakError", async () => {
  // loadPackFile on non-PACK bytes throws PakError("not_packfile")
  let caught: unknown = null;
  try {
    loadPackFile("bad.pak", new Uint8Array(16).buffer);
  } catch (e) {
    caught = e;
  }
  assertInstanceOf(caught, PakError, "instanceof PakError");
  assertEqual(caught.code, "not_packfile", "not_packfile code");
  assertEqual(caught.message, "bad.pak is not a packfile", "exact message");

  // validatePack codes and exhaustive messages
  assertEqual(validatePack(new Uint8Array(4)), "not_packfile");
  assertEqual(pakValidationMessage("not_packfile"), "not a packfile");

  const badDir = new Uint8Array(16);
  badDir.set([0x50, 0x41, 0x43, 0x4b], 0);
  new DataView(badDir.buffer).setInt32(4, 12, true);
  new DataView(badDir.buffer).setInt32(8, 63, true);
  assertEqual(validatePack(badDir), "bad_directory");
  assertEqual(pakValidationMessage("bad_directory"), "a bad directory");

  const tooMany = new Uint8Array(12 + 2049 * 64);
  tooMany.set([0x50, 0x41, 0x43, 0x4b], 0);
  new DataView(tooMany.buffer).setInt32(4, 12, true);
  new DataView(tooMany.buffer).setInt32(8, 2049 * 64, true);
  assertEqual(validatePack(tooMany), "too_many_files");
  assertEqual(pakValidationMessage("too_many_files"), "too many files");

  const outside = new Uint8Array(12 + 64);
  outside.set([0x50, 0x41, 0x43, 0x4b], 0);
  const ov = new DataView(outside.buffer);
  ov.setInt32(4, 12, true);
  ov.setInt32(8, 64, true);
  ov.setInt32(12 + 56, 12, true);
  ov.setInt32(12 + 60, 9999, true);
  assertEqual(validatePack(outside), "file_outside_pak");
  assertEqual(
    pakValidationMessage("file_outside_pak"),
    "a file outside the pak",
  );

  // Blob reader short read -> PakError("short_read")
  let blobErr: unknown = null;
  try {
    await createBlobReader(new Blob([new Uint8Array(4)])).read(0, 10);
  } catch (e) {
    blobErr = e;
  }
  assertInstanceOf(blobErr, PakError, "blob short_read instanceof");
  assertEqual(blobErr.code, "short_read", "blob short_read code");

  // HTTP Range non-206 -> PakError("http_range")
  let rangeErr: unknown = null;
  try {
    await createRangeReader(
      "https://pak.test/x.pak",
      () => Promise.resolve(new Response("nope", { status: 404 })),
    ).read(0, 4);
  } catch (e) {
    rangeErr = e;
  }
  assertInstanceOf(rangeErr, PakError, "http_range instanceof");
  assertEqual(rangeErr.code, "http_range", "http_range code");

  // File reader EOF -> PakError("unexpected_eof")
  const eofFile = tmp + "/short_eof.bin";
  await Deno.writeFile(eofFile, new Uint8Array(2));
  let eofErr: unknown = null;
  try {
    createFileReader(eofFile).readSync(0, 8);
  } catch (e) {
    eofErr = e;
  }
  assertInstanceOf(eofErr, PakError, "unexpected_eof instanceof");
  assertEqual(eofErr.code, "unexpected_eof", "unexpected_eof code");
});

/** The lump "who" as the search path finds it, after mounting dir */
async function mountWho(fs: PakFileSystem, dir: string) {
  const count = await fs.addPakSequence(dir + "/pak0.pak");
  return [count, fs.loadFileAsString("who.txt")];
}

Deno.test("paks not named pakN.pak mount above the numbered ones, in name order", async () => {
  const dir = await gameDir("wild", { "who.txt": "pak0" });
  for (const name of ["zeta", "alpha", "pak2"]) {
    await Deno.writeFile(
      dir + "/" + name + ".pak",
      makePak({ "who.txt": name, [name + ".txt"]: name }),
    );
  }
  const fs = new PakFileSystem();
  const [count, who] = await mountWho(fs, dir);
  assertEqual(count, 4, "pak2 past the gap mounts as any other");
  assertEqual(who, "zeta", "last name wins");
  assertEqual(fs.loadFileAsString("alpha.txt"), "alpha", "alpha mounted");

  const plain = new PakFileSystem({ wildPaks: () => false });
  assertEqual((await mountWho(plain, dir)).join(), "1,pak0", "-nowildpaks");
});

Deno.test("pak.lst mounts its paks below pak0 and marks the game modified", async () => {
  const dir = await gameDir("listed", { "who.txt": "pak0" });
  await Deno.writeFile(
    dir + "/extra.pak",
    makePak({ "who.txt": "extra", "extra.txt": "extra" }),
  );
  await Deno.writeTextFile(
    dir + "/pak.lst",
    '// comment\n"extra.pak"\n../outside.pak\nmissing.pak\n',
  );
  let modified = false;
  const fs = new PakFileSystem({
    getModified: () => modified,
    setModified: (value) => {
      modified = value;
    },
  });
  const [count, who] = await mountWho(fs, dir);
  assertEqual(count, 2, "pak0 and extra, once");
  assertEqual(who, "pak0", "a listed pak is not wild-mounted above");
  assertEqual(fs.loadFileAsString("extra.txt"), "extra", "extra mounted");
  assertEqual(modified, true, "modified");
});

Deno.test("a pak with no files is ignored and ends the pakN run", async () => {
  const dir = await gameDir("empty", { "who.txt": "pak0" });
  await Deno.writeFile(dir + "/pak1.pak", makePak({}));
  await Deno.writeFile(dir + "/pak2.pak", makePak({ "who.txt": "pak2" }));
  const fs = new PakFileSystem({ wildPaks: () => false });
  assertEqual((await mountWho(fs, dir)).join(), "1,pak0", "stops at pak1");

  const first = await gameDir("empty0", {});
  const bare = new PakFileSystem();
  assertEqual(await bare.addPakSequence(first + "/pak0.pak"), 0, "no pak0");
});

Deno.test("over HTTP, a listing with allPaks asks for no other pak, but for the base pak", async () => {
  const log: string[] = [];
  const files = new Map<string, ServedFile>([
    ["http://h.test/base/pak0.pak", makePak({ "a.txt": "base" })],
    [
      "http://h.test/base/" + LOOSE_LISTING_FILE,
      JSON.stringify({ allPaks: true, files: [] }),
    ],
    [
      "http://h.test/mod/" + LOOSE_LISTING_FILE,
      JSON.stringify({ allPaks: true, files: [["b.txt", 1]] }),
    ],
    ["http://h.test/mod/b.txt", "b"],
  ]);
  const fs = new PakFileSystem({
    fetchFn: listedServer(files, log),
    isBasePakUrl: (url) => url === "http://h.test/base/pak0.pak",
  });
  assertEqual(
    await fs.addPakSequence("http://h.test/base/pak0.pak"),
    1,
    "the base pak, which no listing names",
  );
  log.length = 0;
  assertEqual(await fs.gameDirPathExists("http://h.test/mod"), true, "listed");
  assertEqual(await fs.addPakSequence("http://h.test/mod/pak0.pak"), 0, "none");
  assertEqual(
    log.join(),
    "mod/icaro-files.json,mod/icaro-files.json,mod/b.txt",
    "no pak asked for",
  );
});

Deno.test("over HTTP, the listing names the extra paks and pak.lst", async () => {
  const log: string[] = [];
  const files = new Map<string, ServedFile>([
    ["http://h.test/id1/pak0.pak", makePak({ "who.txt": "pak0" })],
    ["http://h.test/id1/low.pak", makePak({ "low.txt": "low" })],
    ["http://h.test/id1/mod.pak", makePak({ "who.txt": "mod" })],
    ["http://h.test/id1/pak.lst", "low.pak\n"],
    [
      "http://h.test/id1/" + LOOSE_LISTING_FILE,
      listing({ "mod.pak": 100, "low.pak": 100, "pak.lst": 8, "pak0.pak": 9 }),
    ],
  ]);
  const fs = new PakFileSystem({ fetchFn: listedServer(files, log) });
  assertEqual(await fs.addPakSequence("http://h.test/id1/pak0.pak"), 3, "paks");
  assertEqual(fs.loadFileAsString("who.txt"), "mod", "extra pak on top");
  assertEqual(fs.loadFileAsString("low.txt"), "low", "listed pak");
  assertEqual(
    log.filter((line) => line === "id1/mod.pak").length,
    1,
    "a pak is fetched as a pak only, not as a loose file too",
  );
});

Deno.test("comAllFiles lists the files of the search path, and comFileOrigin says where one is", () => {
  comAddVirtualFile("probe/one.txt", new TextEncoder().encode("1"));
  const seen: [size: number, gamedir: string, pack: string | null][] = [];
  comAllFiles((name, size, gamedir, pack) => {
    if (name === "probe/one.txt") seen.push([size, gamedir, pack]);
  });
  assertEqual(JSON.stringify(seen), JSON.stringify([[1, "", null]]));
  assertEqual(
    JSON.stringify(comFileOrigin("PROBE/One.txt")),
    JSON.stringify({ gamedir: "", pack: null }),
    "case is ignored",
  );
  assertEqual(comFileOrigin("probe/nothing.txt"), null);
});

Deno.test("a page's stored pak holds no sound, model or map between loads", async () => {
  const pakfs = new PakFileSystem();
  pakfs.setOnDemandBlobs(true);
  const map = new Uint8Array(MAP_SIZE).fill(1);
  const names = ["progs/a.mdl", "sound/a.wav", "maps/a.bsp", "maps/a.lit"];
  const resident = ["progs.dat", "progs/bolt.mdl", "sound/misc/menu1.wav"];
  const pak = makePakLazy([
    ...names.map((name): PakEntry => [
      name,
      name === "maps/a.bsp" ? map : map.slice(9),
    ]),
    ...resident.map((name): PakEntry => [name, new Uint8Array([7])]),
  ]);
  const pack = await pakfs.openBlobPak(new Blob([pak]), "pak0.pak");
  assertExists(pack);
  pakfs.addPack(pack);

  for (const name of resident) {
    assertEqual(pakfs.findFile(name)?.size, 1, name + " held");
  }
  for (const name of names.slice(0, 3)) {
    assertEqual(pakfs.findFile(name), null, name + " not held");
    assertEqual(pakfs.isUnfetched(name), true, name);
    assertEqual(pakfs.unfetchedSize(name) > 0, true, name + "'s size");
    assertEqual(await pakfs.ensureFile(name), true, name + " fetched");
  }
  // a map a mod precaches as a model
  pakfs.releaseOtherMaps("maps/other.bsp");
  assertEqual(pakfs.findFile("maps/a.bsp"), null, "another map's let go");

  await pakfs.ensureFile("maps/a.bsp");
  pakfs.releaseDecoded();
  for (const name of names) {
    assertEqual(pakfs.findFile(name), null, name + " let go");
  }
  assertEqual(pakfs.findFile("progs.dat")?.size, 1, "the rest stays");
  assertEqual(pakfs.unfetchedSize("progs.dat"), -1, "nothing to fetch");
  assertEqual(pakfs.unfetchedSize("sound/none.wav"), -1, "no such file");

  // the model cache takes a map's bytes, which it frees once they are read
  await pakfs.ensureFile("maps/a.bsp");
  const held = pakfs.findFile("maps/a.bsp")?.data.buffer;
  assertExists(held);
  assertEqual(pakfs.takeFile("maps/a.bsp"), held, "handed over, not copied");
  assertEqual(pakfs.isUnfetched("maps/a.bsp"), true, "and fetched again");
  await pakfs.ensureFile("maps/a.lit");
  const kept = pakfs.takeFile("progs.dat");
  assertExists(kept);
  new Uint8Array(kept)[0] = 0;
  assertEqual(pakfs.findFile("progs.dat")?.data[0], 7, "the rest is copied");

  await pakfs.keepModels();
  pakfs.releaseDecoded();
  assertEqual(pakfs.findFile("progs/a.mdl") !== null, true, "model kept");
  assertEqual(pakfs.isUnfetched("maps/a.bsp"), true, "but no map");
});

// A pak header whose directory is `dirofs`, `dirlen`, on `size` bytes
function pakWithHeader(
  size: number,
  dirofs: number,
  dirlen: number,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, dirlen, true);
  return bytes;
}

// What sysError does in the browser: say so and throw
const sysFatal = (message: string) => {
  throw new SysError(message);
};

Deno.test("openLazyPack checks the directory before it reads it, as COM_LoadPackFile", async () => {
  const reads: [pos: number, len: number][] = [];
  const reader: PakReader = {
    read: (pos, len) => {
      reads.push([pos, len]);
      return Promise.reject(new Error("read"));
    },
    readSync: null,
  };
  const open = (bytes: Uint8Array, paksize?: number) =>
    openLazyPack("bad.pak", "bad.pak", reader, bytes.subarray(0, 12), {
      paksize,
    });
  const code = async (bytes: Uint8Array, paksize?: number) => {
    try {
      await open(bytes, paksize);
    } catch (e) {
      return e instanceof PakError ? e.code + ": " + e.message : String(e);
    }
    return "opened";
  };
  assertEqual(
    await code(pakWithHeader(100, 12, 0x7fffffff), 100),
    "bad_directory: Error reading bad.pak",
    "past the end",
  );
  assertEqual(
    await code(pakWithHeader(100, 12, 0x7fffffff), undefined),
    "too_many_files: bad.pak has too many files (33554431)",
    "too many, size unknown",
  );
  assertEqual(
    await code(pakWithHeader(100, -1, 64), 100),
    "bad_directory: Invalid packfile bad.pak (dirlen: 64, dirofs: -1)",
    "negative offset",
  );
  assertEqual(
    await code(pakWithHeader(100, 12, -64), 100),
    "bad_directory: Invalid packfile bad.pak (dirlen: -64, dirofs: 12)",
    "negative length",
  );
  assertEqual(reads.length, 0, "nothing was read");
});

Deno.test("a pak that is itself wrong is fatal on disk and over HTTP, whatever its number", async () => {
  const dir = await Deno.makeTempDir({ prefix: "pak_fatal_" });
  const enc = new TextEncoder();
  const good = makePakLazy([["a.txt", enc.encode("a")]]);
  const notPak = enc.encode("<html>not a pak</html>");
  // lazy: the directory runs past the end; whole: too many files
  const farDir = pakWithHeader(5000, 12, 0x7fffffff);
  const manyFiles = pakWithHeader(12 + 2049 * 64, 12, 2049 * 64);
  const fs = (options: { lazyPakSize?: number; fetchFn?: PakFetchFn }) =>
    new PakFileSystem({ ...options, fatalError: sysFatal, conPrintf() {} });

  // a corrupt pak1 on disk was reported, then skipped
  await Deno.writeFile(dir + "/pak0.pak", good);
  await Deno.writeFile(dir + "/pak1.pak", farDir);
  await assertRejects(
    () => fs({ lazyPakSize: 0 }).addPakSequence(dir + "/pak0.pak"),
    /^Error reading pak1\.pak$/,
    "lazy corrupt pak1",
  );
  await assertRejects(
    () => fs({}).addPakSequence(dir + "/pak0.pak"),
    /^Error reading pak1\.pak$/,
    "whole corrupt pak1",
  );

  // a corrupt pak0 gives its own error, not a second one
  await Deno.writeFile(dir + "/pak0.pak", manyFiles);
  await assertRejects(
    () => fs({}).addPakSequence(dir + "/pak0.pak"),
    /^pak0\.pak has too many files \(2049\)$/,
    "whole corrupt pak0",
  );
  await Deno.writeFile(dir + "/pak0.pak", farDir);
  await assertRejects(
    () => fs({ lazyPakSize: 0 }).addPakSequence(dir + "/pak0.pak"),
    /^Error reading pak0\.pak$/,
    "lazy corrupt pak0",
  );

  // a pak alone, named otherwise
  await Deno.writeFile(dir + "/x.pak", notPak);
  await assertRejects(
    () => fs({}).addPakSequence(dir + "/x.pak"),
    /is not a packfile$/,
    "x.pak",
  );
  await assertRejects(
    () => fs({ lazyPakSize: 0 }).fetchPak(dir + "/x.pak", "x.pak"),
    /is not a packfile$/,
    "lazy x.pak",
  );

  // over HTTP, whole or lazy
  const url = "https://pak.test/mod/";
  const served = new Map([
    [url + "pak0.pak", good],
    [url + "pak1.pak", manyFiles],
  ]);
  await assertRejects(
    () =>
      fs({ fetchFn: stubFetch(served, true, []), lazyPakSize: 0 })
        .addPakSequence(url + "pak0.pak"),
    /^pak1\.pak has too many files \(2049\)$/,
    "http lazy",
  );
  await assertRejects(
    () =>
      fs({ fetchFn: stubFetch(served, false, []) })
        .addPakSequence(url + "pak0.pak"),
    /^pak1\.pak has too many files \(2049\)$/,
    "http whole",
  );
});

Deno.test("a pak1 that can't be read through ends the pakN run, and is not fatal", async () => {
  const enc = new TextEncoder();
  const url = "https://pak.test/mod/";
  const files = new Map([
    [url + "pak0.pak", makePakLazy([["a.txt", enc.encode("a")]])],
    [url + "pak1.pak", makePakLazy([["b.txt", enc.encode("b")]])],
  ]);
  const serve = stubFetch(files, true, []);
  // the header comes by Range as it should, the directory comes whole
  const fs = new PakFileSystem({
    fatalError: sysFatal,
    conPrintf() {},
    lazyPakSize: 0,
    fetchFn: (u, init) =>
      u.endsWith("pak1.pak") && init !== undefined &&
        rangeOf(init) !== "bytes=0-11" ?
        Promise.resolve(new Response("whole", { status: 200 })) :
        serve(u, init),
  });
  assertEqual(await fs.addPakSequence(url + "pak0.pak"), 1, "pak0 alone");
  assertEqual(fs.loadFileAsString("a.txt"), "a", "pak0 mounted");
});

Deno.test("a pak0 the server can't give says why, not that it is not a packfile", async () => {
  const url = "https://pak.test/mod/pak0.pak";
  const fs = (fetchFn: PakFetchFn) =>
    new PakFileSystem({ fatalError: sysFatal, conPrintf() {}, fetchFn });

  await assertRejects(
    () =>
      fs((u) =>
        Promise.resolve(
          u === url ?
            new Response("no", { status: 403, statusText: "Forbidden" }) :
            new Response("", { status: 404 }),
        )
      ).addPakSequence(url),
    /^Couldn't load https:\/\/pak\.test\/mod\/pak0\.pak: HTTP 403 Forbidden$/,
    "403",
  );
  await assertRejects(
    () =>
      fs((u) =>
        Promise.resolve(
          u === url ?
            new Response("oops", { status: 503 }) :
            new Response("", { status: 404 }),
        )
      ).addPakSequence(url),
    /pak0\.pak: HTTP 503$/,
    "503",
  );
  await assertRejects(
    () =>
      fs((u) =>
        Promise.resolve(
          u === url ?
            new Response("<html></html>", { status: 200 }) :
            new Response("", { status: 404 }),
        )
      ).addPakSequence(url),
    /^https:\/\/pak\.test\/mod\/pak0\.pak is not a packfile$/,
    "a web page",
  );
  await assertRejects(
    () =>
      fs((u) =>
        u === url ?
          Promise.reject(new TypeError("boom")) :
          Promise.resolve(new Response("", { status: 404 }))
      ).addPakSequence(url),
    /^Failed to fetch https:\/\/pak\.test\/mod\/pak0\.pak: boom$/,
    "network",
  );

  // the small pak's refetch is no different
  await assertRejects(
    () =>
      fs((_u, init) =>
        init !== undefined ?
          Promise.resolve(
            new Response(makePakLazy([["a.txt", new Uint8Array(1)]]), {
              status: 206,
              headers: { "content-range": "bytes 0-11/200" },
            }),
          ) :
          Promise.reject(new TypeError("boom"))
      ).addPakSequence("https://pak.test/mod/pak0.pak"),
    /^Failed to fetch https:\/\/pak\.test\/mod\/pak0\.pak: boom$/,
    "refetch",
  );

  // a missing pak0 is still no pak
  assertEqual(
    await fs(() => Promise.resolve(new Response("", { status: 404 })))
      .addPakSequence(url),
    0,
    "404",
  );
});

Deno.test("a stored pak's map keeps its .vis between loads: nothing fetches it again", async () => {
  const pakfs = new PakFileSystem();
  pakfs.setOnDemandBlobs(true);
  const map = new Uint8Array(MAP_SIZE).fill(1);
  const pak = makePakLazy([
    ["maps/a.bsp", map],
    ["maps/a.lit", new Uint8Array([2])],
    ["maps/a.ent", new Uint8Array([3])],
    ["maps/a.vis", new Uint8Array([4])],
  ]);
  const pack = await pakfs.openBlobPak(new Blob([pak]), "pak0.pak");
  assertExists(pack);
  pakfs.addPack(pack);
  assertEqual(pakfs.findFile("maps/a.vis")?.size, 1, ".vis read at mount");

  for (let load = 0; load < 2; load++) {
    assertEqual(await pakfs.ensureFile("maps/a.bsp"), true, "map fetched");
    assertEqual(pakfs.findFile("maps/a.lit")?.size, 1, ".lit fetched with it");
    assertEqual(pakfs.findFile("maps/a.ent")?.size, 1, ".ent fetched with it");
    assertEqual(pakfs.findFile("maps/a.vis")?.size, 1, ".vis found: " + load);
    pakfs.releaseDecoded();
    assertEqual(pakfs.findFile("maps/a.bsp"), null, "map let go");
    assertEqual(pakfs.findFile("maps/a.lit"), null, ".lit let go");
    assertEqual(pakfs.findFile("maps/a.ent"), null, ".ent let go");
  }
  assertEqual(pakfs.findFile("maps/a.vis")?.size, 1, ".vis stays");
});

Deno.test("allFiles lists loose files on disk from the given folder, once, without links or paks", async () => {
  const dir = await Deno.makeTempDir({ prefix: "allfiles_disk_" });
  const outside = await Deno.makeTempDir({ prefix: "allfiles_out_" });
  const wasMod = comArgsState.comModified;
  try {
    await Deno.mkdir(dir + "/id1/maps/sub", { recursive: true });
    await Deno.mkdir(dir + "/id1/data");
    await Deno.writeFile(
      dir + "/id1/pak0.pak",
      makePak({ "maps/inpak.bsp": "p" }),
    );
    await Deno.writeTextFile(dir + "/id1/maps/B.bsp", "bb");
    await Deno.writeTextFile(dir + "/id1/maps/a.bsp", "a");
    await Deno.writeTextFile(dir + "/id1/maps/sub/c.bsp", "ccc");
    await Deno.writeTextFile(dir + "/id1/maps/x.pak", "no");
    await Deno.writeTextFile(dir + "/id1/maps/.hidden.bsp", "h");
    await Deno.mkdir(dir + "/id1/maps/.git");
    await Deno.writeTextFile(dir + "/id1/maps/.git/HEAD", "h");
    await Deno.writeTextFile(dir + "/id1/data/d.txt", "d");
    await Deno.writeTextFile(outside + "/secret.bsp", "secret");
    await Deno.symlink(outside, dir + "/id1/maps/link", { type: "dir" });
    await Deno.symlink(outside + "/secret.bsp", dir + "/id1/maps/s.bsp");

    const fs = new PakFileSystem();
    await fs.addPakSequence(dir + "/id1/pak0.pak");
    const list = (
      disk?: {
        folder: string;
        deep: boolean;
        accept: (name: string) => boolean;
      },
    ) => {
      const out: [
        name: string,
        size: number,
        gamedir: string,
        pack: string | null,
      ][] = [];
      fs.allFiles(
        (name, size, gd, pack) => out.push([name, size, gd, pack]),
        disk,
      );
      return out;
    };
    const any = () => true;
    assertEqual(
      list().map((e) => e[0]).join("|"),
      "maps/inpak.bsp",
      "no disk asked",
    );
    assertEqual(
      list({ folder: "maps/", deep: true, accept: any }).map((e) => e.join(","))
        .join("|"),
      "maps/B.bsp,2,id1,|maps/a.bsp,1,id1,|maps/sub/c.bsp,3,id1,|maps/inpak.bsp,1,id1,pak0.pak",
      "loose files in name order, then the pak's; none through a link, and no .pak, no dot names",
    );
    assertEqual(
      list({ folder: "maps/", deep: false, accept: any }).length,
      3,
      "not deeper",
    );
    for (
      const folder of [
        "../",
        "maps/../",
        "./",
        "/",
        "c:/",
        "maps\\",
        "a//b/",
        "maps",
      ]
    ) {
      assertEqual(
        list({ folder, deep: true, accept: any }).length,
        1,
        "a folder that leaves the game directory: " + folder,
      );
    }
  } finally {
    comArgsState.comModified = wasMod;
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(outside, { recursive: true });
  }
});
