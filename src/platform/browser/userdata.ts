/// <reference lib="dom" />
/// <reference lib="dom.asynciterable" />
// Origin: Icaro
// Bring your own data (web-only, no C source). A player's own copy of Quake
// (id1's pak0.pak and pak1.pak), a mission pack or the 2021 rerelease is
// copied from a file picker into this browser's storage, on this device only,
// and mounted at the next start in place of the URL the game would fetch (see
// comSetUserPaks in game_files.ts). id's data must never be hosted (the site serves
// LibreQuake alone), so this is the only way to play it from the public site,
// and on a phone, which has no static/ folder to copy files into. Saves,
// configs and demos can be exported and imported too, since a phone has no
// game folder to copy them from.
//
// A mod's pak holds nothing that names its game directory, so the player types
// the mod's folder name, and its paks are kept as static/<folder>/pakN.pak,
// where ?game=<folder> looks for them. A zip's own folder can name it;
// mod_install.ts unpacks zips, and stores and removes what makes up a mod.
//
// Storage is the origin private file system (OPFS) where the browser can
// write a file there from the page (FileSystemFileHandle.createWritable), else
// IndexedDB, which keeps a Blob without reading it into memory. Either way a
// pak is read back through Blob.slice. Nothing here touches window, document
// or navigator at import time: the server and the tests import game_files.ts and
// demo.ts, which import this.
//
// LibreQuake, the game's standard content (src/platform/browser/librequake.ts),
// is kept in the
// same store: its files under the URLs ?base=librequake fetches
// (static/librequake/id1/...), mounted only once its manifest is stored.

import {
  storageGetSetting,
  storageGetStoreOpener,
  storageGetStoreOpenerVersion,
  storageHasSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  storageSetSetting,
  type StorageStore,
  type StorageStoreItem,
} from "../ports/storage_port.ts";
import { storagePort } from "../ports/userdata_port.ts";
import { key_menu } from "../key_codes.ts";
import { productsGet } from "../ports/products_port.ts";
import { comGameDirIsValid } from "../sys.ts";
import { URLCFG_BASE_DIRS } from "./url_config.ts";
import { cdAudioSetStoredTracks, MUSIC_HANDLERS } from "./audio/cd_audio.ts";
import { UD_LQ_PREFIX } from "../librequake_release.ts";
import {
  padAct,
  padNav,
  padNeedsPress,
  type PadPage,
  type PadState,
  padStep,
  padUserActive,
} from "./pad_nav.ts";
import {
  type ModFile,
  modInstall,
  type ModInstallOpts,
  modLooseKey,
  modOpenZip,
  modRemove,
  modStoredItems,
} from "./mod_install.ts";
import {
  saveDir,
  saveDirOf,
  SAVEGAME_VERSION,
  SAVEGAME_VERSION_KEX,
  saveKey,
  saveKeyParts,
} from "../save_names.ts";
import { autosaveForget } from "./autosave.ts";
import { saveDecode, saveEncode } from "../save_store.ts";

const comAddVirtualFile = (name: string, data: Uint8Array) =>
  storagePort.comAddVirtualFile(name, data);
const comSetUserFiles = (files: Map<string, Blob>) =>
  storagePort.comSetUserFiles(files);
const comSetUserPaks = (paks: Map<string, Blob>) =>
  storagePort.comSetUserPaks(paks);
const conPrintf = (...args: [string, ...unknown[]]) =>
  storagePort.conPrintf(...args);
const cbufAddText = (text: string) => storagePort.cbufAddText(text);
const cmdAddCommand = (name: string, fn: () => void) =>
  storagePort.cmdAddCommand(name, fn);
const keyWriteBindings = () => storagePort.keyWriteBindings();
const cvarWriteVariables = () => storagePort.cvarWriteVariables();

const OPFS_DIR = "icaro-userdata";
const IDB_NAME = "icaro-userdata";
const IDB_STORE = "files";

// Store keys: a pak's is the URL apps/web/src/main.ts would fetch it from (lower case), a
// demo's "demos/<name>.dem"
const DEMO_PREFIX = "demos/";

/**
 * Store key of LibreQuake's manifest, written last by
 * src/platform/browser/librequake.ts: its
 * files are mounted only when it is there.
 */
export const UD_LQ_MANIFEST = "librequake/manifest.json";
/** Store keys of a LibreQuake download's parts, kept so it can resume. */
export const UD_LQ_PARTS = "librequake/download/";

/**
 * localStorage key of the content a person last picked to play (intro.ts
 * introDecide): "icaro", "librequake" or "id1". Set only by a click.
 */
export const UD_CHOICE_KEY = "icaro_content";

/**
 * `e?.[key]` as JavaScript reads it from a caught value (a catch variable is
 * `unknown`): undefined for null, undefined and primitives.
 */
export function udErrorField(e: unknown, key: "message" | "name"): unknown {
  return (typeof e === "object" && e !== null) || typeof e === "function" ?
    Reflect.get(e, key) :
    undefined;
}

/**
 * `e[key]` as JavaScript reads it from a caught value: null and undefined
 * throw the TypeError the plain read would.
 */
function udErrorProp(e: unknown, key: "message" | "name"): unknown {
  if (e === null || e === undefined) {
    throw new TypeError(
      "Cannot read properties of " + e + " (reading '" + key + "')",
    );
  }
  return udErrorField(e, key);
}

/** What udClassifyPak makes of a pak */
interface UDPakClass {
  /** the game directory under static/ ("id1/pak0" for id1's pak0.pak) */
  dir: string;
  label: string;
}

/** A game udPlayOptions offers */
export interface UDPlayOption {
  label: string;
  /** the query string apps/web/src/main.ts starts it with */
  query: string;
}

/** Remembers the content a person picked; storage refused is no error. */
export function udRememberChoice(base: string): void {
  storageSetSetting(UD_CHOICE_KEY, base);
}

// CD tracks (music/trackNN.<ext>) among stored loose files
const UD_TRACK_FILE = /\/music\/track\d{2,}\.([a-z0-9]+)$/;

/** Whether a stored file is a CD track in a format the game plays. */
function udIsTrack(key: string): boolean {
  const ext = UD_TRACK_FILE.exec(key)?.[1];
  return MUSIC_HANDLERS.some((h) => h.ext === ext);
}

