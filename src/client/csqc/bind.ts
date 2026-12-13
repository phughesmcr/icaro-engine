/**
 * CSQC's key binds: `setkeybind`, `getbindmaps` and `setbindmaps`. They write
 * a bind layer that belongs to the program (`KeyTables.layers`), which a key's
 * lookup checks before the player's binds; the layer is dropped when the
 * program unloads, is never saved to `config.cfg`, and `bindlist` shows it
 * apart from the player's.
 *
 * Deviations from Quakespasm-Spiked, whose `setkeybind` rewrites the player's
 * own bind maps (and so their `config.cfg`):
 * - The program's binds are a layer over the player's, in the same bind maps
 *   (0 to 7, with `getbindmaps` naming the two looked up), and unload with
 *   the program.
 * - A key the player has on Escape, the console or the menu cannot be bound
 *   (`setkeybind` returns 0), so a program cannot trap the player.
 * - `setkeybind` returns 1 when it set the bind and 0 when it did not;
 *   Quakespasm-Spiked leaves the return value alone.
 *
 * Origin: Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/keys.c
 *
 * @module
 */

import { keyQCToNative } from "../../console/keys/qc.ts";
import { keyLayerSet } from "../../console/keys/layer.ts";
import {
  KEY_BINDMAPS,
  keybindings,
  keyLayerMaps,
  keyLayers,
} from "../../console/keys/tables.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  prGlobalFloat,
  prGlobalString,
  prGlobalVector,
  prSetGlobalFloat,
} from "../../vm/progs.ts";
import { qcvm } from "../../vm/progs_state.ts";

type Builtin = () => void;

/**
 * setkeybind #630: float(float key, string bind, optional float bindmap,
 * optional float modifier). A modifier is not supported, as in Quakespasm-Spiked.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setkeybind
 */
function pfClSetkeybind(): void {
  const keynum = keyQCToNative(Math.trunc(prGlobalFloat(OFS_PARM0)));
  const binding = prGlobalString(OFS_PARM1);
  let bindmap = qcvm.prArgc <= 2 ? 0 : Math.trunc(prGlobalFloat(OFS_PARM2));
  const modifier = qcvm.prArgc <= 3 ? 0 : Math.trunc(prGlobalFloat(OFS_PARM3));
  prSetGlobalFloat(OFS_RETURN, 0);
  if (modifier !== 0) return; // we don't support modifiers
  if (!(bindmap >= 0 && bindmap < KEY_BINDMAPS)) bindmap = 0;
  if (keyLayerSet(keynum, binding, bindmap, keybindings, keyLayers)) {
    prSetGlobalFloat(OFS_RETURN, 1);
  }
}

/**
 * getbindmaps #631: the two bind maps a key looks up, as a vector
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getbindmaps
 */
function pfClGetbindmaps(): void {
  prSetGlobalFloat(OFS_RETURN, keyLayerMaps[0]);
  prSetGlobalFloat(OFS_RETURN + 1, keyLayerMaps[1]);
  prSetGlobalFloat(OFS_RETURN + 2, 0);
}

/**
 * setbindmaps #632: float(vector bm). A map out of range is 0.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setbindmaps
 */
function pfClSetbindmaps(): void {
  const bm = prGlobalVector(OFS_PARM0);
  for (let i = 0; i < 2; i++) {
    const map = Math.trunc(bm[i]);
    keyLayerMaps[i] = map >= 0 && map < KEY_BINDMAPS ? map : 0;
  }
  prSetGlobalFloat(OFS_RETURN, 0);
}

/** The builtins this file adds: name, function and number (0: by name) */
export const csqcBindRows: [string, Builtin, number][] = [
  ["setkeybind", pfClSetkeybind, 630],
  ["getbindmaps", pfClGetbindmaps, 631],
  ["setbindmaps", pfClSetbindmaps, 632],
];

/** Drops the program's binds and the bind maps it chose, at unload. */
export function csqcBindClear(): void {
  for (const layer of keyLayers) layer.fill(null);
  keyLayerMaps[0] = 0;
  keyLayerMaps[1] = 1;
}
