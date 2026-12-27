/// <reference lib="dom" />
// The client's build (tools/client-build/: build.ts, policy.ts, game_ship.ts,
// bundle.ts, join.ts): what the allowlist takes, what the deny check refuses, and that everything the page loads by
// name is on the allowlist, and that no pak is deployed but Icaro's own, built
// from content/base/, and a fork's game directory's, checked. Vite itself isn't run
// here (that needs --allow-run=node); what the build does around it is.

import type { MinimalPluginContextWithoutEnvironment, Rolldown } from "vite";
import {
  assert,
  assertExists,
  assertInstanceOf,
  assertJson,
  assertRejects,
  assertThrows,
} from "../../../tests/support/assert.ts";
import { rejection } from "../../../tests/support/rejection.ts";
import { required } from "../../../tests/support/required.ts";
import { stubGlobal } from "../../../tests/support/stub_global.ts";
import { Client_BaseProducts } from "../../../tools/client-build/build.ts";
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
} from "../../../tools/client-build/bundle.ts";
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
  type CommercialPak,
} from "../../../tools/client-build/game_ship.ts";
import {
  Client_AccentContrast,
  Client_CheckStyleFile,
  Client_GameSettings,
  CLIENT_ICARO_ICONS,
  Client_PngSize,
  Client_SettingsManifest,
  Client_SettingsPage,
  Client_SettingsPrivacy,
  Client_SettingsServiceWorker,
  Client_StylePlan,
  Client_StyleWarnings,
  type ClientGameSettings,
  type GameStyle,
  type StyleFiles,
} from "../../../tools/client-build/game_settings.ts";
import {
  Client_FileLimit,
  CLIENT_ITCH_LIMITS,
  Client_ItchCheck,
  Client_ItchLeftOut,
  Client_ItchPage,
  Client_ItchZip,
} from "../../../tools/client-build/itch.ts";
import { Client_JoinGame } from "../../../tools/client-build/join.ts";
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
} from "../../../tools/client-build/licences.ts";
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
} from "../../../tools/client-build/policy.ts";
import { Base_Build, Base_Progs } from "../../../content/base/gen/build.ts";
import { EnginePak_Build } from "../../../content/base/gen/engine_pak.ts";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "../../../content/base/gen/launcher_art.ts";
import { Base_ReadSources } from "../../../content/base/gen/sources.ts";
import { Pak_Write } from "../../../tools/formats/pak.ts";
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
      "apps/web/tests/client_build_test.ts",
      "docs/README.md",
      "content/base/gen/launcher_art.ts",
      "apps/lobby/worker/wrangler.jsonc",
      "deno.json",
      "package.json",
      "vite.config.ts",
      ".gitignore",
      "AGENTS.md",
      "index.html",
      "static/icon.svg",
      "apps/web/README.md",
      "tools/client-build/build.ts",
      "apps/web/dist/index.html",
      "apps/edge/client/src/worker.ts",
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
  const config: {
    tasks: { "client-build-cached": { files: string[] } };
  } = JSON.parse(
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
  assertExists(shell, "no SHELL list in sw.js");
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
  const file = (name: string): Deno.DirEntry => ({
    name,
    isFile: true,
    isDirectory: false,
    isSymlink: false,
  });
  const dir = (name: string): Deno.DirEntry => ({
    ...file(name),
    isFile: false,
    isDirectory: true,
  });
  const ok = Client_GamePaks([
    file("pak1.pak"),
    file("PAK0.PAK"),
    file("progs.dat"),
    dir("maps"),
    file("pak01.pak"),
  ]);
  assert(ok.error === null, `${ok.error}`);
  assert(ok.paks.join() === "PAK0.PAK,pak1.pak", `paks ${ok.paks}`);
  assert(
    ok.skipped.join() === "maps,pak01.pak,progs.dat",
    `skipped ${ok.skipped}`,
  );
  const error = (entries: Deno.DirEntry[]) =>
    Client_GamePaks(entries).error ?? "";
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
function pakOf(
  files: Record<string, string | Uint8Array>,
): Uint8Array<ArrayBuffer> {
  return Pak_Write(
    Object.entries(files).map(([name, data]) => ({
      name,
      data: typeof data === "string" ? new TextEncoder().encode(data) : data,
    })),
  );
}

// count bytes of seed, so equal seeds give equal files
function bytesOf(seed: number, count = 4096): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = (seed * 31 + i * 7) & 255;
  return out;
}