/**
 * What a pak is, from the names in its directory (a Set of lower-case names):
 * { dir, label } where dir is the game directory under static/ ("id1" for
 * id1's pak1.pak and "id1/pak0" for id1's pak0.pak, both of which sit in
 * static/ itself), or null for a pak this can't place.
 * Walks the ordered rules installed by productsSet.
 */
export function udClassifyPak(names: ReadonlySet<string>): UDPakClass | null {
  const { pakRules } = productsGet();
  let hasBots = false;
  for (const n of names) {
    if (n.startsWith("bots/")) {
      hasBots = true;
      break;
    }
  }

  for (const rule of pakRules) {
    if (rule.bots === "required" && hasBots === false) continue;
    if (rule.bots === "forbidden" && hasBots === true) continue;
    let ok = true;
    for (const file of rule.has) {
      if (names.has(file) === false) {
        ok = false;
        break;
      }
    }
    if (ok === false) continue;
    if (rule.lacks !== undefined) {
      for (const file of rule.lacks) {
        if (names.has(file) === true) {
          ok = false;
          break;
        }
      }
      if (ok === false) continue;
    }
    return { dir: rule.dir, label: rule.label };
  }
  return null;
}

/** The store key, and so the URL apps/web/src/main.ts fetches, of a pak in dir. */
export function udPakKey(dir: string): string {
  if (dir === "id1/pak0") return "static/pak0.pak";
  const name = dir === "id1" ? "pak1.pak" : "pak0.pak";
  return "static/" + (dir === "id1" ? "" : dir + "/") + name;
}

/**
 * The names in a pak's directory, read from a Blob without reading the rest,
 * as a Set of lower-case names; null when the Blob is not a pak.
 */
export async function udReadPakNames(blob: Blob): Promise<Set<string> | null> {
  if (blob.size < 12) return null;
  const header = new DataView(await blob.slice(0, 12).arrayBuffer());
  if (header.getUint32(0, false) !== 0x5041434B) return null; // "PACK"
  const dirofs = header.getInt32(4, true);
  const dirlen = header.getInt32(8, true);
  if (dirofs < 12 || dirlen < 0 || dirofs + dirlen > blob.size) return null;

  const dir = new Uint8Array(
    await blob.slice(dirofs, dirofs + dirlen).arrayBuffer(),
  );
  const names = new Set<string>();
  for (let i = 0; i + 64 <= dir.length; i += 64) {
    let name = "";
    for (let j = 0; j < 56 && dir[i + j] !== 0; j++) {
      name += String.fromCharCode(dir[i + j]);
    }
    names.add(name.toLowerCase());
  }
  return names;
}

/**
 * A mod's folder name as a person typed it, lower-cased as the stored keys
 * are, or null when it can't be a game directory (comGameDirIsValid).
 */
export function udModName(name: string): string | null {
  const dir = name.trim().toLowerCase();
  return comGameDirIsValid(dir) ? dir : null;
}

// A stored key in a game directory, static/<dir>/<path>, and the paths that
// make it one to play: a pak but a lone pakN.pak (its pak0.pak is missing),
// a progs.dat or a map
const UD_DIR_KEY = /^static\/([^/]+)\/(.+)$/;
const UD_PLAYABLE =
  /^(?:pak0\.pak|(?!pak\d+\.pak$)[^/]+\.pak|progs\.dat|maps\/.+\.bsp)$/;
// The name comAddPakSequence loads a mod's pak under
const UD_PAK_NAME = /^pak(0|[1-9]\d?)\.pak$/;

/** Whether the stored keys hold a game in static/<dir>/ that can be played. */
export function udHasGame(keys: ReadonlySet<string>, dir: string): boolean {
  const prefix = "static/" + dir + "/";
  for (const key of keys) {
    if (
      key.startsWith(prefix) && UD_PLAYABLE.test(key.slice(prefix.length))
    ) return true;
  }
  return false;
}

/**
 * The games a set of stored keys can start, each { label, query } with the
 * query string for apps/web/src/main.ts. A rerelease add-on needs the rerelease's id1.
 * id's own data is ?base=id1, since a launch without ?base plays the content
 * the intro last started (apps/web/src/intro.ts). Quake and the mission
 * packs need
 * id1's pak0.pak (every mission pack loads id1 under its own files), so
 * without it only LibreQuake and the rerelease are offered. A mod is offered
 * with the registered game (pak0.pak and pak1.pak) alone: the shareware game
 * stops on modified content (common.c COM_CheckRegistered).
 */
export function udPlayOptions(keys: ReadonlySet<string>): UDPlayOption[] {
  const { play } = productsGet();
  const has = (dir: string) => keys.has(udPakKey(dir));
  const out: UDPlayOption[] = [];
  if (keys.has(UD_LQ_MANIFEST)) {
    out.push({ label: play.libreQuake.label, query: play.libreQuake.query });
  }
  if (has("id1/pak0")) {
    const base = has("id1") ? play.baseRegistered : play.baseShareware;
    out.push({ label: base.label, query: base.query });
    for (const pack of play.missionPacks) {
      if (has(pack.dir)) {
        out.push({ label: pack.label, query: pack.query });
      }
    }
    if (has("id1")) {
      const dirs = new Set<string>();
      for (const key of keys) {
        const m = UD_DIR_KEY.exec(key);
        if (m !== null && UD_PLAYABLE.test(m[2])) dirs.add(m[1]);
      }
      for (const dir of [...dirs].sort()) {
        if (
          play.missionPacks.some((p) => p.dir === dir) ||
          udModName(dir) !== dir
        ) continue;
        out.push({
          label: Object.hasOwn(play.namedMods, dir) ?
            play.namedMods[dir] :
            "Mod: " + dir,
          query: "?game=" + dir,
        });
      }
    }
  }
  if (!has(play.rerelease.dir)) return out;
  out.push({ label: play.rerelease.label, query: play.rerelease.query });
  for (const addon of play.rereleaseAddons) {
    if (has(addon.dir)) {
      out.push({ label: addon.label, query: addon.query });
    }
  }
  return out;
}

/**
 * The page's address for a udPlayOptions query, keeping the other parameters
 * (lobby, quality...) but the content's own and ?launcher=1, which would show
 * the launcher again.
 */
