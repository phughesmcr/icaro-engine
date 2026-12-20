/**
 * The client program's bind layer: binds the program wrote with `setkeybind`,
 * looked up before the player's own, kept apart from them, never saved and
 * dropped when the program unloads. Functions over `keyState`'s
 * `keyLayers`, `keyLayerMaps` and `keybindings`.
 *
 * Origin: Icaro; Quakespasm-Spiked Quake/keys.c
 *
 * @module
 */

import { K_ESCAPE } from "../../platform/key_codes.ts";
import { keyState } from "./key_state.ts";

/**
 * True for a bind the program's layer must never cover: the commands that open
 * the console or the menu, so a program cannot trap the player.
 */
export function keyIsReservedBinding(binding: string | null): boolean {
  if (binding === null) return false;
  const command = binding.trimStart().toLowerCase();
  return command.startsWith("toggleconsole") ||
    command.startsWith("togglemenu") || command.startsWith("menu_main");
}

/**
 * What `keynum` runs: the program's bind from the first of its two bind maps
 * that has one (never over Escape or a key the player has on the console or
 * the menu), else the player's.
 * @see Quakespasm-Spiked Quake/keys.c Key_Event (keybindings[key_bindmap[0]])
 */
export function keyLayerLookup(keynum: number): string | null {
  const { keybindings: player, keyLayers: layers, keyLayerMaps: maps } =
    keyState;
  const own = keynum >= 0 && keynum < player.length ? player[keynum] : null;
  if (keynum === K_ESCAPE || keyIsReservedBinding(own)) return own;
  for (const map of maps) {
    const layered = layers[map]?.[keynum];
    if (layered !== undefined && layered !== null && layered.length > 0) {
      return layered;
    }
  }
  return own;
}

/**
 * Sets the program's bind for `keynum` in bind map `map` ("" unbinds it).
 * Returns false, and sets nothing, for a key or map out of range, Escape, and
 * a key the player has on the console or the menu.
 * @see Quakespasm-Spiked Quake/keys.c Key_SetBinding
 */
export function keyLayerSet(
  keynum: number,
  binding: string,
  map: number,
): boolean {
  const { keybindings: player, keyLayers: layers } = keyState;
  if (
    !(keynum >= 0 && keynum < player.length) || keynum === K_ESCAPE ||
    !(map >= 0 && map < layers.length) || map !== Math.floor(map) ||
    keyIsReservedBinding(player[keynum])
  ) {
    return false;
  }
  layers[map][keynum] = binding.length > 0 ? binding : null;
  return true;
}

/** Drops every layer bind and the maps looked up, as when the program unloads. */
export function keyLayerClear(): void {
  for (const layer of keyState.keyLayers) layer.fill(null);
  keyState.keyLayerMaps[0] = 0;
  keyState.keyLayerMaps[1] = 1;
}
