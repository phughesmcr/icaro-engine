// The client's build (tools/client-build/: build.js, policy.js, game_ship.js,
// bundle.js, join.js): what the allowlist takes, what the deny check refuses, and that everything the page loads by
// name is on the allowlist, and that no pak is deployed but Icaro's own, built
// from content/base/, and a fork's game directory's, checked. Vite itself isn't run
// here (that needs --allow-run=node); what the build does around it is.

import { assert, assertThrows } from "../../../tests/support/assert.ts";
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
  Client_PakEntries,
  Client_ReadGame,
} from "../../../tools/client-build/game_ship.js";
import { Client_JoinGame } from "../../../tools/client-build/join.js";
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
    // what Client_LibraryLicences reads of each. By name: Deno skips
    // node_modules/ when it expands a glob
    ...BUNDLED_PACKAGES.flatMap((name) => [
      `node_modules/${name}/package.json`,
      `node_modules/${name}/LICENSE`,
    ]),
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
  assert(CLIENT_BASE_PAK === "static/icaro/id1/pak0.pak", CLIENT_BASE_PAK);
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
      "static/icaro/id1/pak1.pak",
      "static/icaro/id1/PAK0.PAK",
      "static/icaro/pak0.pak",
      "static/Icaro/id1/pak0.pak",
      "assets/static/icaro/id1/pak0.pak",
      "static/icaro/id1/progs.dat",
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
      "static/icaro/id1/pak1.pak",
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
      "/static/icaro/id1/pak0.pak\n  Content-Type: application/x-protobuf",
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
      "../../../node_modules/.deno/three@0.187.0/node_modules/three/build/three.core.js",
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
  for (
    const source of [
      "../../../server/x.js",
      "../../../../other/y.js",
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
