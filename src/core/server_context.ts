// Origin: Icaro
// The running server's state and the host services it calls up
// into (docs/design/engine-interfaces.md 3.3, decision 2).
//
// In C these are globals of host.c and sv_main.c that every server file
// reaches by extern. Here the server modules import downward only (server.ts,
// world.ts, sv_phys.ts, sv_user.ts, sv_move.ts, sv_main.ts, pr_cmds.ts,
// host_cmd.ts, host.ts), so a call that goes the other way, to host.ts or
// sv_main.ts, goes through this object. Core reads the server state here too
// (net_main.ts, net_loop.ts, progs.ts), which can't import the game layer.
//
// Each owner fills its members when its module loads: server.ts sets sv and
// svs, host.ts the Host_ functions, sv_main.ts SV_DropClient and
// SV_ReserveSignonSpace, world.ts SV_UnlinkEdict, pr_cmds.ts PF_changeyaw.
// Until then the defaults below raise an error, except the two pr_edict.ts
// calls, which do nothing until the server loads. Tests swap a member and
// restore it in finally.

import { COM_HostError } from "./sz.ts";
import type { GameModule } from "./game_module.ts";
import type { edict_t } from "./progs/progs.ts";
import type { server_static_t, server_t } from "./server/server.ts";
import { Sys_Error } from "../platform/sys.ts";

export interface ServerContext {
  /**
   * Not in C: the game module the host runs (game_module.ts), or null before
   * Host_Init (or the dedicated server's Host_Init_Server) sets it
   */
  game: GameModule | null;
  /**
   * server_t, the local server (server.ts). Null until server.ts assigns it
   * at load. Typed as set: the server modules run only after that, and read
   * it as server_t. NET_Init can run before the assignment and still checks.
   */
  sv: server_t;
  /**
   * server_static_t, persistent server info (server.ts). Same as sv: null
   * until server.ts loads, typed as set because callers other than NET_Init
   * read it as present.
   */
  svs: server_static_t;
  /**
   * host.c: the skill the current level was spawned at, which can differ from
   * the skill cvar the user changes meanwhile (SV_SpawnServer sets it,
   * ED_LoadFromFile reads it)
   */
  current_skill: number;
  /** host.c: shuts down the server and client and unwinds to Host_Frame */
  Host_Error(error: string, ...args: unknown[]): never;
  /** host.c: frees the map's memory before a new one loads */
  Host_ClearMemory(): void;
  /** host.c: the quit command's shutdown */
  Host_Shutdown(): void;
  /** host.c: ends the local server, telling its clients */
  Host_ShutdownServer(crash: boolean): void;
  /** host.c in C, sv_main.ts here: drops host_client */
  SV_DropClient(crash: boolean): void;
  /** world.c: unlinks an edict from the areanodes (pr_edict.ts ED_Free) */
  SV_UnlinkEdict(ed: edict_t): void;
  /**
   * Ironwail sv_main.c: room in the signon buffer for a spawn function's
   * writes (pr_edict.ts ED_LoadFromFile)
   */
  SV_ReserveSignonSpace(numbytes: number): void;
  /** pr_cmds.c: the changeyaw builtin, which sv_move.c calls directly */
  PF_changeyaw(): void;
}

function _notRegistered(name: string): never {
  Sys_Error(name + ": not registered");
}

export const server_context: ServerContext = {
  game: null,
  // Null until server.ts loads. See sv and svs above. The assertion is the
  // pre-load value; server.ts replaces both before the server runs.
  sv: null!,
  svs: null!,
  current_skill: 0,
  // COM_HostError calls host.ts's Host_Error once it has loaded, and
  // otherwise throws a Host_Error-shaped Error (unit tests)
  Host_Error(error: string, ...args: unknown[]): never {
    return COM_HostError(
      args.length === 0 ? String(error) : [error, ...args].join(" "),
    );
  },
  Host_ClearMemory: () => _notRegistered("Host_ClearMemory"),
  Host_Shutdown: () => _notRegistered("Host_Shutdown"),
  Host_ShutdownServer: () => _notRegistered("Host_ShutdownServer"),
  SV_DropClient: () => _notRegistered("SV_DropClient"),
  SV_UnlinkEdict: () => {},
  SV_ReserveSignonSpace: () => {},
  PF_changeyaw: () => _notRegistered("PF_changeyaw"),
};
