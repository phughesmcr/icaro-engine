/**
 * Shared key tables and key-name conversion helpers (`keyLines`,
 * `keybindings`, `keyLineString`, `keyStringToKeynum`, `keyKeynumToString`).
 * Split out of `keys.ts` (which re-exports them) so console modules can read
 * the edit line and binding table without creating an import cycle with
 * `keys.ts`.
 *
 * Origin: WinQuake/keys.c; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import {
  K_ABUTTON,
  K_ABUTTON_ALT,
  K_ALT,
  K_AUX1,
  K_AUX10,
  K_AUX11,
  K_AUX12,
  K_AUX13,
  K_AUX14,
  K_AUX15,
  K_AUX16,
  K_AUX17,
  K_AUX18,
  K_AUX19,
  K_AUX2,
  K_AUX20,
  K_AUX21,
  K_AUX22,
  K_AUX23,
  K_AUX24,
  K_AUX25,
  K_AUX26,
  K_AUX27,
  K_AUX28,
  K_AUX29,
  K_AUX3,
  K_AUX30,
  K_AUX31,
  K_AUX32,
  K_AUX4,
  K_AUX5,
  K_AUX6,
  K_AUX7,
  K_AUX8,
  K_AUX9,
  K_BACKSPACE,
  K_BBUTTON,
  K_BBUTTON_ALT,
  K_CAPSLOCK,
  K_COMMAND,
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
  K_DPAD_DOWN,
  K_DPAD_DOWN_ALT,
  K_DPAD_LEFT,
  K_DPAD_LEFT_ALT,
  K_DPAD_RIGHT,
  K_DPAD_RIGHT_ALT,
  K_DPAD_UP,
  K_DPAD_UP_ALT,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_F1,
  K_F10,
  K_F11,
  K_F12,
  K_F2,
  K_F3,
  K_F4,
  K_F5,
  K_F6,
  K_F7,
  K_F8,
  K_F9,
  K_HOME,
  K_INS,
  K_JOY1,
  K_JOY2,
  K_JOY3,
  K_JOY4,
  K_KP_5,
  K_KP_DEL,
  K_KP_DOWNARROW,
  K_KP_END,
  K_KP_ENTER,
  K_KP_HOME,
  K_KP_INS,
  K_KP_LEFTARROW,
  K_KP_MINUS,
  K_KP_PGDN,
  K_KP_PGUP,
  K_KP_PLUS,
  K_KP_RIGHTARROW,
  K_KP_SLASH,
  K_KP_STAR,
  K_KP_UPARROW,
  K_LEFTARROW,
  K_LSHOULDER,
  K_LSHOULDER_ALT,
  K_LTHUMB,
  K_LTHUMB_ALT,
  K_LTRIGGER,
  K_LTRIGGER_ALT,
  K_MISC1,
  K_MISC1_ALT,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_NUMLOCK,
  K_PADDLE1,
  K_PADDLE1_ALT,
  K_PADDLE2,
  K_PADDLE2_ALT,
  K_PADDLE3,
  K_PADDLE3_ALT,
  K_PADDLE4,
  K_PADDLE4_ALT,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RSHOULDER_ALT,
  K_RTHUMB,
  K_RTHUMB_ALT,
  K_RTRIGGER,
  K_RTRIGGER_ALT,
  K_SCROLLLOCK,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_TOUCHPAD,
  K_TOUCHPAD_ALT,
  K_UPARROW,
  K_XBUTTON,
  K_XBUTTON_ALT,
  K_YBUTTON,
  K_YBUTTON_ALT,
  KEY_COUNT,
} from "../../platform/key_codes.ts";

export { KEY_COUNT };

/** Maximum length (in bytes, including prompt and NUL terminator) of a console line. */
export const MAXCMDLINE = 256;

/**
 * Number of ring-buffer rows in `keyLines` (must be a power of two).
 * @see QuakeSpasm Quake/keys.h CMDLINES
 */
export const CMDLINES = 64;

/**
 * Bind maps of the client program's own layer
 * @see Quakespasm-Spiked Quake/keys.h MAX_BINDMAPS
 */
export const KEY_BINDMAPS = 8;

/** Isolated set of console edit lines and keybinding slots. */
export interface KeyTables {
  /** `CMDLINES` console edit/history rows, each a NUL-terminated `Uint8Array(MAXCMDLINE)`. */
  readonly keyLines: Uint8Array[];
  /** `KEY_COUNT` keybinding command strings (`null` or `""` when unbound). */
  readonly keybindings: (string | null)[];
  /**
   * The client program's own binds, `KEY_BINDMAPS` tables of `KEY_COUNT`
   * slots, looked up before `keybindings`; never saved.
   */
  readonly layers: (string | null)[][];
  /**
   * The two bind maps of `layers` looked up, in order
   * @see Quakespasm-Spiked Quake/keys.c key_bindmap
   */
  readonly layerMaps: [number, number];
}

