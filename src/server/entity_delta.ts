// Origin: QW/server/sv_ents.c; WinQuake/sv_main.c; Ironwail Quake/sv_main.c
// The packetentities message: each entity as a delta.

import { sysError } from "../platform/sys.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { conPrintf } from "../console/print.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteCoord,
  msgWriteLong,
  msgWriteShort,
} from "../net/msg_write.ts";
import { MAX_EDICTS } from "../sim/limits.ts";
import { EntityState } from "../sim/entity_types.ts";
import {
  MAX_PACKET_ENTITIES,
  PE_ALPHA,
  PE_ANGLE1,
  PE_ANGLE2,
  PE_ANGLE3,
  PE_COLORMAP,
  PE_COLORMOD,
  PE_EFFECTS,
  PE_EMITEFFECT,
  PE_ENT_MASK,
  PE_EXTEND2,
  PE_FRAME,
  PE_FRAME2,
  PE_LERPFINISH,
  PE_MODEL,
  PE_MOREBITS,
  PE_ORIGIN1,
  PE_ORIGIN2,
  PE_ORIGIN3,
  PE_PUSHSTOP,
  PE_REMOVE,
  PE_SCALE,
  PE_SKIN,
  PE_SOLID,
  PE_TAGINFO,
  PE_TRAILEFFECT,
  PE_UPDATE_BACKUP,
  PE_UPDATE_MASK,
  PS_BOX,
  PS_NOLERP,
  svc_deltapacketentities,
  svc_packetentities,
} from "../net/protocol/protocol_defs.ts";
import type { PacketEntities } from "../net/protocol/packet_entities.ts";
import { Client } from "./state.ts";
import { MOVETYPE_STEP } from "../sim/edict_constants.ts";
import { type Edict, prEdictNum } from "../vm/edict_mem.ts";
import { physentSolid } from "../sim/pmove/physents.ts";

/** The most bytes svWriteDeltaFields writes: every PE_* field */
export const SV_DELTA_MAX_BYTES = 66;

/**
 * Writes `state` as a delta from an empty one, without its number: a baseline
 * (svc_icaro_baseline) or a static (svc_icaro_static).
 * @see FTEQW engine/server/sv_ents.c SVFTE_EmitBaseline
 */
export function svWriteDeltaFromNull(
  state: EntityState,
  msg: SizeBufLike,
): void {
  svWriteDeltaFields(state, svDeltaBits(_nullState, state), msg);
}

const _nullState = new EntityState();

/**
 * Writes part of a packetentities message.
 * Can delta from either a baseline or a previous packet_entity.
 * Ported from: QW/server/sv_ents.c
 * @see QW/server/sv_ents.c SV_WriteDelta
 */
function svWriteDelta(
  from: EntityState,
  to: EntityState,
  msg: SizeBufLike,
  force: boolean,
): void {
  const bits = svDeltaBits(from, to);

  // write the message
  if (to.number === 0) {
    sysError("SV_WriteDelta: unset entity number");
  }
  if (to.number > PE_ENT_MASK) {
    sysError("SV_WriteDelta: entity number > " + PE_ENT_MASK);
  }

  if (bits === 0 && !force) {
    return; // nothing to send!
  }

  // the entity number, then the bits (see PE_* in protocol.ts)
  msgWriteShort(msg, to.number);
  svWriteDeltaFields(to, bits, msg);
}

