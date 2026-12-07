// Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
// Quake script command processing module

import { CLIENT_OK, SERVER_OK } from "../../platform/trust.ts";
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
  Cbuf_Execute,
  Cbuf_Init,
  Cbuf_InsertText,
  Cbuf_IsEmpty,
  Cbuf_SetExecutor,
  Cbuf_Wait,
  type CbufMark,
  CMD_MARK_CSQC,
  CMD_MARK_NONE,
  CMD_MARK_SERVER,
} from "./cbuf.ts";

export {
  Cbuf_AddServerText,
  Cbuf_AddText,
  Cbuf_AddUntrustedQCText,
  Cbuf_Execute,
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
  src_client,
  src_command,
};

const MAX_ALIAS_NAME = 32;

// cmd_alias, cmd_source and cmd_functions are cmd_state's (cmd_state.ts)
// cmd_argc, cmd_argv, cmd_args and Cmd_CheckParm are cmd_args.ts's
// command buffer (Cbuf_*) is cbuf.ts's

// set with cmd_server_text while a CMD_MARK_CSQC command runs
let cmd_csqc_text = false;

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

// Web-only: each command by its lowercased name, for O(1) case-insensitive
// lookup (Cmd_ServerMayRun, Cmd_FindCommand, Cmd_ExecuteString). A later
// command whose lowercased name is the same replaces the earlier, matching
// WinQuake's newest-first linked-list search.
const cmd_by_lower = new Map<string, cmd_function_t>();

// Web-only: each alias by its lowercased name, for O(1) case-insensitive
// lookup (Cmd_AliasExists, Cmd_ExecuteString). Newest registration wins.
const cmd_alias_by_lower = new Map<string, cmdalias_t>();

function Cmd_RefreshLower(lower: string): void {
  let found: cmd_function_t | null = null;
  for (const cmd of cmd_state.cmd_functions.values()) {
    if (cmd.name.toLowerCase() === lower) found = cmd;
  }
  if (found !== null) cmd_by_lower.set(lower, found);
  else cmd_by_lower.delete(lower);
}

function Cmd_RefreshAliasLower(lower: string): void {
  let found: cmdalias_t | null = null;
  for (const alias of cmd_state.cmd_alias.values()) {
    if (alias.name.toLowerCase() === lower) found = alias;
  }
  if (found !== null) cmd_alias_by_lower.set(lower, found);
  else cmd_alias_by_lower.delete(lower);
}

/**
 * Web-only: the names of the commands registered with CLIENT_OK (read-only;
 * sv_user.ts SV_ClientCommandAllowed matches them as prefixes)
 */
export function Cmd_ClientNames(): readonly string[] {
  return cmd_client_names;
}

// The game's fallback default.cfg (GameModule.defaultCfg), from Cmd_Init
let _defaultCfg: string | null = null;

function Cmd_RunBufferedLine(
  line: string,
  source: string,
  mark: CbufMark,
): void {
  switch (mark) {
    case CMD_MARK_NONE:
      cmd_state.cmd_server_text = false;
      cmd_csqc_text = false;
      break;
    case CMD_MARK_SERVER:
      cmd_state.cmd_server_text = true;
      cmd_csqc_text = false;
      break;
    case CMD_MARK_CSQC:
      cmd_state.cmd_server_text = true;
      cmd_csqc_text = true;
      break;
    default: {
      const _exhaustive: never = mark;
      throw new Error(`Unexpected CbufMark: ${_exhaustive}`);
    }
  }

  cmd_state.cmd_text_source = source;
  try {
    Cmd_ExecuteString(line, src_command);
  } finally {
    cmd_state.cmd_text_source = "console";
    cmd_state.cmd_server_text = false;
    cmd_csqc_text = false;
  }
}

Cbuf_SetExecutor(Cmd_RunBufferedLine);

// COMMAND EXECUTION

