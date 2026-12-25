/**
 * Command system functions over `cmdState`: the command buffer, tokenized
 * command line, command/alias tables, the `cmd` command (the other built-ins
 * are in `cmd_cmds.ts`), and web-only trust enforcement for remote
 * `svc_stufftext` and client commands.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c; Quakespasm-Spiked Quake/cmd.c
 *
 * @module
 */

import { CLIENT_OK, SERVER_OK, type TrustFlags } from "../platform/trust.ts";
import { szPrint } from "../net/sizebuf.ts";
import { msgWriteByte } from "../net/msg_write.ts";
import { ca_connected, clientHostState } from "../host/client_port.ts";
import { clc_stringcmd } from "../net/protocol/protocol_defs.ts";
import {
  type CmdExecFilter,
  type CmdExecutionContext,
  type CmdFunction,
  type CmdSource,
  cmdState,
  LOCALCMD_SOURCE,
  srcClient,
  srcCommand,
  type XCommand,
} from "./cmd_state.ts";
import {
  type CbufMark,
  type CbufRunLine,
  CMD_MARK_CSQC,
  CMD_MARK_NONE,
  CMD_MARK_SERVER,
} from "./cbuf.ts";
import { cmdListAllContaining, cmdRegisterBuiltins } from "./cmd_cmds.ts";
import {
  cvarCommand,
  cvarFindVar,
  cvarVariableString,
} from "./cvar_registry.ts";
import { cvarRegisterCommands } from "./cvar_cmds.ts";
import { conDPrintf, conPrintf, conSafePrintf } from "./print.ts";

/**
 * Not in id's C, QuakeSpasm, Ironwail or Quakespasm-Spiked, where `alias a a;
 * a`, or a config that execs itself, hangs the frame for good; FTEQW has only
 * a Shift+Ctrl+Alt chord that skips aliases while it is held. Icaro's own
 * limits: one outermost cbufExecute (one frame) expands at most this many
 * aliases and runs at most CMD_MAX_EXECS execs. Past either, the rest are
 * skipped with one warning, which ends the loop. Plain command lines are not
 * counted, so no config is cut short, and a `wait` loop
 * (`alias l "x; wait; l"`) gets a fresh count each frame.
 */
export const CMD_MAX_ALIAS_EXPANSIONS = 0x4000;
// Web-only: how many names a blocked server line prints once each (per
// connection, or per page load for demos) before the rest go unprinted
const CMD_MAX_BLOCKED_NOTICES = 64;
// The longest command or cvar name a blocked notice prints
const BLOCKED_NAME_MAX = 32;

// What a remote server may run is the SERVER_OK flag (platform/trust.ts),
// declared where each command or cvar is defined with the stuffcmd that needs
// it. The flagged names come from the stuffcmd calls in id's rerelease QuakeC
// (quake-rerelease-qc: quakec, quakec_hipnotic, quakec_rogue, quakec_ctf,
// quakec_mg1, quakec_mg3) and the main mods' sources (Arcane Dimensions,
// Copper, Alkaline, progs_dump, LibreQuake), and the text the engine's own
// server stuffs; menu_credits comes from the rerelease's localcmd calls. No
// bind, alias, exec, connect or file-writing command has it, nor any that
// changes state a disconnect can't undo (Arcane Dimensions' gl_texturemode
// toggle). Any cvar a server changes is neither saved nor kept after
// disconnect (cvarRestoreServerChanges).

/** Web-only: whether the command running now came from a remote server. */
export function cmdFromServer(): boolean {
  return cmdState.execCtx.fromServer;
}

/**
 * Web-only: who the command running now came from, as `Cvar.source` records
 * it: `"stuffcmd"` for a remote server's, `"localcmd"` for one the server's
 * QuakeC queued, else the file `exec` read it from, else `"console"`.
 */
export function cmdTextSource(): string {
  return cmdState.execCtx.fromServer ? "stuffcmd" : cmdState.execCtx.textSource;
}

/**
 * Inserts command text immediately after the current command, defaulting
 * `source` to the running command's text source (e.g. an alias expansion).
 * @see WinQuake/cmd.c Cbuf_InsertText
 */
export function cbufInsertText(
  text: string,
  source = cmdState.execCtx.textSource,
): void {
  cmdState.cbuf.insertText(text, source, runningMark());
}

/**
 * Adds command text at the end of the buffer. Called while a server's or
 * CSQC's line runs, the text keeps that line's mark, so a `SERVER_OK`
 * handler cannot queue text that runs as the player's.
 * @see WinQuake/cmd.c Cbuf_AddText
 */
export function cbufAddText(text: string, source = "console"): void {
  cmdState.cbuf.addText(text, source, runningMark());
}

