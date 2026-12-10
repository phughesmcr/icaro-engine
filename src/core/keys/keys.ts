/**
 * Function facade for keyboard input, bindings, console line editing, and
 * chat prompts (`key*`, `historyInit`, `PasteToConsole`). Owns
 * `defaultKeySystem` (`src/core/keys/key_system.ts`) wired to `keyState`,
 * `keyLines`, `keybindings`, console/command ports, storage, and safe
 * structural paste/clipboard access without DOM library globals.
 *
 * Origin: Icaro; WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import {
  INPUT_RegisterPort,
  K_BACKSPACE,
  K_DEL,
  K_DOWNARROW,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_HOME,
  K_LEFTARROW,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PGDN,
  K_PGUP,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
  key_console,
  key_game,
  key_menu,
  key_message,
} from "../../platform/ports/input_port.ts";
import { NET_RegisterPort } from "../../platform/net/net_framing.ts";
import {
  Storage_GetSetting,
  Storage_HasCustomSettings,
  Storage_SetSetting,
} from "../../platform/ports/storage_port.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { STORAGE_RegisterPort } from "../../platform/ports/userdata_port.ts";
import {
  cbufAddText,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
} from "../console/cmd.ts";
import { conState } from "../console/con_state.ts";
import {
  conPrintf,
  conResetTabComplete,
  conScroll,
  conTabComplete,
} from "../console/console.ts";
import { game_client_state } from "../game/game_client.ts";
import { keyState } from "./key_state.ts";
import { keybindings, keyLines } from "./key_tables.ts";
import {
  HISTORY_STORAGE_KEY,
  type KeyHistoryDefaultStore,
  type KeyHistoryStorage,
} from "./key_editor.ts";
import {
  type KeyClipboard,
  type KeyExternals,
  type KeyMenuHooks,
  type KeyPasteDocument,
  KeySystem,
} from "./key_system.ts";

export {
  K_BACKSPACE,
  K_DEL,
  K_DOWNARROW,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_HOME,
  K_LEFTARROW,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PGDN,
  K_PGUP,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
  key_console,
  key_game,
  key_menu,
  key_message,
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
  state: keyState,
  tables: { keyLines, keybindings },
  conState,
  cbufAddText,
  addCommand: cmdAddCommand,
  cmdArgs: {
    argc: cmdArgc,
    argv: cmdArgv,
  },
  printf: conPrintf,
  conScroll,
  tabComplete: conTabComplete,
  resetTabComplete: conResetTabComplete,
  menuHooks: defaultMenuHooks,
  fatalError: (message: string) => Sys_Error(message),
  defaultHistoryStore,
  clipboardHost: {
    getDocument: getGlobalPasteDocument,
    getClipboard: getGlobalClipboard,
  },
});

/**
 * Auto-repeat counters per key slot (`0..255`), backed by `defaultKeySystem.keyRepeats`.
 * @see WinQuake/keys.c key_repeats
 */
export const keyRepeats: Int32Array = defaultKeySystem.keyRepeats;

/** Enters modal message capture mode until answered by key or UI choice. */
export function keyBeginModal(callback: (yes: boolean) => void): void {
  defaultKeySystem.beginModal(callback);
}

/** Returns true while a modal message callback is awaiting an answer. */
export function keyModalActive(): boolean {
  return defaultKeySystem.modalActive();
}

/** True while `key` is held. @see WinQuake/keys.c keydown */
export function keyIsDown(key: number): boolean {
  return defaultKeySystem.isDown(key);
}

/** Returns the currently highlighted modal choice (`true` = YES, `false` = NO). */
export function keyModalYes(): boolean {
  return defaultKeySystem.modalYes();
}

/** Sets the highlighted modal choice. */
export function keySetModalYes(yes: boolean): void {
  defaultKeySystem.setModalYes(yes);
}

/** Replaces any supplied client/screen external hooks. */
export function keySetExternals(externals: KeyExternals): void {
  defaultKeySystem.setExternals(externals);
}

/** Overrides the console history persistence store (`null` disables, `undefined` restores default). */
export function keySetHistoryStorage(
  storage: KeyHistoryStorage | null | undefined,
): void {
  defaultKeySystem.editor.setHistoryStorage(storage);
}

/**
 * Resets console edit lines and loads persisted history.
 * @see QuakeSpasm Quake/keys.c History_Init
 */
export function historyInit(): void {
  defaultKeySystem.editor.historyInit();
}

/** Inserts sanitized clipboard text at the console cursor (`QuakeSpasm Quake/keys.c` `PasteToConsole`). */
export function PasteToConsole(text: string): void {
  defaultKeySystem.editor.pasteToConsole(text);
}

/**
 * Assigns `binding` to `keynum` in the default keybinding table.
 * @see WinQuake/keys.c Key_SetBinding
 */
export function keySetBinding(keynum: number, binding: string): void {
  defaultKeySystem.bindings.setBinding(keynum, binding);
}

/**
 * Serializes all active keybindings as `bind "<key>" "<value>"\n` lines.
 * @see WinQuake/keys.c Key_WriteBindings
 */
export function keyWriteBindings(): string {
  return defaultKeySystem.bindings.writeBindings();
}

/**
 * Initializes the default key system, key tables, paste listener, and binding commands.
 * @see WinQuake/keys.c Key_Init
 */
export function keyInit(): void {
  defaultKeySystem.init();
}

/**
 * Processes a key-down or key-up event on the default key system.
 * @see WinQuake/keys.c Key_Event
 */
export function keyEvent(key: number, down: boolean): void {
  defaultKeySystem.keyEvent(key, down);
}

/**
 * Clears all held key states and repeat counts on the default key system.
 * @see WinQuake/keys.c Key_ClearStates
 */
export function keyClearStates(): void {
  defaultKeySystem.clearStates();
}

NET_RegisterPort({
  setKeyDestMenu: () => {
    keyState.keyDest = key_menu;
  },
});

INPUT_RegisterPort({
  keyEvent,
  keyClearStates,
  keyModalActive,
  getKeyDest: () => keyState.keyDest,
  getKeybindings: () => keybindings,
});

STORAGE_RegisterPort({
  getKeyDest: () => keyState.keyDest,
  keyWriteBindings,
});
