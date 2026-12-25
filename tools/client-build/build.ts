// Builds apps/web/dist/ for the icaro-client Worker (apps/edge/client/README.md): the
// browser client's
// files from an allowlist, never the working tree as a whole. Vite 8
// (Rolldown) bundles src/ (the entry apps/web/src/main.ts and its Workers) and
// vendor/ into content-hashed assets under dist/assets/ and strips
// the dev-only import map from dist/index.html. The rest of apps/web/ is copied to
// dist/ as it is laid out there (apps/web/sw.js to dist/sw.js).
//
//   deno task client-build [--allow-dirty]
//   deno task client-build-game <game> [--allow-dirty]
//   deno task client-build-itch <game> [--allow-dirty]
//
// This file runs the steps in order: select the files (policy.ts), read content/base/
// once and build Icaro's two paks and the launcher's art from it, read a
// game directory (game_ship.ts), make the engine build (run Vite and check what it
// emitted, bundle.ts, then copy and write the rest), join the game to it (join.ts),
// and verify dist/. client-build stops at the engine build, and client-build-itch
// goes on to zip the game build for itch.io (itch.ts). The build refuses to run
// while a client file has uncommitted changes, so dist/ is what HEAD holds;
// --allow-dirty overrides that.
//
// Two paks always go in, both Icaro's own: its base (docs/wiki/base-content.md) and
// its engine pak, which the build makes
// from the tracked files of content/base/ and writes to CLIENT_BASE_PAK and
// CLIENT_ENGINE_PAK. Neither is ever copied from the repository or the data
// folder. The licence texts go in as one file (licences.ts).

import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { Base_Build, Base_Progs } from "../../content/base/gen/build.js";
import { EnginePak_Build } from "../../content/base/gen/engine_pak.js";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "../../content/base/gen/launcher_art.js";
import { Base_IsSource } from "../../content/base/gen/sources.js";
import {
  Client_BuildId,
  Client_Headers,
  CLIENT_HEADERS_FILE,
  Client_IndexAssets,
  Client_IsBundleInput,
  Client_IsViteAsset,
  Client_ServiceWorker,
  Client_SourceMap,
  Client_ViteArgs,
  Client_WorkerAssets,
} from "./bundle.ts";
import {
  Client_LibraryLicences,
  CLIENT_LICENCES_FILE,
  Client_LicencesText,
} from "./licences.ts";
import {
  Client_GameArg,
  Client_ReadGame,
  Client_Sha256,
  type ReadGame,
} from "./game_ship.ts";
import {
  Client_ErrorMessage,
  CLIENT_SETTINGS_FILE,
  CLIENT_SETTINGS_UNUSED,
  Client_StyleWarnings,
  type ClientGameSettings,
} from "./game_settings.ts";
import { Client_FileLimit, CLIENT_ITCH_DIR, Client_ItchZip } from "./itch.ts";
import { Client_JoinGame } from "./join.ts";
import {
  CLIENT_BASE_PAK,
  Client_CheckDist,
  CLIENT_CLOUDFLARE_LIMIT,
  CLIENT_DIRS,
  Client_DistPath,
  CLIENT_EMPTY_LISTING,
  CLIENT_ENGINE_PAK,
  CLIENT_FILES,
  Client_LimitText,
  Client_ListingPath,
  CLIENT_PAK_DIRS,
  CLIENT_PAKS,
  Client_SelectFiles,
  type FileLimit,
} from "./policy.ts";

/** Resolves to a repository file's bytes. */
type ReadBytes = (path: string) => Promise<Uint8Array>;

/** What the build itself makes: a path in dist/, and its bytes. */
type Made = [path: string, bytes: Uint8Array<ArrayBuffer>];

// The tracked files under content/base/, as content/base/gen/sources.js Base_ReadSources
// returns them (so a stray file in a checkout can't get in)
async function baseSources(
  tracked: string[],
  read: ReadBytes,
): Promise<Map<string, Uint8Array>> {
  const sources = new Map<string, Uint8Array>();
  for (const path of tracked) {
    if (path.startsWith("content/base/") === false) continue;
    const name = path.slice("content/base/".length);
    if (Base_IsSource(name) === false) continue;
    sources.set(name, await read(path));
  }
  return sources;
}

export interface BaseProducts {
  /** the base pak's bytes, built with the committed progs.dat */
  pak: Uint8Array<ArrayBuffer>;
  enginePak: Uint8Array<ArrayBuffer>;
  /** the launcher's art */
  art: Made[];
}