/** The trust mark of the line running now: what text it queues must carry. */
function runningMark(): CbufMark {
  if (cmdState.execCtx.csqcUntrusted) return CMD_MARK_CSQC;
  return cmdState.execCtx.fromServer ? CMD_MARK_SERVER : CMD_MARK_NONE;
}

/**
 * Web-only: whether a line from an untrusted origin (a server's, or CSQC's
 * with `csqcUntrusted`) may run `name`: a `SERVER_OK` command or cvar, or
 * CSQC's `cmd`, which asks the server (not the player) to run something.
 */
function untrustedMayRun(name: string, csqcUntrusted: boolean): boolean {
  return cmdServerMayRun(name) ||
    (csqcUntrusted && name.toLowerCase() === "cmd");
}

/**
 * Web-only: the names of the commands registered with `CLIENT_OK` (read-only;
 * `client_messages.ts` `svClientCommandAllowed` matches them as prefixes).
 */
export function cmdClientNames(): readonly string[] {
  return cmdState.clientNames;
}

function runBufferedLine(line: string, source: string, mark: CbufMark): void {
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

  // No save and restore: executeString copies these fields before anything
  // nested runs, and the next line sets all of them again.
  cmdState.bufCtx.source = srcCommand;
  cmdState.bufCtx.textSource = source;
  cmdState.bufCtx.fromServer = fromServer;
  cmdState.bufCtx.csqcUntrusted = csqcUntrusted;
  cmdExecuteString(line, srcCommand, cmdState.bufCtx);
}

/**
 * Executes queued commands from the command buffer (WinQuake `cmd.c` `Cbuf_Execute`).
 * @see WinQuake/cmd.c Cbuf_Execute
 */
export function cbufExecute(runLine: CbufRunLine = runBufferedLine): void {
  if (cmdState.executeDepth === 0) {
    cmdState.aliasExpansions = 0;
    cmdState.execs = 0;
  }
  cmdState.executeDepth++;
  try {
    cmdState.cbuf.execute(runLine);
  } finally {
    cmdState.executeDepth--;
  }
}

/**
 * Registers the command system's built-in commands and cvar commands.
 * `defaultCfg` is the game's fallback `default.cfg` (`GameManifest.defaultCfg`),
 * run by `exec default.cfg` when no pak has one (Icaro addition to WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Init
 */
export function cmdInit(defaultCfg: string | null = null): void {
  cmdState.gameDefaultCfg = defaultCfg;

  cmdRegisterBuiltins(cmdAddCommand);
  cmdAddCommand("cmd", cmdForwardToServer);

  // Ironwail calls Cvar_Init from Host_Init, after Cmd_Init. The room
  // server (apps/room-server/game_server.ts) calls cmdInit but not hostInit, so the
  // cvar commands are registered here to reach both.
  cvarRegisterCommands(cmdAddCommand, conSafePrintf);
}

/**
 * Registers a console command. `flags` (web-only, default 0: untrusted) says
 * who other than the player may run it (`SERVER_OK`, `CLIENT_OK`).
 * @see WinQuake/cmd.c Cmd_AddCommand
 */
export function cmdAddCommand(
  cmdName: string,
  fn: XCommand | null,
  flags: TrustFlags = 0,
  qcInterceptable = false,
): void {
  // fail if the command is a variable name
  if (cvarVariableString(cmdName).length > 0) {
    conPrintf(`Cmd_AddCommand: ${cmdName} already defined as a var\n`);
    return;
  }

  // fail if the command already exists
  if (cmdState.cmdIndex.has(cmdName) === true) {
    conPrintf(`Cmd_AddCommand: ${cmdName} already defined\n`);
    return;
  }

  const cmd: CmdFunction = {
    name: cmdName,
    fn,
    flags,
    qcInterceptable,
  };
  cmdState.cmdIndex.set(cmd);
  if ((flags & CLIENT_OK) !== 0) cmdState.clientNames.push(cmdName);
}

/**
 * Not in C: removes a command a CSQC program registered (`program.ts`). Only
 * removes flagless commands because `CLIENT_OK` names are listed apart.
 * @see Ironwail Quake/cmd.c Cmd_RemoveCommand
 */
export function cmdRemoveCommand(cmdName: string): void {
  const cmd = cmdState.cmdIndex.get(cmdName);
  if (cmd === undefined || cmd.flags !== 0) return;
  cmdState.cmdIndex.delete(cmdName);
}

/**
 * Returns true if a command with the exact name `cmdName` is registered (WinQuake `Cmd_Exists`).
 * @see WinQuake/cmd.c Cmd_Exists
 */
export function cmdExists(cmdName: string): boolean {
  return cmdState.cmdIndex.has(cmdName);
}

/**
 * Web-only: whether a remote server's stuffcmd may run `name`, a command or a
 * cvar (`SERVER_OK`). Commands match case-insensitively; cvars match lowercase.
 */