// a commercial pak as the build reads one from the data folder
function commercialOf(
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
): CommercialPak {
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
async function dataDirOf(
  files: Record<string, Uint8Array>,
  links: Record<string, string> = {},
): Promise<string> {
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
async function readGameError(
  dataDir: string,
  game = "mygame",
): Promise<string | null> {
  const error = await rejection(Client_ReadGame(dataDir, game, []));
  return error === null ? null : error.message;
}

Deno.test("client build: a game is read from the data folder, and id's data in it refused", async () => {
  const id1 = pakOf({ "progs/player.mdl": bytesOf(1) });
  const game = pakOf({ "maps/start.bsp": bytesOf(11, 9000) });
  const copied = pakOf({ "progs/hero.mdl": bytesOf(1) });
  const dirs: string[] = [];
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
    const cases: [
      files: Record<string, Uint8Array>,
      links: Record<string, string>,
    ][] = [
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
    const linked: Record<string, string>[] = [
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
    assert(/won't deploy/.test(await readGameError(clean, "id1") ?? ""), "id1");
    assert(
      /doesn't exist/.test(await readGameError(clean, "other") ?? ""),
      "none",
    );
    const zip = await dataDirOf({
      "icaro/mygame/pak0.pak": new TextEncoder().encode("PK\x03\x04"),
    });
    dirs.push(zip);
    assert(/not a pak/.test(await readGameError(zip) ?? ""), "a zip");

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
const settingsOf = (extra: Record<string, unknown> = {}) =>
  Client_GameSettings(JSON.stringify({ ...REQUIRED, ...extra }), "mygame");

// a PNG as far as its header, which is all the build reads
function pngOf(width: number, height: number): Uint8Array<ArrayBuffer> {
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

  const refused = (json: string, part: string) => {
    let message: string | null = null;
    try {
      Client_GameSettings(json, "mygame");
    } catch (e) {
      assertInstanceOf(e, Error);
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
  const refusals: [extra: Record<string, unknown>, part: string][] = [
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
  ];
  for (const [extra, part] of refusals) {
    refused(JSON.stringify({ ...REQUIRED, ...extra }), part);
  }
});

Deno.test("client build: a game's settings replace Icaro's words, addresses and art in the web files", async () => {
  const read = (path: string) =>
    Deno.readTextFile(new URL("apps/web/" + path, root));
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
  const app: {
    name: string;
    short_name: string;
    description: string;
    icons: { src: string; purpose: string }[];
  } = JSON.parse(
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
  const engineFiles = new Map<string, string>([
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
  const read = (path: string) => Deno.readTextFile(new URL(path, dist));
  try {
    for (const [path, text] of engineFiles) {
      await Deno.mkdir(new URL(".", new URL(path, dist)), { recursive: true });
      await Deno.writeTextFile(new URL(path, dist), text);
    }

    // a bad name, or a pak path with code in it, changes nothing
    const refused: [game: string, gamePaks: typeof paks][] = [
      ["id1", paks],
      ['x" onload="y', paks],
      ["mygame", [{ path: 'x"];evil();["', bytes: paks[0].bytes }]],
    ];
    for (const [game, gamePaks] of refused) {
      const error = await rejection(Client_JoinGame(dist, game, gamePaks));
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

    const again = await rejection(Client_JoinGame(dist, "other", paks));
    assert(again !== null, "a second game joined the same build");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("client build: a game with settings joins with its own page, manifest and art", async () => {
  const read = (path: string) =>
    Deno.readTextFile(new URL("apps/web/" + path, root));
  const page = await read("index.html");
  const assets = ["assets/index-abcdefgh.js"];
  const engineFiles = new Map<string, string>([
    ["index.html", page],
    ["assets/index-abcdefgh.js", "code"],
    ["sw.js", Client_ServiceWorker(await read("sw.js"), assets, "e1")],
    ["_headers", await Client_Headers(page)],
    ["manifest.webmanifest", await read("manifest.webmanifest")],
    ["privacy/index.html", await read("privacy/index.html")],
    ...[...CLIENT_ICARO_ICONS, "static/icon.png", "static/splash/1x2.png"]
      .map((path): [string, string] => [path, "Icaro's"]),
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
  const exists = (path: string) =>
    Deno.stat(new URL(path, dist)).then(() => true, () => false);
  try {
    for (const [path, text] of engineFiles) {
      await Deno.mkdir(new URL(".", new URL(path, dist)), { recursive: true });
      await Deno.writeTextFile(new URL(path, dist), text);
    }

    // a page that isn't as expected changes nothing
    await Deno.writeTextFile(new URL("privacy/index.html", dist), "<p></p>");
    const error = await rejection(Client_JoinGame(dist, "mygame", paks, {
      settings,
      icon,
      shareImage,
      style: null,
    }));
    assert(error !== null, "joined a privacy page with no contact");
    assert(await exists(paks[0].path) === false, "a pak was written");
    assert(await exists("static/splash/1x2.png"), "a file was removed");
    await Deno.writeTextFile(
      new URL("privacy/index.html", dist),
      required(engineFiles.get("privacy/index.html")),
    );

    const { added, removed } = await Client_JoinGame(dist, "mygame", paks, {
      settings,
      icon,
      shareImage,
      style: null,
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

const decoded = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// the text of name in a pak
function packed(bytes: Uint8Array, name: string): string {
  const entry = required(
    Client_PakEntries(bytes).find((e) => e.name === name),
    name,
  );
  return decoded(bytes.subarray(entry.offset, entry.offset + entry.size));
}

Deno.test("client build: no icaro.json is added past a pak's file limit", () => {
  const files = (n: number) =>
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
  const text = (extra: Record<string, unknown> = {}) =>
    new TextEncoder().encode(
      JSON.stringify({ ...REQUIRED, icon: "icon.png", ...extra }),
    );
  const pak = Pak_Write([{ name: "a.txt", data: new Uint8Array([1]) }]);
  type Files = Record<string, Uint8Array>;
  type Links = Record<string, string>;
  const game = (files: Files, links?: Links) =>
    dataDirOf(
      Object.fromEntries(
        Object.entries({ "pak0.pak": pak, ...files }).map((
          [name, bytes],
        ) => ["icaro/mygame/" + name, bytes]),
      ),
      links,
    );
  const dirs: string[] = [];
  const open = async (files: Files, links?: Links) => {
    const dir = await game(files, links);
    dirs.push(dir);
    return dir;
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
    assertExists(page, "no settings read");
    assert(page.settings.name === REQUIRED.name, "the settings");
    assert(page.icon?.byteLength === 24 && page.shareImage === null, "art");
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

    const refused: [files: Files, links: Links, part: string][] = [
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
    ];
    for (const [files, links, part] of refused) {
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
  const reads: string[] = [];
  const read = (path: string) => {
    reads.push(path);
    return Deno.readFile(new URL(path, root));
  };
  const built = await Client_BaseProducts(
    // dot files and files outside content/base/ are left out
    [
      ...tracked,
      "base/.DS_Store",
      "content/base/gen/build.ts",
      "content/base/tests/build_test.ts",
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
  assertExists(csp, "no CSP");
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
  assertExists(scriptSrc, "no script-src");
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

// What Vite passes a plugin's hooks as `this`; the plugin under test uses none
// of it
const PLUGIN_CONTEXT: MinimalPluginContextWithoutEnvironment = {
  debug() {},
  info() {},
  warn() {},
  error(e) {
    throw e instanceof Error ? e : new Error(String(e));
  },
  meta: {
    rollupVersion: "",
    rolldownVersion: "",
    viteVersion: "",
    watchMode: false,
  },
};

// The built page as icaroEnginePreloadPlugin leaves it
function preloaded(html: string, bundle: Rolldown.OutputBundle): string {
  const hook = icaroEnginePreloadPlugin().transformIndexHtml;
  assertExists(hook, "the plugin has no transformIndexHtml");
  const handler = typeof hook === "function" ? hook : hook.handler;
  const out = handler.call(PLUGIN_CONTEXT, html, {
    path: "/index.html",
    filename: "index.html",
    bundle,
  });
  if (typeof out !== "string") throw new Error("the page isn't text");
  return out;
}

Deno.test("client build: every chunk a start awaits is linked, so sw.js precaches it", () => {
  const chunk = (
    fileName: string,
    facade: string | null,
    more: Partial<Rolldown.OutputChunk> = {},
  ): Rolldown.OutputChunk => ({
    type: "chunk",
    name: fileName,
    code: "",
    map: null,
    sourcemapFileName: null,
    preliminaryFileName: fileName,
    immutable: true,
    modules: {},
    moduleIds: [],
    exports: [],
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
  const assets = Client_IndexAssets(preloaded(html, bundle));
  assert(
    assets.join() ===
      "assets/index-e5.js,assets/engine-a1.js,assets/three-c3.js," +
        "assets/games-b2.js",
    assets.join(),
  );

  chunks[0].dynamicImports = ["assets/games-b2.js"];
  assertThrows(
    () => preloaded(html, bundle),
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
  const [, shell] = required(
    /const SHELL = \[([\s\S]*?)\];/.exec(rewritten),
    "a SHELL list",
  );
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
  const read = (path: string) => Deno.readTextFile(new URL(path, root));
  const vendored: string[] = [];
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
  const read = (path: string) =>
    Promise.resolve(path.endsWith(".json") ? '{"version":"1"}' : "text");
  const error = await rejection(
    Client_LibraryLicences(["vendor/lib-1/lib.js"], read),
  );
  assert(
    error !== null && error.message.includes("vendor/lib-1/"),
    "a library with no LICENSE file passes",
  );
});

Deno.test("client build: a bundled package without a version fails the build", async () => {
  for (const manifest of ["{}", '{"version":1}', "null"]) {
    await assertRejects(
      () => Client_LibraryLicences([], () => Promise.resolve(manifest)),
      /package\.json: version isn't a string/,
      manifest,
    );
  }
});

// Gives the page these <meta name> tags until the result is disposed
function stubMetas(metas: Record<string, string>): Disposable {
  return stubGlobal("document", {
    querySelector: (selector: string) => {
      const [, name] = required(/name="([^"]+)"/.exec(selector), selector);
      return Object.hasOwn(metas, name) ?
        { getAttribute: () => metas[name] } :
        null;
    },
  });
}

Deno.test("client build: an itch page has rooms only with a lobby of its own", () => {
  {
    using _site = stubMetas({});
    assert(pageOnItch() === false, "a site's page");
    assert(pageHasRooms(), "a site's page, at /mp");
  }
  {
    using _itch = stubMetas({ "icaro-itch": "https://a.itch.io/b/" });
    assert(pageOnItch() && pageHasRooms() === false, "no lobby");
  }
  using _lobby = stubMetas({
    "icaro-itch": "https://a.itch.io/b/",
    "icaro-lobby": "wss://a.example/mp",
  });
  assert(pageHasRooms(), "with a lobby");
});

Deno.test("client build: a single-player page offers no rooms", async () => {
  {
    using _solo = stubMetas({ "icaro-solo": "1" });
    assert(pageHasRooms() === false, "solo");
  }
  {
    using _lobby = stubMetas({
      "icaro-solo": "1",
      "icaro-lobby": "wss://a/mp",
    });
    assert(pageHasRooms() === false, "solo with a lobby");
  }
  const base = {
    id: "g",
    name: "G",
    description: "d",
    url: "https://a.example/",
  };
  const index = await Deno.readTextFile(new URL("apps/web/index.html", root));
  const opts = { icon: false, share: null };
  const made = (players: ClientGameSettings["players"]) =>
    Client_SettingsPage(index, { ...base, players }, opts);
  assert(made({ default: 1, max: 1 }).includes('name="icaro-solo"'), "no tag");
  assert(
    made({ default: 1, max: 4 }).includes("icaro-solo") === false,
    "max 4",
  );
  assert(made(undefined).includes("icaro-solo") === false, "no players");
});

Deno.test("client build: an itch zip leaves out what itch can't use", async () => {
  const url = "https://a.itch.io/b&amp;$&amp;c/"; // as join.ts escapes it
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
  const dirs: string[] = [];
  const sparse = async (bytes: number) => {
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
    const limits: [limit?: typeof cloudflare][] = [[], [cloudflare]];
    for (const args of limits) {
      await assertRejects(
        () => Client_ReadGame(over25, "mygame", [], ...args),
        /over the 25 MiB Cloudflare Workers file limit/,
      );
    }
    const error = await rejection(
      Client_ReadGame(over25, "mygame", [], itch),
    );
    assert(
      /not a pak/.test(error?.message ?? ""),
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
  type SizedFile = Parameters<typeof Client_ItchCheck>[0][number];
  const sized = (path: string, byteLength: number): SizedFile => [
    path,
    { byteLength },
  ];
  const index = sized("index.html", 1);
  const limits = CLIENT_ITCH_LIMITS;
  Client_ItchCheck([index, sized("a".repeat(limits.pathLength), 1)]);
  const many = Array.from(
    { length: limits.files },
    (_, i) => sized("f" + i, 1),
  );
  const big = [0, 1, 2].map((i) => sized("f" + i, limits.fileBytes));
  const refused: [files: SizedFile[], why: RegExp][] = [
    [[sized("sub/index.html", 1)], /no index.html/],
    [[index, sized("big", limits.fileBytes + 1)], /big is/],
    [[index, sized("a".repeat(limits.pathLength + 1), 1)], /path of over/],
    [[index, ...many], /files, over/],
    [[index, ...big], /in all, over/],
  ];
  for (const [files, why] of refused) {
    assertThrows(() => Client_ItchCheck(files), why);
  }
});

// ---- a game's style: colours, backdrops, font and loading text

const bytesStarting = (head: number[], size = 16) => {
  const bytes = new Uint8Array(size);
  bytes.set(head);
  return bytes;
};
const PNG_HEAD = [137, 80, 78, 71, 13, 10, 26, 10];
const FILES = {
  png: bytesStarting(PNG_HEAD),
  jpg: bytesStarting([0xff, 0xd8, 0xff]),
  woff2: bytesStarting([0x77, 0x4f, 0x46, 0x32]),
  woff: bytesStarting([0x77, 0x4f, 0x46, 0x46]),
  ttf: bytesStarting([0, 1, 0, 0]),
  otf: bytesStarting([0x4f, 0x54, 0x54, 0x4f]),
};

Deno.test("client build: style takes a strict colour, files beside icaro.json and one line of text", () => {
  const { style } = settingsOf({
    style: {
      backdropWide: "wide.PNG",
      backdropTall: "tall.jpg",
      accent: "#D0A040",
      font: "title.woff2",
      loadingText: "The house lights go down.",
    },
  });
  assertExists(style, "no style");
  assert(style.accent === "#d0a040", "the colour is lower case");
  assert(Object.keys(style).length === 5, "all five");
  assert(
    settingsOf({ style: {} }).style !== undefined,
    "every key is optional",
  );

  const refused: [style: Record<string, string>, part: string][] = [
    [{ accent: "#fff" }, "accent: must be a colour"],
    [{ accent: "#d0a040;}" }, "accent: must be a colour"],
    [{ accent: "red" }, "accent: must be a colour"],
    [{ accent: "#d0a04\n" }, "accent: must be a colour"],
    [{ backdropWide: "a.gif" }, "backdropWide: must name"],
    [{ backdropWide: "../a.png" }, "backdropWide: must name"],
    [{ backdropTall: "dir/a.jpg" }, "backdropTall: must name"],
    [{ font: "a.png" }, "font: must name"],
    [{ font: "a.woff2.exe" }, "font: must name"],
    [{ loadingText: "two\nlines" }, "loadingText: must be a line"],
    [{ loadingText: " " }, "loadingText: must be a line"],
    [{ colour: "#d0a040" }, "colour isn't a setting"],
  ];
  for (const [bad, part] of refused) {
    assertThrows(
      () => settingsOf({ style: bad }),
      new RegExp("style: .*" + part.replaceAll(".", "\\.")),
      JSON.stringify(bad),
    );
  }
  assertThrows(() => settingsOf({ style: [] }), /style: must be an object/);
});

Deno.test("client build: a style file must begin as its extension says", () => {
  for (const [ext, bytes] of Object.entries(FILES)) {
    Client_CheckStyleFile("a." + ext.toUpperCase(), bytes);
    for (const [other, head] of Object.entries(FILES)) {
      if (other === ext || (ext === "ttf" && other === "ttf")) continue;
      assertThrows(
        () => Client_CheckStyleFile("a." + ext, head),
        /isn't a \./,
        other + " passed as " + ext,
      );
    }
  }
  Client_CheckStyleFile("a.ttf", bytesStarting([0x74, 0x72, 0x75, 0x65]));
  assertThrows(
    () => Client_CheckStyleFile("a.png", new Uint8Array(0)),
    /isn't/,
  );
});

// The files a style names; the others are null
const styleFiles = (files: Partial<StyleFiles>): StyleFiles => ({
  backdropWide: null,
  backdropTall: null,
  font: null,
  ...files,
});

Deno.test("client build: a style plan has fixed paths, and one backdrop does for both", () => {
  const plan = (style: GameStyle, files: Partial<StyleFiles>) =>
    Client_StylePlan(required(settingsOf({ style }).style), styleFiles(files));
  const wide = plan({ backdropWide: "My Picture.JPG" }, {
    backdropWide: FILES.jpg,
  });
  assertJson(wide.backdrop, {
    wide: "static/game-backdrop-wide.jpg",
    tall: "static/game-backdrop-wide.jpg",
  }, "the tall one is the wide one");
  assert(wide.files.length === 1, "written once");
  const tall = plan({ backdropTall: "t.png" }, { backdropTall: FILES.png });
  assertJson(tall.backdrop, {
    wide: "static/game-backdrop-tall.png",
    tall: "static/game-backdrop-tall.png",
  }, "the wide one is the tall one");
  const both = plan(
    { backdropWide: "a.png", backdropTall: "b.jpg", font: "f.ttf" },
    { backdropWide: FILES.png, backdropTall: FILES.jpg, font: FILES.ttf },
  );
  assert(
    both.files.map(([p]) => p).join() ===
      "static/game-backdrop-wide.png,static/game-backdrop-tall.jpg,static/game-font.ttf",
  );
  assert(both.font?.type === "font/ttf" && both.font.format === "truetype");
  const none = plan({}, {});
  assert(
    none.files.length === 0 && none.backdrop === null && none.font === null,
  );
  assertThrows(() => plan({ font: "f.otf" }, {}), /no bytes/);
});

Deno.test("client build: a style's page keeps Icaro's look for what it doesn't set, and nothing of the game's names", async () => {
  const index = await Deno.readTextFile(new URL("apps/web/index.html", root));
  const page = (style: GameStyle | undefined) => {
    const settings = settingsOf({ style });
    return Client_SettingsPage(index, settings, {
      icon: false,
      share: null,
      style: style === undefined ?
        null :
        Client_StylePlan(required(settings.style), {
          backdropWide: FILES.png,
          backdropTall: FILES.jpg,
          font: FILES.woff2,
        }),
    });
  };
  const plain = page(undefined);
  assert(page({}) === plain, "an empty style changed the page");
  assert(!plain.includes("game-style"), "a style block without a style");
  assert(plain.includes('href="static/icaro.woff"'), "Icaro's font stays");

  // the colour only
  const coloured = page({ accent: "#d0a040" });
  assert(coloured.includes("--g-accent: #d0a040;"), "the colour");
  assert(!coloured.includes("--g-still:"), "a backdrop that isn't set");
  assert(coloured.includes('href="static/icaro.woff"'), "the font stays");

  // everything: the names the maker chose reach the page nowhere
  const all = page({
    backdropWide: "My Wide.png",
    backdropTall: "tall one.jpg",
    accent: "#112233",
    font: "Title Font.woff2",
    loadingText: 'Dark <b>& "quiet"',
  });
  for (const gone of ["My Wide", "tall one", "Title Font"]) {
    assert(!all.includes(gone), gone + " is in the page");
  }
  for (
    const part of [
      '--g-still: url("static/game-backdrop-wide.png");',
      '--g-still: url("static/game-backdrop-tall.jpg");',
      "@media (orientation: portrait)",
      "--g-render: auto;",
      "--g-smooth: auto;",
      '<link rel="preload" href="static/game-font.woff2" as="font" type="font/woff2" crossorigin>',
      'src: url("static/game-font.woff2") format("woff2");',
      '<p class="loading-line">Dark &lt;b&gt;&amp; &quot;quiet&quot;</p>',
    ]
  ) {
    assert(all.includes(part), "missing " + part);
  }
  assert(!all.includes("icaro.woff"), "Icaro's font is still named");
  // Vite writes the rule without spaces or quotes
  const fontOnly = settingsOf({ style: { font: "f.ttf" } });
  const minified = Client_SettingsPage(
    index.replace(
      'src: url("static/icaro.woff") format("woff");',
      'src:url(static/icaro.woff)format("woff")',
    ),
    fontOnly,
    {
      icon: false,
      share: null,
      style: Client_StylePlan(
        required(fontOnly.style),
        styleFiles({ font: FILES.ttf }),
      ),
    },
  );
  assert(
    minified.includes('src: url("static/game-font.ttf") format("truetype");') &&
      !minified.includes("icaro.woff"),
    "the minified rule",
  );
  assert(!all.includes('<p class="loading-line">Hold'), "the description");
  // one backdrop is both, with no orientation rule
  const one = page({ backdropWide: "w.png" });
  assert(!one.includes("@media (orientation: portrait) {\n\t\t\t:root"));
  assert(one.includes("--g-still:"), "the one backdrop");
  // the page reads the properties, with today's values as the fallbacks
  const ui = await Deno.readTextFile(new URL("apps/web/src/page_ui.ts", root));
  for (
    const part of [
      'var(--g-still, url("static/backdrop-wide.png"))',
      'var(--g-still, url("static/backdrop-tall.png"))',
      "var(--g-render, pixelated)",
      "var(--g-smooth, none)",
      "var(--g-fill, var(--gold))",
      "var(--g-accent, #fff393)",
    ]
  ) {
    assert(ui.includes(part), "page_ui.ts: " + part);
  }
  assert(index.includes("var(--g-accent, #fff)"), "the loading bar");
});

Deno.test("client build: the accent's contrast against the launcher is warned about under 4.5:1", () => {
  const warn = (accent: string) =>
    Client_StyleWarnings(settingsOf({ style: { accent } }));
  assert(warn("#d0a040").length === 0, "gold is readable");
  assert(warn("#ffffff").length === 0);
  const dark = warn("#202030");
  assert(
    dark.length === 1 && /style\.accent #202030/.test(dark[0]),
    dark.join(),
  );
  assert(
    Client_StyleWarnings(settingsOf()).length === 0,
    "no style, no warning",
  );
  const white = Client_AccentContrast("#ffffff");
  assert(white > 19 && white < 20, "white on #0b0b0f is " + white);
});

Deno.test("client build: a built page's headers already allow a game's style, unloosened", async () => {
  const [, csp] = required(
    (await Client_Headers("<html></html>")).match(
      /Content-Security-Policy: (.*)/,
    ),
    "a policy",
  );
  const rule = (name: string) =>
    csp.split("; ").find((r) => r.startsWith(name + " "));
  // fonts fall to default-src; images and the inline <style> are allowed
  assert(rule("font-src") === undefined, "font-src: " + rule("font-src"));
  assert(rule("default-src") === "default-src 'self'", rule("default-src"));
  assert(rule("img-src") === "img-src 'self' data: blob:", rule("img-src"));
  assert(
    rule("style-src") === "style-src 'self' 'unsafe-inline'",
    rule("style-src"),
  );
});

Deno.test("client build: a game's style files are read from its folder and checked", async () => {
  const text = (style: GameStyle | undefined) =>
    new TextEncoder().encode(JSON.stringify({ ...REQUIRED, style }));
  const pak = Pak_Write([{ name: "a.txt", data: new Uint8Array([1]) }]);
  const dirs: string[] = [];
  const open = async (
    files: Record<string, Uint8Array>,
    style: GameStyle | undefined,
  ) => {
    const dir = await dataDirOf({
      "icaro/mygame/pak0.pak": pak,
      "icaro/mygame/icaro.json": text(style),
      ...Object.fromEntries(
        Object.entries(files).map(([n, b]) => ["icaro/mygame/" + n, b]),
      ),
    });
    dirs.push(dir);
    return dir;
  };
  try {
    const good = await Client_ReadGame(
      await open(
        { "w.png": FILES.png, "f.otf": FILES.otf, "x.txt": FILES.png },
        { backdropWide: "w.png", font: "f.otf", accent: "#d0a040" },
      ),
      "mygame",
      [],
    );
    const style = required(good.page?.style, "the style's files");
    assert(style.backdropWide?.byteLength === 16, "the picture's bytes");
    assert(style.backdropTall === null, "no tall one");
    assert(good.skipped.join() === "x.txt", "skipped " + good.skipped.join());
    const plain = await Client_ReadGame(
      await open({}, undefined),
      "mygame",
      [],
    );
    assert(required(plain.page).style === null, "a style from no settings");
    const refused: [
      files: Record<string, Uint8Array>,
      style: GameStyle,
      part: string,
    ][] = [
      [{}, { backdropWide: "w.png" }, "which isn't there"],
      [
        { "w.png": FILES.jpg },
        { backdropWide: "w.png" },
        "isn't a .png file",
      ],
      [{ "f.woff2": FILES.woff }, { font: "f.woff2" }, "isn't a .woff2 file"],
      [
        { "w.jpg": new Uint8Array(0) },
        { backdropTall: "w.jpg" },
        "isn't a .jpg file",
      ],
    ];
    for (const [files, style, part] of refused) {
      const error = await readGameError(await open(files, style));
      assert(
        error !== null && error.includes(part),
        JSON.stringify(style) + ": " + error,
      );
    }
  } finally {
    for (const dir of dirs) await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("client build: a game with a style joins with its own backdrops and font, and a new build id when they change", async () => {
  const read = (path: string) =>
    Deno.readTextFile(new URL("apps/web/" + path, root));
  const page = await read("index.html");
  const assets = ["assets/index-abcdefgh.js"];
  const sw = Client_ServiceWorker(await read("sw.js"), assets, "e1");
  const engineFiles = new Map<string, string>([
    ["index.html", page],
    ["assets/index-abcdefgh.js", "code"],
    ["sw.js", sw],
    ["_headers", await Client_Headers(page)],
    ["manifest.webmanifest", await read("manifest.webmanifest")],
    ["privacy/index.html", await read("privacy/index.html")],
    ["static/splash/1x2.png", "Icaro's"],
    ...[
      "static/backdrop-wide.png",
      "static/backdrop-tall.png",
      "static/icaro.woff",
    ].map((path): [string, string] => [path, "Icaro's"]),
  ]);
  const paks = [{
    path: Client_GamePakPath("mygame", 0),
    bytes: new Uint8Array([1]),
  }];
  const dirs: string[] = [];
  const join = async (
    style: GameStyle | undefined,
    files: StyleFiles | null,
  ) => {
    const dir = await Deno.makeTempDir();
    dirs.push(dir);
    const dist = new URL("file://" + dir + "/");
    for (const [path, text] of engineFiles) {
      await Deno.mkdir(new URL(".", new URL(path, dist)), { recursive: true });
      await Deno.writeTextFile(new URL(path, dist), text);
    }
    const result = await Client_JoinGame(dist, "mygame", paks, {
      settings: settingsOf({ style }),
      icon: null,
      shareImage: null,
      style: files,
    });
    const has = (path: string) =>
      Deno.stat(new URL(path, dist)).then(() => true, () => false);
    return {
      ...result,
      has,
      sw: await Deno.readTextFile(new URL("sw.js", dist)),
      page: await Deno.readTextFile(new URL("index.html", dist)),
    };
  };
  try {
    const style = { backdropWide: "w.png", font: "f.woff2", accent: "#d0a040" };
    const files = styleFiles({ backdropWide: FILES.png, font: FILES.woff2 });
    const first = await join(style, files);
    assert(
      first.added.includes("static/game-backdrop-wide.png") &&
        first.added.includes("static/game-font.woff2"),
      "added " + first.added.join(),
    );
    assert(
      [
        "static/backdrop-wide.png",
        "static/backdrop-tall.png",
        "static/icaro.woff",
      ]
        .every((path) => first.removed.includes(path)),
      "removed " + first.removed.join(),
    );
    for (const path of first.removed) {
      assert(await first.has(path) === false, path + " is still in dist");
    }
    assert(await first.has("static/game-backdrop-wide.png"), "the backdrop");
    assert(await first.has("static/game-font.woff2"), "the font");
    // the worker precaches the game's files in place of Icaro's
    for (
      const gone of [
        '"static/backdrop-wide.png"',
        '"static/backdrop-tall.png"',
        '"static/icaro.woff"',
      ]
    ) {
      assert(!first.sw.includes(gone), gone + " is still precached");
    }
    for (
      const kept of [
        '"static/game-backdrop-wide.png"',
        '"static/game-font.woff2"',
      ]
    ) {
      assert(first.sw.includes(kept), kept + " isn't precached");
    }
    assert(
      !first.sw.includes("game-backdrop-tall"),
      "a tall one that isn't there",
    );
    assert(first.page.includes("--g-accent: #d0a040;"), "the page's colour");

    // the same files give the same build, a changed backdrop under the same
    // name another, so a returning player's cached one is dropped
    const again = await join(style, files);
    assert(again.buildId === first.buildId, "the same files, another build");
    const repainted = await join(style, {
      ...files,
      backdropWide: bytesStarting(PNG_HEAD, 17),
    });
    assert(
      repainted.buildId !== first.buildId,
      "a new backdrop, the same build",
    );
    assert(repainted.sw.includes(repainted.buildId), "the worker's cache name");
    assert(!repainted.sw.includes(first.buildId), "the old cache name");
    const refont = await join(style, {
      ...files,
      font: bytesStarting([0x77, 0x4f, 0x46, 0x32, 1]),
    });
    assert(refont.buildId !== first.buildId, "a new font, the same build");

    // no style: Icaro's files stay, and nothing is added
    const plain = await join(undefined, null);
    assert(
      plain.added.every((path) => path.startsWith("static/icaro/")),
      "added " + plain.added.join(),
    );
    assert(await plain.has("static/backdrop-wide.png"), "Icaro's backdrop");
    assert(await plain.has("static/icaro.woff"), "Icaro's font");
    assert(plain.sw.includes('"static/icaro.woff"'), "Icaro's font precached");
  } finally {
    for (const dir of dirs) await Deno.remove(dir, { recursive: true });
  }
});