/** The PE_* bits of the fields of `to` that differ from `from` */
function svDeltaBits(from: EntityState, to: EntityState): number {
  // send an update
  let bits = 0;

  for (let i = 0; i < 3; i++) {
    const miss = to.origin[i] - from.origin[i];
    if (miss < -1 / 32 || miss > 1 / 32) {
      bits |= PE_ORIGIN1 << i;
    }
  }

  if (to.angles[0] !== from.angles[0]) {
    bits |= PE_ANGLE1;
  }

  if (to.angles[1] !== from.angles[1]) {
    bits |= PE_ANGLE2;
  }

  if (to.angles[2] !== from.angles[2]) {
    bits |= PE_ANGLE3;
  }

  if (to.colormap !== from.colormap) {
    bits |= PE_COLORMAP;
  }

  if (to.skin !== from.skin) {
    bits |= PE_SKIN;
  }

  if (to.frame !== from.frame) {
    bits |= PE_FRAME;
  }

  if (to.effects !== from.effects) {
    bits |= PE_EFFECTS;
  }

  if (to.modelindex !== from.modelindex) {
    bits |= PE_MODEL;
  }

  if (
    to.solid !== from.solid || ((to.solid & PS_BOX) && !svSameBox(from, to))
  ) {
    bits |= PE_SOLID;
  }

  if (to.alpha !== from.alpha) {
    bits |= PE_ALPHA;
  }

  // Ironwail sv_main.c SV_WriteEntitiesToClient: U_FRAME2
  if ((bits & PE_FRAME) && ((to.frame | 0) & 0xFF00)) {
    bits |= PE_FRAME2;
  }

  // Not in QW: the fields that used to ride in svc_icaro_ext lists, each only
  // when it differs from the state being delta'd from
  if (to.scale !== from.scale) {
    bits |= PE_SCALE;
  }
  if (to.colormod !== from.colormod) {
    bits |= PE_COLORMOD;
  }
  if (to.tagEntity !== from.tagEntity || to.tagIndex !== from.tagIndex) {
    bits |= PE_TAGINFO;
  }
  if (to.lerpFinish !== from.lerpFinish) {
    bits |= PE_LERPFINISH;
  }
  if (to.trailEffect !== from.trailEffect) {
    bits |= PE_TRAILEFFECT;
  }
  if (to.emitEffect !== from.emitEffect) {
    bits |= PE_EMITEFFECT;
  }
  if (to.pushStop !== from.pushStop) {
    bits |= PE_PUSHSTOP;
  }

  // The third byte, and with it the second: each byte is sent only when it or
  // a later one has bits
  if (bits & 0xFF0000) {
    bits |= PE_EXTEND2;
  }
  if (bits & 0xFF00) {
    bits |= PE_MOREBITS;
  }

  return bits;
}

/** The bits, then the fields they name (see PE_* in protocol.ts) */
function svWriteDeltaFields(
  to: EntityState,
  bits: number,
  msg: SizeBufLike,
): void {
  msgWriteByte(msg, bits & 0xFF);
  if (bits & PE_MOREBITS) {
    msgWriteByte(msg, (bits >> 8) & 0xFF);
    if (bits & PE_EXTEND2) {
      msgWriteByte(msg, bits >> 16);
    }
  }

  if (bits & PE_MODEL) {
    msgWriteShort(msg, to.modelindex);
  }
  if (bits & PE_FRAME) {
    msgWriteByte(msg, to.frame);
  }
  if (bits & PE_COLORMAP) {
    msgWriteByte(msg, to.colormap);
  }
  if (bits & PE_SKIN) {
    msgWriteByte(msg, to.skin);
  }
  if (bits & PE_EFFECTS) {
    msgWriteLong(msg, to.effects);
  }
  if (bits & PE_ORIGIN1) {
    msgWriteCoord(msg, to.origin[0]);
  }
  if (bits & PE_ANGLE1) {
    msgWriteAngle(msg, to.angles[0]);
  }
  if (bits & PE_ORIGIN2) {
    msgWriteCoord(msg, to.origin[1]);
  }
  if (bits & PE_ANGLE2) {
    msgWriteAngle(msg, to.angles[1]);
  }
  if (bits & PE_ORIGIN3) {
    msgWriteCoord(msg, to.origin[2]);
  }
  if (bits & PE_ANGLE3) {
    msgWriteAngle(msg, to.angles[2]);
  }
  if (bits & PE_SOLID) {
    msgWriteByte(msg, to.solid);
    if (to.solid & PS_BOX) {
      for (let i = 0; i < 3; i++) {
        msgWriteCoord(msg, to.mins[i]);
      }
      for (let i = 0; i < 3; i++) {
        msgWriteCoord(msg, to.maxs[i]);
      }
    }
  }
  if (bits & PE_ALPHA) {
    msgWriteByte(msg, to.alpha);
  }
  if (bits & PE_FRAME2) {
    msgWriteByte(msg, (to.frame | 0) >> 8);
  }
  if (bits & PE_SCALE) {
    msgWriteByte(msg, to.scale);
  }
  if (bits & PE_LERPFINISH) {
    msgWriteShort(msg, to.lerpFinish);
  }
  if (bits & PE_TRAILEFFECT) {
    msgWriteShort(msg, to.trailEffect);
  }
  if (bits & PE_EMITEFFECT) {
    msgWriteShort(msg, to.emitEffect);
  }
  if (bits & PE_PUSHSTOP) {
    msgWriteShort(msg, to.pushStop);
  }
  if (bits & PE_COLORMOD) {
    msgWriteByte(msg, to.colormod & 0xFF);
    msgWriteByte(msg, (to.colormod >> 8) & 0xFF);
    msgWriteByte(msg, (to.colormod >> 16) & 0xFF);
  }
  if (bits & PE_TAGINFO) {
    msgWriteShort(msg, to.tagEntity);
    msgWriteByte(msg, to.tagIndex);
  }
}

