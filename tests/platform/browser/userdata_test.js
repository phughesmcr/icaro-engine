// Bring your own data (src/platform/browser/userdata.ts): sorting a player's
// paks by what they
// hold, and mounting them from a Blob (pak.ts COM_OpenBlobPak and
// COM_SetUserPaks). Paks here are built in memory: never registered data.

import { assertEqual } from "../../support/assert.js";
import {
  COM_AddPack,
  COM_AddPakSequence,
  COM_EnsureFile,
  COM_FindFile,
  COM_OpenBlobPak,
  COM_PreloadLooseFile,
  COM_SetLazyPakSize,
  COM_SetUserFiles,
  COM_SetUserPaks,
} from "../../../src/core/pak/pak.ts";
import { COM_LAZY_PAK_SIZE } from "../../../src/core/pak/pak_readers.ts";
import {
  CDAudio_SetMusicExtensions,
  CDAudio_SetStoredTracks,
  CDAudio_TrackURLs,
  MUSIC_HANDLERS,
} from "../../../src/platform/browser/audio/cd_audio.ts";
import {
  UD_ClassifyPak,
  UD_DemoName,
  UD_Import,
  UD_LauncherURL,
  UD_LaunchURL,
  UD_ModName,
  UD_MountPaks,
  UD_PakKey,
  UD_PlayOptions,
  UD_ReadPakNames,
  UD_SaveSlot,
} from "../../../src/platform/browser/userdata.ts";
import {
  Storage_GetStoreOpener,
  Storage_RegisterStoreOpener,
} from "../../../src/platform/ports/storage_port.ts";
import { com_args_state } from "../../../src/core/common/com_args_state.ts";
import { Products_Set } from "../../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";

Products_Set(quakeProducts);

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
  const file = COM_FindFile(name);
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
    const what = UD_ClassifyPak(new Set(names));
    assertEqual(what === null ? null : what.dir, dir, names.join(" "));
  }
});

Deno.test("UD_PakKey is the URL src/app/main.ts fetches", () => {
  assertEqual(UD_PakKey("id1"), "static/pak1.pak", "registered");
  assertEqual(UD_PakKey("id1/pak0"), "static/pak0.pak", "id1's pak0");
  assertEqual(UD_PakKey("hipnotic"), "static/hipnotic/pak0.pak", "hipnotic");
  assertEqual(
    UD_PakKey("rerelease/id1"),
    "static/rerelease/id1/pak0.pak",
    "rerelease",
  );
  assertEqual(
    UD_PakKey("rerelease/mg1"),
    "static/rerelease/mg1/pak0.pak",
    "mg1",
  );
});

Deno.test("UD_ReadPakNames reads the directory and refuses what isn't a pak", async () => {
  const pak = makePak([["MAPS/E2M1.BSP", "x"], ["gfx/pop.lmp", "y"]]);
  const names = await UD_ReadPakNames(new Blob([pak]));
  assertEqual(names.has("maps/e2m1.bsp"), true, "lower-cased name");
  assertEqual(names.size, 2, "both entries");

  assertEqual(
    await UD_ReadPakNames(new Blob(["<html>not a pak</html>"])),
    null,
    "HTML",
  );
  assertEqual(await UD_ReadPakNames(new Blob(["PACK"])), null, "too short");
  const bad = pak.slice();
  new DataView(bad.buffer).setInt32(4, 1 << 30, true);
  assertEqual(
    await UD_ReadPakNames(new Blob([bad])),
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
    ]
  ) {
    const got = UD_PlayOptions(new Set(keys))
      .map((o) => o.label + " " + o.query).join(" | ");
    assertEqual(got, want, message);
  }
});

Deno.test("UD_SaveSlot takes a version 5 save with a plain slot name", () => {
  assertEqual(UD_SaveSlot("s0.sav", "5\nkills\n"), "s0", "slot s0");
  assertEqual(UD_SaveSlot("S3.SAV", "5\r\nx"), "S3", "upper case, CRLF");
  assertEqual(UD_SaveSlot("s0.sav", "4\nold"), null, "old version");
  assertEqual(UD_SaveSlot("../x.sav", "5\n"), null, "path");
  assertEqual(UD_SaveSlot("s0.txt", "5\n"), null, "not .sav");
});

Deno.test("UD_DemoName keeps a demo name safe to quote in playdemo", () => {
  assertEqual(UD_DemoName("My Run.DEM"), "my_run.dem", "spaces");
  assertEqual(UD_DemoName('a"b;quit'), "a_b_quit.dem", "quote and semicolon");
  assertEqual(UD_DemoName("dir/x.dem"), "x.dem", "directory dropped");
});

Deno.test("COM_OpenBlobPak opens a small pak whole and a big one lazily", async () => {
  const wasModified = com_args_state.com_modified;
  try {
    const small = await COM_OpenBlobPak(
      new Blob([makePak([["udblob/a.txt", "whole"]])]),
      "pak9.pak",
    );
    COM_AddPack(small);
    assertEqual(text("udblob/a.txt"), "whole", "small pak entry");

    COM_SetLazyPakSize(0);
    const map = new Uint8Array(40000).fill(65);
    const progress = [];
    const lazy = await COM_OpenBlobPak(
      new Blob([
        makePak([["udblob/b.txt", "eager"], ["maps/udblob.bsp", map]]),
      ]),
      "pak8.pak",
      (p) => progress.push(p),
    );
    COM_AddPack(lazy);
    assertEqual(lazy.data, null, "not read whole");
    assertEqual(text("udblob/b.txt"), "eager", "engine file read at load");
    assertEqual(COM_FindFile("maps/udblob.bsp"), null, "map deferred");
    assertEqual(await COM_EnsureFile("maps/udblob.bsp"), true, "map fetched");
    assertEqual(COM_FindFile("maps/udblob.bsp").size, 40000, "map size");
    assertEqual(progress[progress.length - 1], 1, "progress ends at 1");

    assertEqual(
      await COM_OpenBlobPak(new Blob(["nope"]), "bad.pak"),
      null,
      "not a pak",
    );
  } finally {
    COM_SetLazyPakSize(COM_LAZY_PAK_SIZE);
    com_args_state.com_modified = wasModified;
  }
});

