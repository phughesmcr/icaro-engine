/// <reference lib="dom" />
/// <reference lib="dom.asynciterable" />
// Origin: Icaro
// Bring your own data (web-only, no C source). A player's own copy of Quake
// (id1's pak0.pak and pak1.pak), a mission pack or the 2021 rerelease is
// copied from a file picker into this browser's storage, on this device only,
// and mounted at the next start in place of the URL the game would fetch (see
// COM_SetUserPaks in pak.ts). id's data must never be hosted (the site serves
// LibreQuake alone), so this is the only way to play it from the public site,
// and on a phone, which has no static/ folder to copy files into. Saves,
// configs and demos can be exported and imported too, since a phone has no
// game folder to copy them from.
//
// A mod's pak holds nothing that names its game directory, so the player types
// the mod's folder name, and its paks are kept as static/<folder>/pakN.pak,
// where ?game=<folder> looks for them.
//
// Storage is the origin private file system (OPFS) where the browser can
// write a file there from the page (FileSystemFileHandle.createWritable), else
// IndexedDB, which keeps a Blob without reading it into memory. Either way a
// pak is read back through Blob.slice. Nothing here touches window, document
// or navigator at import time: the server and the tests import pak.ts and
// cl_demo.ts, which import this.
//
// LibreQuake, the game's standard content (src/platform/browser/librequake.ts),
// is kept in the
// same store: its files under the URLs ?base=librequake fetches
// (static/librequake/id1/...), mounted only once its manifest is stored.

import {
  Storage_GetSetting,
  Storage_GetStoreOpener,
  Storage_GetStoreOpenerVersion,
  Storage_ListSettingKeys,
  Storage_SetSetting,
  type StorageStore,
  type StorageStoreItem,
} from "../storage_port.ts";
import { storage_port, STORAGE_RegisterUserdata } from "../userdata_port.ts";
import { key_menu } from "../input_port.ts";
import { COM_GameDirIsValid } from "../sys.ts";
import { CDAudio_SetStoredTracks, MUSIC_HANDLERS } from "./cd_audio.ts";
import { UD_LQ_PREFIX } from "../librequake_release.ts";

const COM_AddVirtualFile = (name: string, data: Uint8Array) =>
  storage_port.comAddVirtualFile(name, data);
const COM_SetUserFiles = (files: Map<string, Blob>) =>
  storage_port.comSetUserFiles(files);
const COM_SetUserPaks = (paks: Map<string, Blob>) =>
  storage_port.comSetUserPaks(paks);
const Con_Printf = (...args: [string, ...unknown[]]) =>
  storage_port.conPrintf(...args);
const Cbuf_AddText = (text: string) => storage_port.cbufAddText(text);
const Cmd_AddCommand = (name: string, fn: () => void) =>
  storage_port.cmdAddCommand(name, fn);
const Key_WriteBindings = () => storage_port.keyWriteBindings();
const Cvar_WriteVariables = () => storage_port.cvarWriteVariables();

// localStorage keys of host_cmd.ts (saves)
const SAVE_STORAGE_PREFIX = "quake_save_";
const SAVEGAME_VERSION = "5"; // host_cmd.ts

const OPFS_DIR = "icaro-userdata";
const IDB_NAME = "icaro-userdata";
const IDB_STORE = "files";

// Store keys: a pak's is the URL src/app/main.ts would fetch it from (lower case), a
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
 * Intro_Decide): "icaro", "librequake" or "id1". Set only by a click.
 */
export const UD_CHOICE_KEY = "icaro_content";

/**
 * `e?.[key]` as JavaScript reads it from a caught value (a catch variable is
 * `unknown`): undefined for null, undefined and primitives.
 */
export function UD_ErrorField(e: unknown, key: "message" | "name"): unknown {
  return (typeof e === "object" && e !== null) || typeof e === "function" ?
    Reflect.get(e, key) :
    undefined;
}

/**
 * `e[key]` as JavaScript reads it from a caught value: null and undefined
 * throw the TypeError the plain read would.
 */
export function UD_ErrorProp(e: unknown, key: "message" | "name"): unknown {
  if (e === null || e === undefined) {
    throw new TypeError(
      "Cannot read properties of " + e + " (reading '" + key + "')",
    );
  }
  return UD_ErrorField(e, key);
}

