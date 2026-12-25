// Origin: Icaro
// Installing a map or mod from a .zip or loose files (web-only, no C source):
// where an archive's files go, unpacking them with zip.js, and an install that
// is whole or not there at all. src/platform/browser/userdata.ts mounts what
// is stored.
//
// Each file is stored under the URL the game would fetch it from
// (static/<mod>/maps/x.bsp), as LibreQuake's are, so it is mounted as a loose
// file. A map that came without a folder goes to static/maps/, which every
// base game searches.
//
// An install first writes a record of the files it will add, and files that
// replace stored ones wait beside it, so a closed tab, a cancel or a full disk
// leaves what was there before. modStoredItems undoes or finishes what the
// record says before anything reads the store. A Web Lock keeps one tab from
// undoing an install another tab is still writing.
//
// zip.js is loaded with import() when a zip is opened. Nothing here touches
// window, document or navigator at import time.

/// <reference lib="dom" />

import type { StorageStore, StorageStoreItem } from "../ports/storage_port.ts";
// @ts-types="../zipjs.d.ts"
import type * as ModZipModule from "@zip.js/zip.js";
import { isJsonObject, parseJson } from "../json.ts";
import { comGameDirIsValid } from "../sys.ts";

/** The most files a zip may hold, and bytes it may unpack to. */
export const MOD_MAX_FILES = 20000;
const MOD_MAX_BYTES = 4 * 1024 ** 3;

const MOD_PREFIX = "install/";
const MOD_RECORD = MOD_PREFIX + "record.json";
const MOD_STAGED = MOD_PREFIX + "files/";
const MOD_LOCK = "icaro-install";

// OPFS allows a 255-byte file name, and the key is stored percent-encoded;
// this leaves room for MOD_STAGED. (The game's own names are under 64.)
const MOD_MAX_KEY = 220;

/** An install under way, or cut short */
interface ModRecord {
  /** every file is written: only moving the staged ones is left */
  readonly complete: boolean;
  /** keys that weren't stored before */
  readonly added: readonly string[];
  /** keys whose new files are under MOD_STAGED until complete */
  readonly replaced: readonly string[];
}

/** A file to store */
export interface ModFile {
  readonly key: string;
  readonly size: number;
  read(signal?: AbortSignal): Promise<Blob>;
}

/** modInstall's options */
export interface ModInstallOpts {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((done: number, total: number) => void) | undefined;
}

/** Where modLayout puts an archive's files */
interface ModLayout {
  /** the mod's game directory, or null for maps every base game finds */
  readonly dir: string | null;
  /** store key to the index of its path */
  readonly keys: Map<string, number>;
  /** files whose names are too long to store */
  readonly tooLong: number;
}

// Files that belong in maps/
const MAP_FILE = /\.(?:bsp|lit|vis|ent)$/;
// Files at the top of a game directory that the game reads
const ROOT_FILE = /\.(?:pak|dat|rc|cfg|lmp|lst)$|^gfx\.wad$/;
// Those that show a folder is a game directory, as GAME_FOLDERS do
const MOD_SIGN_FILE = /\.(?:bsp|pak)$|progs\.dat$/;
// Folders of a game directory
const GAME_FOLDERS: ReadonlySet<string> = new Set([
  "maps",
  "progs",
  "models",
  "sprites",
  "sound",
  "music",
  "gfx",
  "textures",
  "particles",
]);
// A drive letter, an NTFS stream, or a control character
const UNSAFE_CHARS = /[:\p{Cc}]/u;

/** A path's lower-case parts, null for a file nothing needs; throws if unsafe. */
function modPathParts(raw: string): string[] | null {
  const path = raw.replaceAll("\\", "/").toLowerCase();
  const parts = path.split("/").filter((p) => p !== "" && p !== ".");
  if (
    path.startsWith("/") || parts.includes("..") || UNSAFE_CHARS.test(path)
  ) {
    throw new Error("it has an unsafe path, " + JSON.stringify(raw));
  }
  const junk = parts.length === 0 || parts[0] === "__macosx" ||
    parts.some((p) => p.startsWith(".")) ||
    /^(?:thumbs\.db|desktop\.ini)$/.test(parts[parts.length - 1]);
  return junk ? null : parts;
}

/** A folder's or zip's name as a game directory's, or null. */
function modDirName(name: string): string | null {
  const dir = name.toLowerCase().replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/\.{2,}/g, ".").slice(0, 32).replace(/^[_.-]+|[_.-]+$/g, "");
  return comGameDirIsValid(dir) ? dir : null;
}

/**
 * Where the files of an archive go. A game directory's files (maps/, a pak,
 * progs.dat...) may be at its top or in one folder, which names the mod; a map
 * at that level goes to maps/. mod is the folder name the player typed, which
 * comes first; without one or a folder, maps alone go to static/maps/ and
 * anything else to a folder named after the archive. Throws an Error that says
 * why when an archive has no place or an unsafe path.
 */
