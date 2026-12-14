// Origin: WinQuake/host.c
// The server's frame: the tick a host runs, and a server Worker's frame.

import { sysError } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import { cbufExecute } from "../console/cmd.ts";
import { HostEndGame, HostError } from "../util/host_error.ts";
import { netPoll } from "../net/driver.ts";
import { svCheckForNewClients } from "./signon.ts";
import { svClearDatagram, svSendClientMessages } from "./datagram.ts";
import { svRunClients } from "./player.ts";
import { svPhysics } from "./physics.ts";
import { sv, svs } from "./state.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { qcvm } from "../vm/progs_state.ts";

/** What a server tick calls that sim/ and server/ don't hold. */
export interface ServerFrameDeps {
  /** the local player's client, wherever it runs */
  localClient(): { readonly inGame: boolean };
  /**
   * server/autosave.ts's check. Injected although it is the server's: it is a
   * caller's extra. A dedicated room wires it too and never calls it: it runs
   * serverFrame, not hostServerFrame.
   */
  checkAutosave(): void;
}

export const serverFrameDeps: ServerFrameDeps = {
  localClient: () => sysError("LocalClient: not registered"),
  checkAutosave: () => sysError("Host_CheckAutosave: not registered"),
};

/** Fills serverFrameDeps; the wiring calls it (src/wire/server.ts). */
export function serverFrameInstall(deps: ServerFrameDeps): void {
  Object.assign(serverFrameDeps, deps);
}

/**
 * Runs one server tick of hostTiming.hostFrametime seconds, for every host: a
 * listen server's frame, a server Worker's and a dedicated room's. The caller
 * has run its command buffer and polled the net.
 * @see WinQuake/host.c Host_ServerFrame
 */
export function serverFrame(): void {
  // run the world state
  if (qcvm.prGlobalStruct !== null) {
    qcvm.prGlobalStruct.frametime = hostTiming.hostFrametime;
  }

  // set the time and clear the general datagram
  svClearDatagram();

  // check for new clients
  svCheckForNewClients();

  // read client messages
  svRunClients();

  // move things around and think. A paused world stands still, and single
  // player also stops in the console or menus
  if (
    !sv.paused && (svs.maxclients > 1 || serverFrameDeps.localClient().inGame)
  ) {
    svPhysics();
  }

  // send all messages to the clients
  svSendClientMessages();
}

/** The server's tick on a page or in a Worker, with the autosave check */
export function hostServerFrame() {
  serverFrame();
  serverFrameDeps.checkAutosave();
}

/**
 * Web-only: a server Worker's frame, run for each tick its page posts: what
 * _Host_Frame does with no client and the frame time decided by the page.
 * Returns false when hostError or hostEndGame ended it.
 */
export function hostWorkerFrame(frametime: number): boolean {
  try {
    hostTiming.realtime += frametime;
    hostTiming.hostFrametime = frametime;
    hostTiming.hostNetframetime = frametime;
    cbufExecute();
    netPoll();
    if (sv.active) hostServerFrame();
    hostTiming.hostTime += frametime;
    return true;
  } catch (e) {
    if (e instanceof HostError) {
      conPrintf("%s\n", e.message);
      return false;
    }
    if (e instanceof HostEndGame) return false;
    throw e;
  }
}
