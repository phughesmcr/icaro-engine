// Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
// Quake script command processing module

import { CLIENT_OK, SERVER_OK } from "../../platform/trust.ts";
import { sizebuf_t, SZ_Alloc, SZ_Clear, SZ_Print, SZ_Write } from "../sz.ts";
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
  Cmd_Exists,
  Cmd_FromServer,
  Cmd_TokenizeString,
} from "./cmd_args.ts";

export {
  Cmd_Argc,
  Cmd_Args,
  Cmd_Argv,
  Cmd_Exists,
  Cmd_FromServer,
  type cmd_source_t,
  Cmd_TokenizeString,
  src_client,
  src_command,
};

// COMMAND BUFFER

const MAX_ALIAS_NAME = 32;

const cmd_text = new sizebuf_t();

// Web-only: where each byte of cmd_text came from, as an index into
// cmd_sources, moved along with the text. It is how a cvar's source names the
// config that set it (cvar.ts). The table holds each name once, so running a
// line allocates nothing for it.
let cmd_text_tags = new Uint8Array(0);
const cmd_sources = ["console"];

// cmd_alias, cmd_source and cmd_functions are cmd_state's (cmd_state.ts)
let cmd_wait = false;

// cmd_argc, cmd_argv and cmd_args are cmd_args.ts's, with Cmd_TokenizeString

// Deviation (web-only, no C equivalent): text a remote server stuffs into the
// client (svc_stufftext) is untrusted. In id's C it went straight to
// Cbuf_AddText and could run anything: bind keys, write the config, connect
// elsewhere. Cbuf_AddServerText marks each of its commands with this byte,
// Cbuf_Execute carries the mark to every ';'-separated command of the line,
// and Cmd_ExecuteString runs a marked command only if Cmd_ServerMayRun
// allows it (the SERVER_OK flag). Text from the player's own local server is
// not marked and runs as in C (cl_parse.ts CL_ParseStuffText decides). The
// byte is whitespace to COM_Parse, so a stray one changes no tokens.
const CMD_SERVER_MARK = 0x01;
// The same for a CSQC program's localcmd on a server that isn't the player's
// own (cl_csqc.ts), whose text may use "cmd" too: it reaches only that server
const CMD_CSQC_MARK = 0x02;
// set with cmd_server_text while a CMD_CSQC_MARK command runs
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

export function Cbuf_Init(): void {
  // space for commands and script files. id's 8192; QuakeSpasm/Ironwail
  // (Spike) raise it for large configs full of comments
  SZ_Alloc(cmd_text, 1 << 18);
  cmd_text_tags = new Uint8Array(cmd_text.maxsize);
}

/** The index of source in cmd_sources; a full table gives "console" */
function Cbuf_SourceTag(source: string): number {
  const tag = cmd_sources.indexOf(source);
  if (tag !== -1) return tag;
  if (cmd_sources.length > 255) return 0;
  return cmd_sources.push(source) - 1;
}

/**
 * Adds command text at the end of the buffer. source is Icaro's addition: the
 * file the text is from, if any (see cmd_text_tags).
 */
export function Cbuf_AddText(text: string, source = "console"): void {
  const l = text.length;

  if (cmd_text.cursize + l >= cmd_text.maxsize) {
    Con_Printf("Cbuf_AddText: overflow\n");
    return;
  }

  for (let i = 0; i < l; i++) {
    cmd_text.data[cmd_text.cursize + i] = text.charCodeAt(i);
  }
  cmd_text_tags.fill(
    Cbuf_SourceTag(source),
    cmd_text.cursize,
    cmd_text.cursize + l,
  );
  cmd_text.cursize += l;
}

/**
 * Web-only: adds whole lines of text from a remote server (svc_stufftext),
 * each marked so that only SERVER_OK commands and cvars run (Cmd_ServerMayRun).
 */
export function Cbuf_AddServerText(text: string): void {
  Cbuf_AddMarkedText(text, CMD_SERVER_MARK);
}

/**
 * Web-only: Cbuf_AddServerText for a CSQC program's localcmd where the server
 * isn't the player's own: "cmd" runs too (docs/design/csqc-design-2026-12.md).
 */
export function Cbuf_AddUntrustedQCText(text: string): void {
  Cbuf_AddMarkedText(text, CMD_CSQC_MARK);
}

function Cbuf_AddMarkedText(text: string, markByte: number): void {
  let marked = "";
  // a command left without its newline would take the server's text as
  // arguments
  if (cmd_text.cursize > 0 && cmd_text.data[cmd_text.cursize - 1] !== 0x0A) {
    marked = "\n";
  }

  // Cbuf_Execute always ends a command at '\n', even inside quotes, so each
  // line starts a command
  const mark = String.fromCharCode(markByte);
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    end = end === -1 ? text.length : end + 1;
    marked += mark + text.substring(start, end);
    start = end;
  }

  Cbuf_AddText(marked);
}

