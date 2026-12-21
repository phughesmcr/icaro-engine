// Origin: Icaro
// A page's wiring: everything a realm with a client needs, and in place of the
// server's calls a stand-in that registers its cvars and forwards its commands
// (host/page_server.ts). This module imports nothing from server/.

import { hostServerCmdsInstall } from "../host/commands/deps.ts";
import { hostError } from "../host/abort.ts";
import { localServerCommand } from "../host/local_server.ts";
import { forwardF, pageServer, pageServerCmds } from "../host/page_server.ts";
import { hostServerState } from "../host/server_port.ts";
import { svUnlinkEdict } from "../sim/world_link.ts";
import { edictDeps, edictInstall } from "../vm/edict.ts";
import { progsInstall } from "../vm/progs.ts";
import { type ClientPorts, wireHostCalls, wireHostPorts } from "./host.ts";

/** Fills the engine's ports for a page: the browser's and the headless host's. */
export function wirePagePorts(client: ClientPorts): void {
  wireHostCalls();
  // No server: the server VM keeps its empty edict table
  progsInstall({ hostError });
  // CSQC's edicts link into the client's world; the rest of EdictDeps spawns a
  // map, which a page doesn't. `edicts` and its kin read the server, so they
  // only forward
  edictInstall({
    ...edictDeps,
    svUnlinkEdict,
    localServerCommand: () => localServerCommand(forwardF),
  });
  hostServerState.server = pageServer;
  hostServerCmdsInstall(pageServerCmds);
  wireHostPorts(client, {
    sv: null,
    svs: null,
    holdsPlace: () => false,
  });
}