/**
 * Registers the command system's commands. defaultCfg is the game's fallback
 * default.cfg (GameModule.defaultCfg, G6), run by "exec default.cfg" when no
 * pak has one; Icaro's addition to the C signature.
 * @param {string | null} [defaultCfg]
 */
export function Cmd_Init(defaultCfg: string | null = null): void {
  _defaultCfg = defaultCfg;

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
  flags = 0,
): void {
  // fail if the command is a variable name
  if (Cvar_VariableString(cmd_name).length > 0) {
    Con_Printf("Cmd_AddCommand: " + cmd_name + " already defined as a var\n");
    return;
  }

  // fail if the command already exists
  if (cmd_state.cmd_functions.has(cmd_name)) {
    Con_Printf("Cmd_AddCommand: " + cmd_name + " already defined\n");
    return;
  }

  const cmd: cmd_function_t = {
    name: cmd_name,
    fn,
    flags,
  };
  cmd_state.cmd_functions.set(cmd_name, cmd);
  cmd_by_lower.set(cmd_name.toLowerCase(), cmd);
  if ((flags & CLIENT_OK) !== 0) cmd_client_names.push(cmd_name);
}

/**
 * Not in C: removes a command a CSQC program registered (cl_csqc.ts). Only one
 * with no flags: CLIENT_OK names are also listed apart.
 */
export function Cmd_RemoveCommand(cmd_name: string): void {
  const cmd = cmd_state.cmd_functions.get(cmd_name);
  if (cmd === undefined || cmd.flags !== 0) return;
  cmd_state.cmd_functions.delete(cmd_name);
  Cmd_RefreshLower(cmd_name.toLowerCase());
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
  const cmd = cmd_by_lower.get(lower);
  if (cmd !== undefined) return (cmd.flags & SERVER_OK) !== 0;

  const v = Cvar_FindVar(lower);
  return v !== null && (v.flags & SERVER_OK) !== 0;
}

/**
 * Ironwail's Cmd_FindCommand (cmd.c): the command with this name, matched
 * case-insensitively, or null. id's Cmd_Exists above matches case.
 */
export function Cmd_FindCommand(cmd_name: string): cmd_function_t | null {
  return cmd_by_lower.get(cmd_name.toLowerCase()) ?? null;
}

/**
 * Ironwail's Cmd_AliasExists (cmd.c): whether an alias has this name, matched
 * case-insensitively.
 */
export function Cmd_AliasExists(aliasname: string): boolean {
  return cmd_alias_by_lower.has(aliasname.toLowerCase());
}

export function Cmd_CompleteCommand(partial: string): string | null {
  const len = partial.length;

  if (len === 0) {
    return null;
  }

  // check functions (newest first, matching WinQuake's prepended list)
  const names = Array.from(cmd_state.cmd_functions.keys());
  for (let i = names.length - 1; i >= 0; i--) {
    const name = names[i];
    if (name.substring(0, len) === partial) {
      return name;
    }
  }

  return null;
}

/**
 * A complete command line has been parsed, so try to execute it
 * FIXME: lookupnoadd the token to speed search?
 */
