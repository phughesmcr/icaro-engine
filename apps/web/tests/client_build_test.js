// The client's build (tools/client-build/: build.js, policy.js, game_ship.js,
// bundle.js, join.js): what the allowlist takes, what the deny check refuses, and that everything the page loads by
// name is on the allowlist, and that no pak is deployed but Icaro's own, built
// from content/base/, and a fork's game directory's, checked. Vite itself isn't run
// here (that needs --allow-run=node); what the build does around it is.

import {
  assert,
  assertRejects,
  assertThrows,
} from "../../../tests/support/assert.ts";
import { Client_BaseProducts } from "../../../tools/client-build/build.js";
import {
  BUNDLED_PACKAGES,
  CLIENT_BUNDLE,
  Client_Headers,
  Client_IndexAssets,
  Client_InlineScripts,
  Client_IsBundleInput,
  Client_IsViteAsset,
  CLIENT_PAK_TYPE,
  Client_ScriptHash,
  Client_ServiceWorker,
  Client_SourceMap,
  Client_ViteArgs,
  CLIENT_WORKER_ASSETS,
  Client_WorkerAssets,
} from "../../../tools/client-build/bundle.js";
import {
  CLIENT_COMMERCIAL_DIRS,
  Client_CommercialMatches,
  Client_GameArg,
  Client_GameDenyReason,
  Client_GamePakPath,
  Client_GamePaks,
  Client_PakAdd,
  Client_PakEntries,
  Client_ReadGame,
} from "../../../tools/client-build/game_ship.js";
import {
  Client_GameSettings,
  CLIENT_ICARO_ICONS,
  Client_PngSize,
  Client_SettingsManifest,
  Client_SettingsPage,
  Client_SettingsPrivacy,
  Client_SettingsServiceWorker,
} from "../../../tools/client-build/game_settings.js";
import {
  Client_FileLimit,
  CLIENT_ITCH_LIMITS,
  Client_ItchCheck,
  Client_ItchLeftOut,
  Client_ItchPage,
  Client_ItchZip,
} from "../../../tools/client-build/itch.js";
import { Client_JoinGame } from "../../../tools/client-build/join.js";
import { icaroEnginePreloadPlugin } from "../../../tools/vite/plugins.ts";
import {
  pageHasRooms,
  pageOnItch,
} from "../../../src/platform/page_settings.ts";
import { unzipSync } from "fflate";
import {
  Client_LibraryLicences,
  CLIENT_LICENCES_FILE,
  Client_LicencesText,
} from "../../../tools/client-build/licences.js";
import {
  Client_Allowed,
  CLIENT_BASE_PAK,
  Client_CheckDist,
  Client_DenyReason,
  CLIENT_DIRS,
  Client_DistPath,
  CLIENT_ENGINE_PAK,
  CLIENT_FILES,
  CLIENT_PAK_DIRS,
  CLIENT_PAKS,
  Client_SelectFiles,
} from "../../../tools/client-build/policy.js";
import { Base_Build, Base_Progs } from "../../../content/base/gen/build.js";
import { EnginePak_Build } from "../../../content/base/gen/engine_pak.js";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "../../../content/base/gen/launcher_art.js";
import { Base_ReadSources } from "../../../content/base/gen/sources.js";
import { Pak_Write } from "../../../tools/formats/pak.js";
import { COM_RESERVED_GAMEDIRS } from "../../../src/platform/sys.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";

const root = new URL("../../../", import.meta.url);

Deno.test("client build: allowlist takes the client and nothing else", () => {
  for (
    const path of [
      "apps/web/index.html",
      "apps/web/src/main.ts",
      "apps/web/sw.js",
      "apps/web/manifest.webmanifest",
      "LICENSE",
      "src/host.js",
      "apps/web/static/maps/mymap.bsp",
      "apps/web/static/splash/a.png",
    ]
  ) {
    assert(Client_Allowed(path), `${path} should be allowed`);
  }
  for (
    const path of [
      "apps/lobby/local_lobby.ts",
      "server/cert.pem",
      "apps/web/tests/client_build_test.js",
      "docs/README.md",
      "content/base/gen/launcher_art.js",
      "apps/lobby/worker/wrangler.jsonc",
      "deno.json",
      "package.json",
      "vite.config.ts",
      ".gitignore",
      "AGENTS.md",
      "index.html",
      "static/icon.svg",
      "apps/web/README.md",
      "tools/client-build/build.js",
      "apps/web/dist/index.html",
      "apps/edge/client/src/worker.js",
      "apps/edge/client/wrangler.jsonc",
    ]
  ) {
    assert(Client_Allowed(path) === false, `${path} should not be allowed`);
  }
});

Deno.test("client build: deny check refuses registered data and secrets", () => {
  for (
    const path of [
      "static/pak0.pak",
      "static/pak1.pak",
      "static/PAK1.PAK",
      "static/maps/pak0.pak",
      "static/hipnotic/pak0.pak",
      "static/rerelease/id1/pak0.pak",
      "static/Rogue/maps/r1m1.bsp",
      "static/mg1/progs.dat",
      "static/id1/gfx.wad",
      "static/music/track02.ogg",
      "static/ctf/maps/ctf1.bsp",
      "static/dopa/maps/e5m1.bsp",
      "static/mg3/a.bsp",
      "static/librequake/v0.09-beta/full.zip",
      "static/librequake/id1/maps/lqdm1.bsp",
      "static/key.pem",
      "src/tls.key",
      "static/cert.crt",
      "static/.env",
      "static/.env.production",
      "static/.dev.vars",
      "static/.hidden",
      "../static/pak0.pak",
      "static/../server/key.pem",
      "/static/pak0.pak",
      "static//pak0.pak",
      "",
    ]
  ) {
    assert(Client_DenyReason(path) !== null, `${path} should be denied`);
  }
  for (
    const path of [
      "src/net_rtclobby.ts",
      "src/librequake.ts",
      "static/maps/mymap.txt",
      "static/screenshots/e1m1.jpg",
      "assets/index-D-h1HY7r.js",
      "assets/zip-module-CIooyN6H.wasm",
    ]
  ) {
    const reason = Client_DenyReason(path);
    assert(reason === null, `${path} denied: ${reason}`);
  }
});

Deno.test("client build: a tracked bad file fails the build", () => {
  const { files, denied, missing } = Client_SelectFiles([
    ...CLIENT_FILES,
    "src/host.js",
    "apps/web/static/pak0.pak",
    "server/key.pem",
  ]);
  assert(missing.length === 0, `missing: ${missing}`);
  assert(
    denied.length === 1 && denied[0].path === "apps/web/static/pak0.pak",
    `denied: ${JSON.stringify(denied)}`,
  );
  assert(files.includes("apps/web/static/pak0.pak") === false, "pak0 selected");
  assert(files.includes("server/key.pem") === false, "server file selected");
});

Deno.test("client build: missing root files are reported", () => {
  const { missing } = Client_SelectFiles(["src/host.js"]);
  assert(missing.length === CLIENT_FILES.length, `missing: ${missing}`);
});

Deno.test("client build: the cached task's files name every client file, so a change to one builds again", async () => {
  const config = JSON.parse(
    await Deno.readTextFile(new URL("deno.json", root)),
  );
  const files = config.tasks["client-build-cached"].files;
  const inputs = [
    ...CLIENT_FILES,
    ...[...CLIENT_DIRS, ...CLIENT_PAK_DIRS].map((dir) => dir + "**"),
    ...BUNDLED_PACKAGES.map((name) => `node_modules/${name}/**`),
  ];
  for (const input of inputs) {
    const covered = files.some((entry) =>
      entry === input ||
      (entry.endsWith("/**") && input.startsWith(entry.slice(0, -2)))
    );
    assert(covered, `deno.json: client-build-cached's files lack ${input}`);
  }
});

