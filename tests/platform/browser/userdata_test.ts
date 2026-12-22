// Bring your own data (src/platform/browser/userdata.ts): sorting a player's
// paks by what they
// hold, and mounting them from a Blob (game_files.ts comOpenBlobPak and
// comSetUserPaks). Paks here are built in memory: never registered data.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertRejects } from "@std/assert";
import { assertEqual } from "../../support/assert.ts";
import { makeElement, withFakeGlobals } from "../../support/fake_input_dom.ts";
import {
  comAddPack,
  comAddPakSequence,
  comEnsureFile,
  comFindFile,
  comOpenBlobPak,
  comPreloadLooseFile,
  comSetLazyPakSize,
  comSetUserFiles,
  comSetUserPaks,
} from "../../../src/fs/game_files.ts";
import { COM_LAZY_PAK_SIZE } from "../../../src/fs/readers.ts";
import {
  cdAudioSetMusicExtensions,
  cdAudioSetStoredTracks,
  cdAudioTrackURLs,
  MUSIC_HANDLERS,
} from "../../../src/platform/browser/audio/cd_audio.ts";
import {
  udClassifyPak,
  udDemoName,
  udImport,
  udInit,
  udLauncherURL,
  udLaunchURL,
  udModName,
  udMountPaks,
  udOpenOpfs,
  udPakKey,
  udPlayOptions,
  udReadPakNames,
  udSaveFile,
  udSaveSlot,
  userdataDriver,
} from "../../../src/platform/browser/userdata.ts";
import { padNav } from "../../../src/platform/browser/pad_nav.ts";
import * as zip from "@zip.js/zip.js";
import {
  storageGetSetting,
  storageGetStoreOpener,
  storageRegisterSettings,
  storageRegisterStoreOpener,
  storageRemoveSetting,
  storageSetSetting,
} from "../../../src/platform/ports/storage_port.ts";
import { saveDecode } from "../../../src/platform/save_store.ts";
import {
  autosaveEncodeMeta,
  autosaveMetaKey,
} from "../../../src/platform/browser/autosave.ts";
import { sv } from "../../../src/server/state.ts";
import { storagePort } from "../../../src/platform/ports/userdata_port.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import { productsSet } from "../../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";
import { noClientPorts, wireServerPorts } from "../../../src/wire/server.ts";

productsSet(quakeProducts);
wireServerPorts({ ...noClientPorts, userdata: userdataDriver });

// A pack of entries [ name, string or Uint8Array ]: header, bodies, directory
function makePak(entries) {
  const bodies = entries.map(([, b]) =>
    typeof b === "string" ? new TextEncoder().encode(b) : b
  );
  let dirofs = 12;
  for (const body of bodies) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name], i) => {
    bytes.set(bodies[i], pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, bodies[i].length, true);
    pos += bodies[i].length;
  });
  return bytes;
}

function text(name) {
  const file = comFindFile(name);
  return file === null ? null : new TextDecoder().decode(file.data);
}

// The marker files of each pak, as in the real paks' directories
const KINDS = [
  [["progs.dat", "maps/e1m1.bsp", "maps/start.bsp"], "id1/pak0"],
  [["progs.dat", "maps/lq_e1m1.bsp", "maps/start.bsp"], null],
  [["maps/e2m1.bsp", "gfx/pop.lmp"], "id1"],
  [["progs.dat", "maps/hip1m1.bsp"], "hipnotic"],
  [["progs.dat", "maps/r1m1.bsp", "maps/ctf1.bsp"], "rogue"],
  [["bots/x", "progs.dat", "mapdb.json", "maps/e1m1.bsp"], "rerelease/id1"],
  [["bots/x", "progs.dat", "maps/hip1m1.bsp"], "rerelease/hipnotic"],
  [["bots/x", "maps/r1m1.bsp", "maps/ctf1.bsp"], "rerelease/rogue"],
  [["bots/x", "maps/horde1.bsp", "maps/mgdm1.bsp"], "rerelease/mg1"],
  [["bots/x", "mg-dawn.nfo", "maps/dm1.bsp"], "rerelease/mg3"],
  [["bots/x", "maps/e5m1.bsp"], "rerelease/dopa"],
  [["bots/x", "archive/x", "maps/ctf1.bsp"], "rerelease/ctf"],
  [["maps/mymap.bsp"], null],
];

Deno.test("UD_ClassifyPak places each pak by its contents, not its name", () => {
  for (const [names, dir] of KINDS) {
    const what = udClassifyPak(new Set(names));
    assertEqual(what === null ? null : what.dir, dir, names.join(" "));
  }
});

