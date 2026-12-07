/**
 * Pure tokenized Quake command line (`CommandLine`) matching `COM_Parse`'s
 * exact grammar without substring slicing or module globals.
 *
 * Origin: WinQuake/cmd.c
 *
 * @module
 */

import { Con_Printf } from "../common/con_print.ts";
import { type ComTokenScan, scanComToken } from "../common/parse.ts";

const MAX_ARGS = 80;

/**
 * Tokenized Quake command line (WinQuake cmd.c cmd_argc/cmd_argv/cmd_args).
 * Uses a zero-slice index scanner matching COM_Parse's exact grammar.
 * Instantiable for isolated testing; `CommandSystem` owns the live instance.
 */
export class CommandLine {
  readonly #tokens: string[] = [];
  #args: string | null = null;
  readonly #scan: ComTokenScan = { token: "", nextPos: -1 };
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
      const scan = scanComToken(text, pos, this.#scan);
      if (scan.nextPos === -1) return;
      pos = scan.nextPos;

      if (this.#tokens.length < MAX_ARGS) {
        this.#tokens.push(scan.token);
      }
    }
  }
}
