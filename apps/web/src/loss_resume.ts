// Origin: Icaro
// Web-only. What a page carries on with when a lost WebGPU device reloads it
// into WebGL2 (platform/browser/context_loss.ts): a single-player game from
// its save, or a browser-hosted room under its code. A guest needs nothing:
// the address already names the room (connection.ts).

import {
  glDropLossResume,
  glResumeCommands,
  type LossResume,
} from "../../../src/platform/browser/context_loss.ts";
import {
  rtcLobbyHandOverRoom,
  rtcLobbyHostRoom,
} from "../../../src/platform/browser/net/rtc_lobby.ts";
import { sysKeepGameURL, sysPageURL } from "../../../src/platform/sys.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { conPrintf } from "../../../src/console/console.ts";
import { cvarVariableString } from "../../../src/console/cvar.ts";
import { hostSaveForReload } from "../../../src/host/commands/save_page.ts";
import { localServer } from "../../../src/host/local_server.ts";

// What the room menu sets for the game it starts (gameoptions.ts)
const ROOM_CVARS = [
  "noexit",
  "samelevel",
  "deathmatch",
  "coop",
  "teamplay",
  "skill",
  "fraglimit",
  "timelimit",
];

/** Saves what can be saved and says what the next page does. */
export async function lossLeave(): Promise<LossResume> {
  const server = localServer();
  if (server.active && server.maxClients > 1) {
    // read before the hand-over, while the room's exit rules stand
    const map = server.name;
    const maxPlayers = server.maxClients;
    const cvars = Object.fromEntries(
      ROOM_CVARS.map((name) => [name, cvarVariableString(name)]),
    );
    const room = rtcLobbyHandOverRoom();
    return room !== null ?
      { kind: "host", ...room, map, maxPlayers, cvars } :
      { kind: "none" };
  }
  const game = await hostSaveForReload();
  return game !== null ? { kind: "single", ...game } : { kind: "none" };
}

// a hidden tab draws no frames, so the map would not start
function shown(): Promise<unknown> | null {
  return document.visibilityState === "hidden" ?
    new Promise((resolve) =>
      document.addEventListener("visibilitychange", resolve, { once: true })
    ) :
    null;
}

/**
 * Starts the room's map again and asks the lobby for the room back, which
 * checks the host as it did the first time (rtc_lobby.ts).
 */
export async function lossHostAgain(
  resume: Extract<LossResume, { kind: "host" }>,
): Promise<void> {
  await shown();
  const spawnCount = localServer().spawnCount;
  // the map would take ?room= off the address the mark is bound to
  sysKeepGameURL(true);
  cbufAddText(glResumeCommands(resume));
  rtcLobbyHostRoom(
    {
      map: resume.map,
      hostName: resume.hostName,
      public: resume.public,
      options: resume.options,
    },
    spawnCount,
    true,
    resume,
  ).then((room) => {
    glDropLossResume();
    conPrintf("Room %s is back: its link works again\n", room.id);
    history.replaceState(null, "", sysPageURL(room.id));
  }).catch((e) => {
    conPrintf(
      "Couldn't get room %s back: %s\nReload the page to try again\n",
      resume.code,
      e instanceof Error ? e.message : String(e),
    );
  }).finally(() => sysKeepGameURL(false));
}