/** What UD_ClassifyPak makes of a pak */
export interface UD_PakClass {
  /** the game directory under static/ ("id1/pak0" for id1's pak0.pak) */
  dir: string;
  label: string;
}

/** A game UD_PlayOptions offers */
export interface UD_PlayOption {
  label: string;
  /** the query string src/app/main.ts starts it with */
  query: string;
}

/** Remembers the content a person picked; storage refused is no error. */
export function UD_RememberChoice(base: string): void {
  Storage_SetSetting(UD_CHOICE_KEY, base);
}

// CD tracks (music/trackNN.<ext>) among stored loose files
const UD_TRACK_FILE = /\/music\/track\d{2,}\.([a-z0-9]+)$/;

/** Whether a stored file is a CD track in a format the game plays. */
function UD_IsTrack(key: string): boolean {
  const ext = UD_TRACK_FILE.exec(key)?.[1];
  return MUSIC_HANDLERS.some((h) => h.ext === ext);
}

/**
 * What a pak is, from the names in its directory (a Set of lower-case names):
 * { dir, label } where dir is the game directory under static/ ("id1" for
 * id1's pak1.pak and "id1/pak0" for id1's pak0.pak, both of which sit in
 * static/ itself), or null for a pak this can't place.
 * Every 2021 rerelease pak has a bots/ directory and no original pak does.
 * Order matters: the rogue pak has ctf1.bsp too.
 */
export function UD_ClassifyPak(names: ReadonlySet<string>): UD_PakClass | null {
  let rerelease = false;
  for (const n of names) {
    if (n.startsWith("bots/")) {
      rerelease = true;
      break;
    }
  }

  const has = (n: string) => names.has(n);
  if (has("mapdb.json")) {
    return { dir: "rerelease/id1", label: "Quake (2021 rerelease)" };
  }
  if (has("maps/hip1m1.bsp")) {
    return rerelease ?
      { dir: "rerelease/hipnotic", label: "Scourge of Armagon (rerelease)" } :
      { dir: "hipnotic", label: "Scourge of Armagon" };
  }
  if (has("maps/r1m1.bsp")) {
    return rerelease ?
      { dir: "rerelease/rogue", label: "Dissolution of Eternity (rerelease)" } :
      { dir: "rogue", label: "Dissolution of Eternity" };
  }
  if (!rerelease) {
    if (has("maps/e2m1.bsp") && !has("progs.dat")) {
      return { dir: "id1", label: "Quake (registered)" };
    }
    // id1's pak0.pak, the shareware episode's pak (LibreQuake has lq_ maps)
    if (has("progs.dat") && has("maps/e1m1.bsp")) {
      return { dir: "id1/pak0", label: "Quake (pak0.pak)" };
    }
    return null;
  }
  if (has("maps/e5m1.bsp")) {
    return { dir: "rerelease/dopa", label: "Dimension of the Past" };
  }
  if (has("mg-dawn.nfo")) {
    return { dir: "rerelease/mg3", label: "Dimension of the Doomed" };
  }
  if (has("maps/horde1.bsp")) {
    return { dir: "rerelease/mg1", label: "Dimension of the Machine" };
  }
  if (has("maps/ctf1.bsp")) {
    return { dir: "rerelease/ctf", label: "Capture the Flag (rerelease)" };
  }
  return null;
}

/** The store key, and so the URL src/app/main.ts fetches, of a pak in dir. */
export function UD_PakKey(dir: string): string {
  if (dir === "id1/pak0") return "static/pak0.pak";
  const name = dir === "id1" ? "pak1.pak" : "pak0.pak";
  return "static/" + (dir === "id1" ? "" : dir + "/") + name;
}

/**
 * The names in a pak's directory, read from a Blob without reading the rest,
 * as a Set of lower-case names; null when the Blob is not a pak.
 */