Deno.test("UD_PakKey is the URL apps/web/src/main.ts fetches", () => {
  assertEqual(udPakKey("id1"), "static/pak1.pak", "registered");
  assertEqual(udPakKey("id1/pak0"), "static/pak0.pak", "id1's pak0");
  assertEqual(udPakKey("hipnotic"), "static/hipnotic/pak0.pak", "hipnotic");
  assertEqual(
    udPakKey("rerelease/id1"),
    "static/rerelease/id1/pak0.pak",
    "rerelease",
  );
  assertEqual(
    udPakKey("rerelease/mg1"),
    "static/rerelease/mg1/pak0.pak",
    "mg1",
  );
});

Deno.test("UD_ReadPakNames reads the directory and refuses what isn't a pak", async () => {
  const pak = makePak([["MAPS/E2M1.BSP", "x"], ["gfx/pop.lmp", "y"]]);
  const names = await udReadPakNames(new Blob([pak]));
  assertEqual(names.has("maps/e2m1.bsp"), true, "lower-cased name");
  assertEqual(names.size, 2, "both entries");

  assertEqual(
    await udReadPakNames(new Blob(["<html>not a pak</html>"])),
    null,
    "HTML",
  );
  assertEqual(await udReadPakNames(new Blob(["PACK"])), null, "too short");
  const bad = pak.slice();
  new DataView(bad.buffer).setInt32(4, 1 << 30, true);
  assertEqual(
    await udReadPakNames(new Blob([bad])),
    null,
    "directory past the end",
  );
});

Deno.test("UD_PlayOptions offers the games whose paks are stored, and mods with the registered game", () => {
  const registered = ["static/pak0.pak", "static/pak1.pak"];
  for (
    const [keys, want, message] of [
      [[], "", "nothing stored"],
      [
        ["static/pak1.pak", "static/hipnotic/pak0.pak"],
        "",
        "pak1 and a mission pack need id1's pak0",
      ],
      [["static/pak0.pak"], "Quake (shareware) ?base=id1", "pak0"],
      [registered, "Quake (registered) ?base=id1", "pak0 and pak1"],
      [
        [...registered, "static/hipnotic/pak0.pak"],
        "Quake (registered) ?base=id1 | Scourge of Armagon ?game=hipnotic",
        "registered and hipnotic",
      ],
      [
        ["static/pak0.pak", "static/rogue/pak0.pak"],
        "Quake (shareware) ?base=id1 | Dissolution of Eternity ?game=rogue",
        "rogue",
      ],
      [
        ["static/rerelease/mg1/pak0.pak"],
        "",
        "an add-on without the rerelease's id1 can't start",
      ],
      [
        ["static/rerelease/id1/pak0.pak", "static/rerelease/mg1/pak0.pak"],
        "Quake (2021 rerelease) ?base=rerelease | " +
        "Dimension of the Machine ?base=rerelease&game=mg1",
        "rerelease and mg1, no id1 pak0 needed",
      ],
      // LibreQuake once its manifest is stored, not for its files alone
      [["static/librequake/id1/pak0.pak"], "", "LibreQuake part unpacked"],
      [
        ["librequake/manifest.json", "static/librequake/id1/pak0.pak"],
        "LibreQuake ?base=librequake",
        "LibreQuake installed",
      ],
      [
        ["static/pak0.pak", "static/mymod/pak0.pak"],
        "Quake (shareware) ?base=id1",
        "shareware stops on a mod",
      ],
      [
        [
          ...registered,
          "static/quoth/pak0.pak",
          "static/mymod/pak0.pak",
          "static/mymod/pak1.pak",
          "static/hipnotic/pak0.pak",
        ],
        "Quake (registered) ?base=id1 | Scourge of Armagon ?game=hipnotic | " +
        "Mod: mymod ?game=mymod | Quoth ?game=quoth",
        "mods, each once",
      ],
      [
        [
          ...registered,
          "static/only1/pak1.pak",
          "static/id1/pak0.pak",
          "static/librequake/id1/pak0.pak",
          "static/a b/pak0.pak",
        ],
        "Quake (registered) ?base=id1",
        "no pak0, or not a game directory",
      ],
      [
        [
          ...registered,
          "static/aprogs/progs.dat",
          "static/bmaps/maps/b.bsp",
          "static/cwild/stuff.pak",
          "static/dtext/readme.txt",
          "static/maps/shared.bsp",
        ],
        "Quake (registered) ?base=id1 | Mod: aprogs ?game=aprogs | " +
        "Mod: bmaps ?game=bmaps | Mod: cwild ?game=cwild",
        "loose files that make a game, and not a shared map",
      ],
    ]
  ) {
    const got = udPlayOptions(new Set(keys))
      .map((o) => o.label + " " + o.query).join(" | ");
    assertEqual(got, want, message);
  }
});

