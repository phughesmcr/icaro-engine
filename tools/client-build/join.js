// Joins a game to a finished engine build: the second half of
// `deno task client-build-game` (build.js runs it after the first half, which
// is all that `client-build` does). It needs only the built folder and the
// game's paks and what its icaro.json asks of the page (game_settings.js), so
// nothing is bundled again, and the repository isn't read.

import {
  Client_BuildId,
  CLIENT_HEADERS_FILE,
  Client_IsViteAsset,
  Client_PakHeaders,
  Client_ReplaceOnce,
} from "./bundle.js";
import {
  CLIENT_GAME_ICON,
  CLIENT_GAME_SHARE,
  CLIENT_ICARO_BACKDROPS,
  CLIENT_ICARO_FONT,
  CLIENT_ICARO_ICONS,
  Client_PngSize,
  Client_SettingsManifest,
  Client_SettingsPage,
  Client_SettingsPrivacy,
  Client_SettingsServiceWorker,
  Client_StylePlan,
} from "./game_settings.js";
import { PAGE_GAME_META } from "../../src/platform/page_settings.ts";
import { Client_GameDenyReason, Client_Sha256 } from "./game_ship.js";
import { CLIENT_EMPTY_LISTING, Client_ListingPath } from "./policy.js";

// sw.js's list of a game's paks, empty in an engine build
const GAME_PAKS_DECL = "const GAME_PAKS = [];";
const BUILT_CACHE_NAME_RE = /(const CACHE_NAME = "icaro-v\d+-)[a-z0-9_-]+(";)/i;

/** The <meta> name the page reads its game from (apps/web/src/main.ts). */
export const CLIENT_GAME_META = PAGE_GAME_META;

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

// What a game's icaro.json changes in the engine build: { page, sw, files,
// added, removed, stamp }. stamp is text that changes with the style's files,
// for the build id: their names are fixed, so the page alone wouldn't. page and
// sw are index.html's and sw.js's new text, files [[path, text or bytes]] the
// others to write. Reads dist and writes nothing.
async function settingsChanges(dist, page, sw, pageSettings) {
  const { settings, icon, shareImage } = pageSettings;
  const style = settings.style === undefined ?
    null :
    Client_StylePlan(settings.style, pageSettings.style ?? {});
  const has = { icon: icon !== null };
  const read = (path) => Deno.readTextFile(new URL(path, dist));
  const manifest = "manifest.webmanifest";
  const privacy = "privacy/index.html";
  const files = [
    [manifest, Client_SettingsManifest(await read(manifest), settings, has)],
    [privacy, Client_SettingsPrivacy(await read(privacy), settings)],
  ];
  const added = [];
  const removed = [];
  for await (const entry of Deno.readDir(new URL("static/splash/", dist))) {
    removed.push("static/splash/" + entry.name);
  }
  if (icon !== null) {
    files.push([CLIENT_GAME_ICON, icon]);
    removed.push(...CLIENT_ICARO_ICONS);
  }
  if (shareImage !== null) {
    files.push([CLIENT_GAME_SHARE, shareImage]);
    added.push(CLIENT_GAME_SHARE);
  }
  let stamp = "";
  if (style !== null) {
    for (const [path, bytes] of style.files) {
      files.push([path, bytes]);
      added.push(path);
      stamp += path + " " + await Client_Sha256(bytes) + "\n";
    }
    // the Game data page reads the game's backdrop too, so neither of
    // Icaro's is used
    if (style.wide !== null) removed.push(...CLIENT_ICARO_BACKDROPS);
    if (style.font !== null) removed.push(CLIENT_ICARO_FONT);
  }
  return {
    page: Client_SettingsPage(page, settings, {
      ...has,
      share: shareImage === null ? null : Client_PngSize(shareImage),
      style,
    }),
    sw: Client_SettingsServiceWorker(sw, { ...has, style }),
    files,
    added,
    removed,
    stamp,
  };
}

/**
 * Joins game to the engine build in dist (a folder's URL ending in "/"): adds
 * its paks ([{ path, bytes }], as Client_ReadGame checked them) and an empty
 * listing of its loose files, names it in index.html, sw.js and _headers, and
 * with pageSettings ({ settings, icon, shareImage, style }, as Client_ReadGame
 * gives them) makes the page, manifest, icons and privacy page the game's. Resolves
 * to { added, removed, buildId }: the paths of the new files, of Icaro's that
 * were left out, and the build's new id. Throws, with dist as it was, if dist
 * isn't an engine build or already has a game.
 */
export async function Client_JoinGame(dist, game, paks, pageSettings = null) {
  const read = (path) => Deno.readTextFile(new URL(path, dist));
  const paths = paks.map((p) => p.path);
  const changes = pageSettings === null ?
    {
      page: await read("index.html"),
      sw: await read("sw.js"),
      files: [],
      added: [],
      removed: [],
      stamp: "",
    } :
    await settingsChanges(
      dist,
      await read("index.html"),
      await read("sw.js"),
      pageSettings,
    );
  const page = Client_GamePage(changes.page, game);
  const viteFiles = ["index.html"];
  for await (const entry of Deno.readDir(new URL("assets/", dist))) {
    viteFiles.push("assets/" + entry.name);
  }
  const buildId = await Client_BuildId(
    page + changes.stamp,
    viteFiles.filter(Client_IsViteAsset),
  );
  const sw = Client_GameServiceWorker(changes.sw, buildId, paths);
  const headers = await read(CLIENT_HEADERS_FILE) + "\n" +
    Client_PakHeaders(paths);

  // none of its loose files ship, so the engine asks for none
  const listings = [...new Set(paths.map(Client_ListingPath))];
  for (
    const [path, data] of [
      ...paks.map(({ path, bytes }) => [path, bytes]),
      ...listings.map((listing) => [listing, CLIENT_EMPTY_LISTING]),
      ...changes.files,
      ["index.html", page],
      ["sw.js", sw],
      [CLIENT_HEADERS_FILE, headers],
    ]
  ) {
    const url = new URL(path, dist);
    await Deno.mkdir(new URL(".", url), { recursive: true });
    if (typeof data === "string") await Deno.writeTextFile(url, data);
    else await Deno.writeFile(url, data);
  }
  for (const path of changes.removed) {
    await Deno.remove(new URL(path, dist));
  }
  // every launch image went, so their folder does
  if (pageSettings !== null) {
    await Deno.remove(new URL("static/splash/", dist));
  }
  return {
    added: [...paths, ...listings, ...changes.added],
    removed: changes.removed,
    buildId,
  };
}