export async function UD_ReadPakNames(blob: Blob): Promise<Set<string> | null> {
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
 * are, or null when it can't be a game directory (COM_GameDirIsValid).
 */
export function UD_ModName(name: string): string | null {
  const dir = name.trim().toLowerCase();
  return COM_GameDirIsValid(dir) ? dir : null;
}

// A mod's first pak among the stored keys: static/<dir>/pak0.pak
const UD_MOD_KEY = /^static\/([^/]+)\/pak0\.pak$/;
// The name COM_AddPakSequence loads a mod's pak under
const UD_PAK_NAME = /^pak(0|[1-9]\d?)\.pak$/;
// the mission packs UD_PlayOptions names itself
const UD_MISSION_DIRS = new Set(["hipnotic", "rogue"]);

/**
 * The games a set of stored keys can start, each { label, query } with the
 * query string for src/app/main.ts. A rerelease add-on needs the rerelease's id1.
 * id's own data is ?base=id1, since a launch without ?base plays the content
 * the intro last started (src/platform/browser/intro.ts). Quake and the mission
 * packs need
 * id1's pak0.pak (every mission pack loads id1 under its own files), so
 * without it only LibreQuake and the rerelease are offered. A mod is offered
 * with the registered game (pak0.pak and pak1.pak) alone: the shareware game
 * stops on modified content (common.c COM_CheckRegistered).
 */
export function UD_PlayOptions(keys: ReadonlySet<string>): UD_PlayOption[] {
  const has = (dir: string) => keys.has(UD_PakKey(dir));
  const out: UD_PlayOption[] = [];
  if (keys.has(UD_LQ_MANIFEST)) {
    out.push({ label: "LibreQuake", query: "?base=librequake" });
  }
  if (has("id1/pak0")) {
    out.push({
      label: has("id1") ? "Quake (registered)" : "Quake (shareware)",
      query: "?base=id1",
    });
    if (has("hipnotic")) {
      out.push({ label: "Scourge of Armagon", query: "?game=hipnotic" });
    }
    if (has("rogue")) {
      out.push({ label: "Dissolution of Eternity", query: "?game=rogue" });
    }
    if (has("id1")) {
      for (const key of [...keys].sort()) {
        const dir = UD_MOD_KEY.exec(key)?.[1];
        if (
          dir === undefined || UD_MISSION_DIRS.has(dir) ||
          UD_ModName(dir) !== dir
        ) continue;
        out.push({
          label: dir === "quoth" ? "Quoth" : "Mod: " + dir,
          query: "?game=" + dir,
        });
      }
    }
  }
  if (!has("rerelease/id1")) return out;
  out.push({ label: "Quake (2021 rerelease)", query: "?base=rerelease" });
  const addons: [string, string][] = [
    ["hipnotic", "Scourge of Armagon (rerelease)"],
    ["rogue", "Dissolution of Eternity (rerelease)"],
    ["mg1", "Dimension of the Machine"],
    ["mg3", "Dimension of the Doomed"],
    ["dopa", "Dimension of the Past"],
    ["ctf", "Capture the Flag (rerelease)"],
  ];
  for (const [game, label] of addons) {
    if (has("rerelease/" + game)) {
      out.push({ label: label, query: "?base=rerelease&game=" + game });
    }
  }
  return out;
}

/**
 * The page's address for a UD_PlayOptions query, keeping the other parameters
 * (lobby, quality...) but the content's own and ?launcher=1, which would show
 * the launcher again.
 */
export function UD_LaunchURL(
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
  "transport",
  "listen",
];

/**
 * The launcher's address from a running page: ?launcher=1 without the
 * parameters that name content or a connection, so that it shows every card.
 */
export function UD_LauncherURL(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  for (const name of UD_LAUNCH_PARAMS) params.delete(name);
  params.set("launcher", "1");
  return pathname + "?" + params.toString();
}

/**
 * The slot name a .sav file imports to (its base name), or null when the
 * name can't be a slot or the text isn't a version 5 save.
 */
export function UD_SaveSlot(filename: string, text: string): string | null {
  const m = /^([A-Za-z0-9_-]{1,32})\.sav$/i.exec(filename);
  if (m === null) return null;
  const first = text.split("\n", 1)[0].trim();
  if (first !== SAVEGAME_VERSION) return null;
  return m[1];
}

/** A demo's file name, made safe for a playdemo command line. */
export function UD_DemoName(filename: string): string {
  // split returns at least one piece, so pop has one to give
  const base = filename.split(/[\\/]/).pop()!.toLowerCase();
  const safe = base.replace(/[^a-z0-9_.-]/g, "_");
  return safe.endsWith(".dem") ? safe : safe + ".dem";
}

// OPFS store, or null when this browser can't write a file from the page
async function UD_OpenOpfs(): Promise<StorageStore | null> {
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
    remove: (key: string) => dir.removeEntry(fname(key)).catch(() => {}),
  };
}

