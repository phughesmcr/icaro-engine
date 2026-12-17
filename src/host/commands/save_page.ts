/// <reference lib="dom" />
// Origin: Ironwail Quake/host_cmd.c
// Page. The autosave request and notice, the save before a reload, and the
// continue offer.

import { key_game } from "../../platform/key_codes.ts";
import { storageGetSetting } from "../../platform/ports/storage_port.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { ca_connected, clientHostState, SIGNONS } from "../client_port.ts";
import { keyModalActive } from "../../console/keys/keys.ts";
import { localServer, localServerLink } from "../local_server.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { gameClientState } from "../game_client.ts";
import { skill } from "../../sim/rules_cvars.ts";
import {
  AUTOSAVE_SLOT,
  SAVE_STORAGE_PREFIX,
} from "../../platform/save_names.ts";
import {
  hostClientConnected,
  hostDedicated,
  hostDemoPlayback,
  hostPageAutosave,
  scrBeginLoadingPlaque,
} from "./local_view.ts";

// hostInitCommands

// Web-only cvar (no Quake equivalent): save the game when the page is hidden
// (hostAutoSave). 0 turns it off.
export const web_autosave = new Cvar("web_autosave", "1", true);

// hostAutoSave
//
// Web-only deviation (mobile roadmap Tier 2 item 14, rules in autosave.ts): iOS
// discards background tabs, so web_input.ts calls this when the page is hidden
// (visibilitychange, pagehide). A local single-player game in progress is saved
// into the reserved slot "autosave", which the s0-s19 menu slots never touch.
// The server saves it in its Worker, with the refusals of hostSavegameF and
// printing nothing (hostAutoSaveServer), after the event; its answer writes the
// record. A page that is going away doesn't hear back, so the event itself
// records the game's newest save that is already stored, for the Continue offer
// to fall back on. the map of the record this page wrote, "" for none
let autosaveLastName = "";

export function hostAutoSave(): void {
  if (web_autosave.value === 0) return;

  // a local game in progress: one client, past signon and spawned, not a demo
  const clhost = clientHostState.host;
  if (clhost === null) return;
  const cls = clhost.cls;
  if (
    cls.state !== ca_connected || cls.signon !== SIGNONS || cls.demoplayback
  ) return;

  const link = localServerLink();
  if (link === null) return;
  const server = localServer();
  const slot = link.lastSave;
  if (
    slot !== null && server.active && server.maxClients === 1 &&
    storageGetSetting(SAVE_STORAGE_PREFIX + slot) !== null
  ) hostAutoSaveRecord(server.name, slot);

  link.autosave((map) => {
    if (map !== null) hostAutoSaveRecord(map, AUTOSAVE_SLOT);
  });
}

/** Records slot as the save to offer for the game on map */
function hostAutoSaveRecord(map: string, slot: string): void {
  autosaveLastName = map;
  const autosave = hostPageAutosave();
  if (autosave !== null) autosave.autosaveWriteMeta(Date.now(), map, slot);
}

/**
 * The page is visible again, so the game in memory is the live one: nothing to
 * recover if it is discarded later than this (autosave.ts rules).
 */
export function hostAutosaveVisible() {
  // Only the autosave this page wrote: one left by an earlier page waits
  // for the Continue offer, even if the player switches tabs first
  const autosave = hostPageAutosave();
  if (autosaveLastName !== "" && autosave !== null) {
    autosave.autosaveConsume();
  }
  autosaveLastName = "";
}

// hostSaveForReload
//
// Web-only. The page is about to reload into another renderer
// (platform/browser/context_loss.ts): saves a single-player game in progress
// into the autosave slot, and waits for the Worker's answer. slot names the
// save that holds the game: that one, else the newest one stored (the Worker
// refuses a dead player's or an intermission's), null when there is none. null
// altogether when no single-player game is running. web_autosave doesn't
// matter: the player asked for no reload.

const RELOAD_SAVE_MS = 3_000; // a Worker that answers no more

export async function hostSaveForReload(
  waitMs = RELOAD_SAVE_MS,
): Promise<{ map: string; skill: number; slot: string | null } | null> {
  const clhost = clientHostState.host;
  const link = localServerLink();
  const server = localServer();
  if (
    clhost === null || link === null || clhost.cls.demoplayback ||
    !server.active || server.maxClients !== 1
  ) return null;

  const map = server.name;
  // a level still loading or changing has nothing to save yet
  const playing = clhost.cls.state === ca_connected &&
    clhost.cls.signon === SIGNONS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const saved = playing && await new Promise<boolean>((resolve) => {
    timer = setTimeout(resolve, waitMs, false);
    link.autosave((name) => resolve(name !== null));
  });
  clearTimeout(timer);

  const last = link.lastSave;
  const slot = saved ?
    AUTOSAVE_SLOT :
    last !== null && storageGetSetting(SAVE_STORAGE_PREFIX + last) !== null ?
    last :
    null;
  return { map, skill: skill.value, slot };
}

let offerSkipped = false;

/** Web-only: the page's load already brings a game back, so none is offered. */
export function hostSkipContinueOffer(skip = true): void {
  offerSkipped = skip;
}

// hostMaybeOfferContinue
//
// Web-only. Called once per frame by hostFrame until it returns true. On the
// first page load after an autosave it asks, with the engine's YES/NO prompt
// (scrModalMessage, which takes touch taps), whether to continue. Yes loads
// the autosave, which consumes it once the game has spawned; no consumes it.
// Rules: autosave.ts.
let offerFrames = 0;

export function hostMaybeOfferContinue() {
  if (offerSkipped) return true;
  offerFrames++;

  if (web_autosave.value === 0) return true; // autosave is off: offer nothing
  // no Worker, so `load` would refuse: the record waits for a page that has one
  const link = localServerLink();
  if (link === null) return true;
  const autosave = hostPageAutosave();
  if (autosave === null) {
    return true;
  }

  const slot = autosave.autosaveReadSlot(Date.now());
  const saveExists = storageGetSetting(SAVE_STORAGE_PREFIX + slot) !== null;

  const decision = autosave.autosaveOfferDecision({
    search: typeof location !== "undefined" && location !== null ?
      location.search :
      "",
    now: Date.now(),
    metaText: autosave.autosaveReadMeta(),
    saveExists: saveExists,
    connected: localServer().active || link.spawning ||
      (hostClientConnected() && hostDemoPlayback() === false), // a title demo is not a game
    dedicated: hostDedicated(),
    modalActive: keyModalActive(),
    ready: offerFrames > 3, // the config and the title demo have started
  });

  if (decision === "wait") return false;
  if (decision === "skip") return true;

  const client = gameClientState.client;
  if (client === null) return true;
  client.modalMessage("Continue your last game?\n", function (yes) {
    if (yes !== true) {
      autosave.autosaveConsume();
      return;
    }

    keyState.keyDest = key_game;
    scrBeginLoadingPlaque();
    cbufAddText('load "' + slot + '"\n');
  });
  return true;
}
