// Packages a finished game build as the zip of an itch.io HTML5 game: the last
// step of `deno task client-build-itch` (build.ts runs it after join.ts). Like
// join.ts it needs only the built folder, so nothing is bundled again, and dist/
// is left as it was: the changes are made to what goes into the zip.
//
// itch serves the game from a CDN folder inside its page's frame, with no
// _headers support, no directory index, and one origin for every game.

import { zipSync } from "fflate";
import { PAGE_ITCH_META } from "../../src/platform/page_settings.ts";
import { CLIENT_HEADERS_FILE, Client_ReplaceOnce } from "./bundle.ts";
import { CLIENT_CLOUDFLARE_LIMIT, type FileLimit } from "./policy.ts";

/** Where the zips go (git ignores it). */
export const CLIENT_ITCH_DIR = "apps/web/dist-itch/";

/** itch.io's limits on an HTML5 game's zip
 * (https://itch.io/docs/creators/html5), its MB taken as a million bytes. */
export const CLIENT_ITCH_LIMITS = Object.freeze({
  files: 1000,
  bytes: 500e6,
  fileBytes: 200e6,
  pathLength: 240,
});

/**
 * The per-file limit a build is checked against: itch's for an itch.io build,
 * Cloudflare's for the rest.
 */
export function Client_FileLimit(itch: boolean): FileLimit {
  return itch ?
    { bytes: CLIENT_ITCH_LIMITS.fileBytes, host: "itch.io" } :
    CLIENT_CLOUDFLARE_LIMIT;
}

// The headers file is Cloudflare's, the worker and the manifest are what make
// an installed, offline app of a site, which a frame on another's page isn't
const LEFT_OUT = new Set([
  CLIENT_HEADERS_FILE,
  "sw.js",
  "manifest.webmanifest",
]);

/** Whether a file of the build (a path in dist/) stays out of the zip. */
export function Client_ItchLeftOut(path: string): boolean {
  return LEFT_OUT.has(path) || path.endsWith(".map");
}

/**
 * The built index.html for itch: without the manifest's <link>, and naming the
 * game's itch page (PAGE_ITCH_META), which join.ts made the canonical address.
 */
export function Client_ItchPage(page: string): string {
  const links = page.match(/[ \t]*<link rel="manifest"[^>]*>\n/g) ?? [];
  if (links.length !== 1) {
    throw new Error("index.html has no single manifest <link>");
  }
  // copied as it is written there, escaped for an attribute
  const url = /<link rel="canonical" href="([^"]+)">/.exec(page)?.[1];
  if (url === undefined) {
    throw new Error("index.html has no canonical address");
  }
  return Client_ReplaceOnce(
    page.replace(links[0], ""),
    "</head>",
    '<meta name="' + PAGE_ITCH_META + '" content="' + url + '">\n</head>',
    "index.html has no single </head>",
  );
}

/** Throws naming every limit of itch's that files ([path, bytes]) breaks. */
export function Client_ItchCheck(
  files: [path: string, bytes: Pick<Uint8Array, "byteLength">][],
): void {
  const limits = CLIENT_ITCH_LIMITS;
  const problems: string[] = [];
  if (files.some(([path]) => path === "index.html") === false) {
    problems.push("no index.html at the zip's root");
  }
  if (files.length > limits.files) {
    problems.push(files.length + " files, over " + limits.files);
  }
  let total = 0;
  for (const [path, bytes] of files) {
    total += bytes.byteLength;
    if (bytes.byteLength > limits.fileBytes) {
      problems.push(
        path + " is " + bytes.byteLength + " bytes, over " + limits.fileBytes,
      );
    }
    if (path.length > limits.pathLength) {
      problems.push(
        path + " is a path of over " + limits.pathLength + " characters",
      );
    }
  }
  if (total > limits.bytes) {
    problems.push(total + " bytes in all, over " + limits.bytes);
  }
  if (problems.length > 0) {
    throw new Error("itch.io won't take this: " + problems.join("; "));
  }
}

/**
 * Writes the zip of the game build in dist (a folder's URL ending in "/") to
 * the file zip, whose folder it makes. paths are the build's files. Resolves to
 * { files, bytes, zipBytes }. Throws, writing nothing, past itch's limits.
 */
export async function Client_ItchZip(
  dist: URL,
  paths: string[],
  zip: URL,
): Promise<{ files: number; bytes: number; zipBytes: number }> {
  const files: [string, Uint8Array][] = [];
  for (const path of paths) {
    if (Client_ItchLeftOut(path)) continue;
    let bytes = await Deno.readFile(new URL(path, dist));
    if (path === "index.html") {
      const page = Client_ItchPage(new TextDecoder().decode(bytes));
      bytes = new TextEncoder().encode(page);
    }
    files.push([path, bytes]);
  }
  Client_ItchCheck(files);
  const zipped = zipSync(Object.fromEntries(files), { level: 9 });
  await Deno.mkdir(new URL(".", zip), { recursive: true });
  await Deno.writeFile(zip, zipped);
  return {
    files: files.length,
    bytes: files.reduce((sum, [, bytes]) => sum + bytes.byteLength, 0),
    zipBytes: zipped.byteLength,
  };
}
