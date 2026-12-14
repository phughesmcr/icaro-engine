// Origin: Icaro
// Both realms. r_showbboxes with the server in a Worker
// (docs/design/stage-4-separate-realms.md): the Worker packs what the renderer
// reads of the server (DebugServerView) into one buffer, and the page serves a
// DebugServerView from the last one it got.

import type {
  DebugEdict,
  DebugServerView,
} from "../platform/ports/render_port.ts";
import type { Model } from "../sim/model/types.ts";
import { MAX_ENT_LEAFS } from "../vm/progs.ts";

// words: numEdicts, the player's index or -1, the fat PVS's bytes
const HEADER = 3;
// words of an edict: origin, mins and maxs (0 to 8), health (9), modelindex
// (10), free (11), numLeafs (12), then the leafnums
const EDICT = 13 + MAX_ENT_LEAFS;

const eye = new Float32Array(3);

/**
 * The server's edicts, and in mode 2 and above the fat PVS of its player's
 * eye, in `buffer` when it is large enough, else in a new one.
 */
export function debugBoxesPack(
  view: DebugServerView,
  mode: number,
  buffer: ArrayBuffer | null,
): ArrayBuffer {
  const numEdicts = view.active() === true ? view.numEdicts() : 0;
  const player = view.player();
  let pvs: Uint8Array | null = null;
  if (mode >= 2 && player !== null && numEdicts > 0) {
    for (let i = 0; i < 3; i++) {
      eye[i] = player.v.origin[i] + player.v.view_ofs[i];
    }
    pvs = view.fatPVS(eye);
  }
  const pvsBytes = pvs !== null ? pvs.length : 0;
  const words = HEADER + numEdicts * EDICT + Math.ceil(pvsBytes / 4);
  if (buffer === null || buffer.byteLength < words * 4) {
    buffer = new ArrayBuffer(words * 4);
  }
  // made anew each time: a buffer that has been transferred takes its views
  // with it (only while r_showbboxes is on)
  const ints = new Int32Array(buffer);
  const floats = new Float32Array(buffer);
  let playerIndex = -1;
  for (let e = 0; e < numEdicts; e++) {
    const ed = view.edict(e);
    if (ed === player) playerIndex = e;
    const at = HEADER + e * EDICT;
    floats.set(ed.v.origin, at);
    floats.set(ed.v.mins, at + 3);
    floats.set(ed.v.maxs, at + 6);
    floats[at + 9] = ed.v.health;
    floats[at + 10] = ed.v.modelindex;
    ints[at + 11] = ed.free === true ? 1 : 0;
    ints[at + 12] = ed.numLeafs;
    ints.set(ed.leafnums, at + 13);
  }
  ints[0] = numEdicts;
  ints[1] = playerIndex;
  ints[2] = pvsBytes;
  if (pvs !== null) {
    new Uint8Array(buffer, (HEADER + numEdicts * EDICT) * 4).set(pvs);
  }
  return buffer;
}

/** A DebugEdict the page fills from a buffer, again and again. */
class PackedEdict implements DebugEdict {
  free = false;
  numLeafs = 0;
  readonly leafnums = new Int32Array(MAX_ENT_LEAFS);
  readonly v = {
    origin: new Float32Array(3),
    mins: new Float32Array(3),
    maxs: new Float32Array(3),
    // the eye only matters to the fat PVS, which the server has made
    view_ofs: new Float32Array(3),
    health: 0,
    modelindex: 0,
  };
}

/** The server's boxes as last packed, as the renderer reads the server. */
export class DebugBoxes implements DebugServerView {
  readonly #running: () => boolean;
  readonly #model: (index: number) => Model | null;
  readonly #edicts: PackedEdict[] = [];
  #numEdicts = 0;
  #player = -1;
  #pvs = new Uint8Array(0);

  /**
   * `running` is whether the server is up, and `model` its model at an index:
   * the client's model_precache has the same list.
   */
  constructor(
    running: () => boolean,
    model: (index: number) => Model | null,
  ) {
    this.#running = running;
    this.#model = model;
  }

  /** Copies a buffer of debugBoxesPack out: the caller may give it back. */
  take(buffer: ArrayBuffer): void {
    const ints = new Int32Array(buffer);
    const floats = new Float32Array(buffer);
    this.#numEdicts = ints[0];
    this.#player = ints[1];
    while (this.#edicts.length < this.#numEdicts) {
      this.#edicts.push(new PackedEdict());
    }
    for (let e = 0; e < this.#numEdicts; e++) {
      const ed = this.#edicts[e];
      const at = HEADER + e * EDICT;
      for (let i = 0; i < 3; i++) {
        ed.v.origin[i] = floats[at + i];
        ed.v.mins[i] = floats[at + 3 + i];
        ed.v.maxs[i] = floats[at + 6 + i];
      }
      ed.v.health = floats[at + 9];
      ed.v.modelindex = floats[at + 10];
      ed.free = ints[at + 11] !== 0;
      ed.numLeafs = ints[at + 12];
      for (let i = 0; i < MAX_ENT_LEAFS; i++) {
        ed.leafnums[i] = ints[at + 13 + i];
      }
    }
    const pvsBytes = ints[2];
    if (this.#pvs.length !== pvsBytes) this.#pvs = new Uint8Array(pvsBytes);
    const start = (HEADER + this.#numEdicts * EDICT) * 4;
    const packed = new Uint8Array(buffer, start, pvsBytes);
    this.#pvs.set(packed);
  }

  /** Forgets the boxes: they are of a map that is going. */
  clear(): void {
    this.#numEdicts = 0;
    this.#player = -1;
  }

  active(): boolean {
    return this.#numEdicts > 0 && this.#running() === true;
  }

  numEdicts(): number {
    return this.#numEdicts;
  }

  edict(n: number): DebugEdict {
    return this.#edicts[n];
  }

  player(): DebugEdict | null {
    return this.#player < 0 ? null : this.#edicts[this.#player];
  }

  model(index: number): Model | null {
    return this.#model(index);
  }

  fatPVS(_org: Float32Array): Uint8Array {
    return this.#pvs;
  }
}