Deno.test("UD_SaveSlot takes a version 5 save with a plain slot name", () => {
  const slot = (name: string, text: string) =>
    udSaveSlot(name, text)?.slot ?? null;
  assertEqual(slot("s0.sav", "5\nkills\n"), "s0", "slot s0");
  assertEqual(slot("S3.SAV", "5\r\nx"), "S3", "upper case, CRLF");
  assertEqual(slot("s1.sav", "6\r\nid1\r\n"), "s1", "rerelease");
  assertEqual(slot("s0.sav", "7\nid1\n"), null, "newer version");
  assertEqual(slot("s0.sav", "4\nold"), null, "old version");
  assertEqual(slot("../x.sav", "5\n"), null, "path");
  assertEqual(slot("s0.txt", "5\n"), null, "not .sav");
});

Deno.test("UD_SaveSlot reads the save directory from the name or a rerelease save", () => {
  const dir = (name: string, text = "5\n") => udSaveSlot(name, text)?.dir;
  assertEqual(dir("s0.sav"), null, "none said");
  assertEqual(dir("s0@Hipnotic.sav"), "hipnotic", "a game directory");
  assertEqual(
    dir("s0@librequake+hipnotic.sav"),
    "librequake/hipnotic",
    "over another base",
  );
  assertEqual(dir("s0@icaro.sav"), "icaro", "a base's own");
  assertEqual(udSaveFile("icaro/npc", "s0"), "s0@icaro+npc.sav");
  assertEqual(udSaveSlot("s0@nowhere+npc.sav", "5\n"), null, "not a base");
  assertEqual(udSaveSlot("s0@icaro+id1.sav", "5\n"), null, "id1 over a base");
  assertEqual(udSaveSlot("s0@a b.sav", "5\n"), null, "not a directory");
  assertEqual(
    dir("s0.sav", "6\r\nhipnotic;MyMod\r\n"),
    "mymod",
    "the last one",
  );
  assertEqual(dir("s0@id1.sav", "6\nhipnotic\n"), "id1", "the name wins");
});

Deno.test("UD_DemoName keeps a demo name safe to quote in playdemo", () => {
  assertEqual(udDemoName("My Run.DEM"), "my_run.dem", "spaces");
  assertEqual(udDemoName('a"b;quit'), "a_b_quit.dem", "quote and semicolon");
  assertEqual(udDemoName("dir/x.dem"), "x.dem", "directory dropped");
});

Deno.test("COM_OpenBlobPak opens a small pak whole and a big one lazily", async () => {
  const wasModified = comArgsState.comModified;
  try {
    const small = await comOpenBlobPak(
      new Blob([makePak([["udblob/a.txt", "whole"]])]),
      "pak9.pak",
    );
    comAddPack(small);
    assertEqual(text("udblob/a.txt"), "whole", "small pak entry");

    comSetLazyPakSize(0);
    const map = new Uint8Array(40000).fill(65);
    const progress = [];
    const lazy = await comOpenBlobPak(
      new Blob([
        makePak([["udblob/b.txt", "eager"], ["maps/udblob.bsp", map]]),
      ]),
      "pak8.pak",
      (p) => progress.push(p),
    );
    comAddPack(lazy);
    assertEqual(lazy.data, null, "not read whole");
    assertEqual(text("udblob/b.txt"), "eager", "engine file read at load");
    assertEqual(comFindFile("maps/udblob.bsp"), null, "map deferred");
    assertEqual(await comEnsureFile("maps/udblob.bsp"), true, "map fetched");
    assertEqual(comFindFile("maps/udblob.bsp").size, 40000, "map size");
    assertEqual(progress[progress.length - 1], 1, "progress ends at 1");

    assertEqual(
      await comOpenBlobPak(new Blob(["nope"]), "bad.pak"),
      null,
      "not a pak",
    );
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    comArgsState.comModified = wasModified;
  }
});

