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
// - The save goes into the slot "autosave" (localStorage "quake_save_autosave"),
//   which the Save/Load menus (s0-s19) never show or overwrite.
// - A small record in AUTOSAVE_META_KEY says the slot holds a game worth
//   offering. It is written with the save and cleared ("consumed") when the
//   player accepts or declines the offer, starts a new game with `map`, or
//   comes back to the same page (visible again: the game is still in memory,
//   so there is nothing to recover). A record older than AUTOSAVE_MAX_AGE_MS
//   is stale and ignored.
// - The offer is skipped when the page was opened with ?room=, ?map= or
//   ?agent= (those start their own game or are driven by an agent).

import {
  storageGetSetting,
  storageRemoveSetting,
  storageSetSetting,
} from "../ports/storage_port.ts";
import { AUTOSAVE_SLOT } from "../save_names.ts";

export { AUTOSAVE_SLOT };
export const AUTOSAVE_META_KEY = "quake_autosave_meta";
export const AUTOSAVE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** A parsed AUTOSAVE_META_KEY record: when it was written and the map */
interface AutosaveMeta {
  t: number;
  map: string;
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
  return params.has("room") || params.has("map") || params.has("agent");
}

export function autosaveEncodeMeta(now: number, mapname: string): string {
  return JSON.stringify({ t: now, map: mapname });
}

// Returns { t, map }, or null for a missing, malformed, stale or future record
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
  return { t: meta.t, map: meta.map };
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
  return storageGetSetting(AUTOSAVE_META_KEY);
}

export function autosaveWriteMeta(now: number, mapname: string): boolean {
  return storageSetSetting(
    AUTOSAVE_META_KEY,
    autosaveEncodeMeta(now, mapname),
  );
}

// Mark the autosave consumed: nothing is offered until the next one is written
export function autosaveConsume(): void {
  storageRemoveSetting(AUTOSAVE_META_KEY);
}

/** What both hosts pass to clHostRegister. */
export const clientAutosave = {
  autosaveConsume,
  autosaveOfferDecision,
  autosaveReadMeta,
  AUTOSAVE_SLOT,
  autosaveWriteMeta,
};