function UD_Request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// IndexedDB store, or null without IndexedDB
async function UD_OpenIdb(): Promise<StorageStore | null> {
  const idb = globalThis.indexedDB;
  if (idb === undefined || idb === null) return null;
  const open = idb.open(IDB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(IDB_STORE);
  const db = await UD_Request(open);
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
      (await UD_Request(store("readonly").get(key))) ?? null,
    put: async (key: string, blob: Blob) => {
      await UD_Request(store("readwrite").put(blob, key));
    },
    remove: async (key: string) => {
      await UD_Request(store("readwrite").delete(key));
    },
  };
}

let ud_store: StorageStore | null = null; // the open store, once UD_OpenStore has run
let ud_storePromise: Promise<StorageStore | null> | null = null;
let ud_storeVersion = -1;

/** Opens the store (custom host store, OPFS, else IndexedDB); resolves to null without one. */
export function UD_OpenStore(): Promise<StorageStore | null> {
  const version = Storage_GetStoreOpenerVersion();
  if (ud_storePromise === null || ud_storeVersion !== version) {
    ud_storeVersion = version;
    const customOpener = Storage_GetStoreOpener();
    const openers: (() => Promise<StorageStore | null>)[] =
      customOpener !== null ?
        [customOpener, UD_OpenOpfs, UD_OpenIdb] :
        [UD_OpenOpfs, UD_OpenIdb];
    ud_storePromise = (async () => {
      for (const open of openers) {
        try {
          const store = await open();
          if (store !== null) return store;
        } catch (e) {
          Con_Printf("Game data: %s\n", UD_ErrorProp(e, "message"));
        }
      }
      return null;
    })().then((store) => {
      ud_store = store;
      return store;
    });
  }
  return ud_storePromise;
}

/**
 * Called by src/app/main.ts before the paks load: hands the stored paks and loose
 * files to pak.ts, the stored CD tracks to cd_audio.ts, and adds the stored
 * demos as loose files. Never throws: without storage, or with a store it
 * can't read, the game starts with the server's data. store stands in for
 * the browser's in tests.
 */
export async function UD_MountPaks(
  store: StorageStore | null | undefined = undefined,
): Promise<void> {
  try {
    if (store === undefined) store = await UD_OpenStore();
    if (store === null) return;
    const items = await store.list();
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
        COM_AddVirtualFile(
          key.slice(DEMO_PREFIX.length),
          new Uint8Array(await blob.arrayBuffer()),
        );
      } else if (key.startsWith("static/") && key.endsWith(".pak")) {
        paks.set(key, blob);
        if (isLq === false) own++;
      } else if (UD_IsTrack(key)) {
        tracks.set(key, blob);
      } else if (key.startsWith("static/")) {
        files.set(key, blob);
      }
    }
    COM_SetUserPaks(paks);
    COM_SetUserFiles(files);
    CDAudio_SetStoredTracks(tracks);
    if (own > 0) {
      Con_Printf("%d pak(s) of your own in %s\n", own, store.kind);
    }
    if (lq) Con_Printf("LibreQuake in %s\n", store.kind);
  } catch (e) {
    Con_Printf(
      "Couldn't read your game data: %s\n",
      UD_ErrorProp(e, "message"),
    );
  }
}

/**
 * Keeps a recorded demo (CL_Stop_f): as a loose file in memory, so playdemo
 * finds it while the game runs, and in the store, if there is one, for the
 * next start. The headless host has no store.
 */
export function UD_KeepDemo(
  name: string,
  data: Uint8Array<ArrayBuffer>,
): void {
  // stored under a name safe to quote (which the panel's Play uses), and
  // found now under the recorded one too
  const demo = UD_DemoName(name);
  COM_AddVirtualFile(name, data);
  COM_AddVirtualFile(demo, data);
  if (ud_store === null) return;
  ud_store.put(DEMO_PREFIX + demo, new Blob([data])).catch((e: Error) =>
    Con_Printf("Couldn't keep %s: %s\n", demo, e.message)
  );
}

// Free space the browser will give this origin, or Infinity if it won't say
async function UD_FreeSpace(): Promise<number> {
  try {
    const est = await navigator.storage.estimate();
    if (typeof est.quota !== "number") return Infinity;
    return est.quota - (est.usage ?? 0);
  } catch {
    return Infinity;
  }
}