Deno.test("COM_AddPakSequence opens the player's paks in place of the server's", async () => {
  const wasModified = com_args_state.com_modified;
  const dir = await Deno.makeTempDir();
  try {
    // the server has pak0 only; the player adds pak1
    await Deno.writeFile(
      dir + "/pak0.pak",
      makePak([["udseq/a.txt", "server0"], ["udseq/b.txt", "server0"]]),
    );
    COM_SetUserPaks(
      new Map([[
        (dir + "/pak1.pak").toLowerCase(),
        new Blob([makePak([["udseq/b.txt", "user1"]])]),
      ]]),
    );
    assertEqual(await COM_AddPakSequence(dir + "/pak0.pak"), 2, "pak count");
    assertEqual(text("udseq/a.txt"), "server0", "server's pak0");
    assertEqual(text("udseq/b.txt"), "user1", "player's pak1 searched first");

    // a copy that isn't a pak falls back to the server's
    await Deno.writeFile(
      dir + "/pak0.pak",
      makePak([["udseq/c.txt", "server again"]]),
    );
    COM_SetUserPaks(
      new Map([[
        (dir + "/pak0.pak").toLowerCase(),
        new Blob(["not a pak"]),
      ]]),
    );
    assertEqual(await COM_AddPakSequence(dir + "/pak0.pak"), 1, "fallback");
    assertEqual(text("udseq/c.txt"), "server again", "server's copy loaded");
  } finally {
    COM_SetUserPaks(new Map());
    com_args_state.com_modified = wasModified;
    await Deno.remove(dir, { recursive: true });
  }
});

// The store interface of UD_OpenStore, in memory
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
  // COM_PreloadLooseFile falls back to) doesn't answer for the store
  const files = {
    [lq + "maps/ud_test.bsp"]: new Blob([new Uint8Array([29, 0, 0, 0])]),
    [lq + "music/track02.ogg"]: new Blob(["OggS"]),
  };
  const track = (dirs) => CDAudio_TrackURLs(2, dirs)[0];
  try {
    await UD_MountPaks(memoryStore(files));
    assertEqual(
      await COM_PreloadLooseFile("maps/ud_test.bsp", lq + "maps/ud_test.bsp"),
      false,
      "no manifest: not mounted",
    );
    assertEqual(track([lq.slice(0, -1)]), lq + "music/track02.ogg", "url");

    await UD_MountPaks(memoryStore({
      ...files,
      "librequake/manifest.json": new Blob(['{"version":"v0.09-beta"}']),
    }));
    assertEqual(
      await COM_PreloadLooseFile("maps/ud_test.bsp", lq + "maps/ud_test.bsp"),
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
    COM_SetUserPaks(new Map());
    COM_SetUserFiles(new Map());
    CDAudio_SetStoredTracks(new Map());
  }
});

Deno.test("UD_ModName is a game directory's name, lower-cased", () => {
  assertEqual(UD_ModName(" MyMod "), "mymod", "trimmed");
  for (const bad of ["", "id1", "Rerelease", "a/b", "..", "-x", "a b"]) {
    assertEqual(UD_ModName(bad), null, bad);
  }
});

Deno.test("UD_LaunchURL and UD_LauncherURL keep what isn't content", () => {
  assertEqual(
    UD_LaunchURL("/", "?launcher=1&base=id1&renderer=webgl", "?game=mymod"),
    "/?renderer=webgl&game=mymod",
    "a library pick",
  );
  assertEqual(
    UD_LauncherURL(
      "/",
      "?base=rerelease&game=mg1&map=e1m1&skill=2&room=a&server=b" +
        "&transport=c&listen=4&renderer=webgl",
    ),
    "/?renderer=webgl&launcher=1",
    "the launcher shows every card",
  );
});

// Runs UD_Import against a store in memory; returns its result and keys
async function importInto(files, mod, keys = []) {
  const map = new Map(keys.map((k) => [k, new Blob(["PACK"])]));
  const saved = Storage_GetStoreOpener();
  Storage_RegisterStoreOpener(() =>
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
    const result = await UD_Import(files, mod);
    return { ...result, keys: [...map.keys()].sort().join(" ") };
  } finally {
    Storage_RegisterStoreOpener(saved);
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

Deno.test("UD_MountPaks plays stored tracks in every music format", async () => {
  const exts = MUSIC_HANDLERS.map((h) => h.ext);
  const files = Object.fromEntries(
    [...exts, "txt"].map((ext) => [
      "static/music/track02." + ext,
      new Blob(["x"]),
    ]),
  );
  try {
    await UD_MountPaks(memoryStore(files));
    CDAudio_SetMusicExtensions([...exts, "txt"]);
    assertEqual(
      CDAudio_TrackURLs(2, ["static"]).map((url) =>
        url.startsWith("blob:") ? "stored" : url
      ).join(" "),
      exts.map(() => "stored").join(" ") + " static/music/track02.txt",
      "every format is a stored track; other files aren't",
    );
  } finally {
    CDAudio_SetMusicExtensions(null);
    COM_SetUserPaks(new Map());
    COM_SetUserFiles(new Map());
    CDAudio_SetStoredTracks(new Map());
  }
});
