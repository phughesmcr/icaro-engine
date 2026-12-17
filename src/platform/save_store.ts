// Origin: Icaro
// The stored form of a save, and storing one, making room when browser storage
// is full. The page keeps the saves its server's Worker writes
// (host/server_worker_link.ts), and only the page's storage can be full, so it
// makes the room; a server with no page (server/commands/save.ts) makes its own.

import { deflateSync, inflateSync } from "fflate";
import {
  storageGetSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  storageSetSetting,
} from "./ports/storage_port.ts";
import { AUTOSAVE_DIR, SAVE_STORAGE_PREFIX } from "./save_names.ts";

/** What saveStore did: whether the save is stored, and the saves it removed */
export interface SaveStored {
  readonly stored: boolean;
  readonly pruned: readonly string[];
}

// A save is stored with its first lines as text (version, comment, and a
// rerelease save's game directory), so the menu reads them without inflating,
// and the rest deflated. A large mod map's save is millions of characters, and
// Chromium holds about 5 million per origin.
const SAVE_TEXT_LINES = 3;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Where the deflated part starts, or -1 if text has too few lines */
function saveRestStart(text: string): number {
  let at = 0;
  for (let i = 0; i < SAVE_TEXT_LINES; i++) {
    const end = text.indexOf("\n", at);
    if (end === -1) return -1;
    at = end + 1;
  }
  return at;
}

// 15 bits to a UTF-16 unit: browsers count the quota in units (or bytes), and
// no 15-bit unit is a surrogate, which a store need not keep
function savePack(bytes: Uint8Array): string {
  const units = new Uint16Array(Math.ceil(bytes.length * 8 / 15));
  let held = 0;
  let bits = 0;
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    held |= bytes[i]! << bits;
    bits += 8;
    if (bits >= 15) {
      units[count++] = held & 0x7fff;
      held >>>= 15;
      bits -= 15;
    }
  }
  if (bits > 0) units[count] = held;
  let out = "";
  // in slices: an argument list has a limit
  for (let i = 0; i < units.length; i += 0x8000) {
    out += String.fromCharCode(...units.subarray(i, i + 0x8000));
  }
  return out;
}

// May return one zero byte more than was packed, which inflate ignores
function saveUnpack(text: string, from: number): Uint8Array {
  const bytes = new Uint8Array(Math.floor((text.length - from) * 15 / 8));
  let held = 0;
  let bits = 0;
  let count = 0;
  for (let i = from; i < text.length; i++) {
    held |= (text.charCodeAt(i) & 0x7fff) << bits;
    bits += 15;
    while (bits >= 8) {
      bytes[count++] = held & 0xff;
      held >>>= 8;
      bits -= 8;
    }
  }
  return bytes;
}

/** A .sav file's text in the form a save slot holds */
export function saveEncode(text: string): string {
  const at = saveRestStart(text);
  if (at === -1) return text; // not a save: load says so
  const rest = deflateSync(encoder.encode(text.slice(at)));
  return text.slice(0, at) + savePack(rest);
}

/**
 * A save slot's .sav text, or null if it can't be inflated. Deflate has no
 * checksum, so not all damage is caught.
 */
export function saveDecode(stored: string): string | null {
  const at = saveRestStart(stored);
  if (at === -1) return stored;
  if (at === stored.length) return null; // inflate takes an empty stream
  try {
    const rest = inflateSync(saveUnpack(stored, at));
    return stored.slice(0, at) + decoder.decode(rest);
  } catch {
    return null;
  }
}

// Deviation: browser storage holds about 5 million characters and a large map's
// save is over 100,000 even deflated, so only one autosave/ save is kept, where
// Ironwail keeps one per map
/**
 * Removes every autosave/ save but keep's (not the "autosave" slot), and
 * returns the names it removed.
 */
export function savePruneAutosaves(keep: string): string[] {
  const prefix = SAVE_STORAGE_PREFIX + AUTOSAVE_DIR;
  const pruned: string[] = [];
  for (const key of storageListSettingKeys()) {
    if (key.startsWith(prefix) && key !== SAVE_STORAGE_PREFIX + keep) {
      storageRemoveSetting(key);
      pruned.push(key.slice(SAVE_STORAGE_PREFIX.length));
    }
  }
  return pruned;
}

/**
 * Stores a save, already encoded, in the slot name. If storage is full, the
 * autosave/ saves (but name's own) give way to it; they are put back if that
 * isn't room enough.
 */
export function saveStore(name: string, stored: string): SaveStored {
  const key = SAVE_STORAGE_PREFIX + name;
  if (storageSetSetting(key, stored)) return { stored: true, pruned: [] };

  const before = new Map<string, string>();
  for (const other of storageListSettingKeys()) {
    if (!other.startsWith(SAVE_STORAGE_PREFIX + AUTOSAVE_DIR)) continue;
    const value = storageGetSetting(other);
    if (value !== null) before.set(other, value);
  }
  const pruned = savePruneAutosaves(name);
  if (pruned.length === 0) return { stored: false, pruned };
  if (storageSetSetting(key, stored)) return { stored: true, pruned };

  for (const lost of pruned) {
    const value = before.get(SAVE_STORAGE_PREFIX + lost);
    if (value !== undefined) {
      storageSetSetting(SAVE_STORAGE_PREFIX + lost, value);
    }
  }
  return { stored: false, pruned: [] };
}
