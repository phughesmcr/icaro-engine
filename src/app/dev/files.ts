// Origin: Icaro
// Web-only developer tool: which file wins (Phase 8 step
// 8.6, docs/design/agent-tools-design-2026-12.md). A dev session calls these as
// dev("files", "searchPath") or dev("files", "find", "progs.dat"), headless or
// on the Vite dev server, so arguments and results are plain JSON. Nothing the
// game or the room server loads may import src/app/dev/.
//
// find lists every place that has a file, in the order pak.ts searches
// (Quakespasm-Spiked comFindFile), and names the one comFindFile takes
// (comFileSource):
// - each game directory, the last mounted first: its "stored" or "loose" file
//   (in the browser's storage, else on disk or the web server), then each of
//   its paks' entries ("pak");
// - "loaded": a loose file the engine holds in memory outside every game
//   directory (comPreloadLooseFile, comAddVirtualFile);
// - "stored" and "loose" under the other loose base paths (static/, a
//   server's id1/). comFindFile doesn't see those until something loads one
//   (comEnsureFile, or at startup comPreloadLooseConfigs for *.cfg), so
//   the winner can be null until then.
// In a browser each directory is asked over HTTP, and a miss shows in the
// console as a 404.
//
// Nothing here writes engine state: it doesn't call comFindFile, which keeps
// what it reads from a lazily opened pak and prints a warning for an unfetched
// entry. In a browser, hashing such an entry fetches it, and discards it.
//
// What exec runs can differ from the winner's bytes: host.ts hostExecFilter
// adds to default.cfg and replaces config.cfg and other *.cfg files with saved
// ones, and cmd.ts has a fallback default.cfg.

import {
  comFileSource,
  comGameDirName,
  comGetLooseFileBasePaths,
  comListMaps,
  comModDirs,
  comMounts,
} from "../../core/pak/pak.ts";
import type { ComMap, Pack } from "../../core/pak/pak_format.ts";

export interface DevPack {
  /** the pak's URL or path, or its file name when it was added without one */
  where: string;
  files: number;
  /** larger for the game directories searched first; the engine pak's is 0 */
  path_id: number;
  /** opened without reading it whole */
  lazy: boolean;
}

export interface DevSearchPath {
  game: string;
  mods: { name: string; path_id: number }[];
  /** first searched first */
  paks: DevPack[];
  /**
   * the search path, first searched first: each game directory (its loose
   * files, path ending in "/") above its paks
   */
  order: { where: string; path_id: number }[];
  /**
   * loose base paths, first searched first: those that aren't game
   * directories are searched after every pak
   */
  loose: string[];
  /** the names of the loose files in memory */
  loaded: string[];
}

export interface DevFilePlace {
  kind: "pak" | "loaded" | "stored" | "loose";
  /** the pak, or the loose file's URL or path; null for "loaded" */
  where: string | null;
  /** its game directory's, or 0 for a loose file outside them */
  path_id: number;
  size: number;
  sha256: string;
  /**
   * false for a pak entry comFindFile can't serve: not fetched yet from a
   * lazily opened pak in a browser. It still hides the places after it.
   */
  fetched: boolean;
}

export interface DevFile {
  name: string;
  places: DevFilePlace[];
  /**
   * the index in places of the one comFindFile takes (comFileSource), which
   * it returns if its fetched is true. null: the engine doesn't find it
   */
  winner: number | null;
}

/**
 * Every map the search path lists, for the tour (tools/dev/tour.ts). Unlike
 * the `maps` command it keeps small maps, which Icaro's base has, and leaves
 * out id's item models by their b_ names.
 */
export function maps(): ComMap[] {
  return comListMaps(0).filter((map) => /^b_/i.test(map.name) === false);
}

/** The paks, loose base paths and loaded loose files */