/**
 * Adds command text immediately after the current command
 * Adds a \n to the text
 * FIXME: actually change the command buffer to do less copying
 *
 * source is Icaro's addition, as in Cbuf_AddText. Without one the text is the
 * running command's (an alias's expansion).
 */
export function Cbuf_InsertText(
  text: string,
  source = cmd_state.cmd_text_source,
): void {
  // copy off any commands still remaining in the exec buffer
  let temp: Uint8Array | null = null;
  let tags: Uint8Array | null = null;
  const templen = cmd_text.cursize;
  if (templen) {
    temp = new Uint8Array(templen);
    temp.set(cmd_text.data.subarray(0, templen));
    tags = cmd_text_tags.slice(0, templen);
    SZ_Clear(cmd_text);
  }

  // add the entire text of the file. QuakeSpasm adds the \n that id's
  // comment promises, so a file whose last line has no newline doesn't run
  // into the next command.
  Cbuf_AddText(text);
  SZ_Write(cmd_text, "\n", 1);

  // add the copied off data
  if (temp !== null) {
    SZ_Write(cmd_text, temp, templen);
  }

  // the new text and its \n get source; the waiting text keeps its own
  const added = cmd_text.cursize - templen;
  cmd_text_tags.fill(Cbuf_SourceTag(source), 0, added);
  if (tags !== null) cmd_text_tags.set(tags, added);
}

/** Web-only: true when no command text is waiting (host.ts, startup configs) */
export function Cbuf_IsEmpty(): boolean {
  return cmd_text.cursize === 0;
}

export function Cbuf_Execute(): void {
  while (cmd_text.cursize > 0) {
    // find a \n or ; line break
    // Ironwail: a ; after a // comment doesn't end the line. Deviation:
    // Ironwail takes any //; here it must be outside quotes and start a
    // token, where COM_Parse sees a comment, so an unquoted
    // "connect wts://host/x; cmd" still splits.
    const text = cmd_text.data;
    let quotes = 0;
    let comment = false;
    let i: number;
    for (i = 0; i < cmd_text.cursize; i++) {
      if (text[i] === 0x22) { // '"'
        quotes++;
      }
      if (
        !(quotes & 1) && text[i] === 0x2F && i + 1 < cmd_text.cursize &&
        text[i + 1] === 0x2F && // '//'
        (i === 0 || text[i - 1] <= 32)
      ) {
        comment = true;
      }
      if (!(quotes & 1) && !comment && text[i] === 0x3B) { // ';'
        break; // don't break if inside a quoted string
      }
      if (text[i] === 0x0A) { // '\n'
        break;
      }
    }

    // the line's source, before the buffer moves
    const source = cmd_sources[cmd_text_tags[0]] ?? "console";

    // extract the line as a string
    const mark = i > 0 ? text[0] : 0;
    const server = mark === CMD_SERVER_MARK || mark === CMD_CSQC_MARK;
    let line = "";
    for (let j = server ? 1 : 0; j < i; j++) {
      line += String.fromCharCode(text[j]);
    }

    // delete the text from the command buffer and move remaining commands down
    if (i === cmd_text.cursize) {
      cmd_text.cursize = 0;
    } else {
      const semicolon = text[i] === 0x3B;
      i++;
      cmd_text.cursize -= i;
      cmd_text.data.copyWithin(0, i, i + cmd_text.cursize);
      cmd_text_tags.copyWithin(0, i, i + cmd_text.cursize);

      // the rest of a server's line is the server's too
      if (server && semicolon) {
        cmd_text.data.copyWithin(1, 0, cmd_text.cursize);
        cmd_text_tags.copyWithin(1, 0, cmd_text.cursize);
        cmd_text.data[0] = mark;
        cmd_text.cursize++;
      }
    }

    // execute the command line
    cmd_state.cmd_server_text = server;
    cmd_csqc_text = mark === CMD_CSQC_MARK;
    cmd_state.cmd_text_source = source;
    try {
      Cmd_ExecuteString(line, src_command);
    } finally {
      cmd_state.cmd_text_source = "console";
      cmd_state.cmd_server_text = false;
      cmd_csqc_text = false;
    }

    if (cmd_wait) {
      // skip out while text still remains in buffer, leaving it
      // for next frame
      cmd_wait = false;
      break;
    }
  }
}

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
  cmd_wait = true;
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

/**
 * Returns the position (1 to argc-1) in the command's argument list
 * where the given parameter appears, or 0 if not present
 */
export function Cmd_CheckParm(parm: string | null): number {
  if (parm == null) {
    Con_Printf("Cmd_CheckParm: NULL\n");
    return 0;
  }

  for (let i = 1; i < Cmd_Argc(); i++) {
    if (Cmd_Argv(i).toLowerCase() === parm.toLowerCase()) {
      return i;
    }
  }

  return 0;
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