Deno.test("COM_AddPakSequence opens the player's paks in place of the server's", async () => {
  const wasModified = comArgsState.comModified;
  const dir = await Deno.makeTempDir();
  try {
    // the server has pak0 only; the player adds pak1
    await Deno.writeFile(
      dir + "/pak0.pak",
      makePak([["udseq/a.txt", "server0"], ["udseq/b.txt", "server0"]]),
    );
    comSetUserPaks(
      new Map([[
        (dir + "/pak1.pak").toLowerCase(),
        new Blob([makePak([["udseq/b.txt", "user1"]])]),
      ]]),
    );
    assertEqual(await comAddPakSequence(dir + "/pak0.pak"), 2, "pak count");
    assertEqual(text("udseq/a.txt"), "server0", "server's pak0");
    assertEqual(text("udseq/b.txt"), "user1", "player's pak1 searched first");

    // a copy that isn't a pak falls back to the server's
    await Deno.writeFile(
      dir + "/pak0.pak",
      makePak([["udseq/c.txt", "server again"]]),
    );
    comSetUserPaks(
      new Map([[
        (dir + "/pak0.pak").toLowerCase(),
        new Blob(["not a pak"]),
      ]]),
    );
    assertEqual(await comAddPakSequence(dir + "/pak0.pak"), 1, "fallback");
    assertEqual(text("udseq/c.txt"), "server again", "server's copy loaded");
  } finally {
    comSetUserPaks(new Map());
    comArgsState.comModified = wasModified;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the OPFS store's remove passes over a missing file, not a failure", async () => {
  let refusal = "NotFoundError";
  const dir = {
    removeEntry: () => Promise.reject(new DOMException("", refusal)),
  };
  const root = { getDirectoryHandle: () => Promise.resolve(dir) };
  const before = globalThis.FileSystemFileHandle;
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { getDirectory: () => Promise.resolve(root) },
  });
  globalThis.FileSystemFileHandle = class {
    createWritable() {}
  };
  try {
    const store = await udOpenOpfs();
    await store.remove("demos/gone.dem");
    refusal = "NoModificationAllowedError";
    await assertRejects(() => store.remove("demos/held.dem"), DOMException);
  } finally {
    delete navigator.storage;
    globalThis.FileSystemFileHandle = before;
  }
});

// The store interface of udOpenStore, in memory
function memoryStore(files) {
  const map = new Map(Object.entries(files));
  return {
    kind: "memory",
    list: () =>
      Promise.resolve([...map].map(([key, b]) => ({ key, size: b.size }))),
    get: (key) => Promise.resolve(map.get(key) ?? null),
    put: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };
}

Deno.test("UD_MountPaks mounts LibreQuake's loose files and music only once its manifest is stored", async () => {
  const lq = "static/librequake/id1/";
  // not a LibreQuake map, so deno task fetch-data's copy on disk (which
  // comPreloadLooseFile falls back to) doesn't answer for the store
  const files = {
    [lq + "maps/ud_test.bsp"]: new Blob([new Uint8Array([29, 0, 0, 0])]),
    [lq + "music/track02.ogg"]: new Blob(["OggS"]),
  };
  const track = (dirs) => cdAudioTrackURLs(2, dirs)[0];
  try {
    await udMountPaks(memoryStore(files));
    assertEqual(
      await comPreloadLooseFile("maps/ud_test.bsp", lq + "maps/ud_test.bsp"),
      false,
      "no manifest: not mounted",
    );
    assertEqual(track([lq.slice(0, -1)]), lq + "music/track02.ogg", "url");

    await udMountPaks(memoryStore({
      ...files,
      "librequake/manifest.json": new Blob(['{"version":"v0.09-beta"}']),
    }));
    assertEqual(
      await comPreloadLooseFile("maps/ud_test.bsp", lq + "maps/ud_test.bsp"),
      true,
      "manifest: the stored map is read",
    );
    assertEqual(
      track([lq.slice(0, -1)]).startsWith("blob:"),
      true,
      "the stored track plays from a blob: URL",
    );
    assertEqual(track(["static"]), "static/music/track02.ogg", "id1's music");
  } finally {
    comSetUserPaks(new Map());
    comSetUserFiles(new Map());
    cdAudioSetStoredTracks(new Map());
  }
});

Deno.test("UD_ModName is a game directory's name, lower-cased", () => {
  assertEqual(udModName(" MyMod "), "mymod", "trimmed");
  for (const bad of ["", "id1", "Rerelease", "a/b", "..", "-x", "a b"]) {
    assertEqual(udModName(bad), null, bad);
  }
});

Deno.test("UD_LaunchURL and UD_LauncherURL keep what isn't content", () => {
  assertEqual(
    udLaunchURL("/", "?launcher=1&base=id1&renderer=webgl", "?game=mymod"),
    "/?renderer=webgl&game=mymod",
    "a library pick",
  );
  assertEqual(
    udLauncherURL(
      "/",
      "?base=rerelease&game=mg1&map=e1m1&skill=2&room=a&server=b&connect=c" +
        "&listen=4&renderer=webgl",
    ),
    "/?renderer=webgl&launcher=1",
    "the launcher shows every card",
  );
});

