// Origin: QW/client/protocol.h
// PacketEntities: the delta compressed entity snapshot

import { EntityState } from "../../sim/entity_types.ts";

// The bytes PacketEntities takes for each entity, and what a ring holds until
// its first one: most rings are a client slot's that never connects
const PE_ENTITY_BYTES = 90;
const PE_NO_FLOATS = new Float32Array(0);
const PE_NO_INTS = new Int32Array(0);
const PE_NO_SHORTS = new Uint16Array(0);
const PE_NO_BYTES = new Uint8Array(0);

/**
 * PacketEntities - QW-style delta compressed entity snapshot
 * Ported from: QW/client/protocol.h. QW preallocates MAX_PACKET_ENTITIES
 * states; this grows on demand, since the cap is the edict limit and each
 * client keeps PE_UPDATE_BACKUP of these on the server.
 *
 * Deviation: not an array of entity_state_t but one block of memory, with a
 * typed array for each EntityState field, entity `i` being element `i` (three
 * elements from `3 * i` for a vector). `load` and `store` move an entity to
 * and from an EntityState.
 * @see QW/client/protocol.h packet_entities_t
 */
export class PacketEntities {
  /** @see QW/client/protocol.h packet_entities_t.num_entities */
  numEntities = 0;
  /** Entities the arrays have room for; it never shrinks. */
  capacity = 0;
  origin: Float32Array = PE_NO_FLOATS;
  angles: Float32Array = PE_NO_FLOATS;
  mins: Float32Array = PE_NO_FLOATS;
  maxs: Float32Array = PE_NO_FLOATS;
  // floats: the server stores QuakeC's own values, which need not be integers
  modelindex: Float32Array = PE_NO_FLOATS;
  frame: Float32Array = PE_NO_FLOATS;
  colormap: Float32Array = PE_NO_FLOATS;
  skin: Float32Array = PE_NO_FLOATS;
  effects: Int32Array = PE_NO_INTS;
  colormod: Int32Array = PE_NO_INTS;
  number: Uint16Array = PE_NO_SHORTS;
  flags: Uint16Array = PE_NO_SHORTS;
  lerpFinish: Uint16Array = PE_NO_SHORTS;
  trailEffect: Uint16Array = PE_NO_SHORTS;
  emitEffect: Uint16Array = PE_NO_SHORTS;
  pushStop: Uint16Array = PE_NO_SHORTS;
  tagEntity: Uint16Array = PE_NO_SHORTS;
  tagIndex: Uint8Array = PE_NO_BYTES;
  solid: Uint8Array = PE_NO_BYTES;
  alpha: Uint8Array = PE_NO_BYTES;
  scale: Uint8Array = PE_NO_BYTES;

  /** Makes room for `count` entities, keeping the ones stored */
  private reserve(count: number): void {
    if (count <= this.capacity) return;
    // in steps of at least a quarter, so that filling one is not quadratic
    const n = (Math.max(count, this.capacity + (this.capacity >> 2)) + 15) &
      ~15;
    const buffer = new ArrayBuffer(n * PE_ENTITY_BYTES);
    let at = 0;
    const floats = (old: Float32Array, size: number): Float32Array => {
      const array = new Float32Array(buffer, at, n * size);
      array.set(old);
      at += array.byteLength;
      return array;
    };
    const shorts = (old: Uint16Array): Uint16Array => {
      const array = new Uint16Array(buffer, at, n);
      array.set(old);
      at += array.byteLength;
      return array;
    };
    const bytes = (old: Uint8Array): Uint8Array => {
      const array = new Uint8Array(buffer, at, n);
      array.set(old);
      at += n;
      return array;
    };
    // widest elements first, which keeps each array aligned
    this.origin = floats(this.origin, 3);
    this.angles = floats(this.angles, 3);
    this.mins = floats(this.mins, 3);
    this.maxs = floats(this.maxs, 3);
    this.modelindex = floats(this.modelindex, 1);
    this.frame = floats(this.frame, 1);
    this.colormap = floats(this.colormap, 1);
    this.skin = floats(this.skin, 1);
    const effects = new Int32Array(buffer, at, n);
    effects.set(this.effects);
    this.effects = effects;
    at += effects.byteLength;
    const colormod = new Int32Array(buffer, at, n);
    colormod.set(this.colormod);
    this.colormod = colormod;
    at += colormod.byteLength;
    this.number = shorts(this.number);
    this.flags = shorts(this.flags);
    this.lerpFinish = shorts(this.lerpFinish);
    this.trailEffect = shorts(this.trailEffect);
    this.emitEffect = shorts(this.emitEffect);
    this.pushStop = shorts(this.pushStop);
    this.tagEntity = shorts(this.tagEntity);
    this.tagIndex = bytes(this.tagIndex);
    this.solid = bytes(this.solid);
    this.alpha = bytes(this.alpha);
    this.scale = bytes(this.scale);
    this.capacity = n;
  }

