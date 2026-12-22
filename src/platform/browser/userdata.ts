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
// game folder to copy them from. The panel that does it in the game is
// apps/web/src/game_data_panel.ts; the launcher (apps/web/src/launcher.ts) imports
// too.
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
  storageGetStoreOpener,
  storageGetStoreOpenerVersion,
  storageSetSetting,
  type StorageStore,
  type StorageStoreItem,
} from "../ports/storage_port.ts";
import { storagePort } from "../ports/userdata_port.ts";
import { productsGet } from "../ports/products_port.ts";
import { comGameDirIsValid } from "../sys.ts";
import { URLCFG_BASE_DIRS } from "./url_config.ts";
import { MUSIC_HANDLERS } from "./audio/music_formats.ts";
import { UD_LQ_PREFIX } from "../librequake_release.ts";
import {
  type ModFile,
  modInstall,
  type ModInstallOpts,
  modLooseKey,
  modOpenZip,
  modStoredItems,
} from "./mod_install.ts";
import {
  saveDir,
  saveDirOf,
  SAVEGAME_VERSION,
  SAVEGAME_VERSION_KEX,
  saveKey,
} from "../save_names.ts";
import { saveEncode } from "../save_store.ts";

const comAddVirtualFile = (name: string, data: Uint8Array) =>
  storagePort.comAddVirtualFile(name, data);
const comSetUserFiles = (files: Map<string, Blob>) =>
  storagePort.comSetUserFiles(files);
const comSetUserPaks = (paks: Map<string, Blob>) =>
  storagePort.comSetUserPaks(paks);
const conPrintf = (...args: [string, ...unknown[]]) =>
  storagePort.conPrintf(...args);
const cbufAddText = (text: string) => storagePort.cbufAddText(text);

const OPFS_DIR = "icaro-userdata";
const IDB_NAME = "icaro-userdata";
const IDB_STORE = "files";

// Store keys: a pak's is the URL apps/web/src/main.ts would fetch it from (lower case), a
// demo's "demos/<name>.dem"
export const DEMO_PREFIX = "demos/";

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
export function udErrorProp(e: unknown, key: "message" | "name"): unknown {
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
  /** its game directory under static/, or "librequake" (udGames) */
  dir: string;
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
export const UD_DIR_KEY = /^static\/([^/]+)\/(.+)$/;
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
    out.push({ dir: UD_LQ_DIR, ...play.libreQuake });
  }
  if (has("id1/pak0")) {
    const base = has("id1") ? play.baseRegistered : play.baseShareware;
    out.push({ dir: "id1", ...base });
    out.push(...play.missionPacks.filter((pack) => has(pack.dir)));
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
          dir,
          label: Object.hasOwn(play.namedMods, dir) ?
            play.namedMods[dir] :
            "Mod: " + dir,
          query: "?game=" + dir,
        });
      }
    }
  }
  if (!has(play.rerelease.dir)) return out;
  out.push(play.rerelease);
  out.push(...play.rereleaseAddons.filter((addon) => has(addon.dir)));
  return out;
}

/** A game in the store: its files, and how to start it */
export interface UDGame {
  readonly dir: string;
  readonly label: string;
  /** null while the files it needs aren't all here */
  readonly query: string | null;
  readonly items: readonly StorageStoreItem[];
}

const UD_LQ_DIR = "librequake";
// A key's game directory: static/<dir>/, or static/rerelease/<dir>/
const UD_GAME_DIR = /^static\/((?:rerelease\/)?[^/]+)\//;

/**
 * The stored files as the lists show them: the games, what can start first in
 * udPlayOptions' order, and the loose maps that every game finds. Removing a
 * game's items leaves nothing of it. Demos are in neither.
 */
export function udGames(
  items: readonly StorageStoreItem[],
): { games: UDGame[]; maps: StorageStoreItem[] } {
  const maps: StorageStoreItem[] = [];
  const held = new Map<string, StorageStoreItem[]>();
  for (const item of [...items].sort((a, b) => a.key < b.key ? -1 : 1)) {
    if (item.key.startsWith(DEMO_PREFIX)) continue;
    // id1's own paks sit in static/ itself (udPakKey)
    const dir = item.key.startsWith(UD_LQ_DIR + "/") ?
      UD_LQ_DIR :
      UD_GAME_DIR.exec(item.key)?.[1] ?? "id1";
    if (dir === "maps") {
      maps.push(item);
      continue;
    }
    const files = held.get(dir);
    if (files === undefined) held.set(dir, [item]);
    else files.push(item);
  }

  const games: UDGame[] = [];
  for (const option of udPlayOptions(new Set(items.map((i) => i.key)))) {
    games.push({ ...option, items: held.get(option.dir) ?? [] });
    held.delete(option.dir);
  }
  const { play, intro } = productsGet();
  const named = [...play.missionPacks, play.rerelease, ...play.rereleaseAddons];
  for (const [dir, files] of [...held].sort(([a], [b]) => a < b ? -1 : 1)) {
    const label = dir === UD_LQ_DIR ?
      play.libreQuake.label :
      dir === "id1" ?
      intro.titles.defaultGame :
      named.find((g) => g.dir === dir)?.label ??
        (Object.hasOwn(play.namedMods, dir) ? play.namedMods[dir] : dir);
    games.push({ dir, label, query: null, items: files });
  }
  return { games, maps };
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
 * files to game_files.ts, the stored CD tracks to setTracks (cd_audio.ts, which
 * the launcher's chunk leaves out), and adds the stored demos as loose files.
 * Never throws: without storage, or with a store it can't read, the game starts
 * with the server's data. store stands in for the browser's in tests.
 */
export async function udMountPaks(
  setTracks: (tracks: Map<string, Blob>) => void,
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
    setTracks(tracks);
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

/** Why udModName refused a name */
export const UD_MOD_NAME_RULE =
  "A mod's folder name is up to 32 letters, digits, _, - and . (not first, " +
  "last or twice in a row), and not a name " +
  "Icaro uses (such as id1).";
/** How far an import is, in tenths, since a screen reader reads each change. */
export function udProgress(file: string, done: number, total: number): string {
  return "Adding " + file + ": " +
    (total > 0 ? Math.floor(done / total * 10) * 10 : 100) + "%";
}
/** The userdata driver, for the page's compose.ts. */
export const userdataDriver = {
  keepDemo: udKeepDemo,
  openStore: udOpenStore,
};