// Runs udImport against a store in memory; returns its result and keys
async function importInto(files, mod = null, keys = [], opts = {}) {
  const map = new Map(keys.map((k) => [k, new Blob(["PACK"])]));
  const saved = storageGetStoreOpener();
  storageRegisterStoreOpener(() =>
    Promise.resolve({
      kind: "memory",
      list: () =>
        Promise.resolve([...map].map(([key, b]) => ({ key, size: b.size }))),
      get: (key) => Promise.resolve(map.get(key) ?? null),
      put: (key, blob) => {
        map.set(key, blob);
        return Promise.resolve();
      },
      remove: (key) => {
        map.delete(key);
        return Promise.resolve();
      },
    })
  );
  try {
    const result = await udImport(files, mod, opts);
    return { ...result, keys: [...map.keys()].sort().join(" ") };
  } finally {
    storageRegisterStoreOpener(saved);
  }
}

const pakFile = (name, entries = [["autoexec.cfg", "echo mod"]]) =>
  new File([makePak(entries)], name);

Deno.test("UD_Import puts a mod's paks in its folder", async () => {
  const registered = ["static/pak0.pak", "static/pak1.pak"];
  let r = await importInto(
    [pakFile("MyStuff.pak"), pakFile("PAK1.PAK")],
    "MyMod",
    registered,
  );
  assertEqual(r.paks, 2, "both");
  assertEqual(
    r.keys,
    "static/mymod/pak0.pak static/mymod/pak1.pak " + registered.join(" "),
    "keys",
  );
  assertEqual(r.lines.length, 2, "nothing more is needed: " + r.lines);

  // a pak that looks like id1's goes to the mod too, never over id1's own
  r = await importInto(
    [pakFile("pak0.pak", [["progs.dat", ""], ["maps/e1m1.bsp", ""]])],
    "tc",
  );
  assertEqual(r.keys, "static/tc/pak0.pak", "the mod's");
  assertEqual(
    r.lines.some((l) => l.includes("registered")),
    true,
    "says what it needs",
  );

  r = await importInto([pakFile("a.pak"), pakFile("b.pak")], "m", registered);
  assertEqual(r.paks, 1, "two can't be pak0");
  assertEqual(r.lines[0], "a.pak: mod m (pak0.pak)", "new");
  r = await importInto([pakFile("b.pak")], "m", ["static/m/pak0.pak"]);
  assertEqual(
    r.lines[0],
    "b.pak: mod m (pak0.pak), replacing the one stored",
    "added later under another name",
  );
  r = await importInto([pakFile("pak1.pak")], "m", registered);
  assertEqual(r.lines.at(-1), "Mod m needs a pak0.pak too.", "no pak0");
  r = await importInto([pakFile("pak0.pak")], "../x");
  assertEqual(r.keys, "", "not a folder name");
  r = await importInto([pakFile("pak0.pak")], null);
  assertEqual(r.keys, "", "a mod's pak without its name is not placed");
  assertEqual(r.lines[0].includes("folder name"), true, "says how");
});

Deno.test("UD_Import adds zips and loose files, and nothing once cancelled", async () => {
  const registered = ["static/pak0.pak", "static/pak1.pak"];
  const writer = new zip.ZipWriter(new zip.BlobWriter());
  await writer.add("coolmod/progs.dat", new zip.TextReader("progs"));
  await writer.add("coolmod/maps/a.bsp", new zip.TextReader("map"));
  const modZip = new File([await writer.close()], "cool-1.2.zip");
  const map = new File(["map"], "Solo.bsp");

  let r = await importInto([modZip, map], null, registered);
  assertEqual(r.paks, 2, "both");
  assertEqual(
    r.keys,
    "static/coolmod/maps/a.bsp static/coolmod/progs.dat static/maps/solo.bsp " +
      registered.join(" "),
    "the zip's folder names the mod, and a map needs none",
  );
  assertEqual(r.lines.length, 2, "nothing more is needed: " + r.lines);
  assertEqual(r.lines[0], "cool-1.2.zip: mod coolmod (2 files)", "the mod");

  r = await importInto([modZip, pakFile("x.pak"), map], "other");
  assertEqual(
    r.keys,
    "static/other/maps/a.bsp static/other/maps/solo.bsp " +
      "static/other/pak0.pak static/other/progs.dat",
    "a typed name comes first",
  );
  assertEqual(r.lines.at(-1).includes("registered"), true, "what it needs");

  r = await importInto([new File(["x"], "a.txt"), new File(["x"], "b.zip")]);
  assertEqual(r.paks + r.keys, "0", "neither");

  for (const mod of [null, "other"]) {
    r = await importInto([modZip, pakFile("x.pak"), map], mod, registered, {
      signal: AbortSignal.abort(),
    });
    assertEqual(r.paks, 0, "cancelled: " + r.lines);
    assertEqual(r.keys, registered.join(" "), "nothing kept");
  }
});

