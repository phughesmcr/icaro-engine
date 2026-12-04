// Web-only developer tool, no Quake equivalent: read-only inspection of
// console commands and aliases (Phase 8 step 8.6,
// docs/design/agent-tools-design-2026-12.md). A dev session calls these as
// dev("commands", "find", "cl_*") or dev("commands", "get", "say"), headless
// or on the Vite dev server, so arguments and results are plain JSON. Nothing
// here writes engine state, and nothing the game or the room server loads may
// import src/app/dev/.
//
// Names match without case, as Cmd_ExecuteString runs them. An alias has no
// trust flags: neither a remote server nor a remote client can run one
// (cmd.ts Cmd_ExecuteString).

import { Cmd_FindCommand, Cmd_ServerMayRun } from "../../core/cmd.ts";
import { cmd_state } from "../../core/cmd_state.ts";
import { Dev_Matches, Dev_TrustNames } from "./cvars.ts";

export interface dev_command_t {
  name: string;
  /**
   * platform/trust.ts: "SERVER_OK", "CLIENT_OK" (which a client's command
   * only has to start with; sv_user.ts)
   */
  trust: string[];
}

export interface dev_alias_t {
  name: string;
  /** the command text it inserts */
  value: string;
  /** always empty */
  trust: string[];
}

export interface dev_name_t {
  name: string;
  command: dev_command_t | null;
  /** a command of the same name runs instead of the alias */
  alias: dev_alias_t | null;
  /**
   * Cmd_ServerMayRun: whether a remote server's stuffcmd of this name runs,
   * as a command or by setting a cvar
   */
  serverMayRun: boolean;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : 1;

/** The command and the alias with this name */
export function get(name: string): dev_name_t {
  const lower = name.toLowerCase();
  const cmd = Cmd_FindCommand(name);
  let alias: dev_alias_t | null = null;
  for (let a = cmd_state.cmd_alias; a !== null; a = a.next) {
    if (a.name.toLowerCase() === lower) {
      alias = { name: a.name, value: a.value, trust: [] };
      break;
    }
  }
  return {
    name,
    command: cmd === null ?
      null :
      { name: cmd.name, trust: Dev_TrustNames(cmd.flags) },
    alias,
    serverMayRun: Cmd_ServerMayRun(name),
  };
}

/**
 * The commands and aliases whose names match pattern (* and ?; without them,
 * the whole name), each sorted by name
 */
export function find(
  pattern = "*",
): { commands: dev_command_t[]; aliases: dev_alias_t[] } {
  const lower = pattern.toLowerCase();
  const commands: dev_command_t[] = [];
  for (let c = cmd_state.cmd_functions; c !== null; c = c.next) {
    if (Dev_Matches(lower, c.name.toLowerCase())) {
      commands.push({ name: c.name, trust: Dev_TrustNames(c.flags) });
    }
  }
  const aliases: dev_alias_t[] = [];
  for (let a = cmd_state.cmd_alias; a !== null; a = a.next) {
    if (Dev_Matches(lower, a.name.toLowerCase())) {
      aliases.push({ name: a.name, value: a.value, trust: [] });
    }
  }
  return {
    commands: commands.sort(byName),
    aliases: aliases.sort(byName),
  };
}
