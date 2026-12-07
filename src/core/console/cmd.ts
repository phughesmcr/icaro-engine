/**
 * Quake script command registry, execution, aliases, and built-in console
 * commands (`exec`, `echo`, `alias`, `cmdlist`, `stuffcmds`, `wait`), plus
 * web-only trust enforcement for remote `svc_stufftext` and client commands.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
 *
 * @module
 */

import { CLIENT_OK, SERVER_OK, type TrustFlags } from "../../platform/trust.ts";
import { SZ_Print } from "../sz.ts";
import { MSG_WriteByte } from "../msg.ts";
import { Con_DPrintf, Con_Printf } from "../com_args.ts";
import {
  Cvar_Command,
  Cvar_FindVar,
  Cvar_Init,
  Cvar_VariableString,
} from "./cvar.ts";
import { COM_LoadFileAsString } from "../pak.ts";
import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import { STORAGE_RegisterPort } from "../../platform/userdata_port.ts";
import {
  type cmd_function_t,
  type cmd_source_t,
  cmd_state,
  type cmdalias_t,
  type CmdExecutionContext,
  src_client,
  src_command,
  type xcommand_t,
} from "./cmd_state.ts";
import { ca_connected, client_host_state } from "../client_host.ts";
import { clc_stringcmd } from "../protocol_defs.ts";
import { cvar_state } from "./cvar_state.ts";
import { com_args_state } from "../com_args_state.ts";
import {
  Cmd_Argc,
  Cmd_Args,
  Cmd_Argv,
  Cmd_CheckParm,
  Cmd_Exists,
  Cmd_FromServer,
  Cmd_TokenizeString,
} from "./cmd_args.ts";
import {
  Cbuf_AddServerText,
  Cbuf_AddText,
  Cbuf_AddUntrustedQCText,
  Cbuf_ExecuteWith,
  Cbuf_Init,
  Cbuf_InsertText,
  Cbuf_IsEmpty,
  Cbuf_Wait,
  type CbufMark,
  type CbufRunLine,
  CMD_MARK_CSQC,
  CMD_MARK_NONE,
  CMD_MARK_SERVER,
} from "./cbuf.ts";

export {
  Cbuf_AddServerText,
  Cbuf_AddText,
  Cbuf_AddUntrustedQCText,
  Cbuf_Init,
  Cbuf_InsertText,
  Cbuf_IsEmpty,
  Cbuf_Wait,
  Cmd_Argc,
  Cmd_Args,
  Cmd_Argv,
  Cmd_CheckParm,
  Cmd_Exists,
  Cmd_FromServer,
  type cmd_source_t,
  Cmd_TokenizeString,
  type CmdExecutionContext,
  src_client,
  src_command,
  type TrustFlags,
};

const MAX_ALIAS_NAME = 32;

// cmd_alias, cmd_source and cmd_functions are cmd_state's (cmd_state.ts)
// cmd_argc, cmd_argv, cmd_args and Cmd_CheckParm are cmd_args.ts's
// command buffer (Cbuf_*) is cbuf.ts's

// What a remote server may run is the SERVER_OK flag (platform/trust.ts),
// declared where each command or cvar is defined with the stuffcmd that needs
// it. The flagged names come from the stuffcmd calls in id's rerelease QuakeC
// (quake-rerelease-qc: quakec, quakec_hipnotic, quakec_rogue, quakec_ctf,
// quakec_mg1, quakec_mg3) and the main mods' sources (Arcane Dimensions,
// Copper, Alkaline, progs_dump, LibreQuake), and the text the engine's own
// server stuffs. No bind, alias, exec, connect or file-writing command has
// it, nor any that changes state a disconnect can't undo (Arcane
// Dimensions' gl_texturemode toggle). Any cvar a server changes is neither
// saved nor kept after disconnect (cvar.ts Cvar_RestoreServerChanges).

// cmd_state.cmd_server_text is set while a command from Cbuf_AddServerText
// runs; cvar.ts reads it through Cmd_FromServer (cmd_args.ts)

