// Origin: Icaro
// A page's stand-in for the server half (server_port.ts): a page runs no
// server code, its local server is in a Worker. The server's cvars are
// registered here too, for the console, the configs and the menus (the link
// sends them to the Worker), and its commands, which the link forwards.

import {
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
  cmdForwardToServer,
} from "../console/cmd.ts";
import { conPrintf } from "../console/print.ts";
import type { HostGame, RegisteredGame } from "../game-api/game_module.ts";
import { CLIENT_OK } from "../platform/trust.ts";
import {
  registerServerCommandCvars,
  registerServerCvars,
} from "../sim/server_cvars.ts";
import { type HostServerCmds, hostServerCmds } from "./commands/deps.ts";
import {
  localServerForward,
  localServerLink,
  localServerOnlyRan,
} from "./local_server.ts";
import type { HostServer } from "./server_port.ts";

const NO_LOCAL_SERVER = "%s: no local server (its Worker isn't running)\n";

/** A command of the server's console: it runs there. */
export function forwardF(): void {
  if (localServerForward()) return;
  conPrintf(NO_LOCAL_SERVER, cmdArgv(0));
  localServerOnlyRan.delete(cmdArgv(0)); // said here
}

/** A client's sign-on command, typed at this console. */
function notFromConsoleF(): void {
  conPrintf("%s is not valid from the console\n", cmdArgv(0));
}

/** enablecsqc and disablecsqc, typed at this console: nothing, as there. */
function clientOnlyF(): void {}

/** The server half of a page (hostServerState.server). */
export const pageServer: HostServer = {
  init(game) {
    registerServerCvars(game.manifest.physicsSounds);
    cmdAddCommand("sv_protocol", forwardF);
  },
  allocClients() {},
  initCommands() {
    registerServerCommandCvars();
    cmdAddCommand("floodprot", forwardF);
    cmdAddCommand("floodprotmsg", forwardF);
    cmdAddCommand("enablecsqc", clientOnlyF, CLIENT_OK);
    cmdAddCommand("disablecsqc", clientOnlyF, CLIENT_OK);
    cmdAddCommand("spawn", notFromConsoleF, CLIENT_OK);
    cmdAddCommand("begin", notFromConsoleF, CLIENT_OK);
    cmdAddCommand("prespawn", notFromConsoleF, CLIENT_OK);
  },
  addGameCommands(game) {
    for (const name of game.manifest.commands) {
      cmdAddCommand(name, () => cmdForwardToServer(), CLIENT_OK);
    }
  },
  toShutdown: () => false,
  shutdown() {},
};

/**
 * The server halves of the host commands that a page can reach with no server
 * in a Worker (hostServerCmds). The rest run only for a client's command or a
 * dedicated server, and a page has neither.
 */
export const pageServerCmds: HostServerCmds = {
  ...hostServerCmds,
  active: () => false,
  changelevel() {
    if (cmdArgc() !== 2) {
      conPrintf("changelevel <levelname> : continue game on a new level\n");
      return;
    }
    conPrintf("Only the server may changelevel\n");
  },
  restart() {},
  serverinfo() {
    // The Worker's server holds the serverinfo. A page with none never has a
    // server for a key to go to, so its set is dropped without a word: it
    // comes from a config (LibreQuake's default.cfg) as often as not.
    if (localServerForward()) return;
    if (cmdArgc() !== 3) conPrintf("Serverinfo:\n");
  },
  reconnect() {},
  savegame() {
    conPrintf("Not playing a local game.\n");
  },
  autoloading: () => false,
  invalidateSave(name) {
    // the page refused it; its Worker's server keeps the autoload's pick
    localServerLink()?.invalidateSave(name);
  },
  load() {
    conPrintf(NO_LOCAL_SERVER, "load");
    return false;
  },
  viewthing() {
    conPrintf("No viewthing on map\n");
    return null;
  },
};

/**
 * A page's part of a game: its manifest, with a VM profile that has no
 * builtins (CSQC has its own).
 */
export function pageGame(game: RegisteredGame): HostGame {
  return {
    manifest: game.manifest,
    progs: {
      ...game.manifest.progs,
      initBuiltins: () => {},
      initProgsBuiltins: () => {},
    },
  };
}
