/**
 * Thin C-API facade for keyboard input, bindings, console line editing, and
 * chat prompts (`Key_*`, `History_Init`, `PasteToConsole`). Owns
 * `defaultKeySystem` (`src/core/keys/key_system.ts`) wired to `key_state`,
 * `key_lines`, `keybindings`, console/command ports, storage, and safe
 * structural paste/clipboard access without DOM library globals.
 *
 * Origin: Icaro; WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import {
  INPUT_RegisterPort,
  K_ABUTTON,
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
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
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
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  key_console,
  key_game,
  key_menu,
  key_message,
  type keydest_t,
} from "../../platform/input_port.ts";
import { NET_RegisterPort } from "../../platform/net_framing.ts";
import {
  Storage_GetSetting,
  Storage_HasCustomSettings,
  Storage_SetSetting,
} from "../../platform/storage_port.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { STORAGE_RegisterPort } from "../../platform/userdata_port.ts";
import {
  Cbuf_AddText,
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
} from "../console/cmd.ts";
import { con_state } from "../console/con_state.ts";
import {
  Con_Printf,
  Con_ResetTabComplete,
  Con_Scroll,
  Con_TabComplete,
} from "../console/console.ts";
import { game_client_state } from "../game_client.ts";
import { key_state } from "./key_state.ts";
import {
  CMDLINES,
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  Key_StringToKeynum,
  keybindings,
  MAXCMDLINE,
} from "./key_tables.ts";
import {
  type KeyBindingCommandArgs,
  KeyBindings,
  type KeyBindingsOptions,
} from "./key_bindings.ts";
import {
  HISTORY_STORAGE_KEY,
  KeyEditor,
  type KeyEditorOptions,
  type KeyHistoryDefaultStore,
  type KeyHistoryStorage,
} from "./key_editor.ts";
import {
  type KeyClientStatic,
  type KeyClipboard,
  type KeyClipboardHost,
  type KeyConsoleState,
  type KeyExternals,
  type KeyMenuHooks,
  type KeyPasteDocument,
  type KeyPasteEvent,
  type KeyPasteTarget,
  KeySystem,
  type KeySystemOptions,
} from "./key_system.ts";

export {
  CMDLINES,
  HISTORY_STORAGE_KEY,
  K_ABUTTON,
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
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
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
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  key_console,
  key_game,
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  key_menu,
  key_message,
  Key_StringToKeynum,
  type KeyBindingCommandArgs,
  KeyBindings,
  keybindings,
  type KeyBindingsOptions,
  type KeyClientStatic,
  type KeyClipboard,
  type KeyClipboardHost,
  type KeyConsoleState,
  type keydest_t,
  KeyEditor,
  type KeyEditorOptions,
  type KeyExternals,
  type KeyHistoryDefaultStore,
  type KeyHistoryStorage,
  type KeyMenuHooks,
  type KeyPasteDocument,
  type KeyPasteEvent,
  type KeyPasteTarget,
  KeySystem,
  type KeySystemOptions,
  MAXCMDLINE,
};

/** Structural view of `globalThis` for DOM-lib-free paste and clipboard lookup. */
interface GlobalClipboardHost {
  document?: unknown;
  navigator?: unknown;
}

function getGlobalPasteDocument(): KeyPasteDocument | null {
  const doc = (globalThis as GlobalClipboardHost).document;
  if (typeof doc !== "object" || doc === null) return null;
  const candidate = doc as { addEventListener?: unknown };
  if (typeof candidate.addEventListener !== "function") return null;
  return doc as KeyPasteDocument;
}

function getGlobalClipboard(): KeyClipboard | null {
  const nav = (globalThis as GlobalClipboardHost).navigator;
  if (typeof nav !== "object" || nav === null) return null;
  const clipboard = (nav as { clipboard?: unknown }).clipboard;
  if (typeof clipboard !== "object" || clipboard === null) return null;
  const candidate = clipboard as { readText?: unknown };
  if (typeof candidate.readText !== "function") return null;
  return clipboard as KeyClipboard;
}

const defaultHistoryStore: KeyHistoryDefaultStore = {
  read(): string | null {
    // Deno has a built-in localStorage: servers and tests must not persist
    // history on disk unless a custom SettingsStore is registered.
    if (Storage_HasCustomSettings() === false && typeof Deno !== "undefined") {
      return null;
    }
    return Storage_GetSetting(HISTORY_STORAGE_KEY);
  },
  write(text: string): void {
    if (Storage_HasCustomSettings() === false && typeof Deno !== "undefined") {
      return;
    }
    Storage_SetSetting(HISTORY_STORAGE_KEY, text);
  },
};