export function udLaunchURL(
  pathname: string,
  search: string,
  query: string,
): string {
  const params = new URLSearchParams(search);
  params.delete("game");
  params.delete("base");
  params.delete("launcher");
  for (const [k, v] of new URLSearchParams(query)) params.set(k, v);
  const q = params.toString();
  return pathname + (q !== "" ? "?" + q : "");
}

// what names a launch's content or connects it somewhere
const UD_LAUNCH_PARAMS = [
  "base",
  "game",
  "map",
  "skill",
  "room",
  "server",
  "connect",
  "listen",
];

/**
 * The launcher's address from a running page: ?launcher=1 without the
 * parameters that name content or a connection, so that it shows every card.
 */
export function udLauncherURL(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  for (const name of UD_LAUNCH_PARAMS) params.delete(name);
  params.set("launcher", "1");
  return pathname + "?" + params.toString();
}

/**
 * A save's file name, <slot>@<directory>.sav: the name says which save
 * directory (save_names.ts) udImport puts it back in, "+" for the "/" after a
 * base (s0@librequake.sav, s0@icaro+npc.sav).
 */
export function udSaveFile(dir: string, slot: string): string {
  return slot + "@" + dir.replace("/", "+") + ".sav";
}

/** Whether a name is a ?base= content's (save_names.ts saveDirOver) */
function udSaveIsBase(name: string): boolean {
  const basedir = "static/" + name;
  return Object.values(URLCFG_BASE_DIRS).includes(basedir) ||
    Object.values(productsGet().baseDirs).includes(basedir);
}

/**
 * Whether udSaveFile's directory part names a save directory: id1, a game,
 * a base, or a game over a base (save_names.ts saveDirOver)
 */
function udSaveDirIsValid(dir: string): boolean {
  const parts = dir.split("/");
  if (parts.length > 2) return false;
  const game = parts[parts.length - 1];
  if (parts.length === 1) {
    return game === "id1" || comGameDirIsValid(game) || udSaveIsBase(game);
  }
  return comGameDirIsValid(game) && udSaveIsBase(parts[0]);
}

/**
 * Where a .sav file imports to, or null when its name can't be a slot's or the
 * text isn't a version 5 save or a 2021 rerelease (version 6) one. dir is the
 * save directory the name (udSaveFile) or a rerelease save's game line gives,
 * null for a file that says none.
 */
export function udSaveSlot(
  filename: string,
  text: string,
): { slot: string; dir: string | null } | null {
  const m = /^([A-Za-z0-9_-]{1,32})(?:@([^@]+))?\.sav$/i.exec(filename);
  if (m === null) return null;
  const lines = text.split("\n", 2);
  const version = lines[0].trim();
  if (
    version !== String(SAVEGAME_VERSION) &&
    version !== String(SAVEGAME_VERSION_KEX)
  ) return null;
  if (m[2] !== undefined) {
    const dir = m[2].toLowerCase().replace("+", "/");
    return udSaveDirIsValid(dir) ? { slot: m[1], dir } : null;
  }
  if (version === String(SAVEGAME_VERSION) || lines.length < 2) {
    return { slot: m[1], dir: null };
  }
  // Ironwail Host_Loadgame_f reads the line's first word, the game directories
  // joined by ";": the save is the last one's, which load asks to switch to
  const game = lines[1].trim().split(/\s/, 1)[0].split(";").pop()!
    .toLowerCase();
  const known = game === "id1" || comGameDirIsValid(game);
  return { slot: m[1], dir: known ? saveDirOf(game) : null };
}

/** A demo's file name, made safe for a playdemo command line. */
export function udDemoName(filename: string): string {
  // split returns at least one piece, so pop has one to give
  const base = filename.split(/[\\/]/).pop()!.toLowerCase();
  const safe = base.replace(/[^a-z0-9_.-]/g, "_");
  return safe.endsWith(".dem") ? safe : safe + ".dem";
}

/** The OPFS store, or null when this browser can't write a file from the page. */
export async function udOpenOpfs(): Promise<StorageStore | null> {
  const storage = globalThis.navigator?.storage;
  if (typeof storage?.getDirectory !== "function") return null;
  const handle = globalThis.FileSystemFileHandle;
  if (typeof handle?.prototype?.createWritable !== "function") return null;

  const root = await storage.getDirectory();
  const dir = await root.getDirectoryHandle(OPFS_DIR, { create: true });
  const fname = (key: string) => encodeURIComponent(key);

  return {
    kind: "OPFS",
    list: async () => {
      const out: StorageStoreItem[] = [];
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== "file") continue;
        const file = await h.getFile();
        out.push({ key: decodeURIComponent(name), size: file.size });
      }
      return out;
    },
    get: async (key: string) => {
      try {
        return await (await dir.getFileHandle(fname(key))).getFile();
      } catch {
        return null;
      }
    },
    put: async (key: string, blob: Blob) => {
      let existed = true;
      try {
        await dir.getFileHandle(fname(key));
      } catch {
        existed = false;
      }
      const h = await dir.getFileHandle(fname(key), { create: true });
      try {
        // the write lands only when the stream closes, so a failure part
        // way leaves the old file as it was
        await blob.stream().pipeTo(await h.createWritable());
      } catch (e) {
        if (!existed) await dir.removeEntry(fname(key)).catch(() => {});
        throw e;
      }
    },
    remove: async (key: string) => {
      try {
        await dir.removeEntry(fname(key));
      } catch (e) {
        // a file already gone is removed; anything else left it there
        if (udErrorField(e, "name") !== "NotFoundError") throw e;
      }
    },
  };
}

function udRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// IndexedDB store, or null without IndexedDB
async function udOpenIdb(): Promise<StorageStore | null> {
  const idb = globalThis.indexedDB;
  if (idb === undefined || idb === null) return null;
  const open = idb.open(IDB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(IDB_STORE);
  const db = await udRequest(open);
  const store = (mode: IDBTransactionMode) =>
    db.transaction(IDB_STORE, mode).objectStore(IDB_STORE);

  return {
    kind: "IndexedDB",
    list: () =>
      new Promise<StorageStoreItem[]>((resolve, reject) => {
        const out: StorageStoreItem[] = [];
        const req = store("readonly").openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor === null) {
            resolve(out);
            return;
          }
          out.push({ key: String(cursor.key), size: cursor.value.size });
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
      }),
    get: async (key: string) =>
      (await udRequest(store("readonly").get(key))) ?? null,
    put: async (key: string, blob: Blob) => {
      await udRequest(store("readwrite").put(blob, key));
    },
    remove: async (key: string) => {
      await udRequest(store("readwrite").delete(key));
    },
  };
}