function svSameBox(a: EntityState, b: EntityState): boolean {
  return a.mins[0] === b.mins[0] && a.mins[1] === b.mins[1] &&
    a.mins[2] === b.mins[2] &&
    a.maxs[0] === b.maxs[0] && a.maxs[1] === b.maxs[1] &&
    a.maxs[2] === b.maxs[2];
}

/**
 * Fills in the PS_* byte and box that client-side prediction collides with.
 * Not in QuakeWorld, whose CL_SetSolidEntities guesses from the model (QW
 * never sets U_SOLID). Uses v.solid, never the model: corpses keep their
 * model but are SOLID_NOT. Mirrors the filters svClipToLinks applies when
 * clent moves, so the player doesn't collide with their own missiles or
 * with point-sized entities (nails, rockets) in prediction either.
 *
 * SOLID_BBOX and SOLID_SLIDEBOX entities get their v.mins/v.maxs as the box,
 * sent with the PS_* byte only when it changes: the client has no other way
 * to learn a monster's size, and setsize boxes don't follow from the model
 * (misc_explobox is 0..32 x 0..64, Chthon is 256 wide and 280 tall).
 */
export function svSetStateSolid(
  state: EntityState,
  ent: Edict,
  clent: Edict,
): void {
  let solid = physentSolid(ent, clent);

  if (solid === PS_BOX) {
    for (let i = 0; i < 3; i++) {
      state.mins[i] = ent.v.mins[i];
      state.maxs[i] = ent.v.maxs[i];
    }
  } else {
    // not .fill( 0 ): a call per entity per client costs more than six stores
    state.mins[0] = 0;
    state.mins[1] = 0;
    state.mins[2] = 0;
    state.maxs[0] = 0;
    state.maxs[1] = 0;
    state.maxs[2] = 0;
  }

  // sv_main.c SV_WriteEntitiesToClient: U_NOLERP, "don't mess up the
  // step animation"
  if (ent.v.movetype === MOVETYPE_STEP) {
    solid |= PS_NOLERP;
  }

  state.solid = solid;
}

// Largest single entry svWriteDelta can write: entity number short + 2
// bytes of bits + model short + frame, colormap, skin, effects (a long) + 3
// coords (4 bytes each, msgWriteCoord) + 3 angles (shorts) + PE_SOLID byte and box
// (6 coords) + alpha + frame high byte (PE_FRAME2) + the third byte of bits,
// scale, four shorts, the three colormod bytes and the tag (PE_EXTEND2)
const MAX_PACKETENTITY_BYTES = 2 + 2 + 2 + 7 + 3 * 4 + 3 * 2 + 1 + 6 * 4 + 1 +
  1 +
  1 + 1 + 4 * 2 + 3 + 3;

// Largest svc_playerinfo svWritePlayersToClient can write: svc + num + flags
// + PF_EXTEND's and PF_EXTEND2's bytes + origin + frame short + usercmd (bits,
// 3 angle16, 3 moves, buttons, impulse) + msec + velocity + weaponframe short
// + effects (a long) + model short + skin + alpha + teleport time + scale +
// three shorts + the colormod bytes + the box (six floats)
export const MAX_PLAYERINFO_BYTES = 1 + 1 + 2 + 2 + 3 * 4 + 2 +
  (1 + 3 * 2 + 3 * 2 + 1 + 1) + 1 + 3 * 2 + 2 + 4 + 2 + 1 + 1 + 1 + 1 + 3 * 2 +
  3 + 6 * 4;

// An empty packetentities: svc_deltapacketentities + sequence + terminator
export const MIN_PACKETENTITIES_BYTES = 2 + 2;

// The two ends of the delta svEmitPacketEntities is writing
const _from = new EntityState();
const _to = new EntityState();

// Past the last entity number, for the merges in svEmitPacketEntities
// (QW uses 9999, below MAX_EDICTS here)
const PE_NUM_END = MAX_EDICTS;

/**
 * The age of the snapshot the datagram being built is a delta from: 0 for
 * none, else 1 to PE_UPDATE_BACKUP - 2. svc_serversequence sends it, and its
 * players, client data and packet entities all use it; it depends only on
 * the acknowledgement and the sequence, which don't change while a datagram
 * is built. QW SV_EmitPacketEntities: the frame to delta from must still be
 * in the client's backup. clc_delta carries the sequence as one byte, so
 * compare modulo 256 (as clParsePacketEntities does).
 */
export function svSnapshotBaseAge(client: Client): number {
  if (client.deltaSequence === -1) return 0;
  const age = ((client.outgoingSequence & 255) - (client.deltaSequence & 255)) &
    255;
  // 0: the frame being built; too old: a full update
  return age === 0 || age >= PE_UPDATE_BACKUP - 1 ? 0 : age;
}

