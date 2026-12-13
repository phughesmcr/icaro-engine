// Origin: Icaro
// The running server's state and the host services it calls up
// into (docs/design/engine-interfaces.md 3.3, decision 2).
//
// In C these are globals of host.c and sv_main.c that every server file
// reaches by extern. Here the server modules import downward only (server_defs.ts,
// world.ts, sv_phys.ts, player.ts, monster_move.ts, sv_main.ts, pr_cmds.ts,
// host_cmd.ts, host.ts), so a call that goes the other way, to host.ts or
// sv_main.ts, goes through this object. Core reads the server state here too
// (net_main.ts, loopback.ts, progs.ts), which can't import the game layer.
//
// Each owner fills its members when its module loads: server_defs.ts sets sv and
// svs, host.ts the Host_ functions, sv_main.ts svDropClient and
// svReserveSignonSpace, world.ts svUnlinkEdict, pr_cmds.ts pfChangeyaw.
// Until then the defaults below raise an error, except the two edict.ts
// calls, which do nothing until the server loads. Tests swap a member and
// restore it in finally.

import { comHostError } from "../net/sizebuf.ts";
import type { GameModule } from "../game-api/game_module.ts";
import type { Edict } from "../vm/progs.ts";
import type { Client, Server, ServerStatic } from "./server_defs.ts";
import { sysError } from "../platform/sys.ts";

interface ServerContext {
  /**
   * Not in C: the game module the host runs (game_module.ts), or null before
   * hostInit (or the dedicated server's Host_Init_Server) sets it
   */
  game: GameModule | null;
  /**
   * Server, the local server (server_defs.ts), or null until server_defs.ts loads.
   * Code that runs only with a server reads it through svServer.
   */
  sv: Server | null;
  /**
   * ServerStatic, persistent server info (server_defs.ts), or null until
   * server_defs.ts loads. Code that runs only with a server reads it through
   * svServerStatic.
   */
  svs: ServerStatic | null;
  /**
   * host.c: the skill the current level was spawned at, which can differ from
   * the skill cvar the user changes meanwhile (svSpawnServer sets it,
   * edLoadFromFile reads it)
   * @see WinQuake/host_cmd.c current_skill
   */
  currentSkill: number;
  /** host.c: shuts down the server and client and unwinds to Host_Frame */
  hostError(error: string, ...args: unknown[]): never;
  /** host.c: frees the map's memory before a new one loads */
  hostClearMemory(): void;
  /**
   * host.c: the quit command's shutdown
   * @see WinQuake/host.c Host_Shutdown
   */
  hostShutdown(): void;
  /**
   * host.c: ends the local server, telling its clients
   * @see WinQuake/host.c Host_ShutdownServer
   */
  hostShutdownServer(crash: boolean): void;
  /** host.c in C, sv_main.ts here: drops host_client */
  svDropClient(client: Client, crash: boolean): void;
  /** world.c: unlinks an edict from the areanodes (edict.ts edFree) */
  svUnlinkEdict(ed: Edict): void;
  /**
   * Ironwail sv_main.c: room in the signon buffer for a spawn function's
   * writes (edict.ts edLoadFromFile)
   */
  svReserveSignonSpace(numbytes: number): void;
  /**
   * Spawns an entity the progs has no spawn function for, if the engine can
   * (edict.ts edLoadFromFile). False leaves it to be freed.
   */
  pfSpawnFallback(ent: Edict, classname: string): boolean;
  /** a map or savegame key naming a particle effect (particles.ts) */
  svParseEffectKey(ent: Edict, key: string, value: string): boolean;
  /** pr_cmds.c: the changeyaw builtin, which sv_move.c calls directly */
  pfChangeyaw(): void;
}

function _notRegistered(name: string): never {
  sysError(name + ": not registered");
}

export const serverContext: ServerContext = {
  game: null,
  sv: null,
  svs: null,
  currentSkill: 0,
  // comHostError calls host.ts's hostError once it has loaded, and
  // otherwise throws a HostError (unit tests)
  hostError(error: string, ...args: unknown[]): never {
    return comHostError(
      args.length === 0 ? String(error) : [error, ...args].join(" "),
    );
  },
  hostClearMemory: () => _notRegistered("Host_ClearMemory"),
  hostShutdown: () => _notRegistered("Host_Shutdown"),
  hostShutdownServer: () => _notRegistered("Host_ShutdownServer"),
  svDropClient: () => _notRegistered("SV_DropClient"),
  svUnlinkEdict: () => {},
  svReserveSignonSpace: () => {},
  pfSpawnFallback: () => false,
  svParseEffectKey: () => false,
  pfChangeyaw: () => _notRegistered("PF_changeyaw"),
};

/** serverContext.sv, for code that runs only once server_defs.ts has loaded */
export function svServer(): Server {
  const sv = serverContext.sv;
  if (sv === null) throw new Error("SV_Server: server.ts has not loaded");
  return sv;
}

/** serverContext.svs, for code that runs only once server_defs.ts has loaded */
export function svServerStatic(): ServerStatic {
  const svs = serverContext.svs;
  if (svs === null) {
    throw new Error("SV_ServerStatic: server.ts has not loaded");
  }
  return svs;
}