/**
 * What the build makes from the tracked files under content/base/, read once.
 */
export async function Client_BaseProducts(
  tracked: string[],
  read: ReadBytes,
): Promise<BaseProducts> {
  const sources = await baseSources(tracked, read);
  return {
    pak: Base_Build(sources, Base_Progs(sources)),
    enginePak: EnginePak_Build(sources),
    art: LauncherArt_Paths().map((path) => [
      path,
      LauncherArt_Build(path, sources),
    ]),
  };
}

async function git(root: URL, args: string[]): Promise<string> {
  const out = await new Deno.Command("git", {
    args,
    cwd: root,
    stderr: "inherit",
  })
    .output();
  if (out.success === false) {
    throw new Error("git " + args.join(" ") + " failed");
  }
  return new TextDecoder().decode(out.stdout);
}

function fail(message: string): never {
  console.error("client-build: " + message);
  Deno.exit(1);
}

async function listDist(
  dist: URL,
  prefix: string,
  out: string[],
): Promise<string[]> {
  for await (const entry of Deno.readDir(new URL(prefix, dist))) {
    const path = prefix + entry.name;
    if (entry.isDirectory) await listDist(dist, path + "/", out);
    else out.push(path);
  }
  return out;
}

// Client_ReadGame for the build: reports what it left out and compared, and
// exits on a problem
async function readGame(
  dataDir: string,
  game: string,
  own: Uint8Array<ArrayBuffer>[],
  limit: FileLimit,
): Promise<Pick<ReadGame, "paks" | "page">> {
  let result: ReadGame;
  try {
    result = await Client_ReadGame(dataDir, game, own, limit);
  } catch (e) {
    fail(Client_ErrorMessage(e));
  }
  const { paks, skipped, compared, page } = result;
  if (skipped.length > 0) {
    console.log(
      "client-build: not shipped from " + dataDir + "icaro/" + game + "/: " +
        skipped.join(", "),
    );
  }
  console.log(
    "client-build: game " + game + ": " + paks.length + " pak(s), compared " +
      "with " + compared + " pak(s) of id's and commercial data in " +
      dataDir + (compared === 0 ? " (none found)" : ""),
  );
  if (page !== null) reportSettings(page.settings);
  return { paks, page };
}

// Says what a game's icaro.json changes, and what of it does nothing yet
function reportSettings(settings: ClientGameSettings): void {
  console.log(
    "client-build: " + CLIENT_SETTINGS_FILE + ": the page is " +
      JSON.stringify(settings.name) + " at " + settings.url +
      (settings.icon === undefined ? ", with Icaro's icons (no icon set)" : ""),
  );
  for (const warning of Client_StyleWarnings(settings)) {
    console.warn(
      "client-build: warning: " + CLIENT_SETTINGS_FILE + ": " + warning,
    );
  }
  const unused = CLIENT_SETTINGS_UNUSED.filter((key) =>
    Object.hasOwn(settings, key)
  );
  if (unused.length > 0) {
    console.log(
      "client-build: " + CLIENT_SETTINGS_FILE + ": " + unused.join(", ") +
        " checked, but nothing reads " +
        (unused.length === 1 ? "it" : "them") + " yet",
    );
  }
}

// The game build in dist, as a zip to upload to itch.io
async function zipForItch(
  root: URL,
  dist: URL,
  paths: string[],
  game: string,
): Promise<void> {
  const name = CLIENT_ITCH_DIR + game + ".zip";
  let made: Awaited<ReturnType<typeof Client_ItchZip>>;
  try {
    made = await Client_ItchZip(dist, paths, new URL(name, root));
  } catch (e) {
    fail(Client_ErrorMessage(e));
  }
  console.log(
    "client-build: " + name + ": " + made.files + " files, " + made.bytes +
      " bytes, " + made.zipBytes + " zipped",
  );
}

/** Fails if a file of dist/ is over limit; returns its size. */
async function checkSize(
  url: URL,
  path: string,
  limit: FileLimit,
): Promise<number> {
  const size = (await Deno.stat(url)).size;
  if (size > limit.bytes) {
    fail(path + " is " + size + " bytes, over the " + Client_LimitText(limit));
  }
  return size;
}

/**
 * Runs Vite 8 into dist/, verifies every emitted file is allowed, and checks
 * and normalizes every source map against inputs. Returns the sorted list of
 * Vite-emitted paths relative to dist/.
 */
