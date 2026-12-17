// Origin: Icaro
// Web-only addition (mobile roadmap Tier 2 item 14).
//
// iOS discards background tabs, so a single-player game is lost when the
// player switches apps. host/commands/save_page.ts hostAutoSave writes the game into a
// reserved save slot when the page is hidden, and hostMaybeOfferContinue
// offers to load it on the next page load. This module holds the rules that
// need no engine state, so they can be tested on their own.
//
// The periodic autosave during play is separate: Ironwail's sv_autosave
// (host.ts hostCheckAutosave), with its own "autosave/<map>" slot. Neither
// writes over the other's slot.
//
// Rules:
// - The save goes into the slot "autosave" (saveKey("autosave")),
//   which the Save/Load menus (s0-s19) never show or overwrite.
// - The server's Worker writes that save after the event, so a page that is
//   closed outright is gone before it lands. The event itself records the
//   newest save the page already holds of the same game (the periodic
//   autosave, or one the player made or loaded), and the autosave's own
//   record replaces that once it has landed.
// - A small record (autosaveMetaKey) names the slot that holds a game worth
//   offering. It is cleared ("consumed") when the player declines the offer,
//   when a game has spawned (the accepted offer's, or any other `map` or
//   `load`), or when the player comes back to the same page (visible again:
//   the game is still in memory, so there is nothing to recover). A record
//   older than AUTOSAVE_MAX_AGE_MS is stale and ignored.
// - Each save directory (save_names.ts) has its own slot and record, so a
//   page is only offered a game it can load.
// - The offer is skipped when the page was opened with ?room=, ?map= or
//   ?agent= (those start their own game or are driven by an agent).

import {
  storageGetSetting,
  storageRemoveSetting,
  storageSetSetting,
} from "../ports/storage_port.ts";
import { AUTOSAVE_SLOT, saveDir } from "../save_names.ts";

export { AUTOSAVE_SLOT };
export const AUTOSAVE_META_KEY = "quake_autosave_meta";

/** A save directory's record, by default the running one's; id1's has no suffix */
export function autosaveMetaKey(dir: string = saveDir()): string {
  return dir === "id1" ? AUTOSAVE_META_KEY : AUTOSAVE_META_KEY + ":" + dir;
}
export const AUTOSAVE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** A parsed autosaveMetaKey record */
interface AutosaveMeta {
  /** when it was written */
  t: number;
  /** the map being played */
  map: string;
  /** the save slot it offers */
  slot: string;
}

/** What autosaveOfferDecision decides from (client_port.ts ClientAutosave) */
interface AutosaveOfferState {
  search: string;
  now: number;
  metaText: string | null | undefined;
  saveExists: boolean;
  /** a game is running or connecting */
  connected: boolean;
  dedicated: boolean;
  modalActive: boolean;
  /** the host has run a few frames */
  ready: boolean;
}

// The page opened with a URL that decides what to play itself
export function autosaveUrlBlocksOffer(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.has("room") || params.has("connect") || params.has("map") ||
    params.has("agent");
}

export function autosaveEncodeMeta(
  now: number,
  mapname: string,
  slot: string = AUTOSAVE_SLOT,
): string {
  return JSON.stringify({ t: now, map: mapname, slot });
}

// Returns { t, map, slot }, or null for a missing, malformed, stale or future record
export function autosaveParseMeta(
  text: string | null | undefined,
  now: number,
): AutosaveMeta | null {
  if (text === null || text === undefined) return null;

  let meta;
  try {
    meta = JSON.parse(text);
  } catch {
    return null;
  }

  if (meta === null || typeof meta !== "object") return null;
  if (
    typeof meta.t !== "number" || !Number.isFinite(meta.t) ||
    typeof meta.map !== "string"
  ) return null;
  if (meta.t > now || now - meta.t > AUTOSAVE_MAX_AGE_MS) return null;
  // a record from before the slot was named, or none a `load "slot"` can name
  const slot = meta.slot ?? AUTOSAVE_SLOT;
  // deno-lint-ignore no-control-regex -- what would end the quoted argument
  if (typeof slot !== "string" || /["\x00-\x1f]/.test(slot)) return null;
  return { t: meta.t, map: meta.map, slot };
}

/**
 * state: { search, now, metaText, saveExists, connected (a game is running or
 * connecting), dedicated, modalActive, ready (the host has run a few frames) }
 * Returns 'wait' (try again next frame), 'skip' (never offer this page load)
 * or 'offer'.
 */
export function autosaveOfferDecision(
  state: AutosaveOfferState,
): "wait" | "skip" | "offer" {
  if (state.dedicated === true) return "skip"; // scrModalMessage would answer yes
  if (autosaveUrlBlocksOffer(state.search)) return "skip";
  if (state.connected === true) return "skip"; // the player already started a game
  if (autosaveParseMeta(state.metaText, state.now) === null) return "skip";
  if (state.saveExists !== true) return "skip";
  if (state.ready !== true || state.modalActive === true) return "wait";
  return "offer";
}

export function autosaveReadMeta(): string | null {
  return storageGetSetting(autosaveMetaKey());
}

/** The slot the record offers: the autosave slot with no usable record */
export function autosaveReadSlot(now: number): string {
  return autosaveParseMeta(autosaveReadMeta(), now)?.slot ?? AUTOSAVE_SLOT;
}

export function autosaveWriteMeta(
  now: number,
  mapname: string,
  slot: string = AUTOSAVE_SLOT,
): boolean {
  return storageSetSetting(
    autosaveMetaKey(),
    autosaveEncodeMeta(now, mapname, slot),
  );
}

// Mark the autosave consumed: nothing is offered until the next one is written
export function autosaveConsume(): void {
  storageRemoveSetting(autosaveMetaKey());
}

/** Drops dir's record if it offers slot, whose save is deleted */
export function autosaveForget(dir: string, slot: string, now: number): void {
  const key = autosaveMetaKey(dir);
  if (autosaveParseMeta(storageGetSetting(key), now)?.slot === slot) {
    storageRemoveSetting(key);
  }
}

/** What both hosts pass to clHostRegister. */
export const clientAutosave = {
  autosaveConsume,
  autosaveOfferDecision,
  autosaveReadMeta,
  autosaveReadSlot,
  autosaveWriteMeta,
};
