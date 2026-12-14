/// <reference lib="dom" />
// Origin: Ironwail Quake/host_cmd.c
// Page. The autosave request and notice, and the continue offer.

import { key_game } from "../../platform/key_codes.ts";
import { storageGetSetting } from "../../platform/ports/storage_port.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { sv } from "../../server/state.ts";
import { ca_connected, clientHostState, SIGNONS } from "../client_port.ts";
import { keyModalActive } from "../../console/keys/keys.ts";
import { localServerLink } from "../local_server.ts";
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
import {
  hostAutosaveForget,
  hostAutoSaveServer,
} from "../../server/commands/save.ts";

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
// It uses the refusals of hostSavegameF but prints nothing, and it is
// synchronous (localStorage), so it finishes inside the event. Returns true if
// a save was written. A server in a Worker saves after the event (false
// here), and its answer writes the record.
// the map of the autosave this page wrote, "" for none
let autosaveLastName = "";

export function hostAutoSave() {
  if (web_autosave.value === 0) return false;

  // a local game in progress: one client, past signon and spawned, not a demo
  const clhost = clientHostState.host;
  if (clhost === null) return false;
  const cls = clhost.cls;
  if (
    cls.state !== ca_connected || cls.signon !== SIGNONS || cls.demoplayback
  ) return false;

  // Web-only: a server in a Worker saves, and says so once it has. A page
  // that is going away may not hear back (docs/design/server-worker.md).
  const link = localServerLink();
  if (link !== null) {
    link.autosave((map) => {
      if (map !== null) hostAutoSaveWritten(map);
    });
    return false;
  }

  if (hostAutoSaveServer() !== "written") return false;
  hostAutoSaveWritten(sv.name);
  return true;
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
  hostAutosaveForget();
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
    connected: sv.active === true ||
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