/** Creates a fresh, isolated `KeyTables` pair (`keyLines` and `keybindings`). */
export function createKeyTables(): KeyTables {
  const lines: Uint8Array[] = [];
  for (let i = 0; i < CMDLINES; i++) {
    lines.push(new Uint8Array(MAXCMDLINE));
  }
  const bindings: (string | null)[] = new Array<string | null>(KEY_COUNT).fill(
    null,
  );
  return {
    keyLines: lines,
    keybindings: bindings,
    layers: Array.from(
      { length: KEY_BINDMAPS },
      () => new Array<string | null>(KEY_COUNT).fill(null),
    ),
    layerMaps: [0, 1],
  };
}

const defaultKeyTables: KeyTables = createKeyTables();

/**
 * Default `CMDLINES × MAXCMDLINE` console edit/history ring (`WinQuake/keys.c`).
 * @see WinQuake/keys.c key_lines
 */
export const keyLines: Uint8Array[] = defaultKeyTables.keyLines;

/** Default `KEY_COUNT`-slot keybinding table (`WinQuake/keys.c`). */
export const keybindings: (string | null)[] = defaultKeyTables.keybindings;

/** The default tables' client program binds (see `KeyTables.layers`). */
export const keyLayers: (string | null)[][] = defaultKeyTables.layers;

/** The default tables' looked-up bind maps (see `KeyTables.layerMaps`). */
export const keyLayerMaps: [number, number] = defaultKeyTables.layerMaps;

interface KeyNameEntry {
  readonly name: string;
  readonly keynum: number;
}