export function Cmd_ExecuteString(
  text: string,
  src: cmd_source_t = src_command,
): void {
  cmd_state.cmd_source = src;
  Cmd_TokenizeString(text);

  // execute the command line
  if (Cmd_Argc() === 0) {
    return; // no tokens
  }

  const lower = Cmd_Argv(0).toLowerCase();

  // web-only: a remote server runs only the allowed commands, never an alias
  if (
    cmd_state.cmd_server_text === true &&
    Cmd_ServerMayRun(Cmd_Argv(0)) === false &&
    (cmd_csqc_text === false || lower !== "cmd")
  ) {
    Con_DPrintf("Server tried to %s\n", text);
    return;
  }

  // check functions
  const cmd = cmd_by_lower.get(lower);
  if (cmd !== undefined) {
    if (cmd.fn !== null) cmd.fn();
    return;
  }

  // QuakeSpasm (cmd.c Cmd_ExecuteString): a client's command never runs an
  // alias or sets a cvar. id's C does both, so a guest whose line passed
  // SV_ClientCommandAllowed's prefix check ("say..." or "ban", which is no
  // command) could run the host's alias with the host's powers.
  if (src === src_client) {
    Con_DPrintf("Client tried to %s\n", text);
    return;
  }

  // check alias
  if (cmd_state.cmd_server_text === false) {
    const a = cmd_alias_by_lower.get(lower);
    if (a !== undefined) {
      Cbuf_InsertText(a.value);
      return;
    }
  }

  // check cvars
  if (!Cvar_Command()) {
    Con_Printf('Unknown command "' + Cmd_Argv(0) + '"\n');
  }
}

/**
 * Causes execution of the remainder of the command buffer to be delayed until
 * next frame.
 */
function Cmd_Wait_f(): void {
  Cbuf_Wait();
}

/** Rewrites what exec runs: text is the file's, or null when there is none */
type cmd_exec_filter_t = (name: string, text: string | null) => string | null;

let cmd_exec_filter: cmd_exec_filter_t | null = null;

/** Web-only: host.ts puts the web defaults and the saved config in here */
export function Cmd_SetExecFilter(filter: cmd_exec_filter_t | null): void {
  cmd_exec_filter = filter;
}

/** Executes a script file from the game data */
function Cmd_Exec_f(): void {
  if (Cmd_Argc() !== 2) {
    Con_Printf("exec <filename> : execute a script file\n");
    return;
  }

  let f = COM_LoadFileAsString(Cmd_Argv(1));
  // Ironwail: the 2021 re-release's id1/pak0.pak has no default.cfg, so run
  // the embedded one instead (the game module's default_cfg.ts)
  if (f === null && Cmd_Argv(1) === "default.cfg" && _defaultCfg !== null) {
    f = _defaultCfg;
  }
  if (cmd_exec_filter !== null) f = cmd_exec_filter(Cmd_Argv(1), f);
  if (f === null) {
    Con_Printf("couldn't exec " + Cmd_Argv(1) + "\n");
    return;
  }

  Con_Printf("execing " + Cmd_Argv(1) + "\n");

  Cbuf_InsertText(f, Cmd_Argv(1).toLowerCase());
}

/** Just prints the rest of the line to the console */
function Cmd_Echo_f(): void {
  for (let i = 1; i < Cmd_Argc(); i++) {
    Con_Printf(Cmd_Argv(i) + " ");
  }
  Con_Printf("\n");
}

/**
 * Creates a new command that executes a command string (possibly ; separated)
 */
function Cmd_Alias_f(): void {
  if (Cmd_Argc() === 1) {
    Con_Printf("Current alias commands:\n");
    const aliases = Array.from(cmd_state.cmd_alias.values());
    for (let i = aliases.length - 1; i >= 0; i--) {
      const a = aliases[i];
      Con_Printf(a.name + " : " + a.value + "\n");
    }

    return;
  }

  // johnfitz: "alias name" prints that alias, in Ironwail's format. id's
  // C would set it to an empty string.
  if (Cmd_Argc() === 2) {
    const a = cmd_state.cmd_alias.get(Cmd_Argv(1));
    if (a !== undefined) {
      Con_Printf("   " + a.name + ": " + a.value);
    }
    return;
  }

  const s = Cmd_Argv(1);
  if (s.length >= MAX_ALIAS_NAME) {
    Con_Printf("Alias name is too long\n");
    return;
  }

  // copy the rest of the command line (keeping C's trailing space)
  let cmd = "";
  const c = Cmd_Argc();
  for (let i = 2; i < c; i++) {
    cmd += Cmd_Argv(i);
    if (i !== c) {
      cmd += " ";
    }
  }
  cmd += "\n";

  // if the alias already exists, reuse it in place
  const existing = cmd_state.cmd_alias.get(s);
  if (existing !== undefined) {
    existing.value = cmd;
    return;
  }

  const a: cmdalias_t = { name: s, value: cmd };
  cmd_state.cmd_alias.set(s, a);
  cmd_alias_by_lower.set(s.toLowerCase(), a);
}