export function modLayout(
  paths: readonly string[],
  mod: string | null,
  archive: string,
): ModLayout {
  let files: { parts: string[]; index: number }[] = [];
  paths.forEach((raw, index) => {
    const parts = modPathParts(raw);
    if (parts !== null) files.push({ parts, index });
  });

  const isGame = (parts: readonly string[]) =>
    parts.length > 1 ?
      GAME_FOLDERS.has(parts[0]) :
      parts.length === 1 && MOD_SIGN_FILE.test(parts[0]);
  let folder: string | null = null;
  if (files.some((f) => isGame(f.parts)) === false) {
    const folders = new Set(
      files.filter((f) => isGame(f.parts.slice(1))).map((f) => f.parts[0]),
    );
    if (folders.size === 0) throw new Error("no Quake map or mod in it");
    if (folders.size > 1) {
      throw new Error(
        "it holds several mods (" + [...folders].slice(0, 4).join(", ") +
          "); zip one at a time",
      );
    }
    folder = [...folders][0];
    files = files.filter((f) => f.parts[0] === folder)
      .map((f) => ({ parts: f.parts.slice(1), index: f.index }));
  }
  files = files.map((f) =>
    f.parts.length === 1 && MAP_FILE.test(f.parts[0]) ?
      { parts: ["maps", f.parts[0]], index: f.index } :
      f
  );

  let dir = mod;
  if (dir === null && folder !== null && folder !== "id1") {
    dir = modDirName(folder);
  }
  if (dir === null && (folder === null || folder === "id1")) {
    // what a player would unpack into id1
    const mapsOnly = files.every(({ parts }) =>
      parts[0] === "maps" ||
      (parts.length > 1 ?
        GAME_FOLDERS.has(parts[0]) === false :
        ROOT_FILE.test(parts[0]) === false)
    );
    if (mapsOnly) files = files.filter(({ parts }) => parts[0] === "maps");
    else if (
      folder === "id1" &&
      files.some(({ parts }) => /^pak[01]\.pak$/.test(parts[0]))
    ) {
      throw new Error("add id1's pak0.pak and pak1.pak without the zip");
    }
    if (mapsOnly) return modKeys(null, files);
  }
  dir ??= modDirName(archive.replace(/\.zip$/i, ""));
  if (dir === null) throw new Error("give the mod's folder name, then add it");
  return modKeys(dir, files);
}

function modKeys(
  dir: string | null,
  files: readonly { parts: string[]; index: number }[],
): ModLayout {
  const keys = new Map<string, number>();
  let tooLong = 0;
  for (const { parts, index } of files) {
    const key = "static/" + (dir !== null ? dir + "/" : "") + parts.join("/");
    if (encodeURIComponent(key).length > MOD_MAX_KEY) tooLong++;
    else keys.set(key, index);
  }
  return { dir, keys, tooLong };
}

/**
 * The store key of a loose file a player picked, or null when its name doesn't
 * say where it goes: a map's files go to maps/, and the files at the top of a
 * game directory need the mod's folder name.
 */
export function modLooseKey(name: string, mod: string | null): string | null {
  const parts = modPathParts(name);
  if (parts === null || parts.length !== 1) return null;
  const isMap = MAP_FILE.test(parts[0]);
  if (isMap === false && (mod === null || ROOT_FILE.test(parts[0]) === false)) {
    return null;
  }
  const files = [{ parts: isMap ? ["maps", parts[0]] : parts, index: 0 }];
  return modKeys(mod, files).keys.keys().next().value ?? null;
}

/** A zip's files, ready for modInstall; close it afterwards */
export interface ModZip {
  readonly dir: string | null;
  readonly tooLong: number;
  readonly files: ModFile[];
  close(): Promise<void>;
}

/**
 * Opens a zip and lays it out (modLayout), unpacking nothing yet. zip.js stops
 * a file that unpacks to more than the zip says it does, so the sizes checked
 * here hold.
 */
export async function modOpenZip(
  blob: Blob,
  mod: string | null,
  archive: string,
): Promise<ModZip> {
  const zip: typeof ModZipModule = await import("@zip.js/zip.js");
  // the CSP's worker-src allows only this origin (see lqExtract)
  zip.configure({ useWebWorkers: false });
  const reader = new zip.ZipReader(new zip.BlobReader(blob));
  try {
    const entries = (await reader.getEntries()).filter((e) =>
      e.directory === false
    );
    if (entries.length > MOD_MAX_FILES) {
      throw new Error("it has more than " + MOD_MAX_FILES + " files");
    }
    const layout = modLayout(entries.map((e) => e.filename), mod, archive);
    const files: ModFile[] = [];
    let total = 0;
    for (const [key, index] of layout.keys) {
      const entry = entries[index];
      if (entry.encrypted) throw new Error("it has a password");
      const size = entry.uncompressedSize;
      total += size;
      const read = (signal?: AbortSignal) =>
        entry.getData(new zip.BlobWriter(), { signal, checkSignature: true });
      files.push({ key, size, read });
    }
    if (total > MOD_MAX_BYTES) {
      throw new Error("it unpacks to more than 4 GB");
    }
    return {
      dir: layout.dir,
      tooLong: layout.tooLong,
      files,
      close: () => reader.close(),
    };
  } catch (e) {
    await reader.close();
    throw e;
  }
}

