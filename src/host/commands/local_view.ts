// Origin: WinQuake/host_cmd.c
// Page. The host commands' view of the client, and of a server in a Worker.

import { SV_RATE_DEFAULT } from "../../net/protocol/protocol_defs.ts";
import { cbufAddText, cbufInsertText } from "../../console/cmd.ts";
import { conPrintf } from "../../console/print.ts";
import { comEnsureFile } from "../../fs/game_files.ts";
import { ca_connected, ca_dedicated, clientHostState } from "../client_port.ts";
import {
  localServerCommandText,
  localServerFetch,
  type LocalServerLink,
} from "../local_server.ts";
import { gameClientState } from "../game_client.ts";
import { sysLeaveGameURL } from "../../platform/sys.ts";

// The engine client is clientHostState.host (client_port.ts), null on a
// dedicated server. The screen (the loading plaque, modal prompts) is the
// game client's (gameClientState.client, null on a dedicated server).

// _cl_name, topcolor and bottomcolor with no client
const noClName = { string: "player" };

const noClColor = { string: "" };

const noClRate = { value: SV_RATE_DEFAULT };

/** cls.state == ca_dedicated: no client, or one set dedicated (tools, tests) */
export function hostDedicated() {
  const clhost = clientHostState.host;
  return clhost === null || clhost.cls.state === ca_dedicated;
}

/** cls.state == ca_connected */
export function hostClientConnected() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.cls.state === ca_connected;
}

/** cls.demoplayback */
export function hostDemoPlayback() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.cls.demoplayback === true;
}

/** cl_name, the client's _cl_name cvar */
export function hostClName() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_name : noClName;
}

/** cl_topcolor, the client's topcolor cvar */
export function hostClTopColor() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_topcolor : noClColor;
}

/** cl_bottomcolor, the client's bottomcolor cvar */
export function hostClBottomColor() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_bottomcolor : noClColor;
}

/** cl_rate, the client's _cl_rate cvar */
export function hostClRate() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_rate : noClRate;
}

/** The page's autosave (autosave.ts), or null */
export function hostPageAutosave() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.autosave : null;
}

/** gl_screen.c SCR_BeginLoadingPlaque, through the game client if there is one */
export function scrBeginLoadingPlaque() {
  const client = gameClientState.client;
  if (client !== null) client.beginLoadingPlaque();
}

/** gl_screen.c SCR_EndLoadingPlaque, through the game client if there is one */
export function scrEndLoadingPlaque() {
  const client = gameClientState.client;
  if (client !== null) client.endLoadingPlaque();
}

/**
 * Web-only: fetches the map of a map or load, then runs that command again,
 * unless the game was dropped (localServerDropSpawn) or another replaced it
 * meanwhile. It runs ahead of what is buffered: a disconnect there still
 * leaves this game.
 */
export function hostFetchMap(
  mapfile: string,
  mapname: string,
  command: string,
): void {
  conPrintf("Fetching %s...\n", mapfile);
  const dropped = () => {
    scrEndLoadingPlaque(); // a menu began it
    const clhost = clientHostState.host;
    if (clhost !== null) clhost.onServerShutdown(true);
  };
  localServerFetch.dropped = dropped;
  comEnsureFile(mapfile).then((found) => {
    if (localServerFetch.dropped !== dropped) return;
    localServerFetch.dropped = null;
    if (found) {
      cbufInsertText(command);
    } else {
      conPrintf("Couldn't find map: %s\n", mapname);
      scrEndLoadingPlaque();
    }
  });
}

/**
 * Web-only: on a page whose server runs in a Worker, the server half of map
 * and load runs there; once it has spawned, the client connects as it does
 * after svSpawnServer here. A server that didn't spawn takes the plaque
 * down, as a failed connect does. One that did replaces the autosave's game
 * (autosave.ts); until then a reload still offers that.
 * The address leaves the last game now, not at connect: the new game's own
 * room may be listed, and its link shown, before that runs.
 */
export function hostSpawnInWorker(
  link: LocalServerLink,
  mapfile: string,
  save: { readonly key: string; readonly value: string } | null,
): void {
  sysLeaveGameURL();
  localServerFetch.dropped = null; // this game replaces one being fetched
  link.spawn(localServerCommandText(), mapfile, save, (spawned) => {
    if (spawned === true) {
      const autosave = hostPageAutosave();
      if (autosave !== null) autosave.autosaveConsume();
      cbufAddText("connect local\n");
    } else {
      scrEndLoadingPlaque();
    }
  });
}