// Cmd_Unalias_f -- johnfitz
function Cmd_Unalias_f(): void {
  switch (Cmd_Argc()) {
    default:
    case 1:
      Con_Printf("unalias <name> : delete alias\n");
      break;
    case 2: {
      const name = Cmd_Argv(1);
      if (cmd_state.cmd_alias.delete(name)) {
        Cmd_RefreshAliasLower(name.toLowerCase());
        return;
      }

      Con_Printf("No alias named " + name + "\n");
      break;
    }
  }
}

// Cmd_Unaliasall_f -- johnfitz
function Cmd_Unaliasall_f(): void {
  cmd_state.cmd_alias.clear();
  cmd_alias_by_lower.clear();
}

// Cmd_List_f -- johnfitz
//
// Ironwail's cmd_functions is kept sorted; this port's is not, so the names
// are sorted here.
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
    Con_Printf("   " + name + "\n");
  }

  Con_Printf(
    names.length + " commands" +
      (partial !== null ? ' beginning with "' + partial + '"' : "") + "\n",
  );
}

// Cmd_ListAllContaining -- Ironwail
//
// Lists the commands and cvars whose names contain substr, ignoring case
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
    Con_Printf("   " + name + "\n");
  }

  const vars = [];
  for (const v of cvar_state.cvar_vars.values()) {
    if (v.name.toLowerCase().includes(needle)) {
      vars.push(v);
    }
  }
  vars.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const v of vars) {
    hits++;
    Con_Printf("   " + v.name + ' (current value: "' + v.string + '")\n');
  }

  const plural = hits === 1 ? "" : "s";
  if (hits === 0) {
    Con_Printf("no cvars/commands contain '" + substr + "'\n");
  } else {
    Con_Printf(
      hits + " cvar" + plural + "/command" + plural + " containing '" + substr +
        "'\n",
    );
  }
}

// Cmd_Apropos_f -- Ironwail
//
// apropos and find
function Cmd_Apropos_f(): void {
  const substr = Cmd_Argv(1);
  if (substr === "") {
    Con_Printf(
      Cmd_Argv(0) +
        " <substring> : search through commands and cvars for the given substring\n",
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
  let s = 0;
  for (let i = 1; i < com_args_state.com_argc; i++) {
    if (com_args_state.com_argv[i] == null) {
      continue; // NEXTSTEP nulls out -NXHost
    }
    s += com_args_state.com_argv[i].length + 1;
  }

  if (s === 0) {
    return;
  }

  let text = "";
  for (let i = 1; i < com_args_state.com_argc; i++) {
    if (com_args_state.com_argv[i] == null) {
      continue; // NEXTSTEP nulls out -NXHost
    }
    text += com_args_state.com_argv[i];
    if (i !== com_args_state.com_argc - 1) {
      text += " ";
    }
  }

  // pull out the commands
  let build = "";

  for (let i = 0; i < text.length - 1; i++) {
    if (text.charAt(i) === "+") {
      i++;

      let j = i;
      while (
        j < text.length && text.charAt(j) !== "+" && text.charAt(j) !== "-"
      ) {
        j++;
      }

      build += text.substring(i, j);
      build += "\n";
      i = j - 1;
    }
  }

  if (build.length > 0) {
    // the command line's, not quake.rc's, which runs stuffcmds
    Cbuf_InsertText(build, "console");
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
    Con_Printf("Can't \"" + Cmd_Argv(0) + '", not connected\n');
    return;
  }

  if (cls.demoplayback) {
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