let modWriting = false; // stands in for the lock where there are no Web Locks

/** Runs fn while no other tab installs; without wait, not at all if one does. */
async function modLocked(
  wait: boolean,
  fn: () => Promise<void>,
): Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (locks !== undefined) {
    await locks.request(MOD_LOCK, { ifAvailable: !wait }, async (lock) => {
      if (lock !== null) await fn();
    });
    return;
  }
  if (modWriting && wait === false) return;
  modWriting = true;
  try {
    await fn();
  } finally {
    modWriting = false;
  }
}

function modRecordKeys(value: unknown): string[] {
  return Array.isArray(value) ?
    value.filter((key) => typeof key === "string") :
    [];
}

async function modRecord(store: StorageStore): Promise<ModRecord | null> {
  const blob = await store.get(MOD_RECORD);
  if (blob === null) return null;
  const json = parseJson(await blob.text());
  if (!isJsonObject(json)) {
    // a tab closed while it wrote the record, before any file
    return { complete: false, added: [], replaced: [] };
  }
  return {
    complete: json.complete === true,
    added: modRecordKeys(json.added),
    replaced: modRecordKeys(json.replaced),
  };
}

function modPutRecord(store: StorageStore, record: ModRecord): Promise<void> {
  return store.put(MOD_RECORD, new Blob([JSON.stringify(record)]));
}

/**
 * Finishes an install whose files are all written, and undoes any other. The
 * record goes last, so being cut short again changes nothing.
 */
async function modSettle(store: StorageStore): Promise<void> {
  const record = await modRecord(store);
  if (record === null) return;
  if (record.complete) {
    for (const key of record.replaced) {
      const blob = await store.get(MOD_STAGED + key);
      if (blob === null) continue; // moved before
      await store.put(key, blob);
      // throws if it stays: a later settle would put it over a newer file
      await store.remove(MOD_STAGED + key);
    }
  } else {
    // a failure here throws, so the record stays and keeps hiding what's left
    for (const key of record.added) await store.remove(key);
    for (const key of record.replaced) await store.remove(MOD_STAGED + key);
  }
  // all done: a record left behind is settled again, changing nothing
  await store.remove(MOD_RECORD).catch(() => {});
}

/**
 * Stores files so that all of them are there or none is. Throws what a read or
 * write threw, or the signal's AbortError, with the store as it was.
 */
export async function modInstall(
  store: StorageStore,
  files: readonly ModFile[],
  opts: ModInstallOpts = {},
): Promise<void> {
  const { signal, onProgress } = opts;
  const total = files.reduce((n, f) => n + f.size, 0);
  await modLocked(true, async () => {
    await modSettle(store);
    const stored = new Set((await store.list()).map((i) => i.key));
    // the store replaces a single file whole
    if (files.length === 1 && stored.has(files[0].key)) {
      const blob = await files[0].read(signal);
      signal?.throwIfAborted();
      await store.put(files[0].key, blob);
      return;
    }
    const added: string[] = [];
    const replaced: string[] = [];
    for (const { key } of files) (stored.has(key) ? replaced : added).push(key);
    try {
      await modPutRecord(store, { complete: false, added, replaced });
      let done = 0;
      for (const file of files) {
        signal?.throwIfAborted();
        const blob = await file.read(signal);
        signal?.throwIfAborted();
        const staged = stored.has(file.key) ? MOD_STAGED : "";
        await store.put(staged + file.key, blob);
        done += file.size;
        onProgress?.(done, total);
      }
      signal?.throwIfAborted();
      await modPutRecord(store, { complete: true, added, replaced });
    } catch (e) {
      // what can't be undone now is hidden, and undone by the next visit
      await modSettle(store).catch(() => {});
      throw e;
    }
    await modSettle(store);
  });
}

/** Removes stored files so that a closed tab leaves none of them mounted. */
export async function modRemove(
  store: StorageStore,
  keys: readonly string[],
): Promise<void> {
  await modLocked(true, async () => {
    await modSettle(store);
    await modPutRecord(store, { complete: false, added: keys, replaced: [] });
    await modSettle(store);
  });
}

/**
 * What the store holds, without an unfinished install: one cut short is
 * settled first, and one that another tab is writing is left out.
 */
export async function modStoredItems(
  store: StorageStore,
): Promise<StorageStoreItem[]> {
  try {
    await modLocked(false, () => modSettle(store));
  } catch {
    // the record stays, and hides the install below
  }
  let items = await store.list();
  if (items.some((i) => i.key === MOD_RECORD)) {
    const record = await modRecord(store);
    if (record === null) items = await store.list(); // it has just finished
    else if (record.complete === false) {
      const hidden = new Set(record.added);
      items = items.filter((i) => hidden.has(i.key) === false);
    }
  }
  return items.filter((i) => i.key.startsWith(MOD_PREFIX) === false);
}