Deno.test("client build: sw.js precache list and index.html links are deployable", async () => {
  const sw = await Deno.readTextFile(new URL("apps/web/sw.js", root));
  const shell = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert(shell !== null, "no SHELL list in sw.js");
  const precached = [...shell[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    .filter((path) => path !== "./");
  assert(precached.length > 0, "empty SHELL list");

  const html = await Deno.readTextFile(new URL("apps/web/index.html", root));
  const linked = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((ref) => /^[a-z]+:|^\/\/|^#/i.test(ref) === false);
  assert(linked.length > 0, "no local links in index.html");

  // tracked files, or the art and licence texts that client-build writes. A
  // site path is apps/web/<path> in the repository
  const built = new Set([...LauncherArt_Paths(), CLIENT_LICENCES_FILE]);
  for (const url of [...precached, ...linked]) {
    // a folder's URL serves its index.html
    const path = url.endsWith("/") ? url + "index.html" : url;
    const repo = path.startsWith("../src/") ?
      path.slice("../".length) :
      path === CLIENT_BUNDLE ?
      path :
      "apps/web/" + path;
    assert(Client_Allowed(repo), `${repo} is not on the allowlist`);
    const reason = Client_DenyReason(repo);
    assert(reason === null, `${repo} denied: ${reason}`);
    if (built.has(path) === false) await Deno.stat(new URL(repo, root));
  }
});

Deno.test("client build: the dist/ check catches strays and denied files", () => {
  const files = ["index.html", "assets/index-AbCd1234.js"];
  const clean = Client_CheckDist([...files].reverse(), files);
  assert(clean.length === 0, `strays in a clean dist: ${clean}`);
  const strays = Client_CheckDist(
    [...files, "static/pak1.pak", "src/extra.js"],
    [...files, "static/pak1.pak"],
  );
  assert(
    strays.length === 2 && strays.includes("static/pak1.pak") &&
      strays.includes("src/extra.js"),
    `strays: ${strays}`,
  );
});

Deno.test("client build: dist/ may hold the base pak, by its exact path only", () => {
  assert(CLIENT_BASE_PAK === "static/icaro/icaro/pak0.pak", CLIENT_BASE_PAK);
  const files = ["index.html", CLIENT_BASE_PAK];
  const strays = Client_CheckDist(files, files);
  assert(strays.length === 0, `base pak refused: ${strays}`);
  // not built, so not expected: a stray
  assert(
    Client_CheckDist([CLIENT_BASE_PAK], ["index.html"]).length === 1,
    "an unexpected base pak passed",
  );
  for (
    const path of [
      "static/icaro/icaro/pak1.pak",
      "static/icaro/icaro/PAK0.PAK",
      "static/icaro/pak0.pak",
      "static/Icaro/id1/pak0.pak",
      "assets/static/icaro/icaro/pak0.pak",
      "static/icaro/id1/pak0.pak",
      "static/id1/pak0.pak",
    ]
  ) {
    // even when the build lists it as expected
    assert(
      Client_CheckDist([path], [path]).length === 1,
      `${path} passed the dist/ check`,
    );
  }
  assert(CLIENT_ENGINE_PAK === "static/icaro/engine.pak", CLIENT_ENGINE_PAK);
  assert(
    Client_CheckDist([CLIENT_ENGINE_PAK], [CLIENT_ENGINE_PAK]).length === 0,
    "the engine pak refused",
  );
  assert(
    Client_CheckDist(["static/engine.pak"], ["static/engine.pak"]).length === 1,
    "an engine.pak elsewhere passed the dist/ check",
  );
  // a tracked copy (under apps/web/, where it would be served from) is still
  // refused: committing a pak stays banned
  const { denied } = Client_SelectFiles([
    ...CLIENT_FILES,
    "apps/web/" + CLIENT_BASE_PAK,
  ]);
  assert(denied.length === 1, "a tracked base pak was selected");
});

Deno.test("client build: a game directory may not take a name of id's, commercial, LibreQuake's or reserved data", () => {
  assert(Client_GameDenyReason("mygame") === null, "mygame refused");
  assert(Client_GameDenyReason("My_Game-2") === null, "My_Game-2 refused");
  for (
    const game of [
      "id1",
      "ID1",
      "librequake",
      "hipnotic",
      "Rogue",
      "rerelease",
      "mg1",
      "mg3",
      "dopa",
      "ctf",
      "music",
      "quoth",
      "icaro",
      "splash",
      "screenshots",
      "",
      "../id1",
      "a/b",
      "-x",
      "x".repeat(33),
      null,
    ]
  ) {
    assert(Client_GameDenyReason(game) !== null, `${game} was allowed`);
  }
  // every reserved game directory, every mission pack ?game= takes, and
  // every folder of commercial data
  for (
    const game of [
      ...COM_RESERVED_GAMEDIRS,
      ...quakeProducts.missionPacks,
      ...CLIENT_COMMERCIAL_DIRS,
    ]
  ) {
    assert(Client_GameDenyReason(game) !== null, `${game} was allowed`);
  }
});

Deno.test("client build: --game takes the name after it, and only that", () => {
  assert(Client_GameArg([]) === null, "no --game");
  assert(Client_GameArg(["--allow-dirty"]) === null, "no --game, a flag");
  assert(Client_GameArg(["--game", "mygame"]) === "mygame", "--game mygame");
  assert(
    Client_GameArg(["other", "--allow-dirty", "--game", "mygame"]) ===
      "mygame",
    "a positional before --game",
  );
  assertThrows(
    () => Client_GameArg(["--game"]),
    /needs a game/,
    "--game with no name",
  );
  assertThrows(
    () => Client_GameArg(["--game", "--allow-dirty"]),
    /needs a game/,
    "--game followed by a flag",
  );
});

Deno.test("client build: a game ships pak0.pak, pak1.pak, ... in order, and nothing else", () => {
  const file = (name) => ({
    name,
    isFile: true,
    isDirectory: false,
    isSymlink: false,
  });
  const dir = (name) => ({ ...file(name), isFile: false, isDirectory: true });
  const ok = Client_GamePaks([
    file("pak1.pak"),
    file("PAK0.PAK"),
    file("progs.dat"),
    dir("maps"),
    file("pak01.pak"),
  ]);
  assert(ok.error === null, ok.error);
  assert(ok.paks.join() === "PAK0.PAK,pak1.pak", `paks ${ok.paks}`);
  assert(
    ok.skipped.join() === "maps,pak01.pak,progs.dat",
    `skipped ${ok.skipped}`,
  );
  const error = (entries) => Client_GamePaks(entries).error;
  assert(error([file("pak1.pak")]) === "no pak0.pak", "no pak0");
  assert(error([file("readme.txt")]) === "no pak0.pak", "no pak at all");
  assert(error([dir("pak0.pak")]) === "no pak0.pak", "a folder named pak0.pak");
  assert(
    /pak3\.pak would never load/.test(
      error([file("pak0.pak"), file("pak1.pak"), file("pak3.pak")]),
    ),
    "a gap",
  );
  assert(
    /two paks numbered 0/.test(error([file("pak0.pak"), file("PAK0.pak")])),
    "two pak0s",
  );
  // a symlink anywhere in the folder: it could point at id's data
  assert(
    /symlink/.test(
      error([file("pak0.pak"), { ...file("pak1.pak"), isSymlink: true }]),
    ),
    "a symlinked pak",
  );
  assert(
    /symlink/.test(
      error([file("pak0.pak"), { ...dir("id1"), isSymlink: true }]),
    ),
    "a symlinked folder",
  );
  assert(
    Client_GamePakPath("mygame", 1) === "static/icaro/mygame/pak1.pak",
    "path",
  );
});

Deno.test("client build: dist/ may hold a game's paks, by their exact paths only", () => {
  const game = [0, 1].map((i) => Client_GamePakPath("mygame", i));
  const paks = [...CLIENT_PAKS, ...game];
  const files = ["index.html", ...paks];
  const strays = Client_CheckDist(files, files, paks);
  assert(strays.length === 0, `game paks refused: ${strays}`);
  // without the game, its paks are strays like any other pak
  assert(
    Client_CheckDist(files, files).length === 2,
    "game paks passed a build without a game",
  );
  for (
    const path of [
      "static/icaro/mygame/pak2.pak",
      "static/icaro/other/pak0.pak",
      "static/mygame/pak0.pak",
      "static/icaro/icaro/pak1.pak",
    ]
  ) {
    assert(
      Client_CheckDist([path], [path], paks).length === 1,
      `${path} passed the dist/ check`,
    );
  }
});

// A pak of { name: text or bytes }
function pakOf(files) {
  return Pak_Write(
    Object.entries(files).map(([name, data]) => ({
      name,
      data: typeof data === "string" ? new TextEncoder().encode(data) : data,
    })),
  );
}

// count bytes of seed, so equal seeds give equal files
function bytesOf(seed, count = 4096) {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = (seed * 31 + i * 7) & 255;
  return out;
}

// a commercial pak as the build reads one from the data folder
function commercialOf(path, bytes) {
  return {
    path,
    entries: Client_PakEntries(bytes),
    read: (entry) =>
      Promise.resolve(bytes.slice(entry.offset, entry.offset + entry.size)),
  };
}

Deno.test("client build: a game's pak may not repeat a file of id's or commercial data", async () => {
  const id1 = pakOf({
    "progs/player.mdl": bytesOf(1),
    "maps/e1m1.bsp": bytesOf(2, 9000),
    "gfx/pop.lmp": bytesOf(3, 256),
    "default.cfg": bytesOf(4, 2000),
  });
  const commercial = [commercialOf("id1/PAK0.PAK", id1)];
  // Icaro's own base, which holds a file id's pak has too
  const own = [pakOf({ "default.cfg": bytesOf(4, 2000) })];

  const clean = pakOf({
    "progs.dat": bytesOf(10),
    "maps/start.bsp": bytesOf(11, 9000),
    // small files aren't compared; Icaro's own files may be repeated
    "gfx/pop.lmp": bytesOf(3, 256),
    "default.cfg": bytesOf(4, 2000),
  });
  const none = await Client_CommercialMatches(
    [{ path: "mygame/pak0.pak", bytes: clean }],
    commercial,
    own,
  );
  assert(none.length === 0, `clean game refused: ${none}`);

  // id's model, renamed, and id's whole pak copied in as pak1
  const copied = pakOf({
    "progs/hero.mdl": bytesOf(1),
    "maps/start.bsp": bytesOf(11, 9000),
  });
  const found = await Client_CommercialMatches(
    [
      { path: "mygame/pak0.pak", bytes: copied },
      { path: "mygame/pak1.pak", bytes: id1 },
    ],
    commercial,
    own,
  );
  assert(
    found.includes(
      "mygame/pak0.pak: progs/hero.mdl is id1/PAK0.PAK: progs/player.mdl",
    ) && found.includes(
      "mygame/pak1.pak: maps/e1m1.bsp is id1/PAK0.PAK: " +
        "maps/e1m1.bsp",
    ) && found.length === 3,
    `matches: ${found.join("; ")}`,
  );
  // no commercial data in the data folder: nothing to compare with
  const nothing = await Client_CommercialMatches(
    [{ path: "mygame/pak0.pak", bytes: id1 }],
    [],
    own,
  );
  assert(nothing.length === 0, "matched with no commercial paks");
});

// A data folder in a temporary directory: files { path: bytes }, links
// { path: target }. Resolves to the folder, ending in "/".
async function dataDirOf(files, links = {}) {
  const dir = await Deno.makeTempDir({ prefix: "icaro-client-build-" });
  for (const [path, bytes] of Object.entries(files)) {
    await Deno.mkdir(dir + "/" + path.slice(0, path.lastIndexOf("/") + 1), {
      recursive: true,
    });
    await Deno.writeFile(dir + "/" + path, bytes);
  }
  for (const [path, target] of Object.entries(links)) {
    await Deno.mkdir(dir + "/" + path.slice(0, path.lastIndexOf("/") + 1), {
      recursive: true,
    });
    await Deno.symlink(target, dir + "/" + path);
  }
  return dir + "/";
}

// Resolves to Client_ReadGame's error message, or null when it accepts
async function readGameError(dataDir, game = "mygame") {
  try {
    await Client_ReadGame(dataDir, game, []);
    return null;
  } catch (e) {
    return e.message;
  }
}

Deno.test("client build: a game is read from the data folder, and id's data in it refused", async () => {
  const id1 = pakOf({ "progs/player.mdl": bytesOf(1) });
  const game = pakOf({ "maps/start.bsp": bytesOf(11, 9000) });
  const copied = pakOf({ "progs/hero.mdl": bytesOf(1) });
  const dirs = [];
  try {
    // a clean game: its paks, in dist/ paths, and what it left out
    const clean = await dataDirOf({
      "id1/pak0.pak": id1,
      "icaro/mygame/pak0.pak": game,
      "icaro/mygame/notes.txt": bytesOf(0, 4),
    });
    dirs.push(clean);
    const read = await Client_ReadGame(clean, "mygame", []);
    assert(
      read.paks.map((p) => p.path).join() === "static/icaro/mygame/pak0.pak" &&
        read.skipped.join() === "notes.txt" && read.compared === 1,
      JSON.stringify({ ...read, paks: read.paks.map((p) => p.path) }),
    );

    // a file of id's pak0, also when id1/ or its pak is a symlink, and in a
    // folder named in another case
    const store = await dataDirOf({ "id1/pak0.pak": id1 });
    dirs.push(store);
    const cases = [
      [{ "id1/pak0.pak": id1 }, {}],
      [{ "ID1/pak0.pak": id1 }, {}],
      [{}, { id1: store + "id1" }],
      [{}, { "id1/PAK0.PAK": store + "id1/pak0.pak" }],
      [{}, { "rerelease/id1": store + "id1" }],
    ];
    for (const [files, links] of cases) {
      const dir = await dataDirOf(
        { ...files, "icaro/mygame/pak0.pak": copied },
        links,
      );
      dirs.push(dir);
      const error = await readGameError(dir);
      assert(
        error !== null &&
          /progs\/hero\.mdl is .*progs\/player\.mdl/.test(error),
        `${JSON.stringify(links)}: ${error}`,
      );
    }

    // a symlinked game folder, icaro/ folder or pak, which could be id's
    const linked = [
      { "icaro/mygame": store + "id1" },
      { icaro: store },
      { "icaro/mygame/pak0.pak": store + "id1/pak0.pak" },
    ];
    for (const links of linked) {
      const dir = await dataDirOf({}, links);
      dirs.push(dir);
      const error = await readGameError(dir);
      assert(
        error !== null && /symlink/.test(error),
        `${JSON.stringify(links)}: ${error}`,
      );
    }

    // a name of id's data, a missing folder, a file that isn't a pak
    assert(/won't deploy/.test(await readGameError(clean, "id1")), "id1");
    assert(/doesn't exist/.test(await readGameError(clean, "other")), "none");
    const zip = await dataDirOf({
      "icaro/mygame/pak0.pak": new TextEncoder().encode("PK\x03\x04"),
    });
    dirs.push(zip);
    assert(/not a pak/.test(await readGameError(zip)), "a zip");

    // a commercial pak that can't be read stops the build; a file in a
    // commercial folder that isn't a pak at all is passed over
    const truncated = id1.subarray(0, id1.byteLength - 100);
    const broken = await dataDirOf({
      "id1/pak0.pak": truncated,
      "icaro/mygame/pak0.pak": game,
    });
    dirs.push(broken);
    const error = await readGameError(broken);
    assert(
      error !== null && error.includes("can't read") &&
        error.includes("id1/pak0.pak"),
      `truncated id1 pak: ${error}`,
    );
    const notPak = await dataDirOf({
      "id1/pak0.pak": id1,
      "id1/readme.pak": new TextEncoder().encode("not a pak at all"),
      "icaro/mygame/pak0.pak": game,
    });
    dirs.push(notPak);
    const passed = await Client_ReadGame(notPak, "mygame", []);
    assert(passed.compared === 1, `compared ${passed.compared}`);
  } finally {
    for (const dir of dirs) await Deno.remove(dir, { recursive: true });
  }
});

// the four settings a game must give
const REQUIRED = {
  id: "mygame",
  name: "Swarm <& friends> $& 'x'",
  description: 'Hold "out" <script>',
  url: "https://swarm.example/play",
};
const settingsOf = (extra = {}) =>
  Client_GameSettings(JSON.stringify({ ...REQUIRED, ...extra }), "mygame");

// a PNG as far as its header, which is all the build reads
function pngOf(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

Deno.test("client build: icaro.json takes its settings, and names what is wrong", () => {
  const all = settingsOf({
    shortName: "Swarm",
    source: "https://example.com/swarm",
    contact: "mailto:someone@swarm.example",
    icon: "icon.png",
    shareImage: "share.png",
    firstMap: "arena",
    players: { default: 4, max: 8 },
    rooms: { type: "coop", hide: ["teamplay", "fraglimit", "timelimit"] },
    lobby: "wss://swarm.example/mp/lobby",
    touch: [{ label: "BUILD", impulse: 21 }, {
      label: "USE",
      impulse: 30,
      stat: 69,
    }],
  });
  assert(all.url === "https://swarm.example/play/", "url " + all.url);

  const refused = (json, part) => {
    let message = null;
    try {
      Client_GameSettings(json, "mygame");
    } catch (e) {
      message = e.message;
    }
    assert(
      message !== null && message.includes(part),
      json + " gave " + message,
    );
  };
  refused("{", "not JSON");
  refused("[]", "must be an object");
  for (const key of Object.keys(REQUIRED)) {
    refused(
      JSON.stringify({ ...REQUIRED, [key]: undefined }),
      key + " is required",
    );
  }
  for (
    const [extra, part] of [
      [{ nmae: "x" }, "nmae isn't a setting"],
      [{ constructor: "x" }, "constructor isn't a setting"],
      [{ rooms: { hidden: [] } }, "hidden isn't a setting"],
      [{ rooms: { hide: ["skil"] } }, "hide"],
      [{ rooms: { type: "horde" } }, "type"],
      [{ players: { max: 25 } }, "max"],
      [{ players: { default: 8, max: 4 } }, "over max"],
      [{ touch: [{ label: "BUILD" }] }, "impulse is required"],
      [{ touch: Array(9).fill({ label: "a", impulse: 1 }) }, "at most 8"],
      [{ touch: [{ label: "GADGETS", impulse: 40 }] }, "at most 6 characters"],
      [{ touch: [{ label: "USE", impulse: 256 }] }, "impulse"],
      [{ touch: [{ label: "USE", impulse: 30, stat: 256 }] }, "stat"],
      [{ touch: [{ label: "USE", impulse: 30, stat: 1.5 }] }, "stat"],
      [
        { touch: [{ label: "USE", impulse: 30, command: "quit" }] },
        "command isn't a setting",
      ],
      [{ firstMap: "../start" }, "firstMap"],
      [{ firstMap: "horde-1" }, "firstMap"],
      [{ name: "two\nlines" }, "name"],
      [{ name: " " }, "name"],
      [{ description: 1 }, "description"],
      [{ url: "http://swarm.example/" }, "url"],
      [{ url: "swarm.example" }, "url"],
      [{ url: "javascript:alert(1)" }, "url"],
      [{ url: "https://swarm.example/?a=1" }, "url"],
      [{ url: "https://swarm.example/index.html" }, "url"],
      [{ url: "https://me@swarm.example/" }, "url"],
      [{ source: "http://example.com/" }, "source"],
      [{ contact: "tel:123" }, "contact"],
      [{ contact: "mailto:" }, "contact"],
      [{ lobby: "https://swarm.example/" }, "lobby"],
      [{ lobby: "wss://swarm.example/mp" }, "lobby"],
      [{ lobby: "ws://swarm.example/mp" }, "lobby"],
      [{ lobby: "wss://me@swarm.example/mp" }, "lobby"],
      [{ lobby: "wss://swarm.example/mp?a=1" }, "lobby"],
      [{ icon: "../icon.png" }, "icon"],
      [{ icon: "/etc/icon.png" }, "icon"],
      [{ icon: "art/icon.png" }, "icon"],
      [{ shareImage: "..\\share.png" }, "shareImage"],
      [{ shareImage: "share.jpg" }, "shareImage"],
      [{ id: "other" }, "but the game is mygame"],
    ]
  ) {
    refused(JSON.stringify({ ...REQUIRED, ...extra }), part);
  }
});

Deno.test("client build: a game's settings replace Icaro's words, addresses and art in the web files", async () => {
  const read = (path) => Deno.readTextFile(new URL("apps/web/" + path, root));
  const index = await read("index.html");
  const privacy = await read("privacy/index.html");
  const manifest = await read("manifest.webmanifest");
  const sw = await read("sw.js");
  const escaped = "Swarm &lt;&amp; friends&gt; $&amp; &#39;x&#39;";

  const settings = settingsOf({
    shortName: "Swarm",
    contact: "mailto:someone@swarm.example",
  });
  const page = Client_SettingsPage(index, settings, {
    icon: true,
    share: { width: 1200, height: 630 },
  });
  for (
    const part of [
      "<title>" + escaped + "</title>",
      '<p class="loading-name">' + escaped + "</p>",
      'content="Hold &quot;out&quot; &lt;script&gt;"',
      '<link rel="canonical" href="https://swarm.example/play/">',
      'property="og:url" content="https://swarm.example/play/"',
      'property="og:image" content="https://swarm.example/play/static/share.png"',
      'property="og:image:width" content="1200"',
      'name="twitter:card" content="summary_large_image"',
      'name="apple-mobile-web-app-title" content="Swarm"',
      '<link rel="icon" type="image/png" href="static/icon.png">',
      '<link rel="apple-touch-icon" href="static/icon.png">',
      '<img class="loading-mark" src="static/icon.png" alt="">',
    ]
  ) {
    assert(page.includes(part), "the page lacks " + part);
  }
  const about = Client_SettingsPrivacy(privacy, settings);
  assert(
    about.includes('<a href="mailto:someone@swarm.example"'),
    "the game's contact",
  );
  assert(about.includes("<title>Privacy - " + escaped), "the privacy title");
  for (const [what, text] of [["page", page], ["privacy page", about]]) {
    assert(
      /Icaro|anglezarke|static\/splash|<svg/.test(text) === false,
      "Icaro's is left in the " + what,
    );
  }
  const app = JSON.parse(
    Client_SettingsManifest(manifest, settings, { icon: true }),
  );
  assert(app.name === REQUIRED.name && app.short_name === "Swarm", "names");
  assert(app.description === REQUIRED.description, "description");
  assert(
    app.icons.map((i) => i.src + " " + i.purpose).join() ===
      "static/icon.png any",
    "icons " + JSON.stringify(app.icons),
  );
  const worker = Client_SettingsServiceWorker(sw, { icon: true });
  for (const path of CLIENT_ICARO_ICONS) {
    assert(worker.includes('"' + path + '"') === false, "sw.js keeps " + path);
  }
  assert(worker.includes('"static/icon.png"'), "sw.js lacks the icon");

  for (
    const part of [
      '<meta name="icaro-name" content="' + escaped + '">',
      '<meta name="icaro-lobby" content="wss://swarm.example/mp">',
    ]
  ) {
    assert(
      Client_SettingsPage(
        index,
        settingsOf({ lobby: "wss://swarm.example/mp/lobby/" }),
        { icon: false, share: null },
      ).includes(part),
      "the page lacks " + part,
    );
  }

  // only the required settings: no picture or contact of Icaro's, its icons stay
  const bare = settingsOf();
  const barePage = Client_SettingsPage(index, bare, {
    icon: false,
    share: null,
  });
  assert(barePage.includes("icaro-lobby") === false, "a lobby from nowhere");
  assert(
    /og:image|anglezarke|static\/splash/.test(barePage) === false,
    "a picture, address or launch image of Icaro's",
  );
  assert(barePage.includes('href="static/icon.svg"'), "no icon at all");
  const bareAbout = Client_SettingsPrivacy(privacy, bare);
  assert(
    /Contact|anglezarke/.test(bareAbout) === false,
    "a contact section without a contact",
  );
  assert(
    Client_SettingsServiceWorker(sw, { icon: false }) === sw,
    "sw.js changed without an icon",
  );
  // the icon is the share picture when there is no other
  const iconOnly = Client_SettingsPage(index, bare, {
    icon: true,
    share: null,
  });
  assert(
    iconOnly.includes('content="https://swarm.example/play/static/icon.png"'),
    "the icon isn't the share picture",
  );
});

Deno.test("client build: a pak's directory is read, and a bad one refused", () => {
  const bytes = pakOf({ "a.txt": "aa", "b/c.bin": bytesOf(5, 10) });
  const entries = Client_PakEntries(bytes);
  assert(
    entries.map((e) => e.name + ":" + e.size).join() === "a.txt:2,b/c.bin:10",
    JSON.stringify(entries),
  );
  assertThrows(
    () => Client_PakEntries(new TextEncoder().encode("PK\x03\x04")),
    /not a pak/,
    "a zip",
  );
  const cut = bytes.slice(0, bytes.byteLength - 1);
  assertThrows(() => Client_PakEntries(cut), /not a pak/, "a cut pak");
});

Deno.test("client build: a game joins a finished engine build, which then names it", async () => {
  const sw = await Deno.readTextFile(new URL("apps/web/sw.js", root));
  const page =
    '<html><head><script type="module" src="./assets/index-abcdefgh.js">' +
    "</script></head><body></body></html>";
  const assets = ["assets/index-abcdefgh.js"];
  const engineFiles = new Map([
    ["index.html", page],
    ["assets/index-abcdefgh.js", "code"],
    ["sw.js", Client_ServiceWorker(sw, assets, "e1")],
    ["_headers", await Client_Headers(page)],
    ["static/other.txt", "left alone"],
  ]);
  const paks = [0, 1].map((i) => ({
    path: Client_GamePakPath("mygame", i),
    bytes: new Uint8Array([i, 2, 3]),
  }));
  const dir = await Deno.makeTempDir();
  const dist = new URL("file://" + dir + "/");
  const read = (path) => Deno.readTextFile(new URL(path, dist));
  try {
    for (const [path, text] of engineFiles) {
      await Deno.mkdir(new URL(".", new URL(path, dist)), { recursive: true });
      await Deno.writeTextFile(new URL(path, dist), text);
    }

    // a bad name, or a pak path with code in it, changes nothing
    for (
      const [game, gamePaks] of [
        ["id1", paks],
        ['x" onload="y', paks],
        ["mygame", [{ path: 'x"];evil();["', bytes: paks[0].bytes }]],
      ]
    ) {
      const error = await Client_JoinGame(dist, game, gamePaks)
        .then(() => null, (e) => e);
      assert(error !== null, game + " joined");
      for (const [path, text] of engineFiles) {
        assert(await read(path) === text, path + " changed for " + game);
      }
    }

    const { added, buildId } = await Client_JoinGame(dist, "mygame", paks);
    const listing = "static/icaro/mygame/icaro-files.json";
    assert(
      added.join() === [...paks.map((p) => p.path), listing].join(),
      "added " + added.join(),
    );
    for (const pak of paks) {
      const bytes = await Deno.readFile(new URL(pak.path, dist));
      assert(bytes.join() === pak.bytes.join(), pak.path + "'s bytes");
    }
    assert(await read(listing) === '{"files":[]}\n', "the listing");
    assert(
      (await read("index.html")).includes(
        '<meta name="icaro-game" content="mygame">\n</head>',
      ),
      "index.html doesn't name the game",
    );
    const gameSw = await read("sw.js");
    assert(
      gameSw.includes(
        'const GAME_PAKS = ["static/icaro/mygame/pak0.pak", ' +
          '"static/icaro/mygame/pak1.pak"];',
      ),
      "GAME_PAKS not filled in",
    );
    // its own cache, so a player with the engine build's page gets this one
    assert(
      buildId !== "e1" && gameSw.includes("-" + buildId + '";') &&
        gameSw.includes("-e1") === false,
      "the engine build's id is still in CACHE_NAME",
    );
    const headers = await read("_headers");
    for (const path of [...CLIENT_PAKS, ...paks.map((p) => p.path)]) {
      assert(
        headers.includes(
          "\n\n/" + path + "\n  Content-Type: " + CLIENT_PAK_TYPE + "\n",
        ),
        `${path} has no pak Content-Type`,
      );
    }
    assert(await read("static/other.txt") === "left alone", "another file");

    const again = await Client_JoinGame(dist, "other", paks)
      .then(() => null, (e) => e);
    assert(again !== null, "a second game joined the same build");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("client build: a game with settings joins with its own page, manifest and art", async () => {
  const read = (path) => Deno.readTextFile(new URL("apps/web/" + path, root));
  const page = await read("index.html");
  const assets = ["assets/index-abcdefgh.js"];
  const engineFiles = new Map([
    ["index.html", page],
    ["assets/index-abcdefgh.js", "code"],
    ["sw.js", Client_ServiceWorker(await read("sw.js"), assets, "e1")],
    ["_headers", await Client_Headers(page)],
    ["manifest.webmanifest", await read("manifest.webmanifest")],
    ["privacy/index.html", await read("privacy/index.html")],
    ...[...CLIENT_ICARO_ICONS, "static/icon.png", "static/splash/1x2.png"]
      .map((path) => [path, "Icaro's"]),
  ]);
  const paks = [{
    path: Client_GamePakPath("mygame", 0),
    bytes: new Uint8Array([1]),
  }];
  const settings = settingsOf();
  const icon = pngOf(512, 512);
  const shareImage = pngOf(1200, 630);
  const dir = await Deno.makeTempDir();
  const dist = new URL("file://" + dir + "/");
  const exists = (path) =>
    Deno.stat(new URL(path, dist)).then(() => true, () => false);
  try {
    for (const [path, text] of engineFiles) {
      await Deno.mkdir(new URL(".", new URL(path, dist)), { recursive: true });
      await Deno.writeTextFile(new URL(path, dist), text);
    }

    // a page that isn't as expected changes nothing
    await Deno.writeTextFile(new URL("privacy/index.html", dist), "<p></p>");
    const error = await Client_JoinGame(dist, "mygame", paks, {
      settings,
      icon,
      shareImage,
    }).then(() => null, (e) => e);
    assert(error !== null, "joined a privacy page with no contact");
    assert(await exists(paks[0].path) === false, "a pak was written");
    assert(await exists("static/splash/1x2.png"), "a file was removed");
    await Deno.writeTextFile(
      new URL("privacy/index.html", dist),
      engineFiles.get("privacy/index.html"),
    );

    const { added, removed } = await Client_JoinGame(dist, "mygame", paks, {
      settings,
      icon,
      shareImage,
    });
    assert(added.includes("static/share.png"), "added " + added.join());
    assert(
      removed.sort().join() ===
        ["static/splash/1x2.png", ...CLIENT_ICARO_ICONS].sort().join(),
      "removed " + removed.join(),
    );
    for (const path of removed) {
      assert(await exists(path) === false, path + " is still there");
    }
    const size = Client_PngSize(
      await Deno.readFile(new URL("static/icon.png", dist)),
    );
    assert(size.width === 512, "not the game's icon");
    const joined = await Deno.readTextFile(new URL("index.html", dist));
    assert(
      joined.includes('<meta name="icaro-game" content="mygame">') &&
        joined.includes("<title>Swarm &lt;"),
      "index.html isn't the game's",
    );
    const app = await Deno.readTextFile(new URL("manifest.webmanifest", dist));
    assert(JSON.parse(app).name === REQUIRED.name, "the manifest's name");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

const decoded = (bytes) => new TextDecoder().decode(bytes);

// the text of name in a pak
function packed(bytes, name) {
  const entry = Client_PakEntries(bytes).find((e) => e.name === name);
  return decoded(bytes.subarray(entry.offset, entry.offset + entry.size));
}

Deno.test("client build: no icaro.json is added past a pak's file limit", () => {
  const files = (n) =>
    Pak_Write(Array.from({ length: n }, (_, i) => ({
      name: "f" + i,
      data: new Uint8Array(1),
    })));
  const data = new Uint8Array(2);
  const full = Client_PakAdd(files(2047), "icaro.json", data);
  assert(Client_PakEntries(full).length === 2048, "the last one fits");
  // one replaced is not one more
  Client_PakAdd(full, "icaro.json", data);
  assertThrows(
    () => Client_PakAdd(files(2048), "icaro.json", data),
    /no room for icaro\.json/,
    "one past the limit",
  );
});

Deno.test("client build: a game's icaro.json and the files it names are read from its folder", async () => {
  const text = (extra) =>
    new TextEncoder().encode(
      JSON.stringify({ ...REQUIRED, icon: "icon.png", ...extra }),
    );
  const pak = Pak_Write([{ name: "a.txt", data: new Uint8Array([1]) }]);
  const game = (files, links) =>
    dataDirOf(
      Object.fromEntries(
        Object.entries({ "pak0.pak": pak, ...files }).map((
          [name, bytes],
        ) => ["icaro/mygame/" + name, bytes]),
      ),
      links,
    );
  const dirs = [];
  const open = async (files, links) => {
    dirs.push(await game(files, links));
    return dirs.at(-1);
  };
  try {
    const good = await open({
      "icaro.json": text(),
      "icon.png": pngOf(512, 512),
      "notes.txt": new Uint8Array([1]),
    });
    const { paks, page, skipped } = await Client_ReadGame(good, "mygame", []);
    // the engine's copy goes into the pak, whose own files stay
    assert(packed(paks[0].bytes, "icaro.json") === decoded(text()), "packed");
    assert(packed(paks[0].bytes, "a.txt") === "\x01", "the pak's files");
    assert(page.settings.name === REQUIRED.name, "the settings");
    assert(page.icon.byteLength === 24 && page.shareImage === null, "art");
    assert(skipped.join() === "notes.txt", "skipped " + skipped.join());

    const none = await open({});
    const bare = await Client_ReadGame(none, "mygame", []);
    assert(bare.page === null, "settings without an icaro.json");
    assert(bare.paks[0].bytes.byteLength === pak.byteLength, "a pak rewritten");

    // the folder's file wins over one the last pak already holds; an earlier
    // pak isn't written to
    const two = await open({
      "icaro.json": text({ firstMap: "arena" }),
      "icon.png": pngOf(512, 512),
      "pak1.pak": Pak_Write([{
        name: "icaro.json",
        data: new TextEncoder().encode("{}"),
      }]),
    });
    // the first map may be in the game's own pak
    const mapped = await open({
      "icaro.json": text({ firstMap: "arena" }),
      "icon.png": pngOf(512, 512),
      "pak0.pak": Pak_Write([{
        name: "maps/arena.bsp",
        data: new Uint8Array(1),
      }]),
    });
    assert(
      (await readGameError(mapped)) === null,
      "the game's own map isn't found",
    );

    // the first map may be Icaro's own, and the engine ignores its case
    const own = [
      Pak_Write([{ name: "maps/ARENA.bsp", data: new Uint8Array(1) }]),
    ];
    const [first, last] = (await Client_ReadGame(two, "mygame", own)).paks;
    assert(first.bytes.byteLength === pak.byteLength, "pak0 rewritten");
    assert(Client_PakEntries(last.bytes).length === 1, "two settings files");
    assert(
      packed(last.bytes, "icaro.json") === decoded(text({ firstMap: "arena" })),
      "the pak's old file",
    );

    for (
      const [files, links, part] of [
        [{ "icaro.json": text({ nmae: 1 }) }, {}, "nmae isn't a setting"],
        [{ "icaro.json": text() }, {}, "which isn't there"],
        [
          {
            "icaro.json": text({ firstMap: "arena" }),
            "icon.png": pngOf(512, 512),
          },
          {},
          "has no maps/arena.bsp",
        ],
        [
          { "icaro.json": text(), "icon.png": pngOf(511, 512) },
          {},
          "512 pixels square",
        ],
        [
          { "icaro.json": text(), "icon.png": new Uint8Array(30) },
          {},
          "not a PNG",
        ],
        [
          { "icaro.json": text(), "other.png": pngOf(512, 512) },
          { "icaro/mygame/icon.png": "other.png" },
          "is a symlink",
        ],
      ]
    ) {
      const error = await readGameError(await open(files, links));
      assert(error !== null && error.includes(part), part + ": " + error);
    }
  } finally {
    for (const dir of dirs) await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("client build: the base pak, engine pak and launcher's art are built from tracked sources only", async () => {
  const sources = Base_ReadSources(new URL("content/base", root).pathname);
  const tracked = [...sources.keys()].map((name) => "content/base/" + name);
  const reads = [];
  const read = (path) => {
    reads.push(path);
    return Deno.readFile(new URL(path, root));
  };
  const built = await Client_BaseProducts(
    // dot files and files outside content/base/ are left out
    [
      ...tracked,
      "base/.DS_Store",
      "content/base/gen/build.js",
      "content/base/tests/build_test.js",
      "src/fs/game_files.ts",
    ],
    read,
  );
  assert(reads.length === tracked.length, "base/ read once, tracked only");

  const expected = Base_Build(sources, Base_Progs(sources));
  assert(built.pak.byteLength === expected.byteLength, "size differs");
  assert(built.pak.every((b, i) => b === expected[i]), "bytes differ");
  assert(
    built.enginePak.join() === EnginePak_Build(sources).join(),
    "not the same engine pak",
  );

  assert(
    built.art.map(([path]) => path).join() === LauncherArt_Paths().join(),
    "not every file",
  );
  for (const [path, bytes] of built.art.slice(0, 2)) {
    assert(bytes.join() === LauncherArt_Build(path, sources).join(), path);
  }
  // and the deny check lets each into dist/
  for (const [path] of built.art) {
    assert(Client_DenyReason(path) === null, path);
  }
});

Deno.test("client build: _headers hashes inline scripts and sets immutable caching for /assets/*", async () => {
  // Source index.html keeps the dev-only import map (one inline script; SW
  // registration lives in apps/web/src/main.ts)
  const html = await Deno.readTextFile(new URL("apps/web/index.html", root));
  const scripts = Client_InlineScripts(html);
  assert(scripts.length === 1, `inline scripts: ${scripts.length}`);
  assert(
    scripts[0].includes('"imports"'),
    "the import map is the only inline script in source index.html",
  );
  const headers = await Client_Headers(html);
  const lines = headers.split("\n");
  assert(lines[1] === "/*", "global rule first");
  const csp = lines.find((l) => l.startsWith("  Content-Security-Policy: "));
  assert(csp !== undefined, "no CSP");
  for (const script of scripts) {
    const hash = await Client_ScriptHash(script);
    assert(csp.includes(hash), `CSP lacks ${hash}`);
  }
  for (
    const needed of [
      "frame-src https://challenges.cloudflare.com",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ]
  ) {
    assert(csp.includes(needed), `CSP lacks ${needed}`);
  }
  assert(csp.includes("'unsafe-inline'; img-src"), "inline styles only");
  // WebAssembly compiles (libopenmpt & zip.js); JavaScript eval and inline
  // scripts stay blocked
  const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "));
  assert(scriptSrc !== undefined, "no script-src");
  assert(scriptSrc.includes(" 'wasm-unsafe-eval'"), "WebAssembly blocked");
  assert(
    /'unsafe-(eval|inline|hashes)'/.test(scriptSrc) === false,
    "no unsafe scripts",
  );

  // Vite production index.html has zero inline scripts, so script-src needs no
  // script hashes
  const builtHeaders = await Client_Headers(
    '<!DOCTYPE html><html><head><script type="module" src="./assets/index-AbCd1234.js"></script></head></html>',
  );
  assert(
    builtHeaders.includes(
      "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com;",
    ),
    "built CSP should have no script hashes",
  );
  assert(
    builtHeaders.includes(
      "/assets/*\n  Cache-Control: public, max-age=31536000, immutable",
    ),
    "immutable Cache-Control for /assets/*",
  );
  // application/octet-stream is not compressed by Cloudflare
  assert(
    builtHeaders.includes(
      "/static/icaro/icaro/pak0.pak\n  Content-Type: application/x-protobuf",
    ),
    "compressible Content-Type for the base pak",
  );
  assert(
    builtHeaders.includes(
      "/static/icaro/engine.pak\n  Content-Type: application/x-protobuf",
    ),
    "compressible Content-Type for the engine pak",
  );

  // Workers static assets: 100 rules, 2,000 characters a line
  for (const line of lines) {
    assert(line.length <= 2000, `line of ${line.length} characters`);
  }
});

Deno.test("client build: an external script is not hashed", () => {
  const scripts = Client_InlineScripts(
    '<script type="module" src="main.js"></script><script>a()</script>',
  );
  assert(scripts.length === 1 && scripts[0] === "a()", `${scripts}`);
});

Deno.test("client build: a script ends at an end tag with space before >", () => {
  const scripts = Client_InlineScripts(
    "<script>a()</script ><script>b()</SCRIPT\n>",
  );
  assert(scripts.join() === "a(),b()", `${scripts}`);
});

Deno.test("client build: Vite consumes the entry, index.html, src/ and static/vendor/", () => {
  for (
    const path of [
      "apps/web/src/main.ts",
      "apps/web/index.html",
      "src/games/quake/host.js",
      "src/platform/sys.ts",
      "src/sim/mathlib.ts",
      "src/platform/browser/host_tick_worker.ts",
      "vendor/zip.js-2.25.1/zip-core-external.min.js",
    ]
  ) {
    assert(Client_IsBundleInput(path), path + " should be a Vite input");
  }
  for (
    const path of [
      "apps/web/sw.js",
      "apps/web/manifest.webmanifest",
      "LICENSE",
      "apps/web/static/icon.svg",
      "apps/web/static/screenshots/e1m1.jpg",
    ]
  ) {
    assert(
      Client_IsBundleInput(path) === false,
      path + " should be copied as-is",
    );
  }
});

Deno.test("client build: Vite output allowlist accepts index.html and hashed assets only", () => {
  const args = Client_ViteArgs();
  assert(args[0] === "run", "deno run: " + args[0]);
  assert(args.includes("vite"), "vite specifier: " + args.join(" "));
  assert(args.includes("build"), "missing build subcommand");
  assert(args.includes("vite.config.ts"), "missing vite.config.ts");

  for (
    const path of [
      "index.html",
      "assets/index-D-h1HY7r.js",
      "assets/index-D-h1HY7r.js.map",
      "assets/three-PpZa2nll.js",
      "assets/host_tick_worker-B4ZfpLN3.js",
      "assets/zip-module-CIooyN6H.wasm",
      "assets/style-AbCd1234.css",
      "assets/style-AbCd1234.css.map",
    ]
  ) {
    assert(Client_IsViteAsset(path), path + " should be allowed Vite output");
  }
  for (
    const path of [
      "assets/static/pak0.pak",
      "assets/nested/file.js",
      "assets/.hidden.js",
      "src/host.js",
      "main.js",
      "static/pak0.pak",
    ]
  ) {
    assert(
      Client_IsViteAsset(path) === false,
      path + " should be rejected as Vite output",
    );
  }
});

Deno.test("client build: source map names repository paths, selected ones only", () => {
  const repo = new URL("file:///home/someone/engine/");
  const mapURL = new URL(
    "file:///home/someone/engine/web/dist/assets/index-abc.js.map",
  );
  const inputs = [
    "apps/web/src/main.ts",
    "src/games/quake/host.js",
    "src/platform/sys.ts",
    "vendor/zip.js-2.25.1/zip-core-external.min.js",
  ];
  const map = {
    version: 3,
    sources: [
      "../../../src/games/quake/host.js",
      "../../../src/platform/sys.ts",
      "../../../apps/web/src/main.ts",
      "../../../vendor/zip.js-2.25.1/zip-core-external.min.js",
      "../../../node_modules/three/build/three.module.js",
      "../../../node_modules/.deno/three@0.188.0/node_modules/three/build/three.core.js",
      "../../../__vite-browser-external",
    ],
  };
  const out = Client_SourceMap(map, mapURL, repo, inputs);
  assert(
    out.sources.join() ===
      "src/games/quake/host.js,src/platform/sys.ts,apps/web/src/main.ts,vendor/zip.js-2.25.1/zip-core-external.min.js,node_modules/three/build/three.module.js,node_modules/three/build/three.core.js,__vite-browser-external",
    out.sources.join(),
  );
  assert(out.version === 3, "fields lost");
  // Windows: Vite writes a Worker's sources with extra ../, past the root
  const worker = Client_SourceMap(
    {
      sources: [
        "../../../../../../src/platform/sys.ts",
        "../../../../../../apps/web/src/main.ts",
      ],
    },
    mapURL,
    repo,
    inputs,
  );
  assert(
    worker.sources.join() === "src/platform/sys.ts,apps/web/src/main.ts",
    worker.sources.join(),
  );
  for (
    const source of [
      "../../../server/x.js",
      "../../../../other/y.js",
      "../../../../../../src/platform/untracked.ts",
      "../../../../../../server/x.js",
      "../../../../../../node_modules/.deno/left-pad@1.3.0/node_modules/left-pad/index.js",
      "../../../node_modules/.deno/left-pad@1.3.0/node_modules/left-pad/index.js",
    ]
  ) {
    assertThrows(
      () => Client_SourceMap({ sources: [source] }, mapURL, repo, inputs),
      /the bundle holds a file the build didn't select/,
      source + " passed",
    );
  }
});

Deno.test("client build: every Worker and worklet is precached, and a missing one fails", () => {
  const all = [
    "assets/index-abc.js",
    "assets/host_tick_worker-a1.js",
    "assets/host_tick_worker-a1.js.map",
    "assets/bgm_tracker_worklet-b2.js",
    "assets/waterfx_worklet-c3.js",
    "assets/stream_worklet-e5.js",
    "assets/server_worker-d4.js",
    "assets/server_worker_entry-f6.js", // ?agent's: a player never asks for it
  ];
  const found = Client_WorkerAssets(all);
  assert(
    found.missing.length === 0 &&
      found.assets.join() ===
        "assets/host_tick_worker-a1.js,assets/bgm_tracker_worklet-b2.js," +
          "assets/waterfx_worklet-c3.js,assets/stream_worklet-e5.js," +
          "assets/server_worker-d4.js",
    JSON.stringify(found),
  );
  for (const name of CLIENT_WORKER_ASSETS) {
    const without = Client_WorkerAssets(
      all.filter((path) => path.startsWith(`assets/${name}-`) === false),
    );
    assert(without.missing.join() === name, `${name}: ${without.missing}`);
  }
});

Deno.test("client build: every chunk a start awaits is linked, so sw.js precaches it", () => {
  const chunk = (fileName, facade, more = {}) => ({
    type: "chunk",
    fileName,
    facadeModuleId: facade === null ? null : "/repo/" + facade,
    isEntry: false,
    isDynamicEntry: false,
    imports: [],
    dynamicImports: [],
    ...more,
  });
  const engine = chunk("assets/engine-a1.js", "apps/web/src/engine_start.ts", {
    isDynamicEntry: true,
    imports: ["assets/three-c3.js"],
    dynamicImports: ["assets/tracker-d4.js"],
  });
  const chunks = [
    chunk("assets/index-e5.js", "apps/web/index.html", {
      isEntry: true,
      dynamicImports: ["assets/engine-a1.js", "assets/games-b2.js"],
    }),
    engine,
    chunk("assets/games-b2.js", "src/games/client_registry.ts", {
      isDynamicEntry: true,
      imports: ["assets/three-c3.js"],
    }),
    chunk("assets/three-c3.js", null),
    // the engine's own: loaded when a tracker file is found
    chunk("assets/tracker-d4.js", "vendor/tracker.js", {
      isDynamicEntry: true,
    }),
  ];
  const bundle = Object.fromEntries(chunks.map((c) => [c.fileName, c]));
  const html =
    '<head><script type="module" src="./assets/index-e5.js"></script></head>';
  const { handler } = icaroEnginePreloadPlugin().transformIndexHtml;
  const assets = Client_IndexAssets(handler(html, { bundle }));
  assert(
    assets.join() ===
      "assets/index-e5.js,assets/engine-a1.js,assets/three-c3.js," +
        "assets/games-b2.js",
    assets.join(),
  );

  chunks[0].dynamicImports = ["assets/games-b2.js"];
  assertThrows(
    () => handler(html, { bundle }),
    /the entry has no engine_start/,
    "an entry without the engine passed",
  );
});

Deno.test("client build: Client_IndexAssets and Client_ServiceWorker wire hashed bundles and build id", async () => {
  const builtHtml = [
    "<!DOCTYPE html><html><head>",
    '<script type="module" crossorigin src="./assets/index-D-h1HY7r.js"></script>',
    '<link rel="modulepreload" crossorigin href="./assets/rolldown-runtime-BLXQ4ufn.js">',
    '<link rel="modulepreload" crossorigin href="./assets/three-PpZa2nll.js">',
    "</head><body></body></html>",
  ].join("\n");
  const assets = Client_IndexAssets(builtHtml);
  assert(
    assets.join() ===
      "assets/index-D-h1HY7r.js,assets/rolldown-runtime-BLXQ4ufn.js,assets/three-PpZa2nll.js",
    "assets: " + assets.join(),
  );
  assertThrows(
    () => Client_IndexAssets("<html></html>"),
    /loads no assets\/ scripts/,
    "no assets passed",
  );

  const sw = await Deno.readTextFile(new URL("apps/web/sw.js", root));
  const rewritten = Client_ServiceWorker(
    sw,
    [...assets, "assets/host_tick_worker-B4ZfpLN3.js"],
    "deadbeef1234",
  );
  const shell = /const SHELL = \[([\s\S]*?)\];/.exec(rewritten)[1];
  for (const asset of [...assets, "assets/host_tick_worker-B4ZfpLN3.js"]) {
    assert(shell.includes('"' + asset + '"'), asset + " isn't precached");
  }
  assert(
    shell.includes('"src/main.ts"') === false,
    "the unbuilt entry is still precached",
  );
  assert(
    rewritten.includes('const CACHE_NAME = "icaro-v2-deadbeef1234";'),
    "CACHE_NAME missing buildId",
  );
  assertThrows(
    () => Client_ServiceWorker(sw, [], "deadbeef1234"),
    /at least one built asset/,
    "empty assets passed",
  );
  assertThrows(
    () => Client_ServiceWorker(sw, assets, "bad id!"),
    /invalid buildId: bad id!/,
    "invalid buildId passed",
  );
  assertThrows(
    () => Client_ServiceWorker("", assets, "deadbeef1234"),
    /doesn't precache .* once/,
    "missing SHELL passed",
  );
});

Deno.test("client build: static/llms.txt ships as it is, and index.html links it", async () => {
  const path = "apps/web/static/llms.txt";
  const html = await Deno.readTextFile(new URL("apps/web/index.html", root));
  assert(
    /<link\b[^>]*rel="alternate"[^>]*href="static\/llms\.txt">/.test(html),
    "index.html has no link to llms.txt",
  );
  // copied byte for byte into dist/, not handed to Vite
  assert(Client_Allowed(path), "not on the allowlist");
  assert(Client_DenyReason(path) === null, "denied");
  assert(Client_IsBundleInput(path) === false, "Vite would consume it");
  assert(CLIENT_FILES.includes(path), "a build without it must fail");
  assert(Client_DistPath(path) === "static/llms.txt", Client_DistPath(path));
  assert(Client_CheckDist([path], [path]).length === 0, "a stray in dist/");

  const text = await Deno.readTextFile(new URL(path, root));
  for (const call of ["window.icaro", "icaro.help()", "icaro.use("]) {
    assert(text.includes(call), "llms.txt doesn't mention " + call);
  }
});

Deno.test("client build: the licence texts hold the GPL and every bundled library's", async () => {
  const read = (path) => Deno.readTextFile(new URL(path, root));
  const vendored = [];
  for (const dir of Deno.readDirSync(new URL("vendor/", root))) {
    if (dir.isDirectory === false) continue;
    const folder = "vendor/" + dir.name + "/";
    for (const file of Deno.readDirSync(new URL(folder, root))) {
      vendored.push(folder + file.name);
    }
  }
  const licences = await Client_LibraryLicences(
    ["LICENSE", "src/main.ts", "vendor/README.md", ...vendored],
    read,
  );
  const text = Client_LicencesText(await read("LICENSE"), licences, "abc123");
  for (
    const phrase of [
      "GNU GENERAL PUBLIC LICENSE",
      "three.js authors",
      "David Evans",
      "Gildas Lormeau",
      "OpenMPT Project Developers",
      "/tree/abc123\n",
    ]
  ) {
    assert(text.includes(phrase), "no " + phrase);
  }

  // a build that no commit holds says so rather than naming one
  const dirty = Client_LicencesText("GPL", [], null);
  assert(dirty.includes("/tree/") === false, "names a commit");
  assert(dirty.includes("no commit"), "doesn't say it has changes");
});

Deno.test("client build: a vendored library without a licence fails the build", async () => {
  const read = (path) =>
    Promise.resolve(path.endsWith(".json") ? '{"version":"1"}' : "text");
  const error = await Client_LibraryLicences(["vendor/lib-1/lib.js"], read)
    .then(() => null, (e) => e);
  assert(
    error !== null && error.message.includes("vendor/lib-1/"),
    "a library with no LICENSE file passes",
  );
});

// A document with these <meta name> tags
function metaDoc(metas) {
  return {
    querySelector: (selector) => {
      const content = metas[/name="([^"]+)"/.exec(selector)[1]];
      return content === undefined ? null : { getAttribute: () => content };
    },
  };
}

Deno.test("client build: an itch page has rooms only with a lobby of its own", () => {
  assert(pageOnItch(metaDoc({})) === false, "a site's page");
  assert(pageHasRooms(metaDoc({})), "a site's page, at /mp");
  const itch = metaDoc({ "icaro-itch": "https://a.itch.io/b/" });
  assert(pageOnItch(itch) && pageHasRooms(itch) === false, "no lobby");
  assert(
    pageHasRooms(
      metaDoc({
        "icaro-itch": "https://a.itch.io/b/",
        "icaro-lobby": "wss://a.example/mp",
      }),
    ),
    "with a lobby",
  );
});

Deno.test("client build: a single-player page offers no rooms", async () => {
  const solo = metaDoc({ "icaro-solo": "1" });
  assert(pageHasRooms(solo) === false, "solo");
  assert(
    pageHasRooms(
      metaDoc({ "icaro-solo": "1", "icaro-lobby": "wss://a/mp" }),
    ) ===
      false,
    "solo with a lobby",
  );
  const base = { name: "G", description: "d", url: "https://a.example/" };
  const index = await Deno.readTextFile(new URL("apps/web/index.html", root));
  const opts = { icon: false, share: null };
  const made = (players) =>
    Client_SettingsPage(index, { ...base, players }, opts);
  assert(made({ default: 1, max: 1 }).includes('name="icaro-solo"'), "no tag");
  assert(
    made({ default: 1, max: 4 }).includes("icaro-solo") === false,
    "max 4",
  );
  assert(made(undefined).includes("icaro-solo") === false, "no players");
});

Deno.test("client build: an itch zip leaves out what itch can't use", async () => {
  const url = "https://a.itch.io/b&amp;$&amp;c/"; // as join.js escapes it
  const page = (await Deno.readTextFile(new URL("apps/web/index.html", root)))
    .replace(/(<link rel="canonical" href=")[^"]*/, (_, tag) => tag + url);
  const made = Client_ItchPage(page);
  assert(made.includes('rel="manifest"') === false, "the manifest is linked");
  assert(
    made.includes('<meta name="icaro-itch" content="' + url + '">\n</head>'),
    "the page doesn't name its itch page",
  );
  assertThrows(() => Client_ItchPage("<head></head>"), /manifest/);
  assertThrows(
    () => Client_ItchPage(page.replace(/<link rel="canonical"[^>]*>/, "")),
    /canonical/,
  );

  const paths = [
    "index.html",
    "_headers",
    "sw.js",
    "manifest.webmanifest",
    "assets/index-abcdefgh.js",
    "assets/index-abcdefgh.js.map",
    "static/licences.txt",
    "static/icaro/mygame/pak0.pak",
  ];
  for (const path of ["_headers", "sw.js", "assets/a.css.map"]) {
    assert(Client_ItchLeftOut(path), path + " goes in");
  }
  const dir = await Deno.makeTempDir({ prefix: "icaro-client-itch-" });
  const dist = new URL("file://" + dir + "/dist/");
  const zip = new URL("file://" + dir + "/out/mygame.zip");
  try {
    for (const path of paths) {
      const url = new URL(path, dist);
      await Deno.mkdir(new URL(".", url), { recursive: true });
      await Deno.writeTextFile(url, path === "index.html" ? page : path);
    }
    const result = await Client_ItchZip(dist, paths, zip);
    const files = unzipSync(await Deno.readFile(zip));
    assert(
      Object.keys(files).sort().join() === [
        "assets/index-abcdefgh.js",
        "index.html",
        "static/icaro/mygame/pak0.pak",
        "static/licences.txt",
      ].join(),
      "zipped " + Object.keys(files).join(),
    );
    assert(result.files === 4, "count " + result.files);
    assert(new TextDecoder().decode(files["index.html"]) === made, "the page");
    assert(
      await Deno.readTextFile(new URL("index.html", dist)) === page,
      "dist/ changed",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("client build: a game's pak is checked against the host's file limit", async () => {
  const game = pakOf({ "maps/start.bsp": bytesOf(11, 9000) });
  const small = { bytes: 5000, host: "Cloudflare Workers" };
  const wide = { bytes: 20000, host: "itch.io" };
  const dirs = [];
  const sparse = async (bytes) => {
    const dir = await dataDirOf({ "icaro/mygame/pak0.pak": new Uint8Array(0) });
    dirs.push(dir);
    await Deno.truncate(dir + "icaro/mygame/pak0.pak", bytes);
    return dir;
  };
  try {
    const dir = await dataDirOf({ "icaro/mygame/pak0.pak": game });
    dirs.push(dir);
    // over the passed limit is refused, naming it and its host
    await assertRejects(
      () => Client_ReadGame(dir, "mygame", [], small),
      /over the 5000 bytes Cloudflare Workers file limit/,
    );
    // and accepted under a wider one
    await Client_ReadGame(dir, "mygame", [], wide);

    // the real limits, on sparse files: 25 MiB + 1 is Cloudflare's to refuse,
    // not itch's; itch refuses over 200 MB
    const over25 = await sparse(25 * 1024 * 1024 + 1);
    const cloudflare = Client_FileLimit(false);
    const itch = Client_FileLimit(true);
    for (const args of [[], [cloudflare]]) {
      await assertRejects(
        () => Client_ReadGame(over25, "mygame", [], ...args),
        /over the 25 MiB Cloudflare Workers file limit/,
      );
    }
    const error = await Client_ReadGame(over25, "mygame", [], itch).then(
      () => "",
      (e) => e.message,
    );
    assert(
      /not a pak/.test(error),
      "itch refused 25 MiB + 1 for its size: " + error,
    );
    const over200 = await sparse(200e6 + 1);
    await assertRejects(
      () => Client_ReadGame(over200, "mygame", [], itch),
      /over the 200 MB itch.io file limit/,
    );
  } finally {
    for (const dir of dirs) await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("client build: a build over itch's limits is refused", () => {
  const sized = (path, byteLength) => [path, { byteLength }];
  const index = sized("index.html", 1);
  const limits = CLIENT_ITCH_LIMITS;
  Client_ItchCheck([index, sized("a".repeat(limits.pathLength), 1)]);
  const many = Array.from(
    { length: limits.files },
    (_, i) => sized("f" + i, 1),
  );
  const big = [0, 1, 2].map((i) => sized("f" + i, limits.fileBytes));
  for (
    const [files, why] of [
      [[sized("sub/index.html", 1)], /no index.html/],
      [[index, sized("big", limits.fileBytes + 1)], /big is/],
      [[index, sized("a".repeat(limits.pathLength + 1), 1)], /path of over/],
      [[index, ...many], /files, over/],
      [[index, ...big], /in all, over/],
    ]
  ) {
    assertThrows(() => Client_ItchCheck(files), why);
  }
});