const keynames: readonly KeyNameEntry[] = [
  { name: "TAB", keynum: K_TAB },
  { name: "ENTER", keynum: K_ENTER },
  { name: "ESCAPE", keynum: K_ESCAPE },
  { name: "SPACE", keynum: K_SPACE },
  { name: "BACKSPACE", keynum: K_BACKSPACE },
  { name: "UPARROW", keynum: K_UPARROW },
  { name: "DOWNARROW", keynum: K_DOWNARROW },
  { name: "LEFTARROW", keynum: K_LEFTARROW },
  { name: "RIGHTARROW", keynum: K_RIGHTARROW },

  { name: "ALT", keynum: K_ALT },
  { name: "CTRL", keynum: K_CTRL },
  { name: "SHIFT", keynum: K_SHIFT },

  { name: "F1", keynum: K_F1 },
  { name: "F2", keynum: K_F2 },
  { name: "F3", keynum: K_F3 },
  { name: "F4", keynum: K_F4 },
  { name: "F5", keynum: K_F5 },
  { name: "F6", keynum: K_F6 },
  { name: "F7", keynum: K_F7 },
  { name: "F8", keynum: K_F8 },
  { name: "F9", keynum: K_F9 },
  { name: "F10", keynum: K_F10 },
  { name: "F11", keynum: K_F11 },
  { name: "F12", keynum: K_F12 },

  { name: "INS", keynum: K_INS },
  { name: "DEL", keynum: K_DEL },
  { name: "PGDN", keynum: K_PGDN },
  { name: "PGUP", keynum: K_PGUP },
  { name: "HOME", keynum: K_HOME },
  { name: "END", keynum: K_END },

  { name: "MOUSE1", keynum: K_MOUSE1 },
  { name: "MOUSE2", keynum: K_MOUSE2 },
  { name: "MOUSE3", keynum: K_MOUSE3 },
  { name: "MOUSE4", keynum: K_MOUSE4 }, // QuakeSpasm
  { name: "MOUSE5", keynum: K_MOUSE5 }, // QuakeSpasm

  { name: "PRINTSCREEN", keynum: K_PRINTSCREEN }, // Ironwail

  { name: "JOY1", keynum: K_JOY1 },
  { name: "JOY2", keynum: K_JOY2 },
  { name: "JOY3", keynum: K_JOY3 },
  { name: "JOY4", keynum: K_JOY4 },

  { name: "AUX1", keynum: K_AUX1 },
  { name: "AUX2", keynum: K_AUX2 },
  { name: "AUX3", keynum: K_AUX3 },
  { name: "AUX4", keynum: K_AUX4 },
  { name: "AUX5", keynum: K_AUX5 },
  { name: "AUX6", keynum: K_AUX6 },
  { name: "AUX7", keynum: K_AUX7 },
  { name: "AUX8", keynum: K_AUX8 },
  { name: "AUX9", keynum: K_AUX9 },
  { name: "AUX10", keynum: K_AUX10 },
  { name: "AUX11", keynum: K_AUX11 },
  { name: "AUX12", keynum: K_AUX12 },
  { name: "AUX13", keynum: K_AUX13 },
  { name: "AUX14", keynum: K_AUX14 },
  { name: "AUX15", keynum: K_AUX15 },
  { name: "AUX16", keynum: K_AUX16 },
  { name: "AUX17", keynum: K_AUX17 },
  { name: "AUX18", keynum: K_AUX18 },
  { name: "AUX19", keynum: K_AUX19 },
  { name: "AUX20", keynum: K_AUX20 },
  { name: "AUX21", keynum: K_AUX21 },
  { name: "AUX22", keynum: K_AUX22 },
  { name: "AUX23", keynum: K_AUX23 },
  { name: "AUX24", keynum: K_AUX24 },
  { name: "AUX25", keynum: K_AUX25 },
  { name: "AUX26", keynum: K_AUX26 },
  { name: "AUX27", keynum: K_AUX27 },
  { name: "AUX28", keynum: K_AUX28 },
  { name: "AUX29", keynum: K_AUX29 },
  { name: "AUX30", keynum: K_AUX30 },
  { name: "AUX31", keynum: K_AUX31 },
  { name: "AUX32", keynum: K_AUX32 },

  { name: "PAUSE", keynum: K_PAUSE },

  { name: "MWHEELUP", keynum: K_MWHEELUP },
  { name: "MWHEELDOWN", keynum: K_MWHEELDOWN },

  { name: "SEMICOLON", keynum: 59 }, // ';' - because a raw semicolon separates commands

  // QuakeSpasm: game controller buttons, and Ironwail's d-pad names. An
  // unbound d-pad direction sends its arrow key (web_input.ts gpGameKey).
  { name: "DPAD_UP", keynum: K_DPAD_UP },
  { name: "DPAD_DOWN", keynum: K_DPAD_DOWN },
  { name: "DPAD_LEFT", keynum: K_DPAD_LEFT },
  { name: "DPAD_RIGHT", keynum: K_DPAD_RIGHT },
  { name: "LTHUMB", keynum: K_LTHUMB },
  { name: "RTHUMB", keynum: K_RTHUMB },
  { name: "LSHOULDER", keynum: K_LSHOULDER },
  { name: "RSHOULDER", keynum: K_RSHOULDER },
  { name: "ABUTTON", keynum: K_ABUTTON },
  { name: "BBUTTON", keynum: K_BBUTTON },
  { name: "XBUTTON", keynum: K_XBUTTON },
  { name: "YBUTTON", keynum: K_YBUTTON },
  { name: "LTRIGGER", keynum: K_LTRIGGER },
  { name: "RTRIGGER", keynum: K_RTRIGGER },
  { name: "CAPSLOCK", keynum: K_CAPSLOCK },
  { name: "NUMLOCK", keynum: K_NUMLOCK },
  { name: "SCROLLLOCK", keynum: K_SCROLLLOCK },
  { name: "COMMAND", keynum: K_COMMAND },
  { name: "MISC1", keynum: K_MISC1 },
  { name: "PADDLE1", keynum: K_PADDLE1 },
  { name: "PADDLE2", keynum: K_PADDLE2 },
  { name: "PADDLE3", keynum: K_PADDLE3 },
  { name: "PADDLE4", keynum: K_PADDLE4 },
  { name: "TOUCHPAD", keynum: K_TOUCHPAD },
  { name: "DPAD_UP_ALT", keynum: K_DPAD_UP_ALT },
  { name: "DPAD_DOWN_ALT", keynum: K_DPAD_DOWN_ALT },
  { name: "DPAD_LEFT_ALT", keynum: K_DPAD_LEFT_ALT },
  { name: "DPAD_RIGHT_ALT", keynum: K_DPAD_RIGHT_ALT },
  { name: "LTHUMB_ALT", keynum: K_LTHUMB_ALT },
  { name: "RTHUMB_ALT", keynum: K_RTHUMB_ALT },
  { name: "LSHOULDER_ALT", keynum: K_LSHOULDER_ALT },
  { name: "RSHOULDER_ALT", keynum: K_RSHOULDER_ALT },
  { name: "ABUTTON_ALT", keynum: K_ABUTTON_ALT },
  { name: "BBUTTON_ALT", keynum: K_BBUTTON_ALT },
  { name: "XBUTTON_ALT", keynum: K_XBUTTON_ALT },
  { name: "YBUTTON_ALT", keynum: K_YBUTTON_ALT },
  { name: "LTRIGGER_ALT", keynum: K_LTRIGGER_ALT },
  { name: "RTRIGGER_ALT", keynum: K_RTRIGGER_ALT },
  { name: "MISC1_ALT", keynum: K_MISC1_ALT },
  { name: "PADDLE1_ALT", keynum: K_PADDLE1_ALT },
  { name: "PADDLE2_ALT", keynum: K_PADDLE2_ALT },
  { name: "PADDLE3_ALT", keynum: K_PADDLE3_ALT },
  { name: "PADDLE4_ALT", keynum: K_PADDLE4_ALT },
  { name: "TOUCHPAD_ALT", keynum: K_TOUCHPAD_ALT },
  // QuakeSpasm and Ironwail: the keypad. KP_NUMLOCK is Ironwail's other name
  // for NUMLOCK; the binds are written as NUMLOCK.
  { name: "KP_NUMLOCK", keynum: K_NUMLOCK },
  { name: "KP_SLASH", keynum: K_KP_SLASH },
  { name: "KP_STAR", keynum: K_KP_STAR },
  { name: "KP_MINUS", keynum: K_KP_MINUS },
  { name: "KP_HOME", keynum: K_KP_HOME },
  { name: "KP_UPARROW", keynum: K_KP_UPARROW },
  { name: "KP_PGUP", keynum: K_KP_PGUP },
  { name: "KP_PLUS", keynum: K_KP_PLUS },
  { name: "KP_LEFTARROW", keynum: K_KP_LEFTARROW },
  { name: "KP_5", keynum: K_KP_5 },
  { name: "KP_RIGHTARROW", keynum: K_KP_RIGHTARROW },
  { name: "KP_END", keynum: K_KP_END },
  { name: "KP_DOWNARROW", keynum: K_KP_DOWNARROW },
  { name: "KP_PGDN", keynum: K_KP_PGDN },
  { name: "KP_ENTER", keynum: K_KP_ENTER },
  { name: "KP_INS", keynum: K_KP_INS },
  { name: "KP_DEL", keynum: K_KP_DEL },
  // QuakeSpasm: a raw backquote or tilde may toggle the console
  { name: "BACKQUOTE", keynum: 96 },
  { name: "TILDE", keynum: 126 },
];

