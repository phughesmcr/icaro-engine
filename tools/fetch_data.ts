// Fetches LibreQuake, the game data tests, benchmarks and the servers run on,
// into the game data folder outside the repository (src/platform/deno/data_dir.ts:
// $ICARO_DATA, else ~/.quake; web-only, no C source). The release is the one
// the browser downloads, pinned in src/platform/librequake_release.ts's
// LQ_RELEASES (version, size and SHA-256), and the files land where
// ?base=librequake fetches them (the dev server maps /static/librequake/
// onto <data>/librequake/):
//
//   <data>/librequake/v0.09-beta/full.zip   the release zip, kept
//   <data>/librequake/id1/                   its id1 folder, unpacked
//   <data>/librequake/fetch.json             what was unpacked (written last)
//
//   deno task fetch-data                     (full, into <data>/librequake)
//   deno run --allow-net=github.com,release-assets.githubusercontent.com \
//     --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE \
//     tools/fetch_data.ts [--variant full|lite] [--out <dir>] [--print-sha]
//
// A zip whose size or SHA-256 differs from the pin is deleted and refused.
// Entries are stored as the browser stores them (LQ_EntryPath: lower-cased,
// plain relative paths only, docs/branding/ skipped). The id1 folder is
// unpacked beside the old one and renamed into place, so a run that stops
// leaves the old folder, or none, but never a half-written one. When
// fetch.json already names the pinned release, nothing is fetched or
// unpacked. An id1 folder with no fetch.json (someone's own copy) is left
// alone: the run stops and says so. --print-sha prints the pinned SHA-256
// and exits (CI's cache key).

// @ts-types="../src/platform/zipjs.d.ts"
import * as zip from "@zip.js/zip.js";
import {
  LQ_DOWNLOAD_BASE,
  LQ_RELEASES,
  lqExtract,
  type LQRelease,
  UD_LQ_PREFIX,
} from "../src/platform/librequake_release.ts";
import { DataDir_Get } from "../src/platform/deno/data_dir.ts";
import type { StorageStore } from "../src/platform/ports/storage_port.ts";

/** Where GitHub serves a release's assets (redirects to release-assets). */
export const FD_RELEASE_URL =
  "https://github.com/lavenderdotpet/LibreQuake/releases/download/";

/**
 * The folder the repository's tools read: <data>/librequake/. A function, so
 * --print-sha (CI's cache key) needs no environment permission.
 */
export function FetchData_DefaultOut(): string {
  return DataDir_Get() + "librequake/";
}

/** The file that records the unpacked release, beside id1/. */
export const FD_MARKER = "fetch.json";

// UD_LQ_PREFIX is the browser's static/librequake/id1/; LQ_Extract's keys
// start with it
const ID1 = "id1";

/** What FD_MARKER holds: the release that was unpacked */
interface Marker {
  version: string;
  variant: string;
  sha256: string;
  files: number;
}

export interface FetchDataOptions {
  /** LQ_RELEASES.full by default */
  release?: LQRelease;
  /** FetchData_DefaultOut() by default */
  out?: string;
  fetch?: (url: string) => Promise<Response>;
  log?: (text: string) => void;
}

function join(dir: string, name: string): string {
  return dir.endsWith("/") ? dir + name : dir + "/" + name;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

async function hashFile(path: string): Promise<string> {
  const data = await Deno.readFile(path);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest).toHex();
}

async function readMarker(out: string): Promise<Marker | null> {
  try {
    return JSON.parse(await Deno.readTextFile(join(out, FD_MARKER)));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

/** True when the zip at path has the release's size and SHA-256. */
async function zipMatches(
  path: string,
  release: LQRelease,
): Promise<boolean> {
  const info = await Deno.stat(path);
  if (info.size !== release.size) return false;
  return await hashFile(path) === release.sha256;
}

// Downloads the release zip to path (through a .part file)
async function download(
  release: LQRelease,
  path: string,
  doFetch: (url: string) => Promise<Response>,
  log: (text: string) => void,
): Promise<void> {
  const url = FD_RELEASE_URL + release.version + "/" + release.file;
  log("Downloading " + url + " (" + release.size + " bytes)");
  const response = await doFetch(url);
  if (response.ok === false || response.body === null) {
    await response.body?.cancel();
    throw new Error(url + ": HTTP " + response.status);
  }
  const part = path + ".part";
  const file = await Deno.open(part, {
    write: true,
    create: true,
    truncate: true,
  });
  await response.body.pipeTo(file.writable);
  await Deno.rename(part, path);
}

/** A store that writes to dir */
function directoryStore(dir: string): Pick<StorageStore, "put"> {
  return {
    put: async (key, blob) => {
      if (key.startsWith(UD_LQ_PREFIX) === false) {
        throw new Error("unexpected key " + key);
      }
      const path = join(dir, key.slice(UD_LQ_PREFIX.length));
      await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), {
        recursive: true,
      });
      await Deno.writeFile(path, blob.stream());
    },
  };
}