// Web-only: the names of the CLIENT_OK commands, in registration order, so
// SV_ClientCommandAllowed doesn't walk every command for each stringcmd
const cmd_client_names: string[] = [];

/**
 * Web-only: pairs an exact-keyed Map on `cmd_state` with a lowercased lookup
 * Map for O(1) case-insensitive matching. A later registration whose lowercased
 * name matches replaces the earlier, and deleting it restores the newest
 * remaining twin, matching WinQuake's prepended linked-list search.
 */
class CaseInsensitiveIndex<T extends { readonly name: string }> {
  readonly #primary: Map<string, T>;
  readonly #byLower = new Map<string, T>();

  constructor(primary: Map<string, T>) {
    this.#primary = primary;
  }

  has(name: string): boolean {
    return this.#primary.has(name);
  }

  get(name: string): T | undefined {
    return this.#primary.get(name);
  }

  getByLower(lower: string): T | undefined {
    return this.#byLower.get(lower);
  }

  hasIgnoreCase(name: string): boolean {
    return this.#byLower.has(name.toLowerCase());
  }

  set(entry: T): void {
    this.#primary.set(entry.name, entry);
    this.#byLower.set(entry.name.toLowerCase(), entry);
  }

  delete(name: string): boolean {
    if (this.#primary.delete(name) === false) return false;
    const lower = name.toLowerCase();
    let found: T | null = null;
    for (const entry of this.#primary.values()) {
      if (entry.name.toLowerCase() === lower) found = entry;
    }
    if (found !== null) this.#byLower.set(lower, found);
    else this.#byLower.delete(lower);
    return true;
  }

  clear(): void {
    this.#primary.clear();
    this.#byLower.clear();
  }
}

const cmdIndex = new CaseInsensitiveIndex<cmd_function_t>(
  cmd_state.cmd_functions,
);
const aliasIndex = new CaseInsensitiveIndex<cmdalias_t>(cmd_state.cmd_alias);

/**
 * Web-only: the names of the commands registered with CLIENT_OK (read-only;
 * sv_user.ts SV_ClientCommandAllowed matches them as prefixes)
 */
export function Cmd_ClientNames(): readonly string[] {
  return cmd_client_names;
}

// The game's fallback default.cfg (GameModule.defaultCfg), from Cmd_Init
let gameDefaultCfg: string | null = null;

function Cmd_RunBufferedLine(
  line: string,
  source: string,
  mark: CbufMark,
): void {
  let fromServer = false;
  let csqcUntrusted = false;
  switch (mark) {
    case CMD_MARK_NONE:
      break;
    case CMD_MARK_SERVER:
      fromServer = true;
      break;
    case CMD_MARK_CSQC:
      fromServer = true;
      csqcUntrusted = true;
      break;
    default: {
      const _exhaustive: never = mark;
      throw new Error(`Unexpected CbufMark: ${_exhaustive}`);
    }
  }

  Cmd_ExecuteString(line, src_command, {
    source: src_command,
    textSource: source,
    fromServer,
    csqcUntrusted,
  });
}

/** Executes queued commands from the command buffer (WinQuake `cmd.c`). */
export function Cbuf_Execute(
  runLine: CbufRunLine = Cmd_RunBufferedLine,
): void {
  Cbuf_ExecuteWith(runLine);
}

/**
 * Registers the command system's commands. `defaultCfg` is the game's fallback
 * `default.cfg` (`GameModule.defaultCfg`), run by `exec default.cfg` when no
 * pak has one (Icaro addition to WinQuake `cmd.c`).
 */
export function Cmd_Init(defaultCfg: string | null = null): void {
  gameDefaultCfg = defaultCfg;

  // register our commands
  Cmd_AddCommand("stuffcmds", Cmd_StuffCmds_f);
  Cmd_AddCommand("exec", Cmd_Exec_f);
  Cmd_AddCommand("echo", Cmd_Echo_f);
  Cmd_AddCommand("alias", Cmd_Alias_f);
  Cmd_AddCommand("cmd", Cmd_ForwardToServer);
  Cmd_AddCommand("wait", Cmd_Wait_f);

  // johnfitz / Ironwail
  Cmd_AddCommand("cmdlist", Cmd_List_f);
  Cmd_AddCommand("unalias", Cmd_Unalias_f);
  Cmd_AddCommand("unaliasall", Cmd_Unaliasall_f);
  Cmd_AddCommand("apropos", Cmd_Apropos_f);
  Cmd_AddCommand("find", Cmd_Apropos_f);

  // Ironwail calls Cvar_Init from Host_Init, after Cmd_Init. The room
  // server (server/game_server.ts) calls Cmd_Init but not Host_Init, so the
  // cvar commands are registered here to reach both. cvar.ts doesn't import
  // this module (it imports cvar.ts), so Cmd_AddCommand is passed explicitly.
  Cvar_Init(Cmd_AddCommand);
}

/**
 * Registers a console command. flags (web-only, default 0: untrusted) says
 * who other than the player may run it: SERVER_OK and CLIENT_OK, from
 * platform/trust.ts, where the trust model is described.
 */
export function Cmd_AddCommand(
  cmd_name: string,
  fn: xcommand_t | null,
  flags: TrustFlags = 0,
): void {
  // fail if the command is a variable name
  if (Cvar_VariableString(cmd_name).length > 0) {
    Con_Printf(`Cmd_AddCommand: ${cmd_name} already defined as a var\n`);
    return;
  }

  // fail if the command already exists
  if (cmdIndex.has(cmd_name) === true) {
    Con_Printf(`Cmd_AddCommand: ${cmd_name} already defined\n`);
    return;
  }

  const cmd: cmd_function_t = {
    name: cmd_name,
    fn,
    flags,
  };
  cmdIndex.set(cmd);
  if ((flags & CLIENT_OK) !== 0) cmd_client_names.push(cmd_name);
}

/**
 * Not in C: removes a command a CSQC program registered (cl_csqc.ts). Only one
 * with no flags: CLIENT_OK names are also listed apart.
 */
export function Cmd_RemoveCommand(cmd_name: string): void {
  const cmd = cmdIndex.get(cmd_name);
  if (cmd === undefined || cmd.flags !== 0) return;
  cmdIndex.delete(cmd_name);
}

/**
 * Web-only: whether a remote server's stuffcmd may run name, a command or a
 * cvar (SERVER_OK). The name is lowercased, as the old allowlist compared
 * it: commands then match in any case, as Cmd_ExecuteString runs them, and
 * a cvar only by its lowercase name. A cvar name in another case passes here
 * and then finds no cvar (Cvar_Command matches case), as it did before.
 */
export function Cmd_ServerMayRun(name: string): boolean {
  const lower = name.toLowerCase();
  const cmd = cmdIndex.getByLower(lower);
  if (cmd !== undefined) return (cmd.flags & SERVER_OK) !== 0;

  const cvar = Cvar_FindVar(lower);
  return cvar !== null && (cvar.flags & SERVER_OK) !== 0;
}

/**
 * Ironwail's Cmd_FindCommand (cmd.c): the command with this name, matched
 * case-insensitively, or null. id's Cmd_Exists above matches case.
 */
export function Cmd_FindCommand(cmd_name: string): cmd_function_t | null {
  return cmdIndex.getByLower(cmd_name.toLowerCase()) ?? null;
}

/**
 * Ironwail's Cmd_AliasExists (cmd.c): whether an alias has this name, matched
 * case-insensitively.
 */
export function Cmd_AliasExists(aliasname: string): boolean {
  return aliasIndex.hasIgnoreCase(aliasname);
}

/**
 * Returns the most recently registered command whose name starts with `partial`,
 * or null if none matches (WinQuake `cmd.c` `Cmd_CompleteCommand`).
 */
export function Cmd_CompleteCommand(partial: string): string | null {
  if (partial.length === 0) {
    return null;
  }

  // check functions (newest first, matching WinQuake's prepended list)
  let match: string | null = null;
  for (const name of cmd_state.cmd_functions.keys()) {
    if (name.startsWith(partial)) {
      match = name;
    }
  }

  return match;
}

/**
 * Tokenizes and executes a single command line as a command, alias, or cvar
 * (WinQuake / QuakeSpasm `cmd.c` `Cmd_ExecuteString`).
 */
export function Cmd_ExecuteString(
  text: string,
  src: cmd_source_t = src_command,
  ctx?: Partial<CmdExecutionContext>,
): void {
  const prevSource = cmd_state.cmd_source;
  const prevServerText = cmd_state.cmd_server_text;
  const prevTextSource = cmd_state.cmd_text_source;

  const resolvedSource = ctx?.source ?? src;
  const fromServer = ctx?.fromServer ?? cmd_state.cmd_server_text;
  const textSource = ctx?.textSource ?? cmd_state.cmd_text_source;
  const csqcUntrusted = ctx?.csqcUntrusted ?? false;

  const execCtx: CmdExecutionContext = {
    source: resolvedSource,
    textSource,
    fromServer,
    csqcUntrusted,
  };

  cmd_state.cmd_source = resolvedSource;
  cmd_state.cmd_server_text = fromServer;
  cmd_state.cmd_text_source = textSource;

  try {
    Cmd_TokenizeString(text);

    // execute the command line
    if (Cmd_Argc() === 0) {
      return; // no tokens
    }

    const lower = Cmd_Argv(0).toLowerCase();

    // web-only: a remote server runs only the allowed commands, never an alias
    if (
      fromServer === true &&
      Cmd_ServerMayRun(Cmd_Argv(0)) === false &&
      (csqcUntrusted === false || lower !== "cmd")
    ) {
      Con_DPrintf("Server tried to %s\n", text);
      return;
    }

    // check functions
    const cmd = cmdIndex.getByLower(lower);
    if (cmd !== undefined) {
      if (cmd.fn !== null) cmd.fn();
      return;
    }

    // QuakeSpasm (cmd.c Cmd_ExecuteString): a client's command never runs an
    // alias or sets a cvar. id's C does both, so a guest whose line passed
    // SV_ClientCommandAllowed's prefix check ("say..." or "ban", which is no
    // command) could run the host's alias with the host's powers.
    if (resolvedSource === src_client) {
      Con_DPrintf("Client tried to %s\n", text);
      return;
    }

    // check alias
    if (fromServer === false) {
      const alias = aliasIndex.getByLower(lower);
      if (alias !== undefined) {
        Cbuf_InsertText(alias.value);
        return;
      }
    }

    // check cvars
    if (Cvar_Command(execCtx) === false) {
      Con_Printf(`Unknown command "${Cmd_Argv(0)}"\n`);
    }
  } finally {
    cmd_state.cmd_source = prevSource;
    cmd_state.cmd_server_text = prevServerText;
    cmd_state.cmd_text_source = prevTextSource;
  }
}

/**
 * Causes execution of the remainder of the command buffer to be delayed until
 * next frame.
 */
function Cmd_Wait_f(): void {
  Cbuf_Wait();
}

/** Rewrites script text loaded by `exec`; `text` is the file's contents, or null when missing. */
export type CmdExecFilter = (
  name: string,
  text: string | null,
) => string | null;

let cmd_exec_filter: CmdExecFilter | null = null;

/** Web-only: registers a filter (`host.ts`) that injects web defaults and saved configs into `exec`. */
export function Cmd_SetExecFilter(filter: CmdExecFilter | null): void {
  cmd_exec_filter = filter;
}

/** Executes a script file from the game data */
function Cmd_Exec_f(): void {
  if (Cmd_Argc() !== 2) {
    Con_Printf("exec <filename> : execute a script file\n");
    return;
  }

  const file = Cmd_Argv(1);
  let fileText = COM_LoadFileAsString(file);
  // Ironwail: the 2021 re-release's id1/pak0.pak has no default.cfg, so run
  // the embedded one instead (the game module's default_cfg.ts)
  if (fileText === null && file === "default.cfg" && gameDefaultCfg !== null) {
    fileText = gameDefaultCfg;
  }
  if (cmd_exec_filter !== null) fileText = cmd_exec_filter(file, fileText);
  if (fileText === null) {
    Con_Printf(`couldn't exec ${file}\n`);
    return;
  }

  Con_Printf(`execing ${file}\n`);

  Cbuf_InsertText(fileText, file.toLowerCase());
}

/** Just prints the rest of the line to the console */
function Cmd_Echo_f(): void {
  for (let i = 1; i < Cmd_Argc(); i++) {
    Con_Printf(`${Cmd_Argv(i)} `);
  }
  Con_Printf("\n");
}

/**
 * Creates a new command that executes a command string (possibly ; separated)
 */
function Cmd_Alias_f(): void {
  const argc = Cmd_Argc();
  if (argc === 1) {
    Con_Printf("Current alias commands:\n");
    const aliases = Array.from(cmd_state.cmd_alias.values());
    for (let i = aliases.length - 1; i >= 0; i--) {
      const alias = aliases[i];
      Con_Printf(`${alias.name} : ${alias.value}\n`);
    }
    return;
  }

  // johnfitz: "alias name" prints that alias, in Ironwail's format. id's
  // C would set it to an empty string.
  if (argc === 2) {
    const alias = aliasIndex.get(Cmd_Argv(1));
    if (alias !== undefined) {
      Con_Printf(`   ${alias.name}: ${alias.value}`);
    }
    return;
  }

  const aliasName = Cmd_Argv(1);
  if (aliasName.length >= MAX_ALIAS_NAME) {
    Con_Printf("Alias name is too long\n");
    return;
  }

  // copy the rest of the command line (keeping C's trailing space)
  const parts: string[] = [];
  for (let i = 2; i < argc; i++) {
    parts.push(Cmd_Argv(i));
  }
  const cmd = `${parts.join(" ")} \n`;

  // if the alias already exists, reuse it in place
  const existing = aliasIndex.get(aliasName);
  if (existing !== undefined) {
    existing.value = cmd;
    return;
  }

  aliasIndex.set({ name: aliasName, value: cmd });
}

/** Deletes a single console alias by name (`unalias`, QuakeSpasm `cmd.c` `Cmd_Unalias_f`). */
function Cmd_Unalias_f(): void {
  if (Cmd_Argc() !== 2) {
    Con_Printf("unalias <name> : delete alias\n");
    return;
  }

  const name = Cmd_Argv(1);
  if (aliasIndex.delete(name) === true) {
    return;
  }

  Con_Printf(`No alias named ${name}\n`);
}

/** Deletes all registered console aliases (`unaliasall`, QuakeSpasm `cmd.c` `Cmd_Unaliasall_f`). */
function Cmd_Unaliasall_f(): void {
  aliasIndex.clear();
}

/**
 * Prints registered commands in alphabetical order, optionally filtered by a
 * prefix (`cmdlist`, QuakeSpasm / Ironwail `cmd.c` `Cmd_List_f`).
 */
function Cmd_List_f(): void {
  const partial = Cmd_Argc() > 1 ? Cmd_Argv(1) : null;

  const names: string[] = [];
  for (const name of cmd_state.cmd_functions.keys()) {
    if (partial === null || name.startsWith(partial)) {
      names.push(name);
    }
  }
  names.sort();

  for (const name of names) {
    Con_Printf(`   ${name}\n`);
  }

  const suffix = partial !== null ? ` beginning with "${partial}"` : "";
  Con_Printf(`${names.length} commands${suffix}\n`);
}

/**
 * Lists all commands and cvars whose names contain `substr`, ignoring case
 * (Ironwail `cmd.c` `Cmd_ListAllContaining`).
 */
function Cmd_ListAllContaining(substr: string): void {
  const needle = substr.toLowerCase();
  let hits = 0;

  const names: string[] = [];
  for (const name of cmd_state.cmd_functions.keys()) {
    if (name.toLowerCase().includes(needle)) {
      names.push(name);
    }
  }
  names.sort();
  for (const name of names) {
    hits++;
    Con_Printf(`   ${name}\n`);
  }

  const vars = [];
  for (const cvar of cvar_state.cvar_vars.values()) {
    if (cvar.name.toLowerCase().includes(needle)) {
      vars.push(cvar);
    }
  }
  vars.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const cvar of vars) {
    hits++;
    Con_Printf(`   ${cvar.name} (current value: "${cvar.string}")\n`);
  }

