/**
 * Tokenized command line (`CommandLine`, `Cmd_TokenizeString`, `Cmd_Argc`,
 * `Cmd_Argv`, `Cmd_Args`, `Cmd_CheckParm`), `Cmd_Exists`, and the web-only
 * `Cmd_FromServer` / `Cmd_TextSource` helpers. Split out of `cmd.ts` (which
 * re-exports them) so `cvar.ts` can call them without creating an import cycle
 * back to `cmd.ts`.
 *
 * Origin: WinQuake/cmd.c
 *
 * @module
 */

import { Con_Printf } from "../com_args.ts";
import { cmd_state } from "./cmd_state.ts";

const MAX_ARGS = 80;

/**
 * Tokenized Quake command line (WinQuake cmd.c cmd_argc/cmd_argv/cmd_args).
 * Uses a zero-slice index scanner matching COM_Parse's exact grammar.
 * Instantiable for isolated testing; `CommandSystem` owns the live instance.
 */
export class CommandLine {
  readonly #tokens: string[] = [];
  #args: string | null = null;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;

  /** Creates a command-line tokenizer using `printf` for diagnostics (defaults to `Con_Printf`). */
  constructor(
    printf: (fmt: string, ...args: unknown[]) => void = Con_Printf,
  ) {
    this.#printf = printf;
  }

  /** Number of parsed tokens in the current command line. */
  get argc(): number {
    return this.#tokens.length;
  }

  /** Returns the token at index `arg`, or `""` when out of range. */
  argv(arg: number): string {
    if (arg < 0 || arg >= this.#tokens.length) {
      return "";
    }
    return this.#tokens[arg];
  }

  /** Raw remainder of the command line starting at token 1, or null if none. */
  get args(): string | null {
    return this.#args;
  }

  /**
   * Returns the position (1 to argc-1) in the command's argument list
   * where the given parameter appears, or 0 if not present.
   */
  checkParm(parm: string | null): number {
    if (parm === null || parm === undefined) {
      this.#printf("Cmd_CheckParm: NULL\n");
      return 0;
    }

    const needle = parm.toLowerCase();
    for (let i = 1; i < this.#tokens.length; i++) {
      if (this.#tokens[i].toLowerCase() === needle) {
        return i;
      }
    }

    return 0;
  }

  /** Parses the given string into command line tokens. */
  tokenize(text: string): void {
    // clear the args from the last string
    this.#tokens.length = 0;
    this.#args = null;

    const len = text.length;
    let pos = 0;

    while (true) {
      // skip whitespace up to a \n
      while (pos < len) {
        const ch = text.charCodeAt(pos);
        if (ch > 32 || ch === 10) break;
        pos++;
      }

      if (pos >= len || text.charCodeAt(pos) === 10) {
        // a newline separates commands in the buffer
        break;
      }

      if (this.#tokens.length === 1) {
        this.#args = text.substring(pos);
      }

      // Scan one token using COM_Parse's exact grammar (no substring slices)
      let ch = 0;
      while (true) {
        while (pos < len && text.charCodeAt(pos) <= 32) {
          pos++;
        }
        if (pos >= len) return;

        ch = text.charCodeAt(pos);

        // '//' line comment
        if (ch === 47 && pos + 1 < len && text.charCodeAt(pos + 1) === 47) {
          while (pos < len && text.charCodeAt(pos) !== 10) {
            pos++;
          }
          continue;
        }

        // '/*' block comment
        if (ch === 47 && pos + 1 < len && text.charCodeAt(pos + 1) === 42) {
          pos += 2;
          while (
            pos < len &&
            !(text.charCodeAt(pos) === 42 && pos + 1 < len &&
              text.charCodeAt(pos + 1) === 47)
          ) {
            pos++;
          }
          if (pos < len) {
            pos += 2;
          }
          continue;
        }

        break;
      }

      let token: string;
      if (ch === 34) { // '"'
        pos++;
        const start = pos;
        while (pos < len && text.charCodeAt(pos) !== 34) {
          pos++;
        }
        token = text.slice(start, pos);
        if (pos < len) pos++;
      } else if (
        ch === 123 || // '{'
        ch === 125 || // '}'
        ch === 41 || // ')'
        ch === 40 || // '('
        ch === 39 || // "'"
        ch === 58 // ':'
      ) {
        token = text[pos];
        pos++;
      } else {
        const start = pos;
        while (pos < len) {
          const c = text.charCodeAt(pos);
          if (
            c <= 32 ||
            c === 123 || // '{'
            c === 125 || // '}'
            c === 41 || // ')'
            c === 40 || // '('
            c === 39 // "'"
          ) {
            break;
          }
          pos++;
        }
        token = text.slice(start, pos);
      }

      if (this.#tokens.length < MAX_ARGS) {
        this.#tokens.push(token);
      }
    }
  }
}

const cmdLine = new CommandLine();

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

/** Returns the number of tokens parsed from the current command line (WinQuake `cmd.c`). */
export function Cmd_Argc(): number {
  return cmdLine.argc;
}

/** Returns token `arg` from the current command line, or `""` when out of range (WinQuake `cmd.c`). */
export function Cmd_Argv(arg: number): string {
  return cmdLine.argv(arg);
}

/** Returns the raw argument string after the command name, or null if none (WinQuake `cmd.c`). */
export function Cmd_Args(): string | null {
  return cmdLine.args;
}

/** Parses the given string into command line tokens (WinQuake `cmd.c`). */
export function Cmd_TokenizeString(text: string): void {
  cmdLine.tokenize(text);
}

/**
 * Returns the position (1 to argc-1) in the command's argument list
 * where the given parameter appears, or 0 if not present (WinQuake `cmd.c`).
 */
export function Cmd_CheckParm(parm: string | null): number {
  return cmdLine.checkParm(parm);
}

/** Returns true if a command with the exact name `cmd_name` is registered (WinQuake `cmd.c`). */
export function Cmd_Exists(cmd_name: string): boolean {
  return cmd_state.cmd_functions.has(cmd_name);
}