const keyNameToNum: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  for (let i = 0; i < keynames.length; i++) {
    const entry = keynames[i];
    const lower = entry.name.toLowerCase();
    if (!map.has(lower)) {
      map.set(lower, entry.keynum);
    }
  }
  return map;
})();

const keyNumToName: ReadonlyMap<number, string> = (() => {
  const map = new Map<number, string>();
  for (let i = 0; i < keynames.length; i++) {
    const entry = keynames[i];
    if (!map.has(entry.keynum)) {
      map.set(entry.keynum, entry.name);
    }
  }
  return map;
})();

/** Decodes a NUL-terminated `keyLines` row from `start` into a JS string. */
export function keyLineString(line: ArrayLike<number>, start: number): string {
  let s = "";
  for (let i = start; i < MAXCMDLINE && line[i] !== 0; i++) {
    s += String.fromCharCode(line[i]);
  }
  return s;
}

/**
 * Resolves a key name or single ASCII character to its `keybindings[]` index,
 * or `-1` when unknown.
 * @see WinQuake/keys.c Key_StringToKeynum
 */
export function keyStringToKeynum(str: string): number {
  if (typeof str !== "string" || str.length === 0) {
    return -1;
  }

  if (str.length === 1) {
    return str.charCodeAt(0);
  }

  const keynum = keyNameToNum.get(str.toLowerCase());
  return keynum !== undefined ? keynum : -1;
}

/**
 * Formats a key number as a single printable ASCII character or a `K_*` name.
 * Printable ASCII (`33..126`) takes precedence over named aliases so `59`
 * formats as `";"`.
 * @see WinQuake/keys.c Key_KeynumToString
 */
export function keyKeynumToString(keynum: number): string {
  if (keynum === -1) {
    return "<KEY NOT FOUND>";
  }

  // Must run before keyNumToName so 59 (SEMICOLON) returns ";".
  if (keynum > 32 && keynum < 127) {
    return String.fromCharCode(keynum);
  }

  const name = keyNumToName.get(keynum);
  return name !== undefined ? name : "<UNKNOWN KEYNUM>";
}