let udStore: StorageStore | null = null; // the open store, once udOpenStore has run
let udStorePromise: Promise<StorageStore | null> | null = null;
let udStoreVersion = -1;

/** Opens the store (custom host store, OPFS, else IndexedDB); resolves to null without one. */
export function udOpenStore(): Promise<StorageStore | null> {
  const version = storageGetStoreOpenerVersion();
  if (udStorePromise === null || udStoreVersion !== version) {
    udStoreVersion = version;
    const customOpener = storageGetStoreOpener();
    const openers: (() => Promise<StorageStore | null>)[] =
      customOpener !== null ?
        [customOpener, udOpenOpfs, udOpenIdb] :
        [udOpenOpfs, udOpenIdb];
    udStorePromise = (async () => {
      for (const open of openers) {
        try {
          const store = await open();
          if (store !== null) return store;
        } catch (e) {
          conPrintf("Game data: %s\n", udErrorProp(e, "message"));
        }
      }
      return null;
    })().then((store) => {
      udStore = store;
      return store;
    });
  }
  return udStorePromise;
}

/**
 * Called by apps/web/src/main.ts before the paks load: hands the stored paks and loose
 * files to game_files.ts, the stored CD tracks to cd_audio.ts, and adds the stored
 * demos as loose files. Never throws: without storage, or with a store it
 * can't read, the game starts with the server's data. store stands in for
 * the browser's in tests.
 */
export async function udMountPaks(
  store: StorageStore | null | undefined = undefined,
): Promise<void> {
  try {
    if (store === undefined) store = await udOpenStore();
    if (store === null) return;
    const items = await modStoredItems(store);
    // LibreQuake's files count only once all of them are in (the manifest)
    const lq = items.some((i: StorageStoreItem) => i.key === UD_LQ_MANIFEST);
    const paks = new Map<string, Blob>();
    const files = new Map<string, Blob>();
    const tracks = new Map<string, Blob>();
    let own = 0;
    for (const { key } of items) {
      const isLq = key.startsWith(UD_LQ_PREFIX);
      if (isLq && lq === false) continue;
      // the download's parts (librequake/download/) are never mounted
      if (
        key.startsWith("static/") === false &&
        key.startsWith(DEMO_PREFIX) === false
      ) {
        continue;
      }
      const blob = await store.get(key);
      if (blob === null) continue;
      if (key.startsWith(DEMO_PREFIX)) {
        comAddVirtualFile(
          key.slice(DEMO_PREFIX.length),
          new Uint8Array(await blob.arrayBuffer()),
        );
      } else if (key.startsWith("static/") && key.endsWith(".pak")) {
        paks.set(key, blob);
        if (isLq === false) own++;
      } else if (udIsTrack(key)) {
        tracks.set(key, blob);
      } else if (key.startsWith("static/")) {
        files.set(key, blob);
      }
    }
    comSetUserPaks(paks);
    comSetUserFiles(files);
    cdAudioSetStoredTracks(tracks);
    if (own > 0) {
      conPrintf("%d pak(s) of your own in %s\n", own, store.kind);
    }
    if (lq) conPrintf("LibreQuake in %s\n", store.kind);
  } catch (e) {
    conPrintf(
      "Couldn't read your game data: %s\n",
      udErrorProp(e, "message"),
    );
  }
}

/**
 * Keeps a recorded demo (clStopF): as a loose file in memory, so playdemo
 * finds it while the game runs, and in the store, if there is one, for the
 * next start. The headless host has no store.
 */
export function udKeepDemo(
  name: string,
  data: Uint8Array<ArrayBuffer>,
): void {
  // stored under a name safe to quote (which the panel's Play uses), and
  // found now under the recorded one too
  const demo = udDemoName(name);
  comAddVirtualFile(name, data);
  comAddVirtualFile(demo, data);
  if (udStore === null) return;
  udStore.put(DEMO_PREFIX + demo, new Blob([data])).catch((e: Error) =>
    conPrintf("Couldn't keep %s: %s\n", demo, e.message)
  );
}

// Free space the browser will give this origin, or Infinity if it won't say
async function udFreeSpace(): Promise<number> {
  try {
    const est = await navigator.storage.estimate();
    if (typeof est.quota !== "number") return Infinity;
    return est.quota - (est.usage ?? 0);
  } catch {
    return Infinity;
  }
}

/** udImport's options: cancelling it, and how far a file being copied is */
export interface UDImportOpts {
  readonly signal?: AbortSignal;
  readonly onProgress?: (file: string, done: number, total: number) => void;
}

/**
 * Imports files a player picked: paks into the store (by what they hold, not
 * their names, since every mission pack is a pak0.pak), zips of a map or mod
 * unpacked into it (mod_install.ts), .sav files into the save slots, .cfg files
 * run as console commands, and .dem files kept as demos. A loose map goes where
 * every base game finds it. With a mod's folder name (udModName), every pak,
 * zip and loose file goes into that folder instead, whatever it holds: a file
 * named pakN.pak keeps its number, any other pak is its pak0.pak. The files
 * picked for a mod are stored together or not at all. Returns one line per file
 * saying what happened (and for a mod, what it still needs), and how many paks,
 * zips and loose files were added (which needs a restart).
 */