const defaultMenuHooks: KeyMenuHooks = {
  keydown(key: number): void {
    const client = game_client_state.client;
    if (client !== null) client.keydown(key);
  },
  keyRepeats(key: number): boolean {
    const client = game_client_state.client;
    return client !== null && client.keyRepeats(key);
  },
  toggleMenu(): void {
    const client = game_client_state.client;
    if (client !== null) client.toggleMenu();
  },
  updateScreen(): void {
    const client = game_client_state.client;
    if (client !== null) client.updateScreen();
  },
};

/** Single default `KeySystem` instance backing the C-named `Key_*` facade. */
export const defaultKeySystem: KeySystem = new KeySystem({
  state: key_state,
  tables: { key_lines, keybindings },
  conState: con_state,
  cbufAddText: Cbuf_AddText,
  addCommand: Cmd_AddCommand,
  cmdArgs: {
    argc: Cmd_Argc,
    argv: Cmd_Argv,
  },
  printf: Con_Printf,
  conScroll: Con_Scroll,
  tabComplete: Con_TabComplete,
  resetTabComplete: Con_ResetTabComplete,
  menuHooks: defaultMenuHooks,
  fatalError: (message: string) => Sys_Error(message),
  defaultHistoryStore,
  clipboardHost: {
    getDocument: getGlobalPasteDocument,
    getClipboard: getGlobalClipboard,
  },
});

/** Auto-repeat counters per key slot (`0..255`), backed by `defaultKeySystem.keyRepeats`. */
export const key_repeats: Int32Array = defaultKeySystem.keyRepeats;

/** Enters modal message capture mode until answered by key or UI choice (`Key_BeginModal`). */
export function Key_BeginModal(callback: (yes: boolean) => void): void {
  defaultKeySystem.beginModal(callback);
}

/** Returns true while a modal message callback is awaiting an answer (`Key_ModalActive`). */
export function Key_ModalActive(): boolean {
  return defaultKeySystem.modalActive();
}

/** Returns the currently highlighted modal choice (`true` = YES, `false` = NO). */
export function Key_ModalYes(): boolean {
  return defaultKeySystem.modalYes();
}

/** Sets the highlighted modal choice (`Key_SetModalYes`). */
export function Key_SetModalYes(yes: boolean): void {
  defaultKeySystem.setModalYes(yes);
}

/** Replaces any supplied client/screen external hooks (`Key_SetExternals`). */
export function Key_SetExternals(externals: KeyExternals): void {
  defaultKeySystem.setExternals(externals);
}

/** Overrides the console history persistence store (`null` disables, `undefined` restores default). */
export function Key_SetHistoryStorage(
  storage: KeyHistoryStorage | null | undefined,
): void {
  defaultKeySystem.editor.setHistoryStorage(storage);
}

/** Resets console edit lines and loads persisted history (`QuakeSpasm Quake/keys.c` `History_Init`). */
export function History_Init(): void {
  defaultKeySystem.editor.historyInit();
}

/** Inserts sanitized clipboard text at the console cursor (`QuakeSpasm Quake/keys.c` `PasteToConsole`). */
export function PasteToConsole(text: string): void {
  defaultKeySystem.editor.pasteToConsole(text);
}

/** Assigns `binding` to `keynum` in the default keybinding table (`WinQuake/keys.c` `Key_SetBinding`). */
export function Key_SetBinding(keynum: number, binding: string): void {
  defaultKeySystem.bindings.setBinding(keynum, binding);
}

/** Serializes all active keybindings as `bind "<key>" "<value>"\n` lines (`WinQuake/keys.c` `Key_WriteBindings`). */
export function Key_WriteBindings(): string {
  return defaultKeySystem.bindings.writeBindings();
}

/** Initializes the default key system, key tables, paste listener, and binding commands (`WinQuake/keys.c` `Key_Init`). */
export function Key_Init(): void {
  defaultKeySystem.init();
}

/** Processes a key-down or key-up event on the default key system (`WinQuake/keys.c` `Key_Event`). */
export function Key_Event(key: number, down: boolean): void {
  defaultKeySystem.keyEvent(key, down);
}

/** Clears all held key states and repeat counts on the default key system (`WinQuake/keys.c` `Key_ClearStates`). */
export function Key_ClearStates(): void {
  defaultKeySystem.clearStates();
}

NET_RegisterPort({
  setKeyDestMenu: () => {
    key_state.key_dest = key_menu;
  },
});

INPUT_RegisterPort({
  keyEvent: Key_Event,
  keyClearStates: Key_ClearStates,
  keyModalActive: Key_ModalActive,
  getKeyDest: () => key_state.key_dest,
  getKeybindings: () => keybindings,
});

STORAGE_RegisterPort({
  getKeyDest: () => key_state.key_dest,
  keyWriteBindings: Key_WriteBindings,
});
