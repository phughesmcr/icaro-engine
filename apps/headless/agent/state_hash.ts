// Origin: Icaro
// The agent's state hash, in two parts: the server's state, hashed where the
// server runs (a probe, with a Worker), and the client's stats.

import { sv } from "../../../src/server/state.ts";
import { qcvm } from "../../../src/vm/progs_state.ts";

const fnv = (h: number, x: number) => Math.imul(h ^ x, 16777619) >>> 0;
const hashTime = new Float64Array(1);
const hashTimeBits = new Int32Array(hashTime.buffer);

/**
 * FNV-1a over the local server's gameplay state (sv.time, the QuakeC globals
 * and every field of every edict) and `stats`, the client's 32, as 8 hex
 * digits. '' without a local server in this realm.
 */
export function agentHashState(stats: ArrayLike<number>): string {
  if (sv.active !== true) return "";
  hashTime[0] = sv.time;
  let h = fnv(fnv(0x811c9dc5, hashTimeBits[0]), hashTimeBits[1]);
  for (let i = 0; i < qcvm.prGlobalsInt.length; i++) { // loaded with the server
    h = fnv(h, qcvm.prGlobalsInt[i]);
  }
  for (let e = 0; e < sv.numEdicts; e++) {
    const ent = sv.edicts![e]; // sv.active
    h = fnv(h, ent.free === true ? 1 : 0);
    if (ent.free === true) continue;
    const fields = ent._intView;
    for (let i = 0; i < fields.length; i++) {
      h = fnv(h, fields[i]);
    }
  }

  for (let i = 0; i < 32; i++) {
    h = fnv(h, stats[i]);
  }
  return h.toString(16).padStart(8, "0");
}
