// Origin: WinQuake/common.c
// common.c's com_token: the token the last COM_Parse call read. In C it is a
// plain global; here it is the field of an object sz.ts owns, under the C
// name, so the code still reads against the reference. Every COM_Parse call
// rewrites it, so callers read it straight after each parse and keep no copy
// across another.
//
// This module imports nothing, so any module can import it without changing
// which modules load, or in which order.

export interface parse_state_t {
  /** the token COM_Parse read last; "" at the end of the data */
  com_token: string;
}

/** The parser state (WinQuake common.c com_token). */
export const parse_state: parse_state_t = {
  com_token: "",
};