  const plural = hits === 1 ? "" : "s";
  if (hits === 0) {
    Con_Printf(`no cvars/commands contain '${substr}'\n`);
  } else {
    Con_Printf(
      `${hits} cvar${plural}/command${plural} containing '${substr}'\n`,
    );
  }
}

/**
 * Searches commands and cvars for a substring (`apropos` / `find`, Ironwail
 * `cmd.c` `Cmd_Apropos_f`).
 */
function Cmd_Apropos_f(): void {
  const substr = Cmd_Argv(1);
  if (substr === "") {
    Con_Printf(
      `${
        Cmd_Argv(0)
      } <substring> : search through commands and cvars for the given substring\n`,
    );
    return;
  }

  Cmd_ListAllContaining(substr);
}

/**
 * Adds command line parameters as script statements
 * Commands lead with a +, and continue until a - or another +
 */
function Cmd_StuffCmds_f(): void {
  if (Cmd_Argc() !== 1) {
    Con_Printf("stuffcmds : execute command line parameters\n");
    return;
  }

  // build the combined string to parse from
  const args: string[] = [];
  for (let i = 1; i < com_args_state.com_argc; i++) {
    const arg = com_args_state.com_argv[i];
    if (arg === null || arg === undefined) {
      continue; // NEXTSTEP nulls out -NXHost
    }
    args.push(arg);
  }

  if (args.length === 0) {
    return;
  }

  const text = args.join(" ");

  // pull out the commands
  const cmds: string[] = [];
  const len = text.length;
  for (let i = 0; i < len - 1; i++) {
    if (text.charCodeAt(i) === 43) { // '+'
      i++;

      let j = i;
      while (j < len) {
        const ch = text.charCodeAt(j);
        if (ch === 43 || ch === 45) break; // '+' or '-'
        j++;
      }

      cmds.push(text.slice(i, j), "\n");
      i = j - 1;
    }
  }

  if (cmds.length > 0) {
    // the command line's, not quake.rc's, which runs stuffcmds
    Cbuf_InsertText(cmds.join(""), "console");
  }
}