/**
 * Writes a delta update of a PacketEntities to the message.
 * Ported from: QW/server/sv_ents.c
 * @see QW/server/sv_ents.c SV_EmitPacketEntities
 */
export function svEmitPacketEntities(
  client: Client,
  to: PacketEntities,
  msg: SizeBufLike,
): void {
  let from: PacketEntities | null;
  let oldmax;

  // the base svc_serversequence named
  const age = svSnapshotBaseAge(client);
  const useDelta = age !== 0;

  // this is the frame that we are going to delta update from
  if (useDelta) {
    const fromframe =
      client.frames[(client.outgoingSequence - age) & PE_UPDATE_MASK];
    from = fromframe.entities;
    oldmax = from.numEntities;

    msgWriteByte(msg, svc_deltapacketentities);
    msgWriteByte(msg, client.deltaSequence);
  } else {
    oldmax = 0; // no delta update
    from = null;

    msgWriteByte(msg, svc_packetentities);
  }

  // Entities numbered below `cursor` are deferred this frame: the client keeps
  // its copy of them and new ones are left out. A frame that overflows sets
  // the cursor to the first entity it could not send, so the next frame
  // starts there instead of re-sending the low numbers first. A sweep needs
  // ceil(entities / capacity) frames at worst, then the cursor returns to 0.
  const cursor = useDelta ? client.peCursor | 0 : 0; // a full update has nothing to defer to
  const newcount = to.numEntities;

  let newindex = 0; // read position in `to`
  let outindex = 0; // write position in `to`: deferred new entities leave gaps
  let oldindex = 0;

  // The last point at which the packet could end: the client would rebuild
  // at most MAX_PACKET_ENTITIES entities from it (see the overflow case below)
  let safesize = msg.cursize;
  let safeout = 0;
  let safeold = 0;
  let safenum = cursor; // an overflow before the first entry keeps the sweep where it was
  let overflow = false;

  while (newindex < newcount || oldindex < oldmax) {
    // sv_main.c SV_WriteEntitiesToClient stops with "packet overflow" when
    // the next entity might not fit. Keep 2 bytes for the terminator.
    if (msg.maxsize - msg.cursize < MAX_PACKETENTITY_BYTES + 2) {
      overflow = true;
      break;
    }

    const newnum = newindex >= newcount ? PE_NUM_END : to.number[newindex];
    const oldnum = oldindex >= oldmax ? PE_NUM_END : from!.number[oldindex];

    if (newnum === oldnum) {
      if (newnum < cursor) {
        // deferred: the client keeps what it has
        to.copy(outindex++, from!, oldindex);
      } else {
        // delta update from old position
        svWriteDelta(
          from!.load(oldindex, _from),
          to.load(newindex, _to),
          msg,
          false,
        );
        if (outindex !== newindex) {
          to.copy(outindex, to, newindex);
        }
        outindex++;
      }

      oldindex++;
      newindex++;
    } else if (newnum < oldnum) {
      // this is a new entity, send it from the baseline
      if (newnum >= cursor) {
        const ent = prEdictNum(newnum);
        svWriteDelta(ent.baseline, to.load(newindex, _to), msg, true);
        if (outindex !== newindex) {
          to.copy(outindex, to, newindex);
        }
        outindex++;
      }

      newindex++;
    } else {
      // the old entity isn't present in the new message
      msgWriteShort(msg, oldnum | PE_REMOVE);
      oldindex++;
    }

    if (outindex + oldmax - oldindex <= MAX_PACKET_ENTITIES) {
      safesize = msg.cursize;
      safeout = outindex;
      safeold = oldindex;
      safenum = Math.min(
        newindex >= newcount ? PE_NUM_END : to.number[newindex],
        oldindex >= oldmax ? PE_NUM_END : from!.number[oldindex],
      );
    }
  }

  if (overflow) {
    conPrintf("packet overflow\n");

    // On the terminator the client keeps what it has read and copies the
    // rest of the old frame unchanged. Rewind to the last point where that
    // stays within MAX_PACKET_ENTITIES, and make this frame's snapshot match
    // what the client will hold, so later deltas from it stay in step. The
    // entities left out are sent on a later frame, starting at safenum.
    msg.cursize = safesize;
    let n = safeout;
    for (let j = safeold; j < oldmax; j++, n++) {
      to.copy(n, from!, j);
    }
    to.numEntities = n;
    client.peCursor = safenum < PE_NUM_END ? safenum : 0;
  } else {
    to.numEntities = outindex;
    client.peCursor = 0;
  }

  msgWriteShort(msg, 0); // end of packetentities
}