export function cmdServerMayRun(name: string): boolean {
  const lower = name.toLowerCase();
  const cmd = cmdState.cmdIndex.getByLower(lower);
  if (cmd !== undefined) return (cmd.flags & SERVER_OK) !== 0;

  const cvar = cvarFindVar(lower);
  return cvar !== null && (cvar.flags & SERVER_OK) !== 0;
}

/**
 * Ironwail's `Cmd_FindCommand` (`cmd.c`): returns the command with this name,
 * matched case-insensitively, or null.
 * @see Ironwail Quake/cmd.c Cmd_FindCommand
 */
export function cmdFindCommand(cmdName: string): CmdFunction | null {
  return cmdState.cmdIndex.getByLower(cmdName.toLowerCase()) ?? null;
}

/**
 * Ironwail's `Cmd_AliasExists` (`cmd.c`): whether an alias has this name,
 * matched case-insensitively.
 * @see Ironwail Quake/cmd.c Cmd_AliasExists
 */
export function cmdAliasExists(aliasName: string): boolean {
  return cmdState.aliasIndex.hasIgnoreCase(aliasName);
}

/**
 * Tokenizes and executes a single command line as a command, alias, or cvar
 * (WinQuake / QuakeSpasm `cmd.c` `Cmd_ExecuteString`).
 * @see WinQuake/cmd.c Cmd_ExecuteString
 */
export function cmdExecuteString(
  text: string,
  src: CmdSource = srcCommand,
  ctx?: Partial<CmdExecutionContext>,
): void {
  const prevCtxSource = cmdState.execCtx.source;
  const prevCtxClient = cmdState.execCtx.client;
  const prevCtxTextSource = cmdState.execCtx.textSource;
  const prevCtxFromServer = cmdState.execCtx.fromServer;
  const prevCtxCsqc = cmdState.execCtx.csqcUntrusted;

  const resolvedSource = ctx?.source ?? src;
  const fromServer = ctx?.fromServer ?? cmdState.execCtx.fromServer;
  const textSource = ctx?.textSource ?? cmdState.execCtx.textSource;
  const csqcUntrusted = ctx?.csqcUntrusted ?? false;

  cmdState.execCtx.source = resolvedSource;
  cmdState.execCtx.client = ctx?.client ?? null;
  cmdState.execCtx.textSource = textSource;
  cmdState.execCtx.fromServer = fromServer;
  cmdState.execCtx.csqcUntrusted = csqcUntrusted;

  try {
    cmdState.line.tokenize(text);

    // execute the command line
    if (cmdState.line.argc === 0) {
      return; // no tokens
    }

    const lower = cmdState.line.argv(0).toLowerCase();

    // web-only: a remote server runs only the allowed commands, never an alias
    if (
      fromServer === true &&
      untrustedMayRun(cmdState.line.argv(0), csqcUntrusted) === false
    ) {
      noteBlockedServerLine(cmdState.line.argv(0), lower);
      conDPrintf("Server tried to %s\n", text);
      return;
    }

    // check functions
    const cmd = cmdState.cmdIndex.getByLower(lower);
    if (cmd !== undefined) {
      // Quakespasm-Spiked Cmd_ExecuteString: the client program takes
      // qcinterceptable commands before the engine does. A line a client
      // sent is the engine's own to run.
      if (cmd.qcInterceptable === true && resolvedSource !== srcClient) {
        const hook = cmdState.qcConsoleHook;
        if (hook !== null && hook(text) === true) return;
        if (cmd.fn === null) {
          conPrintf(
            `gamecode not running, cannot "${cmdState.line.argv(0)}"\n`,
          );
          return;
        }
      }
      if (cmd.fn !== null) cmd.fn(cmdState.execCtx);
      return;
    }

    // QuakeSpasm (cmd.c Cmd_ExecuteString): a client's command never runs an
    // alias or sets a cvar. id's C does both, so a guest whose line passed
    // svClientCommandAllowed's prefix check ("say..." or "ban", which is no
    // command) could run the host's alias with the host's powers.
    if (resolvedSource === srcClient) {
      conDPrintf("Client tried to %s\n", text);
      return;
    }

    // check alias. Not a repeat of the check above: serverMayRun lets
    // through any name that is a SERVER_OK cvar, and an alias may be named
    // like one (`alias r_skyfog ...`), so a server line must never get here.
    if (fromServer === false) {
      const alias = cmdState.aliasIndex.getByLower(lower);
      if (alias !== undefined) {
        // Not in C: a runaway alias loop ends (CMD_MAX_ALIAS_EXPANSIONS)
        if (
          cmdState.executeDepth > 0 &&
          ++cmdState.aliasExpansions > CMD_MAX_ALIAS_EXPANSIONS
        ) {
          if (cmdState.aliasExpansions === CMD_MAX_ALIAS_EXPANSIONS + 1) {
            conPrintf(
              'More than %d aliases run in one frame: skipping "%s" and ' +
                "the rest (alias loop?)\n",
              CMD_MAX_ALIAS_EXPANSIONS,
              cmdState.line.argv(0),
            );
          }
          return;
        }
        cbufInsertText(alias.value);
        return;
      }
    }

    // check cvars
    if (cvarCommand(cmdState.execCtx) === false) {
      // web-only: a client's line never gets here (srcClient, above)
      const hook = cmdState.localcmdHook;
      if (hook !== null && textSource === LOCALCMD_SOURCE) {
        hook(text);
        return;
      }

      // Ironwail: a line the player typed (or bound, or an alias of theirs
      // ran) lists what contains the word. Ironwail tells a config's lines
      // by a marker command after them; a line here carries the file exec
      // read it from (textSource), which is "console" for everything else.
      if (textSource !== "console" || fromServer === true) {
        conPrintf(`Unknown command "${cmdState.line.argv(0)}"\n`);
      } else {
        cmdListAllContaining(cmdState.line.argv(0));
      }
    }
  } finally {
    cmdState.execCtx.source = prevCtxSource;
    cmdState.execCtx.client = prevCtxClient;
    cmdState.execCtx.textSource = prevCtxTextSource;
    cmdState.execCtx.fromServer = prevCtxFromServer;
    cmdState.execCtx.csqcUntrusted = prevCtxCsqc;
  }
}