/** Sends the entire command line over to the server */
export function Cmd_ForwardToServer(): void {
  // The client through the host's port (client_host.ts)
  const clhost = client_host_state.host;
  if (clhost === null) {
    Con_Printf("Cmd_ForwardToServer: client not initialized\n");
    return;
  }

  const cls = clhost.cls;
  if (cls.state !== ca_connected) {
    Con_Printf(`Can't "${Cmd_Argv(0)}", not connected\n`);
    return;
  }

  if (cls.demoplayback === true) {
    return; // not really connected
  }

  MSG_WriteByte(cls.message, clc_stringcmd);

  // If the command isn't "cmd", write the command name
  if (Cmd_Argv(0).toLowerCase() !== "cmd") {
    SZ_Print(cls.message, Cmd_Argv(0));
    SZ_Print(cls.message, " ");
  }

  // Write the arguments or just a newline
  const args = Cmd_Args();
  if (Cmd_Argc() > 1 && args !== null) {
    SZ_Print(cls.message, args);
  } else {
    SZ_Print(cls.message, "\n");
  }
}

INPUT_RegisterPort({
  cbufAddText: Cbuf_AddText,
  cmdAddCommand: Cmd_AddCommand,
  cmdArgc: Cmd_Argc,
  cmdArgv: Cmd_Argv,
});

STORAGE_RegisterPort({
  cbufAddText: Cbuf_AddText,
  cmdAddCommand: Cmd_AddCommand,
});
