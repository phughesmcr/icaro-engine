/**
 * Function facade for keyboard input, bindings, console line editing, and
 * chat prompts (`key*`, `historyInit`, `pasteToConsole`). Owns
 * `defaultKeySystem` (`src/console/keys/system.ts`) wired to `keyState`,
 * `keyLines`, `keybindings`, console/command ports, storage, and safe
 * structural paste/clipboard access without DOM library globals.
 *
 * Origin: Icaro; WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import { key_menu } from "../../platform/key_codes.ts";
import {
  storageGetSetting,
  storageHasCustomSettings,
  storageSetSetting,
} from "../../platform/ports/storage_port.ts";
import { sysError } from "../../platform/sys.ts";
import { cbufAddText, cmdAddCommand, cmdArgc, cmdArgv } from "../cmd.ts";
import { conState } from "../console_state.ts";
import { Cvar } from "../cvar_registry.ts";
import {
  conPrintf,
  conResetTabComplete,
  conScroll,
  conScrollTop,
  conTabComplete,
  conToggleConsoleF,
} from "../console.ts";
import { gameClientState } from "../../host/game_client.ts";
import { keyState } from "./key_state.ts";
import { keybindings, keyLayerMaps, keyLayers, keyLines } from "./tables.ts";
import type { KeyHistoryStorage } from "./editor.ts";
import {
  type KeyClipboard,
  type KeyExternals,
  type KeyMenuHooks,
  type KeyPasteDocument,
  KeySystem,
} from "./system.ts";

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

/**
 * The default history storage: the settings store, which is off under Deno
 * unless a custom `SettingsStore` is registered.
 */
export const defaultHistoryStorage: KeyHistoryStorage = {
  getItem(key: string): string | null {
    // Deno has a built-in localStorage: servers and tests must not persist
    // history on disk unless a custom SettingsStore is registered.
    if (storageHasCustomSettings() === false && typeof Deno !== "undefined") {
      return null;
    }
    return storageGetSetting(key);
  },
  setItem(key: string, value: string): void {
    if (storageHasCustomSettings() === false && typeof Deno !== "undefined") {
      return;
    }
    storageSetSetting(key, value);
  },
};

const defaultMenuHooks: KeyMenuHooks = {
  keydown(key: number): void {
    const client = gameClientState.client;
    if (client !== null) client.keydown(key);
  },
  keyRepeats(key: number): boolean {
    const client = gameClientState.client;
    return client !== null && client.keyRepeats(key);
  },
  toggleMenu(): void {
    const client = gameClientState.client;
    if (client !== null) client.toggleMenu();
  },
  updateScreen(): void {
    const client = gameClientState.client;
    if (client !== null) client.updateScreen();
  },
};

/** Single default `KeySystem` instance backing the C-named `Key_*` facade. */
export const defaultKeySystem: KeySystem = new KeySystem({
  state: keyState,
  tables: { keyLines, keybindings, layers: keyLayers, layerMaps: keyLayerMaps },
  conState,
  cbufAddText,
  addCommand: cmdAddCommand,
  cmdArgs: {
    argc: cmdArgc,
    argv: cmdArgv,
  },
  printf: conPrintf,
  conScroll,
  conScrollTop,
  toggleConsole: conToggleConsoleF,
  tabComplete: conTabComplete,
  resetTabComplete: conResetTabComplete,
  menuHooks: defaultMenuHooks,
  fatalError: (message: string) => sysError(message),
  historyStorage: defaultHistoryStorage,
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

/** Overrides the console history persistence store (`null` disables; `defaultHistoryStorage` restores the default). */
export function keySetHistoryStorage(
  storage: KeyHistoryStorage | null,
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

/**
 * Inserts sanitized clipboard text at the console cursor.
 * @see QuakeSpasm Quake/keys.c PasteToConsole
 */
export function pasteToConsole(text: string): void {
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
 * cfg_unbindall: 1 starts the saved bindings with unbindall. Declared here, for
 * keyWriteBindings, and registered by clInit, as C's CL_Init does.
 * @see QuakeSpasm Quake/cl_main.c cfg_unbindall
 */
export const cfg_unbindall = new Cvar("cfg_unbindall", "1", true);

/**
 * Serializes all active keybindings as `bind "<key>" "<value>"\n` lines, after
 * `unbindall` while cfg_unbindall is set.
 * @see QuakeSpasm Quake/keys.c Key_WriteBindings
 */
export function keyWriteBindings(): string {
  return defaultKeySystem.bindings.writeBindings(cfg_unbindall.value !== 0);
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
export function keyEvent(key: number, down: boolean, text?: number): void {
  defaultKeySystem.keyEvent(key, down, text);
}

/**
 * Clears all held key states and repeat counts on the default key system.
 * @see WinQuake/keys.c Key_ClearStates
 */
export function keyClearStates(): void {
  defaultKeySystem.clearStates();
}

/** netPort.setKeyDestMenu: a failed connect leaves the keys on the menu. */
export function keyDestMenu(): void {
  keyState.keyDest = key_menu;
}

/** storagePort.getKeyDest: where key events go now. */
export function keyGetDest(): number {
  return keyState.keyDest;
}