/**
 * Makes out hold the release: its zip under LQ_DOWNLOAD_BASE's folder name,
 * its id1 folder, and the fetch.json marker.
 * Returns "current" when nothing needed doing, else "unpacked". Throws on a
 * bad hash (the zip is deleted) or an id1 folder it didn't write.
 */
export async function FetchData_Run(
  opts: FetchDataOptions = {},
): Promise<"current" | "unpacked"> {
  const release = opts.release ?? LQ_RELEASES.full;
  const out = opts.out ?? FetchData_DefaultOut();
  const doFetch = opts.fetch ?? globalThis.fetch;
  const log = opts.log ?? ((text: string) => console.error(text));

  const id1 = join(out, ID1);
  const marker = await readMarker(out);
  if (marker === null && await exists(id1)) {
    throw new Error(
      id1 + " exists but fetch-data didn't write it (no " + FD_MARKER +
        "). Move it aside and run again.",
    );
  }
  if (
    marker !== null && marker.version === release.version &&
    marker.variant === release.variant && marker.sha256 === release.sha256 &&
    await exists(id1)
  ) {
    log(id1 + " holds LibreQuake " + release.version + " " + release.variant);
    return "current";
  }

  // <data>/librequake/v0.09-beta/: the folder the browser downloads from
  const zipDir = join(
    out,
    LQ_DOWNLOAD_BASE.split("/").at(-2) ?? release.version,
  );
  const zipPath = join(zipDir, release.file);
  await Deno.mkdir(zipDir, { recursive: true });
  if (await exists(zipPath) === false || !await zipMatches(zipPath, release)) {
    await download(release, zipPath, doFetch, log);
    if (!await zipMatches(zipPath, release)) {
      await Deno.remove(zipPath);
      throw new Error(
        release.file + " doesn't match the SHA-256 and size pinned in " +
          "src/platform/librequake_release.ts (LQ_RELEASES); deleted",
      );
    }
  }

  log("Unpacking " + zipPath);
  // a fixed name, so a run that stopped part way is cleared by the next
  const tmp = join(out, ID1 + ".tmp");
  await Deno.remove(tmp, { recursive: true }).catch(() => {});
  const blob = new Blob([await Deno.readFile(zipPath)]);
  const keys = await lqExtract(blob, release, directoryStore(tmp), zip);
  if (keys.length === 0) throw new Error(release.file + " holds no id1 files");

  // The marker goes first so a stop between the two steps leaves no id1 the
  // next run would refuse to replace
  await Deno.remove(join(out, FD_MARKER)).catch(() => {});
  await Deno.remove(id1, { recursive: true }).catch(() => {});
  await Deno.rename(tmp, id1);
  await Deno.writeTextFile(
    join(out, FD_MARKER),
    JSON.stringify(
      {
        version: release.version,
        variant: release.variant,
        sha256: release.sha256,
        files: keys.length,
      },
      null,
      2,
    ) + "\n",
  );
  log("Unpacked " + keys.length + " files into " + id1);
  return "unpacked";
}

type Variant = keyof typeof LQ_RELEASES;

function isVariant(name: string): name is Variant {
  return Object.hasOwn(LQ_RELEASES, name);
}

interface Arguments {
  variant: Variant;
  out: string | undefined;
  printSha: boolean;
}

function parseArgs(args: string[]): Arguments {
  let variant = "full";
  let out: string | undefined;
  let printSha = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--variant" && i + 1 < args.length) variant = args[++i];
    else if (a === "--out" && i + 1 < args.length) out = args[++i];
    else if (a === "--print-sha") printSha = true;
    else throw new Error("unknown argument " + a);
  }
  if (!isVariant(variant)) {
    throw new Error("--variant must be one of " + Object.keys(LQ_RELEASES));
  }
  return { variant, out, printSha };
}

if (import.meta.main) {
  try {
    const opts = parseArgs(Deno.args);
    const release = LQ_RELEASES[opts.variant];
    if (opts.printSha) {
      console.log(release.sha256);
    } else {
      await FetchData_Run({ release, out: opts.out });
    }
  } catch (e) {
    console.error("fetch-data: " + (e instanceof Error ? e.message : e));
    Deno.exit(1);
  }
}