/**
 * Imports files a player picked: paks into the store (by what they hold, not
 * their names, since every mission pack is a pak0.pak), .sav files into the
 * save slots, .cfg files run as console commands, and .dem files kept as
 * demos. With a mod's folder name (UD_ModName), every pak goes into that
 * folder instead, whatever it holds: a file named pakN.pak keeps its number,
 * any other name is its pak0.pak. Returns one line per file saying what
 * happened (and for a mod, what it still needs), and how many paks were added
 * (which needs a restart).
 */
export async function UD_Import(
  files: Iterable<File>,
  mod: string | null = null,
): Promise<{ lines: string[]; paks: number }> {
  const dir = mod !== null ? UD_ModName(mod) : null;
  if (mod !== null && dir === null) {
    return { lines: [mod + ": not a mod's folder name"], paks: 0 };
  }
  // the mod's paks this call has written, so two files can't share one
  const modPaks = new Set<string>();
  const store = await UD_OpenStore();
  // what is stored already, so a line can say a pak took another's place
  const stored = new Set<string>();
  try {
    for (const item of await store?.list() ?? []) stored.add(item.key);
  } catch {
    // can't list: the lines don't say
  }
  const lines: string[] = [];
  let paks = 0;
  for (const file of files) {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith(".sav")) {
        const text = await file.text();
        const slot = UD_SaveSlot(file.name, text);
        if (slot === null) {
          lines.push(file.name + ": not a Quake save");
          continue;
        }
        if (Storage_SetSetting(SAVE_STORAGE_PREFIX + slot, text) === false) {
          throw new Error("storage unavailable or full");
        }
        lines.push(file.name + ": saved to slot " + slot);
        continue;
      }
      if (lower.endsWith(".cfg")) {
        Cbuf_AddText("\n" + await file.text() + "\n");
        lines.push(file.name + ": run");
        continue;
      }
      if (lower.endsWith(".dem")) {
        const demo = UD_DemoName(file.name);
        const data = new Uint8Array(await file.arrayBuffer());
        COM_AddVirtualFile(demo, data);
        if (store !== null) await store.put(DEMO_PREFIX + demo, file);
        lines.push(file.name + ": demo " + demo);
        continue;
      }

      const names = await UD_ReadPakNames(file);
      if (names === null) {
        lines.push(file.name + ": not a pak, save, config or demo");
        continue;
      }
      let what: { key: string; label: string };
      if (dir !== null) {
        const pak = UD_PAK_NAME.test(lower) ? lower : "pak0.pak";
        if (modPaks.has(pak)) {
          lines.push(
            file.name + ": " + pak + " was already added; name it pak1.pak",
          );
          continue;
        }
        what = {
          key: "static/" + dir + "/" + pak,
          label: "mod " + dir + " (" + pak + ")",
        };
      } else {
        const found = UD_ClassifyPak(names);
        if (found === null) {
          lines.push(
            file.name + ": a pak this can't place. For a mod, give its " +
              "folder name and add it again",
          );
          continue;
        }
        what = { key: UD_PakKey(found.dir), label: found.label };
      }
      if (store === null) {
        lines.push(file.name + ": this browser has no storage for it");
        continue;
      }
      if (file.size > await UD_FreeSpace()) {
        lines.push(file.name + ": not enough storage space");
        continue;
      }
      await store.put(what.key, file);
      if (dir !== null) {
        modPaks.add(what.key.slice(what.key.lastIndexOf("/") + 1));
      }
      paks++;
      lines.push(
        file.name + ": " + what.label +
          (stored.has(what.key) ? ", replacing the one stored" : ""),
      );
      stored.add(what.key);
    } catch (e) {
      lines.push(file.name + ": " + UD_ErrorProp(e, "message"));
    }
  }

  if (dir !== null && paks > 0 && store !== null) {
    try {
      const keys = new Set((await store.list()).map((i) => i.key));
      if (keys.has(UD_PakKey(dir)) === false) {
        lines.push("Mod " + dir + " needs a pak0.pak too.");
      }
      // not mission packs: they are listed with pak0.pak alone, as before
      if (
        UD_MISSION_DIRS.has(dir) === false &&
        keys.has("static/pak1.pak") === false
      ) {
        lines.push(
          "A mod needs the registered Quake: id1's pak0.pak and pak1.pak.",
        );
      }
    } catch {
      // can't list: nothing to add
    }
  }

  if (paks > 0) {
    // the same request host_cmd.ts makes after the first save
    navigator.storage?.persist?.().catch(() => {});
  }
  return { lines: lines, paks: paks };
}