export async function udImport(
  files: Iterable<File>,
  mod: string | null = null,
  opts: UDImportOpts = {},
): Promise<{ lines: string[]; paks: number }> {
  const dir = mod !== null ? udModName(mod) : null;
  if (mod !== null && dir === null) {
    return { lines: [mod + ": not a mod's folder name"], paks: 0 };
  }
  const store = await udOpenStore();
  // what is stored already, so a line can say a pak took another's place
  const stored = new Set<string>();
  try {
    if (store !== null) {
      for (const item of await modStoredItems(store)) stored.add(item.key);
    }
  } catch {
    // can't list: the lines don't say
  }
  const lines: string[] = [];
  let paks = 0;
  const mods = new Set<string>(); // the game directories added to
  const install = async (name: string, parts: readonly ModFile[]) => {
    if (store === null) throw new Error("this browser has no storage for it");
    if (parts.reduce((n, p) => n + p.size, 0) > await udFreeSpace()) {
      throw new Error("not enough storage space");
    }
    const modOpts: ModInstallOpts = {
      signal: opts.signal,
      onProgress: (done, total) => opts.onProgress?.(name, done, total),
    };
    await modInstall(store, parts, modOpts);
    for (const { key } of parts) stored.add(key);
  };
  const failure = (e: unknown) =>
    udErrorField(e, "name") === "AbortError" ?
      "cancelled" :
      udErrorProp(e, "message");
  // the mod's files, stored once all have been looked at, and their lines
  const modFiles = new Map<string, { file: ModFile; line: number }>();
  for (const file of files) {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith(".sav")) {
        const text = await file.text();
        const save = udSaveSlot(file.name, text);
        if (save === null) {
          lines.push(file.name + ": not a Quake save");
          continue;
        }
        // a file that says no directory goes to the mod's, else the running one
        const into = save.dir ?? (dir !== null ? saveDirOf(dir) : saveDir());
        const key = saveKey(save.slot, into);
        if (storageSetSetting(key, saveEncode(text)) === false) {
          throw new Error("storage unavailable or full");
        }
        lines.push(
          file.name + ": saved to slot " + save.slot +
            (into !== saveDir() ? " of " + into : ""),
        );
        continue;
      }
      if (lower.endsWith(".cfg")) {
        cbufAddText("\n" + await file.text() + "\n");
        lines.push(file.name + ": run");
        continue;
      }
      if (lower.endsWith(".dem")) {
        const demo = udDemoName(file.name);
        const data = new Uint8Array(await file.arrayBuffer());
        comAddVirtualFile(demo, data);
        if (store !== null) await store.put(DEMO_PREFIX + demo, file);
        lines.push(file.name + ": demo " + demo);
        continue;
      }
      if (lower.endsWith(".zip")) {
        const zip = await modOpenZip(file, dir, file.name);
        try {
          await install(file.name, zip.files);
        } finally {
          await zip.close();
        }
        paks++;
        if (zip.dir !== null) mods.add(zip.dir);
        lines.push(
          file.name + ": " +
            (zip.dir !== null ?
              "mod " + zip.dir + " (" + zip.files.length + " files)" :
              udMapsLine(zip.files.map((f) => f.key))) +
            (zip.tooLong > 0 ?
              "; left out " + zip.tooLong + " with names too long to store" :
              ""),
        );
        continue;
      }

      const names = await udReadPakNames(file);
      let what: { key: string; label: string };
      if (names === null) {
        const key = modLooseKey(file.name, dir);
        if (key === null) {
          lines.push(
            file.name + ": can't tell where it goes. Add a pak, map, save, " +
              "config or demo, or the mod's folder as a .zip",
          );
          continue;
        }
        what = {
          key,
          label: dir !== null ? "mod " + dir : udMapsLine([key]),
        };
      } else if (dir !== null) {
        const pak = UD_PAK_NAME.test(lower) ? lower : "pak0.pak";
        what = {
          key: "static/" + dir + "/" + pak,
          label: "mod " + dir + " (" + pak + ")",
        };
        if (modFiles.has(what.key)) {
          lines.push(
            file.name + ": " + pak + " was already added; name it pak1.pak",
          );
          continue;
        }
      } else {
        const found = udClassifyPak(names);
        if (found === null) {
          lines.push(
            file.name + ": a pak this can't place. For a mod, give its " +
              "folder name and add it again",
          );
          continue;
        }
        what = { key: udPakKey(found.dir), label: found.label };
      }
      const line = file.name + ": " + what.label +
        (stored.has(what.key) ? ", replacing the one stored" : "");
      const part: ModFile = {
        key: what.key,
        size: file.size,
        read: () => Promise.resolve(file),
      };
      if (dir !== null) {
        modFiles.set(what.key, { file: part, line: lines.length });
      } else {
        await install(file.name, [part]);
        paks++;
      }
      lines.push(line);
    } catch (e) {
      lines.push(file.name + ": " + failure(e));
      if (opts.signal?.aborted === true) break;
    }
  }

  if (dir !== null && modFiles.size > 0) {
    const picked = [...modFiles.values()];
    try {
      opts.signal?.throwIfAborted();
      await install("mod " + dir, picked.map((p) => p.file));
      paks += picked.length;
      mods.add(dir);
    } catch (e) {
      for (const { line } of picked) {
        lines[line] = lines[line].split(": ", 1)[0] + ": " + failure(e);
      }
    }
  }

  for (const name of mods) {
    if (udHasGame(stored, name) === false) {
      lines.push("Mod " + name + " needs a pak0.pak too.");
    }
  }
  // not mission packs: they are listed with pak0.pak alone, as before
  const { missionPacks } = productsGet().play;
  if (
    stored.has("static/pak1.pak") === false &&
    [...mods].some((m) => missionPacks.every((p) => p.dir !== m))
  ) {
    lines.push(
      "A mod needs the registered Quake: id1's pak0.pak and pak1.pak.",
    );
  }

  if (paks > 0) {
    // the same request server/commands/save.ts makes after the first save
    navigator.storage?.persist?.().catch(() => {});
  }
  return { lines: lines, paks: paks };
}

// What static/maps/ files are, and where the game lists them
function udMapsLine(keys: readonly string[]): string {
  const maps = keys.map((key) => /([^/]+)\.bsp$/.exec(key)?.[1])
    .filter((map) => map !== undefined);
  if (maps.length === 0) return "added beside its map";
  return (maps.length === 1 ? "map " : maps.length + " maps: ") +
    maps.slice(0, 5).join(", ") + (maps.length > 5 ? "…" : "") +
    ". Pick it in Single Player, Maps, in LibreQuake or Quake";
}

/**
 * Hands a file to the player: the share sheet where the browser can share
 * that file (phones), else a download. Returns how.
 */
