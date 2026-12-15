/// <reference lib="dom" />
// Origin: Ironwail Quake/host_cmd.c
// Page. The autosave request and notice, and the continue offer.

import { key_game } from "../../platform/key_codes.ts";
import { storageGetSetting } from "../../platform/ports/storage_port.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { ca_connected, clientHostState, SIGNONS } from "../client_port.ts";
import { keyModalActive } from "../../console/keys/keys.ts";
import { localServer, localServerLink } from "../local_server.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { gameClientState } from "../game_client.ts";
import { SAVE_STORAGE_PREFIX } from "../../platform/save_names.ts";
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
// record. A page that is going away may not hear back
// (docs/design/server-worker.md).
// the map of the autosave this page wrote, "" for none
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
  link.autosave((map) => {
    if (map !== null) hostAutoSaveWritten(map);
  });
}

/** The autosave slot now holds a game on map: the page's record of it */
function hostAutoSaveWritten(map: string): void {
  autosaveLastName = map;
  const autosave = hostPageAutosave();
  if (autosave !== null) autosave.autosaveWriteMeta(Date.now(), map);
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

// hostMaybeOfferContinue
//
// Web-only. Called once per frame by hostFrame until it returns true. On the
// first page load after an autosave it asks, with the engine's YES/NO prompt
// (scrModalMessage, which takes touch taps), whether to continue. Yes loads
// the autosave; either answer consumes it. Rules: autosave.ts.
let offerFrames = 0;

export function hostMaybeOfferContinue() {
  offerFrames++;

  if (web_autosave.value === 0) return true; // autosave is off: offer nothing
  // no Worker, so `load` would refuse: the record waits for a page that has one
  if (localServerLink() === null) return true;
  const autosave = hostPageAutosave();
  if (autosave === null) {
    return true;
  }

  const saveExists =
    storageGetSetting(SAVE_STORAGE_PREFIX + autosave.AUTOSAVE_SLOT) !== null;

  const decision = autosave.autosaveOfferDecision({
    search: typeof location !== "undefined" && location !== null ?
      location.search :
      "",
    now: Date.now(),
    metaText: autosave.autosaveReadMeta(),
    saveExists: saveExists,
    connected: localServer().active ||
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
    autosave.autosaveConsume();
    if (yes !== true) return;

    keyState.keyDest = key_game;
    scrBeginLoadingPlaque();
    cbufAddText("load " + autosave.AUTOSAVE_SLOT + "\n");
  });
  return true;
}
