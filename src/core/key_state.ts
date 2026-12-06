// Origin: WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
// The key and line-edit globals keys.c defines and keys.h extern's, plus the
// QuakeSpasm/Ironwail line-edit cursor and insert toggle. In C each is a plain
// global; here they are the fields of one object keys.ts owns, under the C
// names, so the code still reads against the reference.
//
// This module imports nothing, so console.ts, keys.ts and the game modules
// can all import it without changing which modules load, or in which order.
// The object is plain data, every field initialised here in a fixed order
// and none behind an accessor. Key_Event's handlers (the menu, console and chat) change key_dest
// mid-event, so code that calls them reads key_dest afresh each time.

export interface key_state_t {
  /** the cursor in key_lines[edit_line] (1: after the "]" prompt) */
  key_linepos: number;
  shift_down: boolean;
  /** the last key pressed (SCR_ModalMessage waits on it) */
  key_lastpress: number;
  /** johnfitz -- insert key toggle (for editing) */
  key_insert: number;
  /** the key_lines row being edited */
  edit_line: number;
  /** the key_lines row the up and down arrows have reached */
  history_line: number;
  /**
   * where key events go: key_game, key_console, key_message or key_menu
   * (input_port.ts)
   */
  key_dest: number;
  /** incremented every key event; -1 while a modal message waits */
  key_count: number;
  /** the chat line being typed (messagemode) */
  chat_buffer: string;
  /** whether the chat line goes to the team (messagemode2) */
  team_message: boolean;
}

/** The key and line-edit state (WinQuake keys.h / keys.c globals). */
export const key_state: key_state_t = {
  key_linepos: 1,
  shift_down: false,
  key_lastpress: 0,
  key_insert: 1,
  edit_line: 0,
  history_line: 0,
  key_dest: 0, // key_game (input_port.ts); a literal, so nothing is imported
  key_count: 0,
  chat_buffer: "",
  team_message: false,
};