/**
 * Hands a file to the player: the share sheet where the browser can share
 * that file (phones), else a download. Returns how.
 */
export async function UD_Export(
  name: string,
  data: BlobPart,
): Promise<string> {
  const file = new File([data], name, { type: "application/octet-stream" });
  if (navigator.canShare?.({ files: [file] }) === true) {
    try {
      await navigator.share({ files: [file] });
      return "shared";
    } catch (e) {
      if (UD_ErrorProp(e, "name") === "AbortError") return "cancelled";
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

/** Why UD_ModName refused a name */
export const UD_MOD_NAME_RULE =
  "A mod's folder name is up to 32 letters, digits, _ and -, and not a name " +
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
`;

let ud_panel: HTMLDialogElement | null = null;
let ud_opener: Element | null = null; // focused when the panel opened

function UD_El<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string | null,
  parent: Node | null,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (text !== null) el.textContent = text;
  if (parent !== null) parent.appendChild(el);
  return el;
}

function UD_Button(
  text: string,
  parent: Node,
  onClick: () => void,
): HTMLButtonElement {
  const b = UD_El("button", text, parent);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

// A row's button, named for its row as well as its visible word
function UD_RowButton(
  text: string,
  item: string,
  parent: Node,
  onClick: () => void,
): void {
  UD_Button(text, parent, onClick).setAttribute(
    "aria-label",
    text + " " + item,
  );
}

// A Remove button goes with its row: the focus moves to the section's heading
async function UD_Refill(
  body: HTMLElement,
  status: HTMLElement,
  section: string,
): Promise<void> {
  await UD_Fill(body, status);
  const headings = [...body.querySelectorAll("h3")];
  const heading = headings.find((h) => h.textContent === section) ??
    headings[0];
  if (heading === undefined) return;
  heading.tabIndex = -1;
  heading.focus();
}

function UD_Size(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

// While the panel is open, keys aimed anywhere else (focus falls to <body>
// when a clicked button is rebuilt) go no further than the window: the
// game's handlers are on document. Escape closes the panel from anywhere.
function UD_KeyGuard(e: KeyboardEvent): void {
  const target = e.target;
  if (
    ud_panel === null || (target instanceof Node && ud_panel.contains(target))
  ) return;
  e.stopPropagation();
  if (e.type === "keydown" && e.key === "Escape") UD_Close();
}

function UD_Close(): void {
  if (ud_panel === null) return;
  const panel = ud_panel;
  ud_panel = null;
  if (typeof panel.close === "function") panel.close();
  panel.remove();
  if (ud_opener instanceof HTMLElement && ud_opener.isConnected) {
    ud_opener.focus();
  }
  ud_opener = null;
  window.removeEventListener("keydown", UD_KeyGuard, true);
  window.removeEventListener("keyup", UD_KeyGuard, true);
}

// Closes the panel and the menu behind it, for a command that starts play
function UD_CloseAndRun(text: string): void {
  UD_Close();
  if (storage_port.getKeyDest() === key_menu) Cbuf_AddText("togglemenu\n");
  Cbuf_AddText(text);
}

async function UD_Fill(body: HTMLElement, status: HTMLElement): Promise<void> {
  body.replaceChildren();
  const store = await UD_OpenStore();
  const items = store !== null ? await store.list() : [];
  items.sort((a, b) => a.key < b.key ? -1 : 1);
  const keys = new Set(items.map((i) => i.key));

  const isLq = (key: string) =>
    key.startsWith(UD_LQ_PREFIX) || key.startsWith("librequake/");
  const lqItems = items.filter((i) => isLq(i.key));
  if (lqItems.length > 0) {
    UD_El("h3", "LibreQuake", body);
    const row = UD_El("div", null, body);
    row.className = "ud-row";
    const bytes = lqItems.reduce((n, i) => n + i.size, 0);
    UD_El(
      "span",
      (keys.has(UD_LQ_MANIFEST) ? "Installed" : "Part downloaded") + " (" +
        UD_Size(bytes) + ")",
      row,
    );
    UD_RowButton("Remove", "LibreQuake", row, async () => {
      // the manifest first, so a removal cut short leaves nothing mounted
      // items is empty without a store
      await store!.remove(UD_LQ_MANIFEST);
      for (const item of lqItems) await store!.remove(item.key);
      status.textContent = "Removed LibreQuake. Restart the game to stop " +
        "using it.";
      UD_Refill(body, status, "LibreQuake");
    });
  }

  UD_El("h3", "Your paks", body);
  const paks = items.filter((i) =>
    !i.key.startsWith(DEMO_PREFIX) && !isLq(i.key)
  );
  if (store === null) {
    UD_El("p", "This browser has no storage for game data.", body);
  } else if (paks.length === 0) {
    UD_El("p", "None yet.", body);
  }
  for (const item of paks) {
    const row = UD_El("div", null, body);
    row.className = "ud-row";
    UD_El("span", item.key.slice(7) + " (" + UD_Size(item.size) + ")", row);
    UD_RowButton("Remove", item.key.slice(7), row, async () => {
      await store!.remove(item.key); // items is empty without a store
      status.textContent = "Removed " + item.key.slice(7) +
        ". Restart the game to stop using it.";
      UD_Refill(body, status, "Your paks");
    });
  }

  UD_El("h3", "Play", body);
  UD_El("p", "Restarts the game with these paks.", body);
  const play = UD_El("div", null, body);
  play.className = "ud-row";
  for (const opt of UD_PlayOptions(keys)) {
    UD_Button(opt.label, play, () => {
      // a plain launch plays this from now on (src/platform/browser/intro.ts)
      const base = new URLSearchParams(opt.query).get("base");
      if (base === "librequake" || base === "id1") UD_RememberChoice(base);
      location.href = UD_LaunchURL(
        location.pathname,
        location.search,
        opt.query,
      );
    });
  }

  UD_El("h3", "Saves", body);
  const saves = Storage_ListSettingKeys().filter((k) =>
    k.startsWith(SAVE_STORAGE_PREFIX)
  );
  saves.sort();
  if (saves.length === 0) UD_El("p", "None yet.", body);
  for (const k of saves) {
    const slot = k.slice(SAVE_STORAGE_PREFIX.length);
    const row = UD_El("div", null, body);
    row.className = "ud-row";
    UD_El("span", slot + ".sav", row);
    UD_RowButton("Export", slot + ".sav", row, async () => {
      const text = Storage_GetSetting(k);
      if (text === null) return;
      status.textContent = slot + ".sav " +
        await UD_Export(slot + ".sav", text);
    });
  }

  UD_El("h3", "Config", body);
  UD_Button("Export config.cfg", body, async () => {
    // what Host_WriteConfiguration keeps (host.ts)
    const text = Key_WriteBindings() + Cvar_WriteVariables();
    Storage_SetSetting(storage_port.configKey(), text);
    status.textContent = "config.cfg " + await UD_Export("config.cfg", text);
  });

  UD_El("h3", "Demos", body);
  const demos = items.filter((i) => i.key.startsWith(DEMO_PREFIX));
  if (demos.length === 0) {
    UD_El("p", "None yet. Record one with the record command.", body);
  }
  for (const item of demos) {
    const name = item.key.slice(DEMO_PREFIX.length);
    const row = UD_El("div", null, body);
    row.className = "ud-row";
    UD_El("span", name + " (" + UD_Size(item.size) + ")", row);
    UD_RowButton(
      "Play",
      name,
      row,
      () => UD_CloseAndRun('playdemo "' + name + '"\n'),
    );
    UD_RowButton("Export", name, row, async () => {
      const blob = await store!.get(item.key); // items is empty without a store
      if (blob === null) return;
      status.textContent = name + " " + await UD_Export(name, blob);
    });
    UD_RowButton("Remove", name, row, async () => {
      await store!.remove(item.key); // items is empty without a store
      UD_Refill(body, status, "Demos");
    });
  }

  if (store !== null) {
    try {
      const est = await navigator.storage.estimate();
      UD_El(
        "p",
        "Stored on this device: " + UD_Size(est.usage ?? 0) + " used of " +
          UD_Size(est.quota ?? 0) + " for this site.",
        body,
      );
    } catch {
      // no estimate
    }
  }
}

/** Opens the Game data panel (the menu_gamedata command). */
export function UD_OpenPanel(): void {
  if (ud_panel !== null || typeof document === "undefined") return;

  if (document.getElementById("ud-style") === null) {
    const style = UD_El("style", UD_STYLE, document.head);
    style.id = "ud-style";
  }

  // a modal <dialog> where there is showModal, else a dialog by role
  ud_opener = document.activeElement;
  const panel = UD_El("dialog", null, document.body);
  panel.className = "ud-panel";
  if (typeof panel.showModal !== "function") {
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
  }
  panel.setAttribute("aria-label", "Game data");
  ud_panel = panel;
  window.addEventListener("keydown", UD_KeyGuard, true);
  window.addEventListener("keyup", UD_KeyGuard, true);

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
        UD_Close();
      }
    });
  }
  // closed by the browser (Android's back gesture); close comes late, so
  // only for the panel still open
  const closed = (e: Event) => {
    e.preventDefault();
    if (ud_panel === panel) UD_Close();
  };
  panel.addEventListener("cancel", closed);
  panel.addEventListener("close", closed);
  if (typeof panel.showModal === "function") panel.showModal();

  UD_El("h2", "Game data", panel);
  UD_El(
    "p",
    "Add your own Quake files: pak0.pak and pak1.pak from Quake's id1 " +
      "folder, a mission pack's pak0.pak, or the 2021 rerelease's paks " +
      "(Quake and the mission packs need id1's pak0.pak). For a mod, type " +
      "its folder name first; it needs the registered Quake. All are copied " +
      "into this browser's storage on this device and are never uploaded. " +
      "Saves (.sav), configs (.cfg) and demos (.dem) can be added too.",
    panel,
  );

  // no accept attribute: some phones grey out files whose type they don't know
  const input = UD_El("input", null, panel);
  input.type = "file";
  input.multiple = true;
  input.hidden = true;

  const modLabel = UD_El("label", "Mod folder name (only for a mod) ", panel);
  const mod = UD_El("input", null, modLabel);
  mod.type = "text";
  mod.maxLength = 32;
  mod.autocomplete = "off";
  mod.spellcheck = false;
  mod.setAttribute("autocapitalize", "none");

  const top = UD_El("div", null, panel);
  top.className = "ud-row";
  const add = UD_Button("Add files…", top, () => input.click());
  UD_Button("Close", top, UD_Close);

  const status = UD_El("div", null, panel);
  status.className = "ud-status";
  status.setAttribute("aria-live", "polite");
  status.id = "ud-status";
  mod.setAttribute("aria-describedby", status.id);
  mod.addEventListener("input", () => mod.removeAttribute("aria-invalid"));
  const body = UD_El("div", null, panel);

  input.addEventListener("change", async () => {
    const files = [...input.files!]; // a file input always has a FileList
    input.value = "";
    if (files.length === 0) return;
    const name = mod.value.trim();
    const bad = name !== "" && UD_ModName(name) === null;
    mod.setAttribute("aria-invalid", String(bad));
    if (bad) {
      status.textContent = UD_MOD_NAME_RULE;
      mod.focus();
      return;
    }
    add.disabled = true;
    status.textContent = "Copying " + files.length +
      (files.length === 1 ? " file…" : " files…");
    const result = await UD_Import(files, name !== "" ? name : null);
    add.disabled = false;
    status.textContent = result.lines.join("\n") +
      (result.paks > 0 ? "\nPick a game under Play to start with them." : "");
    UD_Fill(body, status);
  });

  UD_Fill(body, status);
  add.focus();
}

// Leaves the game for the launcher (the main menu's Launcher row); the page
// loads again there. No remote server may run it (no SERVER_OK flag).
function UD_OpenLauncher(): void {
  if (typeof location === "undefined") return;
  location.href = UD_LauncherURL(location.pathname, location.search);
}

/** Registers menu_gamedata and menu_launcher (src/app/main.ts, after Host_Init). */
export function UD_Init(): void {
  Cmd_AddCommand("menu_gamedata", UD_OpenPanel);
  Cmd_AddCommand("menu_launcher", UD_OpenLauncher);
  UD_OpenStore();
}

STORAGE_RegisterUserdata({
  keepDemo: UD_KeepDemo,
  openStore: UD_OpenStore,
});