async function udExport(
  name: string,
  data: BlobPart,
): Promise<string> {
  const file = new File([data], name, { type: "application/octet-stream" });
  if (navigator.canShare?.({ files: [file] }) === true) {
    try {
      await navigator.share({ files: [file] });
      return "shared";
    } catch (e) {
      if (udErrorProp(e, "name") === "AbortError") return "cancelled";
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return "downloaded";
}

/** Why udModName refused a name */
export const UD_MOD_NAME_RULE =
  "A mod's folder name is up to 32 letters, digits, _, - and . (not first, " +
  "last or twice in a row), and not a name " +
  "Icaro uses (such as id1).";

// The panel

const UD_STYLE = `
.ud-panel { position: fixed; inset: 0; z-index: 10000; overflow: auto;
  background: rgba(0, 0, 0, 0.92); color: #ddd; font: 15px/1.4 system-ui,
  sans-serif; padding: max(16px, env(safe-area-inset-top))
  max(16px, env(safe-area-inset-right)) 16px max(16px, env(safe-area-inset-left));
  touch-action: pan-y; -webkit-user-select: text; user-select: text;
  -webkit-touch-callout: default;
  box-sizing: border-box; margin: 0; border: 0; width: 100%; height: 100%;
  max-width: 100%; max-height: 100%; }
.ud-panel h2 { margin: 0 0 8px; font-size: 20px; color: #fc8; }
.ud-panel h3 { margin: 16px 0 6px; font-size: 16px; color: #fc8; }
.ud-panel p { margin: 6px 0; max-width: 40em; }
.ud-panel button { font: inherit; min-height: 44px; min-width: 44px;
  padding: 6px 14px; margin: 3px 6px 3px 0; color: #fff; background: #533;
  border: 1px solid #a76; border-radius: 6px; }
@media (hover: hover) { .ud-panel button:hover:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
.ud-panel button:active:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
.ud-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px;
  padding: 2px 0; }
.ud-row span { flex: 1 1 12em; }
.ud-status { white-space: pre-wrap; color: #cfc; }
.ud-panel input[type="text"] { font: inherit; min-height: 44px; padding: 0 8px;
  color: #fff; background: #222; border: 1px solid #a76; border-radius: 6px; }
.ud-panel.ud-nav :focus { outline: 3px solid #fff; outline-offset: 2px; }
`;

let udPanel: HTMLDialogElement | null = null;
let udOpener: Element | null = null; // focused when the panel opened

function udEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string | null,
  parent: Node | null,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (text !== null) el.textContent = text;
  if (parent !== null) parent.appendChild(el);
  return el;
}

function udButton(
  text: string,
  parent: Node,
  onClick: () => void,
): HTMLButtonElement {
  const b = udEl("button", text, parent);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

// A row's button, named for its row as well as its visible word
function udRowButton(
  text: string,
  item: string,
  parent: Node,
  onClick: () => void,
): void {
  udButton(text, parent, onClick).setAttribute(
    "aria-label",
    text + " " + item,
  );
}

// The console has why storage refused; status says what, under what it says
function udStorageFailed(
  status: HTMLElement,
  what: string,
  e: unknown,
): void {
  conPrintf("Game data: %s\n", udErrorProp(e, "message"));
  status.textContent += (status.textContent === "" ? "" : "\n") + what;
}

// A Remove button's work, then the list as it is stored now, done or not
async function udRemove(
  body: HTMLElement,
  status: HTMLElement,
  section: string,
  name: string,
  remove: () => Promise<void>,
  done = "Removed " + name + ". Restart the game to stop using it.",
): Promise<void> {
  try {
    await remove();
    status.textContent = done;
  } catch (e) {
    status.textContent = "";
    udStorageFailed(status, "Could not remove " + name + ".", e);
  }
  await udRefill(body, status, section);
}

// Removes the save at key, dir's slot, and what would load it again
function udRemoveSave(key: string, dir: string, slot: string): Promise<void> {
  storageRemoveSetting(key);
  // the port passes over a refusal
  if (storageHasSetting(key)) {
    return Promise.reject(new Error("storage kept " + key));
  }
  autosaveForget(dir, slot, Date.now());
  // the last save is a slot of the running game's
  if (dir === saveDir()) storagePort.invalidateSave(slot);
  return Promise.resolve();
}

// A Remove button goes with its row: the focus moves to the section's heading
async function udRefill(
  body: HTMLElement,
  status: HTMLElement,
  section: string,
): Promise<void> {
  await udFill(body, status);
  const headings = [...body.querySelectorAll("h3")];
  const heading = headings.find((h) => h.textContent === section) ??
    headings[0];
  if (heading === undefined) return;
  heading.tabIndex = -1;
  heading.focus();
}

/** How far an import is, in tenths, since a screen reader reads each change. */
export function udProgress(file: string, done: number, total: number): string {
  return "Adding " + file + ": " +
    (total > 0 ? Math.floor(done / total * 10) * 10 : 100) + "%";
}

function udSize(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

// While the panel is open, keys aimed anywhere else (focus falls to <body>
// when a clicked button is rebuilt) go no further than the window: the
// game's handlers are on document. Escape closes the panel from anywhere.
function udKeyGuard(e: KeyboardEvent): void {
  const target = e.target;
  if (
    udPanel === null || (target instanceof Node && udPanel.contains(target))
  ) return;
  e.stopPropagation();
  if (e.type === "keydown" && e.key === "Escape") udClose();
}

function udClose(): void {
  if (udPanel === null) return;
  const panel = udPanel;
  udPanel = null;
  padNav.take = null;
  if (typeof panel.close === "function") panel.close();
  panel.remove();
  if (udOpener instanceof HTMLElement && udOpener.isConnected) {
    udOpener.focus();
  }
  udOpener = null;
  window.removeEventListener("keydown", udKeyGuard, true);
  window.removeEventListener("keyup", udKeyGuard, true);
}

// Closes the panel and the menu behind it, for a command that starts play
function udCloseAndRun(text: string): void {
  udClose();
  if (storagePort.getKeyDest() === key_menu) cbufAddText("togglemenu\n");
  cbufAddText(text);
}

async function udFill(body: HTMLElement, status: HTMLElement): Promise<void> {
  body.replaceChildren();
  const store = await udOpenStore();
  let items: StorageStoreItem[] = [];
  let unread = false;
  try {
    if (store !== null) items = await modStoredItems(store);
  } catch (e) {
    unread = true;
    udStorageFailed(status, "Could not read the stored files.", e);
  }
  const none = unread ? "Not known." : "None yet."; // what an empty list says
  items.sort((a, b) => a.key < b.key ? -1 : 1);
  const keys = new Set(items.map((i) => i.key));

  const isLq = (key: string) =>
    key.startsWith(UD_LQ_PREFIX) || key.startsWith("librequake/");
  const lqItems = items.filter((i) => isLq(i.key));
  if (lqItems.length > 0) {
    udEl("h3", "LibreQuake", body);
    const row = udEl("div", null, body);
    row.className = "ud-row";
    const bytes = lqItems.reduce((n, i) => n + i.size, 0);
    udEl(
      "span",
      (keys.has(UD_LQ_MANIFEST) ? "Installed" : "Part downloaded") + " (" +
        udSize(bytes) + ")",
      row,
    );
    udRowButton(
      "Remove",
      "LibreQuake",
      row,
      () =>
        udRemove(body, status, "LibreQuake", "LibreQuake", async () => {
          // the manifest first, so a removal cut short leaves nothing mounted
          // items is empty without a store
          await store!.remove(UD_LQ_MANIFEST);
          for (const item of lqItems) await store!.remove(item.key);
        }),
    );
  }

  udEl("h3", "Your paks, mods and maps", body);
  const paks = items.filter((i) =>
    !i.key.startsWith(DEMO_PREFIX) && !isLq(i.key)
  );
  if (store === null) {
    udEl("p", "This browser has no storage for game data.", body);
  } else if (paks.length === 0) {
    udEl("p", none, body);
  }
  // a mod with loose files is one row, whatever it holds
  const loose = new Set<string>();
  for (const { key } of paks) {
    const m = UD_DIR_KEY.exec(key);
    if (m !== null && m[1] !== "maps" && key.endsWith(".pak") === false) {
      loose.add(m[1]);
    }
  }
  const rows = new Map<string, StorageStoreItem[]>();
  for (const item of paks) {
    const dir = UD_DIR_KEY.exec(item.key)?.[1];
    const name = dir !== undefined && loose.has(dir) ? dir : item.key.slice(7);
    const row = rows.get(name);
    if (row === undefined) rows.set(name, [item]);
    else row.push(item);
  }
  for (const [name, held] of rows) {
    const row = udEl("div", null, body);
    row.className = "ud-row";
    const bytes = held.reduce((n, i) => n + i.size, 0);
    udEl(
      "span",
      name + " (" + (held.length > 1 ? held.length + " files, " : "") +
        udSize(bytes) + ")",
      row,
    );
    udRowButton("Remove", name, row, () =>
      udRemove(
        body,
        status,
        "Your paks, mods and maps",
        name,
        // items is empty without a store
        () => modRemove(store!, held.map((i) => i.key)),
      ));
  }

  udEl("h3", "Play", body);
  udEl("p", "Restarts the game with these paks.", body);
  const play = udEl("div", null, body);
  play.className = "ud-row";
  for (const opt of udPlayOptions(keys)) {
    udButton(opt.label, play, () => {
      // a plain launch plays this from now on (apps/web/src/intro.ts)
      const base = new URLSearchParams(opt.query).get("base");
      if (base === "librequake" || base === "id1") udRememberChoice(base);
      location.href = udLaunchURL(
        location.pathname,
        location.search,
        opt.query,
      );
    });
  }

  udEl("h3", "Saves", body);
  // every game directory's, each file named for its own
  const saves = storageListSettingKeys().filter((k) =>
    saveKeyParts(k) !== null
  );
  saves.sort();
  if (saves.length === 0) udEl("p", "None yet.", body);
  for (const k of saves) {
    const { dir, slot } = saveKeyParts(k)!;
    const name = udSaveFile(dir, slot);
    const row = udEl("div", null, body);
    row.className = "ud-row";
    udEl("span", name, row);
    // deno-lint-ignore icaro/unhandled-async -- udExport does not reject
    udRowButton("Export", name, row, async () => {
      const stored = storageGetSetting(k);
      const text = stored === null ? null : saveDecode(stored);
      if (text === null) {
        status.textContent = name + " couldn't be read";
        return;
      }
      status.textContent = name + " " + await udExport(name, text);
    });
    udRowButton("Remove", name, row, () =>
      udRemove(
        body,
        status,
        "Saves",
        name,
        () => udRemoveSave(k, dir, slot),
        "Removed " + name + ".",
      ));
  }

  udEl("h3", "Config", body);
  // deno-lint-ignore icaro/unhandled-async -- udExport does not reject
  udButton("Export config.cfg", body, async () => {
    // what hostWriteConfiguration keeps (host.ts)
    const text = keyWriteBindings() + cvarWriteVariables();
    storageSetSetting(storagePort.configKey(), text);
    status.textContent = "config.cfg " + await udExport("config.cfg", text);
  });

  udEl("h3", "Demos", body);
  const demos = items.filter((i) => i.key.startsWith(DEMO_PREFIX));
  if (demos.length === 0) {
    const hint = unread ? "" : " Record one with the record command.";
    udEl("p", none + hint, body);
  }
  for (const item of demos) {
    const name = item.key.slice(DEMO_PREFIX.length);
    const row = udEl("div", null, body);
    row.className = "ud-row";
    udEl("span", name + " (" + udSize(item.size) + ")", row);
    udRowButton(
      "Play",
      name,
      row,
      () => udCloseAndRun('playdemo "' + name + '"\n'),
    );
    // deno-lint-ignore icaro/unhandled-async -- udExport does not reject
    udRowButton("Export", name, row, async () => {
      let blob: Blob | null;
      try {
        blob = await store!.get(item.key); // items is empty without a store
      } catch (e) {
        status.textContent = "";
        udStorageFailed(status, "Could not export " + name + ".", e);
        return;
      }
      if (blob === null) return;
      status.textContent = name + " " + await udExport(name, blob);
    });
    udRowButton("Remove", name, row, () =>
      udRemove(
        body,
        status,
        "Demos",
        name,
        () => store!.remove(item.key), // items is empty without a store
        "Removed " + name + ".",
      ));
  }

  if (store !== null) {
    try {
      const est = await navigator.storage.estimate();
      udEl(
        "p",
        "Stored on this device: " + udSize(est.usage ?? 0) + " used of " +
          udSize(est.quota ?? 0) + " for this site.",
        body,
      );
    } catch {
      // no estimate
    }
  }
}

/** Opens the Game data panel (the menu_gamedata command). */
function udOpenPanel(): void {
  if (udPanel !== null || typeof document === "undefined") return;

  if (document.getElementById("ud-style") === null) {
    const style = udEl("style", UD_STYLE, document.head);
    style.id = "ud-style";
  }

  // a modal <dialog> where there is showModal, else a dialog by role
  udOpener = document.activeElement;
  const panel = udEl("dialog", null, document.body);
  panel.className = "ud-panel";
  if (typeof panel.showModal !== "function") {
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
  }
  panel.setAttribute("aria-label", "Game data");
  udPanel = panel;
  window.addEventListener("keydown", udKeyGuard, true);
  window.addEventListener("keyup", udKeyGuard, true);

  // keep the game's handlers (keys, touch look, pointer lock) out of it
  for (
    const type of [
      "keydown",
      "keyup",
      "mousedown",
      "mouseup",
      "touchstart",
      "touchmove",
      "touchend",
      "wheel",
      "contextmenu",
    ]
  ) {
    panel.addEventListener(type, (e) => {
      e.stopPropagation();
      if (
        type === "keydown" && e instanceof KeyboardEvent && e.key === "Escape"
      ) {
        e.preventDefault();
        udClose();
      }
    });
  }
  // closed by the browser (Android's back gesture); close comes late, so
  // only for the panel still open. The file input's own cancel, when its picker
  // is dismissed, bubbles here
  const closed = (e: Event) => {
    if (e.target !== panel) return;
    e.preventDefault();
    if (udPanel === panel) udClose();
  };
  panel.addEventListener("cancel", closed);
  panel.addEventListener("close", closed);
  if (typeof panel.showModal === "function") panel.showModal();

  udEl("h2", "Game data", panel);
  udEl(
    "p",
    "Add your own Quake files: pak0.pak and pak1.pak from Quake's id1 " +
      "folder, a mission pack's pak0.pak, or the 2021 rerelease's paks " +
      "(Quake and the mission packs need id1's pak0.pak). For a mod, type " +
      "its folder name first, unless you add the folder as a .zip; it needs " +
      "the registered Quake. A map (.bsp, or a .zip of it) needs no name. " +
      "All are copied into this browser's storage on this device and are never uploaded. " +
      "Saves (.sav), configs (.cfg) and demos (.dem) can be added too.",
    panel,
  );

  // no accept attribute: some phones grey out files whose type they don't know
  const input = udEl("input", null, panel);
  input.type = "file";
  input.multiple = true;
  input.hidden = true;

  const modLabel = udEl("label", "Mod folder name (only for a mod) ", panel);
  const mod = udEl("input", null, modLabel);
  mod.type = "text";
  mod.maxLength = 32;
  mod.autocomplete = "off";
  mod.spellcheck = false;
  mod.setAttribute("autocapitalize", "none");

  const top = udEl("div", null, panel);
  top.className = "ud-row";
  const add = udButton("Add files…", top, () => input.click());
  let controller: AbortController | null = null;
  const cancel = udButton("Cancel", top, () => controller?.abort());
  cancel.hidden = true;
  udButton("Close", top, udClose);

  const status = udEl("div", null, panel);
  status.className = "ud-status";
  status.setAttribute("aria-live", "polite");
  status.id = "ud-status";
  mod.setAttribute("aria-describedby", status.id);
  mod.addEventListener("input", () => mod.removeAttribute("aria-invalid"));
  const body = udEl("div", null, panel);

  // deno-lint-ignore icaro/unhandled-async -- udImport puts failures in its lines
  input.addEventListener("change", async () => {
    const files = [...input.files!]; // a file input always has a FileList
    input.value = "";
    if (files.length === 0) return;
    const name = mod.value.trim();
    const bad = name !== "" && udModName(name) === null;
    mod.setAttribute("aria-invalid", String(bad));
    if (bad) {
      status.textContent = UD_MOD_NAME_RULE;
      mod.focus();
      return;
    }
    controller = new AbortController();
    cancel.hidden = false;
    cancel.focus(); // a disabled button can't keep it
    add.disabled = true;
    status.textContent = "Copying " + files.length +
      (files.length === 1 ? " file…" : " files…");
    const result = await udImport(files, name !== "" ? name : null, {
      signal: controller.signal,
      onProgress: (file, done, total) => {
        const text = udProgress(file, done, total);
        if (status.textContent !== text) status.textContent = text;
      },
    });
    add.disabled = false;
    if (document.activeElement === cancel) add.focus();
    cancel.hidden = true;
    status.textContent = result.lines.join("\n") +
      (result.paks > 0 ? "\nPick a game under Play to start with them." : "");
    void udFill(body, status);
  });

  void udFill(body, status); // it says itself what it could not read
  add.focus();

  // a gamepad moves through the panel, not the menu behind it
  const nav: PadPage<HTMLElement> = {
    root: panel,
    // Remove leaves the focus on a heading (udRefill): go on from there
    controls: () =>
      [...panel.querySelectorAll<HTMLButtonElement>("button, input, h3")]
        .filter((el) =>
          el.tagName === "H3" ?
            el === document.activeElement :
            el.disabled !== true && el.hidden !== true
        ),
    focused: () => document.activeElement,
    focusOn: (el) => {
      // the ring shows even after a click
      panel.className = "ud-panel ud-nav";
      el.focus();
    },
    main: () => add,
    press: (el) => {
      const say = (text: string) => status.textContent = text;
      if (el === mod) say("Type the folder name with a keyboard.");
      else if (el === add) {
        padNeedsPress(add, padUserActive(), say, "choose files");
      } else el.click();
    },
    back: udClose,
  };
  panel.addEventListener("pointerdown", () => panel.className = "ud-panel");
  const pad: PadState = { down: null, armed: 0, polls: 0 };
  padNav.take = (gp) => padAct(padStep(pad, gp), nav);
}

// Leaves the game for the launcher (the main menu's Launcher row); the page
// loads again there. No remote server may run it (no SERVER_OK flag).
function udOpenLauncher(): void {
  if (typeof location === "undefined") return;
  location.href = udLauncherURL(location.pathname, location.search);
}

/** Registers menu_gamedata and menu_launcher (apps/web/src/main.ts, after hostInit). */
export function udInit(): void {
  cmdAddCommand("menu_gamedata", udOpenPanel);
  cmdAddCommand("menu_launcher", udOpenLauncher);
  udOpenStore();
}

/** The userdata driver, for the page's compose.ts. */
export const userdataDriver = {
  keepDemo: udKeepDemo,
  openStore: udOpenStore,
};