Deno.test("UD_MountPaks plays stored tracks in every music format", async () => {
  const exts = MUSIC_HANDLERS.map((h) => h.ext);
  const files = Object.fromEntries(
    [...exts, "txt"].map((ext) => [
      "static/music/track02." + ext,
      new Blob(["x"]),
    ]),
  );
  try {
    await udMountPaks(memoryStore(files));
    cdAudioSetMusicExtensions([...exts, "txt"]);
    assertEqual(
      cdAudioTrackURLs(2, ["static"]).map((url) =>
        url.startsWith("blob:") ? "stored" : url
      ).join(" "),
      exts.map(() => "stored").join(" ") + " static/music/track02.txt",
      "every format is a stored track; other files aren't",
    );
  } finally {
    cdAudioSetMusicExtensions(null);
    comSetUserPaks(new Map());
    comSetUserFiles(new Map());
    cdAudioSetStoredTracks(new Map());
  }
});

// The Game data panel over a page of fakes and a store whose operations
// named in `broken` reject. press() clicks a button by its name, then lets
// what the click started run.
async function withPanel(files, fn) {
  const map = new Map(Object.entries(files));
  const broken = {};
  const run = (op, key, result) =>
    broken[op]?.(key) ?
      Promise.reject(new Error(op + " refused")) :
      Promise.resolve(result());
  const element = (tag) =>
    Object.assign(makeElement(tag.toUpperCase()), {
      replaceChildren() {
        this.children.length = 0;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      querySelectorAll(name) {
        const tags = name.toUpperCase().split(", ");
        return all(this).filter((e) => tags.includes(e.tagName));
      },
      focus() {
        document.activeElement = this;
      },
      click() {
        this.fire("click");
      },
    });
  const all = (e) => e.children.flatMap((c) => [c, ...all(c)]);
  const document = element("document");
  Object.assign(document, {
    createElement: element,
    getElementById: () => null,
    head: element("head"),
    body: element("body"),
    activeElement: null,
  });
  // what nothing handles would end the whole file, not fail one assert
  const leaked = [];
  const unhandled = (e) => {
    e.preventDefault();
    leaked.push(e.reason.message);
  };
  addEventListener("unhandledrejection", unhandled);
  const saved = storageGetStoreOpener();
  const savedAddCommand = storagePort.cmdAddCommand;
  const hadElement = Object.hasOwn(globalThis, "HTMLElement");
  if (!hadElement) globalThis.HTMLElement = class {};
  storageRegisterStoreOpener(() =>
    Promise.resolve({
      kind: "memory",
      list: () =>
        run(
          "list",
          "",
          () => [...map].map(([key, b]) => ({ key, size: b.size })),
        ),
      get: (key) => run("get", key, () => map.get(key) ?? null),
      put: (key, blob) => run("put", key, () => void map.set(key, blob)),
      remove: (key) => run("remove", key, () => void map.delete(key)),
    })
  );
  const commands = new Map();
  storagePort.cmdAddCommand = (name, f) => commands.set(name, f);
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  try {
    await withFakeGlobals(
      { document, window: element("window") },
      async () => {
        udInit();
        const find = (test) => all(document.body).find(test);
        const press = async (name) => {
          find((e) =>
            e.tagName === "BUTTON" &&
            (e.attributes["aria-label"] ?? e.textContent) === name
          ).fire("click");
          await settle();
        };
        try {
          await fn({
            broken,
            press,
            find,
            focused: () => document.activeElement,
            open: async () => {
              commands.get("menu_gamedata")();
              await settle();
            },
            status: () => find((e) => e.id === "ud-status").textContent,
            text: () => all(document.body).map((e) => e.textContent).join("|"),
          });
        } finally {
          if (padNav.take !== null) await press("Close");
        }
        assertEqual(leaked.join(), "", "every rejection was handled");
      },
    );
  } finally {
    removeEventListener("unhandledrejection", unhandled);
    storagePort.cmdAddCommand = savedAddCommand;
    storageRegisterStoreOpener(saved);
    if (!hadElement) delete globalThis.HTMLElement;
  }
}

Deno.test("the Game data panel says what storage refused, and lists what is left", async () => {
  const files = {
    "demos/a.dem": new Blob(["demo"]),
    "librequake/manifest.json": new Blob(["{}"]),
    "static/librequake/id1/maps/a.bsp": new Blob(["map"]),
    "static/pak0.pak": new Blob(["PACK"]),
  };
  await withPanel(files, async ({ broken, open, press, status, text }) => {
    await open();

    // cut short after the manifest
    broken.remove = (key) => key !== "librequake/manifest.json";
    await press("Remove LibreQuake");
    assertEqual(status(), "Could not remove LibreQuake.", "LibreQuake");
    assertEqual(text().includes("Part downloaded"), true, "what is left");

    // a mod's removal begins with a write
    broken.put = () => true;
    await press("Remove pak0.pak");
    assertEqual(status(), "Could not remove pak0.pak.", "a pak");
    assertEqual(text().includes("pak0.pak ("), true, "still listed");

    broken.get = () => true;
    await press("Export a.dem");
    assertEqual(status(), "Could not export a.dem.", "export");

    await press("Remove a.dem");
    assertEqual(status(), "Could not remove a.dem.", "a demo");
    delete broken.remove;
    await press("Remove a.dem");
    assertEqual(status(), "Removed a.dem.", "no stale failure");
  });
});

Deno.test("a gamepad moves through the Game data panel, presses and closes it", async () => {
  const [A, B, UP, DOWN] = [0, 1, 12, 13];
  const files = { "demos/a.dem": new Blob(["demo"]) };
  await withPanel(files, async ({ find, focused, open, status, text }) => {
    const poll = (...down) =>
      padNav.take?.({
        connected: true,
        buttons: Array.from({ length: 17 }, (_, i) => ({
          pressed: down.includes(i),
        })),
        axes: [0, 0],
      });
    const tap = async (button) => {
      poll(button);
      poll();
      await new Promise((r) => setTimeout(r, 20));
    };
    const byLabel = (name) =>
      find((e) => (e.attributes["aria-label"] ?? e.textContent) === name);
    const picker = () => find((e) => e.type === "file");

    await open();
    const add = byLabel("Add files…");
    let picked = 0;
    picker().click = () => picked++;
    assertEqual(focused() === add, true, "opens on Add files");

    // the A that opened it, still held
    poll(A);
    poll();
    assertEqual(status(), "", "not pressed by the press that opened it");

    await tap(A);
    assertEqual(picked, 0, "a pad can't open a file picker");
    assertEqual(
      status().includes("press Enter on a keyboard"),
      true,
      "says so",
    );

    await tap(DOWN);
    assertEqual(focused().textContent, "Close", "past the hidden Cancel");
    await tap(UP);
    await tap(UP);
    assertEqual(focused().type, "text", "the folder name");
    await tap(A);
    assertEqual(status().includes("with a keyboard"), true, "to be typed");

    byLabel("Remove a.dem").focus();
    await tap(A);
    assertEqual(status(), "Removed a.dem.", "A presses");
    assertEqual(text().includes("a.dem ("), false, "gone");
    assertEqual(focused().textContent, "Demos", "on the heading");
    await tap(UP);
    assertEqual(
      focused().textContent,
      "Export config.cfg",
      "on from the heading, not from the top",
    );

    poll(B);
    assertEqual(padNav.take !== null, true, "not while B is held");
    poll();
    assertEqual(padNav.take, null, "B closes it, and the game has the pad");
    assertEqual(text().includes("Game data"), false, "off the page");
  });
});

Deno.test("the browser closes the Game data panel, but a dismissed file picker doesn't", async () => {
  await withPanel({}, async ({ find, open }) => {
    await open();
    const panel = find((e) => e.className === "ud-panel");
    const cancel = (target) =>
      panel.fire("cancel", { target, preventDefault() {} });
    cancel(find((e) => e.type === "file"));
    assertEqual(panel.parent !== null, true, "the picker's cancel, bubbling");
    cancel(panel);
    assertEqual(panel.parent, null, "its own, as Android's Back sends");
  });
});

Deno.test("the Game data panel says when it can't read what is stored", async () => {
  const unread = "Could not read the stored files.";
  const files = { "demos/a.dem": new Blob(["demo"]) };
  await withPanel(files, async ({ broken, open, status, text }) => {
    broken.list = () => true;
    await open();
    assertEqual(status(), unread, "on opening");
    assertEqual(text().includes("None yet. Record"), false, "not empty");
  });
  await withPanel(files, async ({ broken, open, press, status }) => {
    await open();
    broken.remove = () => true;
    broken.list = () => true;
    await press("Remove a.dem");
    assertEqual(
      status(),
      "Could not remove a.dem.\n" + unread,
      "both are said",
    );
  });
});

Deno.test("a .sav file is stored compressed in a slot, and Export gives it back", async () => {
  const text = "5\nkills\n100\n" + "{\n}\n".repeat(100);
  const createObjectURL = URL.createObjectURL;
  let exported = new Blob([]);
  URL.createObjectURL = (blob) => {
    exported = blob as Blob;
    return "blob:test";
  };
  try {
    await importInto([new File([text], "s3.sav")]);
    const stored = storageGetSetting("quake_save_s3")!;
    assertEqual(saveDecode(stored), text, "the slot");
    assertEqual(stored.length < text.length, true, "compressed");
    await withPanel({}, async ({ open, press, status }) => {
      await open();
      await press("Export s3@id1.sav");
      assertEqual(status(), "s3@id1.sav downloaded", "the export");
      storageSetSetting("quake_save_s3", "5\nkills\n100\n");
      await press("Export s3@id1.sav");
      assertEqual(status(), "s3@id1.sav couldn't be read", "a damaged slot");
    });
    assertEqual(await exported.text(), text, "the exported file");
  } finally {
    URL.createObjectURL = createObjectURL;
    storageRemoveSetting("quake_save_s3");
  }
});

Deno.test("Remove deletes a save and what would load it again", async () => {
  const keys = ["quake_save_s0", "quake_save:hipnotic:s0"];
  const metas = [autosaveMetaKey("id1"), autosaveMetaKey("hipnotic")];
  const record = autosaveEncodeMeta(Date.now(), "start", "s0");
  for (const key of keys) storageSetSetting(key, "5\nkills\n100\n");
  for (const key of metas) storageSetSetting(key, record);
  // the running game's (id1's) last save, which autoload loads
  const lastsave = sv.lastsave;
  sv.lastsave = "s0";
  try {
    await withPanel({}, async ({ open, press, status, text }) => {
      await open();
      await press("Remove s0@hipnotic.sav");
      assertEqual(status(), "Removed s0@hipnotic.sav.", "removed");
      assertEqual(storageGetSetting(keys[1]), null, "its slot");
      assertEqual(storageGetSetting(metas[1]), null, "its record");
      assertEqual(text().includes("s0@hipnotic.sav|"), false, "not listed");
      assertEqual(storageGetSetting(metas[0]), record, "id1's record");
      assertEqual(sv.lastsave, "s0", "another game's slot of that name");

      // storage that keeps what it is told to remove
      storageRegisterSettings({
        get: (key) => localStorage.getItem(key),
        set: (key, value) => localStorage.setItem(key, value),
        remove: () => {},
        keys: () =>
          Array.from(
            { length: localStorage.length },
            (_, i) => localStorage.key(i)!,
          ),
      });
      await press("Remove s0@id1.sav");
      assertEqual(status(), "Could not remove s0@id1.sav.", "refused");
      assertEqual(storageGetSetting(metas[0]), record, "still offered");
      assertEqual(sv.lastsave, "s0", "still the last save");
      storageRegisterSettings(null);

      await press("Remove s0@id1.sav");
      assertEqual(storageGetSetting(keys[0]), null, "the slot");
      assertEqual(storageGetSetting(metas[0]), null, "the record");
      assertEqual(sv.lastsave, "", "no last save");
    });
  } finally {
    storageRegisterSettings(null);
    sv.lastsave = lastsave;
    for (const key of [...keys, ...metas]) storageRemoveSetting(key);
  }
});

Deno.test("Export and import keep a save's game directory", async () => {
  const text = "5\nkills\n100\n";
  const createObjectURL = URL.createObjectURL;
  let exported = new Blob([]);
  URL.createObjectURL = (blob) => {
    exported = blob as Blob;
    return "blob:test";
  };
  try {
    // a mod's folder name says where a plain .sav goes
    const { lines } = await importInto(
      [new File([text], "s3.sav")],
      "Hipnotic",
    );
    assertEqual(lines[0], "s3.sav: saved to slot s3 of hipnotic", "the line");
    assertEqual(storageGetSetting("quake_save_s3"), null, "id1's slot");
    await withPanel({}, async ({ open, press }) => {
      await open();
      await press("Export s3@hipnotic.sav");
    });
    storageRemoveSetting("quake_save:hipnotic:s3");
    // the exported file goes back there from any game
    await importInto([new File([exported], "s3@hipnotic.sav")]);
    assertEqual(
      saveDecode(storageGetSetting("quake_save:hipnotic:s3")!),
      text,
      "the slot",
    );
    assertEqual(storageGetSetting("quake_save_s3"), null, "id1's slot");
  } finally {
    URL.createObjectURL = createObjectURL;
    storageRemoveSetting("quake_save:hipnotic:s3");
  }
});
