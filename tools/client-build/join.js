// Joins a game to a finished engine build: the second half of
// `deno task client-build-game` (build.js runs it after the first half, which
// is all that `client-build` does). It needs only the built folder and the
// game's paks, so nothing is bundled again, and the repository isn't read.

import {
  Client_BuildId,
  CLIENT_HEADERS_FILE,
  Client_IsViteAsset,
  Client_PakHeaders,
  Client_ReplaceOnce,
} from "./bundle.js";
import { Client_GameDenyReason } from "./game_ship.js";
import { CLIENT_EMPTY_LISTING, Client_ListingPath } from "./policy.js";

// sw.js's list of a game's paks, empty in an engine build
const GAME_PAKS_DECL = "const GAME_PAKS = [];";
const BUILT_CACHE_NAME_RE = /(const CACHE_NAME = "icaro-v\d+-)[a-z0-9_-]+(";)/i;

/** The <meta> name the page reads its game from (apps/web/src/main.ts). */
export const CLIENT_GAME_META = "icaro-game";

/**
 * The built index.html naming game as the one the page plays when its URL
 * names no content (src/platform/browser/url_config.ts
 * urlCfgDefaultGameSearch). game must have passed Client_GameDenyReason, so
 * it needs no escaping.
 */
export function Client_GamePage(page, game) {
  if (Client_GameDenyReason(game) !== null) {
    throw new Error("not a deployable game: " + String(game));
  }
  return Client_ReplaceOnce(
    page,
    "</head>",
    '<meta name="' + CLIENT_GAME_META + '" content="' + game + '">\n</head>',
    "index.html has no single </head>",
  );
}

/**
 * An engine build's sw.js (Client_ServiceWorker) for a game: its paks
 * (Client_GamePakPath paths) listed in GAME_PAKS, which the worker keeps as it
 * does Icaro's own, and buildId in CACHE_NAME in place of the engine build's.
 */
export function Client_GameServiceWorker(sw, buildId, gamePaks) {
  if (
    gamePaks.some((path) =>
      /^static\/icaro\/[A-Za-z0-9_-]+\/pak[0-9]+\.pak$/.test(path) === false
    )
  ) {
    throw new Error("not a game pak path: " + gamePaks.join(", "));
  }
  if (BUILT_CACHE_NAME_RE.test(sw) === false) {
    throw new Error(
      "sw.js isn't an engine build's: CACHE_NAME has no build id",
    );
  }
  return Client_ReplaceOnce(
    sw,
    GAME_PAKS_DECL,
    "const GAME_PAKS = [" +
      gamePaks.map((path) => '"' + path + '"').join(", ") + "];",
    "sw.js already lists a game's paks, or declares no GAME_PAKS",
  ).replace(BUILT_CACHE_NAME_RE, "$1" + buildId + "$2");
}

/**
 * Joins game to the engine build in dist (a folder's URL ending in "/"): adds
 * its paks ([{ path, bytes }], as Client_ReadGame checked them) and an empty
 * listing of its loose files, and names it in index.html, sw.js and _headers.
 * Resolves to { added, buildId }: the paths of the new files, and the build's
 * new id. Throws, with dist as it was, if dist isn't an engine build or
 * already has a game.
 */
export async function Client_JoinGame(dist, game, paks) {
  const read = (path) => Deno.readTextFile(new URL(path, dist));
  const paths = paks.map((p) => p.path);
  const page = Client_GamePage(await read("index.html"), game);
  const viteFiles = ["index.html"];
  for await (const entry of Deno.readDir(new URL("assets/", dist))) {
    viteFiles.push("assets/" + entry.name);
  }
  const buildId = await Client_BuildId(
    page,
    viteFiles.filter(Client_IsViteAsset),
  );
  const sw = Client_GameServiceWorker(await read("sw.js"), buildId, paths);
  const headers = await read(CLIENT_HEADERS_FILE) + "\n" +
    Client_PakHeaders(paths);

  // none of its loose files ship, so the engine asks for none
  const listings = [...new Set(paths.map(Client_ListingPath))];
  for (const { path, bytes } of paks) {
    const url = new URL(path, dist);
    await Deno.mkdir(new URL(".", url), { recursive: true });
    await Deno.writeFile(url, bytes);
  }
  for (
    const [path, text] of [
      ...listings.map((listing) => [listing, CLIENT_EMPTY_LISTING]),
      ["index.html", page],
      ["sw.js", sw],
      [CLIENT_HEADERS_FILE, headers],
    ]
  ) {
    await Deno.writeTextFile(new URL(path, dist), text);
  }
  return { added: [...paths, ...listings], buildId };
}
