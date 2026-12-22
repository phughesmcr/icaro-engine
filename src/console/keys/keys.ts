/**
 * Function facade for keyboard input, bindings, console line editing, and
 * chat prompts (`key*`, `historyInit`, `pasteToConsole`), over `keyState`.
 *
 * Origin: Icaro; WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import { key_menu } from "../../platform/key_codes.ts";
import { Cvar } from "../cvar_registry.ts";
import { keySerializeBindings } from "./bindings.ts";
import {
  defaultHistoryStorage,
  historyInit,
  keySetHistoryStorage,
  pasteToConsole,
} from "./editor.ts";
import { keyState } from "./key_state.ts";
import {
  keyBeginModal,
  keyClearStates,
  keyEvent,
  keyInit,
  keyIsDown,
  keyModalActive,
  keyModalYes,
  keyOfferTouch,
  keySetExternals,
  keySetModalYes,
} from "./system.ts";

export {
  defaultHistoryStorage,
  historyInit,
  keyBeginModal,
  keyClearStates,
  keyEvent,
  keyInit,
  keyIsDown,
  keyModalActive,
  keyModalYes,
  keyOfferTouch,
  keySetExternals,
  keySetHistoryStorage,
  keySetModalYes,
  pasteToConsole,
};

export { keySetBinding } from "./bindings.ts";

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
  return keySerializeBindings(cfg_unbindall.value !== 0);
}

/** A failed connect (net/connect.ts, a join's game data) leaves the keys on the menu. */
export function keyDestMenu(): void {
  keyState.keyDest = key_menu;
}

/** storagePort.getKeyDest: where key events go now. */
export function keyGetDest(): number {
  return keyState.keyDest;
}
