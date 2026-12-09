/**
 * Parser token state (`com_token`) shared by `COM_Parse` (`common.ts`).
 *
 * Imports nothing so any module can import it without altering module load
 * order or creating import cycles. New code should prefer `ComParser`
 * (`parse.ts`) or an isolated state from `createParseState` over the ambient
 * `parse_state`.
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

/** Token state container for `COM_Parse` (WinQuake `common.c` `com_token`). */
export interface parse_state_t {
  /** The token `COM_Parse` read last, or `""` at end of input. */
  com_token: string;
}

/** Creates a fresh, isolated `parse_state_t` instance. */
export function createParseState(): parse_state_t {
  return { com_token: "" };
}

/** The ambient parser state (WinQuake `common.c` `com_token`). */
export const parse_state: parse_state_t = createParseState();