export function searchPath(): DevSearchPath {
  const { packs, searchpath, loaded } = comMounts();
  return {
    game: comGameDirName(),
    mods: comModDirs().map(({ name, pathId }) => ({ name, path_id: pathId })),
    paks: packs.map(({ pack, path, pathId }) => ({
      where: path ?? pack.filename,
      files: pack.files.length,
      path_id: pathId,
      lazy: pack.data === null,
    })),
    order: searchpath.map(({ pack, path, pathId }) => ({
      where: path ?? (pack !== null ? pack.filename : ""),
      path_id: pathId,
    })),
    loose: comGetLooseFileBasePaths(),
    loaded: [...loaded.keys()].sort(),
  };
}

async function devPlace(
  kind: DevFilePlace["kind"],
  where: string | null,
  path_id: number,
  bytes: Uint8Array,
  fetched = true,
): Promise<DevFilePlace> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  const sha256 = Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  return { kind, where, path_id, size: bytes.length, sha256, fetched };
}

// name's entry in pack, read without keeping it, or null
async function devPakEntry(
  pack: Pack,
  where: string,
  path_id: number,
  name: string,
): Promise<DevFilePlace | null> {
  const file = pack.files.find((f) => f.name === name);
  if (file === undefined) return null;
  if (pack.data !== null) {
    const bytes = new Uint8Array(pack.data, file.filepos, file.filelen);
    return devPlace("pak", where, path_id, bytes);
  }
  if (file.data !== null) {
    return devPlace("pak", where, path_id, file.data);
  }
  // a pack with no data has a reader (COM_OpenLazyPack)
  const reader = pack.reader!;
  if (reader.readSync !== null) {
    const bytes = reader.readSync(file.filepos, file.filelen);
    return devPlace("pak", where, path_id, bytes);
  }
  const bytes = await reader.read(file.filepos, file.filelen);
  return devPlace("pak", where, path_id, bytes, false);
}

// The file at url, as comPreloadLooseFile would read it from disk or the web
// server, or null
async function devReadLoose(url: string): Promise<Uint8Array | null> {
  if (typeof Deno !== "undefined") {
    try {
      return await Deno.readFile(url);
    } catch (e) {
      // anything else (no permission) must not read as "not there"
      if (
        e instanceof Deno.errors.NotFound ||
        e instanceof Deno.errors.NotADirectory ||
        e instanceof Deno.errors.IsADirectory
      ) {
        return null;
      }
      throw e;
    }
  }
  const response = await fetch(url);
  if (!response.ok) return null;
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Every place that has the file name (such as "progs.dat" or "maps/start.bsp";
 * paks ignore its case), and which one the engine finds
 */
export async function find(name: string): Promise<DevFile> {
  const search = name.toLowerCase();
  const { searchpath, loaded, stored } = comMounts();
  const places: DevFilePlace[] = [];

  // a loose file in a directory, stored or else on disk or the web server
  const addLoose = async (dir: string, path_id: number) => {
    const url = dir + name;
    const blob = stored.get(url.toLowerCase());
    if (blob !== undefined) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      places.push(await devPlace("stored", url, path_id, bytes));
      return;
    }
    const bytes = await devReadLoose(url);
    if (bytes !== null) {
      places.push(await devPlace("loose", url, path_id, bytes));
    }
  };

  const gamedirs = new Set<string>();
  for (const { pack, path, pathId: path_id } of searchpath) {
    if (pack === null) {
      if (path !== null) {
        gamedirs.add(path);
        await addLoose(path, path_id);
      }
      continue;
    }
    const place = await devPakEntry(
      pack,
      path ?? pack.filename,
      path_id,
      search,
    );
    if (place !== null) places.push(place);
  }

  const memory = loaded.get(search);
  if (memory !== undefined) {
    places.push(await devPlace("loaded", null, 0, memory));
  }

  for (const basePath of comGetLooseFileBasePaths()) {
    if (!gamedirs.has(basePath)) await addLoose(basePath, 0);
  }

  const source = comFileSource(name);
  const index = source === null ?
    -1 :
    places.findIndex((place) =>
      source === "" ? place.kind === "loaded" : place.where !== null &&
        place.where.toLowerCase() === source.toLowerCase()
    );
  return { name, places, winner: index === -1 ? null : index };
}
