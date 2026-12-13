/**
 * Parser token state (`comToken`) shared by `comParse` (`tokenize.ts`).
 *
 * Imports nothing so any module can import it without altering module load
 * order or creating import cycles. New code should prefer `ComParser`
 * (`tokenize.ts`) or an isolated state from `createParseState` over the ambient
 * `parseState`.
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

/** Token state container for `COM_Parse` (WinQuake `common.c` `com_token`). */
export interface ParseState {
  /**
   * The token `comParse` read last, or `""` at end of input.
   * @see WinQuake/common.c com_token
   */
  comToken: string;
}

/** Creates a fresh, isolated `ParseState` instance. */
export function createParseState(): ParseState {
  return { comToken: "" };
}

/** The ambient parser state (WinQuake `common.c` `com_token`). */
export const parseState: ParseState = createParseState();