async function bundle(
  root: URL,
  dist: URL,
  inputs: string[],
): Promise<string[]> {
  const out = await new Deno.Command("deno", {
    args: Client_ViteArgs(),
    cwd: root,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const stdout = new TextDecoder().decode(out.stdout);
  const stderr = new TextDecoder().decode(out.stderr);
  if (out.success === false) {
    fail("vite build failed:\n" + stdout + stderr);
  }

  const emitted = (await listDist(dist, "", [])).sort();
  const invalid = emitted.filter((path) => Client_IsViteAsset(path) === false);
  if (invalid.length > 0) {
    fail("vite emitted disallowed files: " + invalid.join(", "));
  }
  if (emitted.includes("index.html") === false) {
    fail("vite did not emit index.html");
  }

  for (const path of emitted) {
    if (path.endsWith(".map") === false) continue;
    const mapURL = new URL(path, dist);
    const map = Client_SourceMap(
      JSON.parse(await Deno.readTextFile(mapURL)),
      mapURL,
      root,
      inputs,
    );
    await Deno.writeTextFile(mapURL, JSON.stringify(map));
  }
  return emitted;
}

/**
 * Makes the engine build in dist, which plays Icaro's base and which
 * Client_JoinGame can join a game to: Vite's output, the other selected files
 * as they are, and what the build itself makes. Resolves to the paths it
 * wrote, and the build's id.
 */
async function buildEngine(
  root: URL,
  dist: URL,
  files: string[],
  made: Made[],
): Promise<{ written: string[]; buildId: string }> {
  try {
    await Deno.remove(dist, { recursive: true });
  } catch (e) {
    if ((e instanceof Deno.errors.NotFound) === false) throw e;
  }

  // Run Vite first (emptyOutDir: true), then copy non-bundled static assets
  const bundleInputs = files.filter(Client_IsBundleInput);
  const viteFiles = await bundle(root, dist, bundleInputs);

  const copies = files.filter((path) => Client_IsBundleInput(path) === false);
  for (const path of copies) {
    const from = new URL(path, root);
    const to = new URL(Client_DistPath(path), dist);
    await Deno.mkdir(new URL(".", to), { recursive: true });
    try {
      await Deno.copyFile(from, to);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) fail(path + " is missing");
      throw e;
    }
  }

  // after Vite, which empties dist/
  for (const [path, bytes] of made) {
    const url = new URL(path, dist);
    await Deno.mkdir(new URL(".", url), { recursive: true });
    await Deno.writeFile(url, bytes);
  }
  const listing = Client_ListingPath(CLIENT_BASE_PAK);
  await Deno.writeTextFile(new URL(listing, dist), CLIENT_EMPTY_LISTING);

  const page = await Deno.readTextFile(new URL("index.html", dist));
  if (/<script\s+type="importmap"/i.test(page)) {
    fail("built index.html still contains an import map");
  }
  const indexAssets = Client_IndexAssets(page);
  for (const asset of indexAssets) {
    if (viteFiles.includes(asset) === false) {
      fail("built index.html references missing asset: " + asset);
    }
  }
  const workers = Client_WorkerAssets(viteFiles);
  if (workers.missing.length > 0) {
    fail("vite did not emit " + workers.missing.join(", ") + " asset");
  }
  const precacheAssets = [...indexAssets, ...workers.assets];
  const buildId = await Client_BuildId(page, viteFiles);

  const swURL = new URL("sw.js", dist);
  await Deno.writeTextFile(
    swURL,
    Client_ServiceWorker(
      await Deno.readTextFile(swURL),
      precacheAssets,
      buildId,
    ),
  );
  await Deno.writeTextFile(
    new URL(CLIENT_HEADERS_FILE, dist),
    await Client_Headers(page),
  );
  return {
    buildId,
    written: [
      ...copies.map(Client_DistPath),
      ...viteFiles,
      ...made.map(([path]) => path),
      listing,
      CLIENT_HEADERS_FILE,
    ],
  };
}

async function main(): Promise<void> {
  const root = new URL("../../", import.meta.url);
  const dist = new URL("../../apps/web/dist/", import.meta.url);
  const allowDirty = Deno.args.includes("--allow-dirty");

  const tracked = (await git(root, ["ls-files", "-z"])).split("\0")
    .filter((path) => path.length > 0);
  const { files, denied, missing } = Client_SelectFiles(tracked);
  if (denied.length > 0) {
    fail(
      "refusing to deploy:\n" +
        denied.map((d) => "  " + d.path + ": " + d.reason).join("\n"),
    );
  }
  if (missing.length > 0) fail("not tracked by git: " + missing.join(", "));

  const dirty = await git(root, [
    "status",
    "--porcelain",
    "--untracked-files=no",
    "--",
    ...CLIENT_FILES,
    ...CLIENT_DIRS,
    ...CLIENT_PAK_DIRS,
  ]);
  if (dirty.length > 0 && allowDirty === false) {
    fail(
      "client files have uncommitted changes (commit them, or pass " +
        "--allow-dirty):\n" + dirty,
    );
  }
  const commit = dirty.length > 0 ?
    null :
    (await git(root, ["rev-parse", "HEAD"])).trim();

  const read = (path: string) => Deno.readFile(new URL(path, root));
  const { pak, enginePak, art } = await Client_BaseProducts(tracked, read);
  const readText = (path: string) => Deno.readTextFile(new URL(path, root));
  const licences = Client_LicencesText(
    await readText("LICENSE"),
    await Client_LibraryLicences(files, readText),
    commit,
  );

  // a game directory's paks, checked before dist/ is touched
  const game = Client_GameArg(Deno.args);
  const itch = Deno.args.includes("--itch");
  const limit = Client_FileLimit(itch);
  const { paks: gamePaks, page: pageSettings } = game === null ?
    { paks: [], page: null } :
    await readGame(DataDir_Get(), game, [pak, enginePak], limit);
  if (itch && pageSettings === null) {
    fail(
      "an itch.io build needs a game with " + CLIENT_SETTINGS_FILE +
        ", whose url is the game's itch page",
    );
  }

  const engine = await buildEngine(root, dist, files, [
    [CLIENT_BASE_PAK, pak],
    [CLIENT_ENGINE_PAK, enginePak],
    [CLIENT_LICENCES_FILE, new TextEncoder().encode(licences)],
    ...art,
  ]);
  // the same build with a game's files added
  const { added, removed, buildId } = game === null ?
    { added: [], removed: [], buildId: engine.buildId } :
    await Client_JoinGame(dist, game, gamePaks, pageSettings);

  // Check what actually landed in dist/, not just what was meant to
  const expected = [...engine.written, ...added].filter((path) =>
    removed.includes(path) === false
  );
  const landed = (await listDist(dist, "", [])).sort();
  // the listings sit beside the paks, in folders such as id1/ that the deny
  // check refuses for any other file
  const strays = Client_CheckDist(landed, expected, [
    ...CLIENT_PAKS,
    Client_ListingPath(CLIENT_BASE_PAK),
    ...added,
  ]);
  if (strays.length > 0 || landed.length !== expected.length) {
    fail("dist/ doesn't match the allowlist: " + strays.join(", "));
  }

  let bytes = 0;
  for (const path of landed) {
    bytes += await checkSize(new URL(path, dist), path, limit);
  }
  console.log(
    "client-build: " + landed.length + " files, " +
      (bytes / (1024 * 1024)).toFixed(1) +
      " MiB in apps/web/dist/ (build " + buildId + "), " +
      CLIENT_BASE_PAK + " " + pak.byteLength + " bytes, " +
      CLIENT_ENGINE_PAK + " " + enginePak.byteLength + " bytes",
  );
  for (const p of gamePaks) {
    console.log(
      "client-build: " + p.path + " " + p.bytes.byteLength + " bytes, sha256 " +
        (await Client_Sha256(p.bytes)) + ", from " + p.from,
    );
  }
  if (itch && game !== null) {
    await zipForItch(root, dist, landed, game);
    // dist/ is the itch build's input and stays: a deploy of it would hand
    // Cloudflare a file it refuses (wrangler stops, nothing goes live)
    for (const path of landed) {
      const size = (await Deno.stat(new URL(path, dist))).size;
      if (size > CLIENT_CLOUDFLARE_LIMIT.bytes) {
        console.warn(
          "client-build: " + path + " is " + size + " bytes, over the " +
            Client_LimitText(CLIENT_CLOUDFLARE_LIMIT) + ": apps/web/dist/ " +
            "is for the itch.io zip only. Run deno task client-build " +
            "before deploying to Cloudflare",
        );
      }
    }
  }
}

if (import.meta.main) await main();
