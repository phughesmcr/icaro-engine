// Origin: WinQuake/host.c
// The server's frame: the tick a host runs, and a server Worker's frame.

import { conPrintf } from "../console/print.ts";
import { cbufExecute } from "../console/cmd.ts";
import { HostEndGame, HostError } from "../util/host_error.ts";
import { comRunFetched } from "../fs/late_files.ts";
import { netPoll } from "../net/driver.ts";
import { svShutdownServer, svToShutdown } from "./host.ts";
import { svCheckForNewClients } from "./signon.ts";
import { svClearDatagram, svSendClientMessages } from "./datagram.ts";
import { svRunClients } from "./player.ts";
import { svPhysics } from "./physics.ts";
import { localClientPort, sv, svs } from "./state.ts";
import { hostCheckAutosave } from "./autosave.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { qcvm } from "../vm/progs.ts";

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
    !sv.paused && (svs.maxclients > 1 || localClientPort.localClient().inGame)
  ) {
    svPhysics();
  }

  // send all messages to the clients
  svSendClientMessages();
}

/** The server's tick on a page or in a Worker, with the autosave check */
export function hostServerFrame() {
  serverFrame();
  hostCheckAutosave();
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
    comRunFetched(); // after the commands: an error here mustn't delay a map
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
    // a map too damaged to load (Sys_Error): hostError has told the clients of
    // one that it stopped at
    if (sv.active === false && svToShutdown()) {
      svShutdownServer(false, () => {});
    }
    throw e;
  }
}
