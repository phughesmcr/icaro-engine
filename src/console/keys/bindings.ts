/**
 * Keybinding table operations over `keyState.keybindings` (`bind`, `unbind`,
 * `unbindall`, `bindlist`, `keySetBinding`, and the saved `bind` lines).
 *
 * Origin: WinQuake/keys.c; QuakeSpasm Quake/keys.c
 *
 * @module
 */

import { cmdArgc, cmdArgv } from "../cmd.ts";
import { conPrintf } from "../console.ts";
import { keyState } from "./key_state.ts";
import { keyLayerLookup } from "./layer.ts";
import { keyKeynumToString, keyStringToKeynum } from "./tables.ts";

/**
 * Assigns `binding` to `keynum`, ignoring `-1` and out-of-range slots.
 * @see WinQuake/keys.c Key_SetBinding
 */
export function keySetBinding(keynum: number, binding: string): void {
  if (keynum < 0 || keynum >= keyState.keybindings.length) return;
  keyState.keybindings[keynum] = binding;
}

/**
 * Returns what `keynum` runs: the client program's layer bind if it has one
 * (`keyLayerLookup`), else the player's, or `null` if unbound or out of range.
 */
export function keyGetBinding(keynum: number): string | null {
  if (keynum < 0 || keynum >= keyState.keybindings.length) return null;
  return keyLayerLookup(keynum);
}

/**
 * Binds `keyName` to `command`, or prints the current binding when `command`
 * is omitted.
 * @see WinQuake/keys.c Key_Bind_f
 */
function keyBind(keyName: string, command?: string): void {
  const keynum = keyStringToKeynum(keyName);
  if (keynum === -1) {
    conPrintf('"' + keyName + "\" isn't a valid key\n");
    return;
  }

  if (command === undefined) {
    const existing = keyState.keybindings[keynum];
    if (existing !== null && existing.length > 0) {
      conPrintf('"' + keyName + '" = "' + existing + '"\n');
    } else {
      conPrintf('"' + keyName + '" is not bound\n');
    }
    return;
  }

  keySetBinding(keynum, command);
}

/** Console command `bind <key> [command]`. @see WinQuake/keys.c Key_Bind_f */
export function keyBindCommand(): void {
  const argc = cmdArgc();

  if (argc !== 2 && argc !== 3) {
    conPrintf("bind <key> [command] : attach a command to a key\n");
    return;
  }

  const keyName = cmdArgv(1);
  if (argc === 2) {
    keyBind(keyName);
    return;
  }

  let command = "";
  for (let i = 2; i < argc; i++) {
    if (i > 2) command += " ";
    command += cmdArgv(i);
  }

  keyBind(keyName, command);
}

/** Console command `unbind <key>`. @see WinQuake/keys.c Key_Unbind_f */
export function keyUnbindCommand(): void {
  if (cmdArgc() !== 2) {
    conPrintf("unbind <key> : remove commands from a key\n");
    return;
  }

  const keyName = cmdArgv(1);
  const keynum = keyStringToKeynum(keyName);
  if (keynum === -1) {
    conPrintf('"' + keyName + "\" isn't a valid key\n");
    return;
  }

  keySetBinding(keynum, "");
}

/** Console command `unbindall`: clears every non-empty binding slot to `""`. @see WinQuake/keys.c Key_Unbindall_f */
export function keyUnbindAllCommand(): void {
  const bindings = keyState.keybindings;
  for (let i = 0; i < bindings.length; i++) {
    const existing = bindings[i];
    if (existing !== null && existing.length > 0) keySetBinding(i, "");
  }
}

/** Console command `bindlist`. @see QuakeSpasm Quake/keys.c Key_Bindlist_f */
export function keyBindListCommand(): void {
  const bindings = keyState.keybindings;
  let count = 0;
  for (let i = 0; i < bindings.length; i++) {
    const binding = bindings[i];
    if (binding !== null && binding !== undefined && binding.length > 0) {
      conPrintf('   %s "%s"\n', keyKeynumToString(i), binding);
      count++;
    }
  }
  conPrintf("%i bindings\n", count);

  // the client program's, apart from the player's
  const layers = keyState.keyLayers;
  let program = 0;
  for (let map = 0; map < layers.length; map++) {
    for (let i = 0; i < layers[map].length; i++) {
      const binding = layers[map][i];
      if (binding !== null && binding.length > 0) {
        conPrintf(
          '   %s "%s" (program, map %i)\n',
          keyKeynumToString(i),
          binding,
          map,
        );
        program++;
      }
    }
  }
  if (program > 0) conPrintf("%i program bindings\n", program);
}

/**
 * Serializes all active bindings as `bind "<key>" "<value>"\n` lines, after
 * an `unbindall` line when `unbindall` is true (QuakeSpasm's `cfg_unbindall`),
 * so a key the player unbound stays unbound over the startup configs' binds.
 * @see QuakeSpasm Quake/keys.c Key_WriteBindings
 */
export function keySerializeBindings(unbindall: boolean): string {
  const bindings = keyState.keybindings;
  let result = unbindall ? "unbindall\n" : "";
  for (let i = 0; i < bindings.length; i++) {
    const binding = bindings[i];
    if (binding !== null && binding !== undefined && binding.length > 0) {
      result += 'bind "' + keyKeynumToString(i) + '" "' + binding + '"\n';
    }
  }

  return result;
}