  /** Copies `state` into entity `i` */
  store(i: number, state: EntityState): void {
    if (i >= this.capacity) this.reserve(i + 1);
    const at = 3 * i;
    this.number[i] = state.number;
    this.flags[i] = state.flags;
    this.origin[at] = state.origin[0];
    this.origin[at + 1] = state.origin[1];
    this.origin[at + 2] = state.origin[2];
    this.angles[at] = state.angles[0];
    this.angles[at + 1] = state.angles[1];
    this.angles[at + 2] = state.angles[2];
    this.modelindex[i] = state.modelindex;
    this.frame[i] = state.frame;
    this.colormap[i] = state.colormap;
    this.skin[i] = state.skin;
    this.effects[i] = state.effects;
    this.solid[i] = state.solid;
    this.mins[at] = state.mins[0];
    this.mins[at + 1] = state.mins[1];
    this.mins[at + 2] = state.mins[2];
    this.maxs[at] = state.maxs[0];
    this.maxs[at + 1] = state.maxs[1];
    this.maxs[at + 2] = state.maxs[2];
    this.alpha[i] = state.alpha;
    this.scale[i] = state.scale;
    this.colormod[i] = state.colormod;
    this.tagEntity[i] = state.tagEntity;
    this.tagIndex[i] = state.tagIndex;
    this.lerpFinish[i] = state.lerpFinish;
    this.trailEffect[i] = state.trailEffect;
    this.emitEffect[i] = state.emitEffect;
    this.pushStop[i] = state.pushStop;
  }

  /** Copies entity `i` into `out`, and returns it */
  load(i: number, out: EntityState): EntityState {
    const at = 3 * i;
    out.number = this.number[i];
    out.flags = this.flags[i];
    out.origin[0] = this.origin[at];
    out.origin[1] = this.origin[at + 1];
    out.origin[2] = this.origin[at + 2];
    out.angles[0] = this.angles[at];
    out.angles[1] = this.angles[at + 1];
    out.angles[2] = this.angles[at + 2];
    out.modelindex = this.modelindex[i];
    out.frame = this.frame[i];
    out.colormap = this.colormap[i];
    out.skin = this.skin[i];
    out.effects = this.effects[i];
    out.solid = this.solid[i];
    out.mins[0] = this.mins[at];
    out.mins[1] = this.mins[at + 1];
    out.mins[2] = this.mins[at + 2];
    out.maxs[0] = this.maxs[at];
    out.maxs[1] = this.maxs[at + 1];
    out.maxs[2] = this.maxs[at + 2];
    out.alpha = this.alpha[i];
    out.scale = this.scale[i];
    out.colormod = this.colormod[i];
    out.tagEntity = this.tagEntity[i];
    out.tagIndex = this.tagIndex[i];
    out.lerpFinish = this.lerpFinish[i];
    out.trailEffect = this.trailEffect[i];
    out.emitEffect = this.emitEffect[i];
    out.pushStop = this.pushStop[i];
    return out;
  }

  /** Copies entity `j` of `from` into entity `i` */
  copy(i: number, from: PacketEntities, j: number): void {
    if (i >= this.capacity) this.reserve(i + 1);
    const at = 3 * i;
    const of = 3 * j;
    this.number[i] = from.number[j];
    this.flags[i] = from.flags[j];
    for (let k = 0; k < 3; k++) {
      this.origin[at + k] = from.origin[of + k];
      this.angles[at + k] = from.angles[of + k];
      this.mins[at + k] = from.mins[of + k];
      this.maxs[at + k] = from.maxs[of + k];
    }
    this.modelindex[i] = from.modelindex[j];
    this.frame[i] = from.frame[j];
    this.colormap[i] = from.colormap[j];
    this.skin[i] = from.skin[j];
    this.effects[i] = from.effects[j];
    this.solid[i] = from.solid[j];
    this.alpha[i] = from.alpha[j];
    this.scale[i] = from.scale[j];
    this.colormod[i] = from.colormod[j];
    this.tagEntity[i] = from.tagEntity[j];
    this.tagIndex[i] = from.tagIndex[j];
    this.lerpFinish[i] = from.lerpFinish[j];
    this.trailEffect[i] = from.trailEffect[j];
    this.emitEffect[i] = from.emitEffect[j];
    this.pushStop[i] = from.pushStop[j];
  }
}