/**
 * Not in C: the client program's CSQC_ConsoleCommand, offered a
 * qcinterceptable command's line first (null for none). The hook may
 * tokenize, so a command that reads its arguments afterwards reads the
 * hook's.
 * @see Quakespasm-Spiked Quake/cmd.c Cmd_ExecuteString
 */
export function cmdSetQcConsoleHook(
  hook: ((text: string) => boolean) | null,
): void {
  cmdState.qcConsoleHook = hook;
}

/**
 * Web-only: takes the `localcmd` lines that name no command, alias or cvar
 * here, in place of the "Unknown command" report (null for none). A server in
 * a Worker hands them to its page, whose half of C's one command buffer has
 * the client's commands.
 * @see FTEQW engine/common/pr_bgcmd.c PF_localcmd
 */
export function cmdSetLocalcmdHook(
  hook: ((text: string) => void) | null,
): void {
  cmdState.localcmdHook = hook;
}

/** Web-only: registers a filter (`host.ts`) that injects web defaults and saved configs into `exec`. */
export function cmdSetExecFilter(filter: CmdExecFilter | null): void {
  cmdState.execFilter = filter;
}

// Web-only: tells the player, once per name, that a server or demo line was
// blocked. Only the name is printed, and only if it looks like one, so a
// server's long text or control bytes never reach the console.
function noteBlockedServerLine(name: string, lower: string): void {
  if (name.length > BLOCKED_NAME_MAX) return;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c <= 0x20 || c >= 0x7f) return;
  }
  const demo = clientHostState.host?.cls.demoplayback === true;
  const seen = demo === true ?
    cmdState.blockedDemoNames :
    cmdState.blockedServerNames;
  if (seen.has(lower) || seen.size >= CMD_MAX_BLOCKED_NOTICES) return;
  seen.add(lower);
  conPrintf(
    '%s tried to run "%s", which Icaro doesn\'t allow from a server\n',
    demo === true ? "A demo" : "The server",
    name,
  );
}

/**
 * Sends the entire command line over to the server (`cmdForwardToServer`).
 * @see WinQuake/cmd.c Cmd_ForwardToServer
 */
export function cmdForwardToServer(): void {
  // The client through the host's port (client_port.ts)
  const clhost = clientHostState.host;
  if (clhost === null) {
    conPrintf("Cmd_ForwardToServer: client not initialized\n");
    return;
  }

  const cls = clhost.cls;
  if (cls.state !== ca_connected) {
    conPrintf(`Can't "${cmdState.line.argv(0)}", not connected\n`);
    return;
  }

  if (cls.demoplayback === true) {
    return; // not really connected
  }

  msgWriteByte(cls.message, clc_stringcmd);

  // If the command isn't "cmd", write the command name
  if (cmdState.line.argv(0).toLowerCase() !== "cmd") {
    szPrint(cls.message, cmdState.line.argv(0));
    szPrint(cls.message, " ");
  }

  // Write the arguments or just a newline
  const args = cmdState.line.args;
  if (cmdState.line.argc > 1 && args !== null) {
    szPrint(cls.message, args);
  } else {
    szPrint(cls.message, "\n");
  }
}
