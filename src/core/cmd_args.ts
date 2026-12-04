// Ported from: WinQuake/cmd.c -- the parts of the command module that cvar.c
// calls: the tokenized command line (Cmd_TokenizeString, Cmd_Argc, Cmd_Argv,
// Cmd_Args), Cmd_Exists and the web-only Cmd_FromServer. Split out of cmd.ts,
// which re-exports them, so cvar.ts can call them without importing cmd.ts
// (cmd.ts imports cvar.ts for Cvar_Init, Cvar_Command and the cvar lookups).

import { COM_Parse } from "./sz.ts";
import { cmd_state } from "./cmd_state.ts";
import { parse_state } from "./parse_state.ts";

const MAX_ARGS = 80;

let cmd_argc = 0;
const cmd_argv: string[] = new Array(MAX_ARGS).fill("");
let cmd_args: string | null = null;

/** Web-only: whether the command running now came from a remote server */
export function Cmd_FromServer(): boolean {
  return cmd_state.cmd_server_text;
}

/**
 * Web-only: who the command running now came from, as cvar_t.source records
 * it: "stuffcmd" for a remote server's, else the file exec read it from, else
 * "console"
 */
export function Cmd_TextSource(): string {
  return cmd_state.cmd_server_text ? "stuffcmd" : cmd_state.cmd_text_source;
}

export function Cmd_Argc(): number {
  return cmd_argc;
}

export function Cmd_Argv(arg: number): string {
  if (arg < 0 || arg >= cmd_argc) {
    return "";
  }
  return cmd_argv[arg];
}

export function Cmd_Args(): string | null {
  return cmd_args;
}

/** Parses the given string into command line tokens. */
export function Cmd_TokenizeString(text: string): void {
  // clear the args from the last string
  cmd_argc = 0;
  cmd_args = null;

  let pos = 0;

  while (true) {
    // skip whitespace up to a \n
    while (
      pos < text.length && text.charCodeAt(pos) <= 32 &&
      text.charAt(pos) !== "\n"
    ) {
      pos++;
    }

    if (pos >= text.length || text.charAt(pos) === "\n") {
      // a newline separates commands in the buffer
      break;
    }

    if (cmd_argc === 1) {
      cmd_args = text.substring(pos);
    }

    const remaining = COM_Parse(text.substring(pos));
    if (remaining === null) return;

    pos = text.length - (remaining ? remaining.length : 0);

    if (cmd_argc < MAX_ARGS) {
      cmd_argv[cmd_argc] = parse_state.com_token;
      cmd_argc++;
    }
  }
}

export function Cmd_Exists(cmd_name: string): boolean {
  let cmd = cmd_state.cmd_functions;
  while (cmd) {
    if (cmd.name === cmd_name) {
      return true;
    }
    cmd = cmd.next;
  }

  return false;
}
