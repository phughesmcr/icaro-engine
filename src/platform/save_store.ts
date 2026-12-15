// Origin: Icaro
// Stores a save slot, making room when browser storage is full. The page keeps
// the saves its server's Worker writes (host/server_worker_link.ts), and only
// the page's storage can be full, so it makes the room; a server with no page
// (server/commands/save.ts) makes its own.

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

// Deviation: browser storage holds a few MB and a save is 100-400 KB, so only
// one autosave/ save is kept, where Ironwail keeps one per map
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
 * Stores text in the slot name. If storage is full, the autosave/ saves (but
 * name's own) give way to it; they are put back if that isn't room enough.
 */
export function saveStore(name: string, text: string): SaveStored {
  const key = SAVE_STORAGE_PREFIX + name;
  if (storageSetSetting(key, text)) return { stored: true, pruned: [] };

  const before = new Map<string, string>();
  for (const other of storageListSettingKeys()) {
    if (!other.startsWith(SAVE_STORAGE_PREFIX + AUTOSAVE_DIR)) continue;
    const value = storageGetSetting(other);
    if (value !== null) before.set(other, value);
  }
  const pruned = savePruneAutosaves(name);
  if (pruned.length === 0) return { stored: false, pruned };
  if (storageSetSetting(key, text)) return { stored: true, pruned };

  for (const lost of pruned) {
    const value = before.get(SAVE_STORAGE_PREFIX + lost);
    if (value !== undefined) {
      storageSetSetting(SAVE_STORAGE_PREFIX + lost, value);
    }
  }
  return { stored: false, pruned: [] };
}
