// Origin: WinQuake/sv_main.c; QW/server/sv_ents.c; QW/server/sv_send.c; QW/client/common.c; QuakeSpasm Quake/sv_main.c; QuakeSpasm Quake/pr_cmds.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/sv_main.c
// The entities and players a client is sent, static ones included.

import { svEmitEffect, svTrailEffect } from "./builtins/particles.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { EF_BLUE, EF_RED } from "../sim/model/types.ts";
import { conPrintf } from "../console/print.ts";
import {
  msgWriteByte,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
} from "../net/msg_write.ts";
import {
  colormodEncode,
  ENTALPHA_ZERO,
  ENTSCALE_DEFAULT,
  entScaleEncode,
} from "../sim/limits.ts";
import {
  CM_ANGLE1,
  CM_ANGLE2,
  CM_ANGLE3,
  CM_BUTTONS,
  CM_FORWARD,
  CM_IMPULSE,
  CM_SIDE,
  CM_UP,
  MAX_PACKET_ENTITIES,
  momentToWire,
  PE_UPDATE_MASK,
  PF_ALPHA,
  PF_COLORMOD,
  PF_COMMAND,
  PF_DEAD,
  PF_EFFECTS,
  PF_EMITEFFECT,
  PF_EXTEND,
  PF_EXTEND2,
  PF_FLY,
  PF_FRAME,
  PF_GIB,
  PF_LERPFINISH,
  PF_MODEL,
  PF_MSEC,
  PF_NOCLIP,
  PF_NOPREDICT,
  PF_ORIGIN1,
  PF_SCALE,
  PF_SIZE,
  PF_SKINNUM,
  PF_TELEPORT,
  PF_TRAILEFFECT,
  PF_VELOCITY1,
  PF_WEAPONFRAME,
  svc_playerinfo,
} from "../net/protocol/protocol_defs.ts";
import { Client, sv, svs } from "./state.ts";
import { svPmoveNoPredict } from "./pmove_driver.ts";
import { svPushStopWire } from "./pusher_stop.ts";
import {
  EF_QEX_PENTALIGHT,
  EF_QEX_QUADLIGHT,
  FL_JUMPRELEASED,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
} from "../sim/edict_constants.ts";
import { prExtfields } from "../vm/edict.ts";
import { type Edict, prEdictToProg } from "../vm/edict_mem.ts";
import { qcvm } from "../vm/progs.ts";
import { svNoDrawToClient, svTagEntity, svTouchesPVS } from "./pvs.ts";
import { svCsqcActive, svCsqcIsEntity } from "./csqc.ts";
import { svPlayerTickOrigin } from "./client_move.ts";
import { svModelIndex } from "./precache.ts";
import {
  svBuildEntityCandidates,
  svCustomizeEntity,
  svCustomizer,
  svEcCount,
  svEcEnts,
  svEcNums,
  svEcValid,
  svHasNoModel,
} from "./candidates.ts";
import {
  MAX_PLAYERINFO_BYTES,
  MIN_PACKETENTITIES_BYTES,
  svEmitPacketEntities,
  svSetStateSolid,
  svSnapshotBaseAge,
} from "./entity_delta.ts";
import { svUpdateEntAlpha } from "./client_data.ts";
import { svPlayerModel } from "./server_init.ts";
import { EntityState } from "../sim/entity_types.ts";
import {
  PS_ALPHA,
  PS_ANGLES,
  PS_BUTTONS,
  PS_COLORMOD,
  PS_EFFECTS,
  PS_EMITEFFECT,
  PS_FIELDS,
  PS_FORWARD,
  PS_FRAME,
  PS_IMPULSE,
  PS_LERPFINISH,
  PS_MAXS,
  PS_MINS,
  PS_MODEL,
  PS_ORIGIN,
  PS_SCALE,
  PS_SIDE,
  PS_SKIN,
  PS_TRAILEFFECT,
  PS_UP,
  PS_VELOCITY,
  PS_WEAPONFRAME,
  psSetDefault,
  SnapshotPlayers,
  wireShort,
} from "../net/protocol/snapshot_state.ts";

/**
 * Whether the fields that name a client keep an entity from this one.
 * Entity flags for a view model or the viewer's own body aren't in the
 * protocol, so, as Quakespasm-Spiked for a client without them, an entity
 * with a .viewmodelforclient goes to nobody, and one with an
 * .exteriormodeltoclient not to that client.
 * Quakespasm-Spiked sv_main.c SV_WriteEntitiesToClient
 */
function svHiddenFromClient(ent: Edict, viewer: number): boolean {
  if (svNoDrawToClient(ent, viewer)) return true;
  const fields = prExtfields;
  const accessor = ent._fieldAccessor;
  if (
    fields.viewmodelforclient >= 0 &&
    accessor.getInt32(fields.viewmodelforclient) !== 0
  ) return true;
  return fields.exteriormodeltoclient >= 0 &&
    accessor.getInt32(fields.exteriormodeltoclient) === viewer;
}

/**
 * The effect bits an entity is sent with. For the 2021 rerelease's progs, quad
 * and pent become blue and red and the other bits from 16 to 128 go, as in
 * Quakespasm-Spiked; otherwise Ironwail's effects mask applies.
 * Deviation: a rerelease progs that also asked for `DP_EF_RED` or
 * `DP_EF_BLUE` keeps its raw 64 and 128 but still has 16 and 32 translated.
 * Quakespasm-Spiked sends them raw, where a client reads 32 as EF_ADDITIVE and
 * draws a pent player with no glow.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
export function svWireEffects(value: number): number {
  let effects = value | 0;
  const mask = qcvm.prEffectsMask;
  if (qcvm.brokenEffects === false) {
    if (mask !== -1) return effects & mask;
    // the rerelease's progs, with its 64 and 128 meant as the extension says
    if ((effects & 0x30) === 0) return effects;
    effects &= ~0x30;
  } else if ((effects & 0xf0) !== 0) {
    effects &= ~0xf0;
  }
  if ((value | 0) & (EF_QEX_QUADLIGHT | EF_QEX_PENTALIGHT)) {
    if (((value | 0) & EF_QEX_QUADLIGHT) !== 0) effects |= EF_BLUE;
    if (((value | 0) & EF_QEX_PENTALIGHT) !== 0) effects |= EF_RED;
  }
  return effects;
}

// The state of the entity going into the snapshot
const _state = new EntityState();

/**
 * Encodes the current state of the world as a svc_packetentities message.
 * Ported from: QW/server/sv_ents.c
 * @see WinQuake/sv_main.c SV_WriteEntitiesToClient
 */
export function svWriteEntitiesToClient(
  client: Client,
  clent: Edict,
  pvs: Uint8Array,
  msg: SizeBufLike,
): void {
  // this is the frame we are creating
  const frame = client.frames[client.outgoingSequence & PE_UPDATE_MASK];

  // put visible entities into the packetEntities snapshot
  const pack = frame.entities;
  pack.numEntities = 0;

  // the entities with visible models, which don't depend on the client
  if (svEcValid === false) {
    svBuildEntityCandidates();
  }

  const viewer = prEdictToProg(clent);
  // a client that takes CSQC entities gets those as updates (csqc.ts)
  const csqc = svCsqcActive(client);
  // the list in locals: V8 loads an imported binding again on each read. The
  // loop's QuakeC can't rebuild it, only mark it to be rebuilt for the next
  // client
  const ents = svEcEnts;
  const nums = svEcNums;
  const count = svEcCount;
  for (let c = 0; c < count; c++) {
    const e = nums[c];
    const ent = ents[c];
    if (ent.free) continue; // by a customizer, since the list was built
    if (csqc && svCsqcIsEntity(ent)) continue;

    const custom = svCustomizer(ent);
    if (custom !== 0) {
      if (!svCustomizeEntity(custom, ent, clent)) continue;
      if (svHasNoModel(ent)) continue;
    }

    // PVS check - ignore if not touching a PV leaf
    if (!svTouchesPVS(ent, pvs)) continue;
    if (svHiddenFromClient(ent, viewer)) continue;

    //johnfitz -- alpha (Ironwail sv_main.c SV_WriteEntitiesToClient)
    svUpdateEntAlpha(ent);

    const effects = svWireEffects(ent.v.effects);

    //don't send invisible entities unless they have effects
    if (ent.alpha === ENTALPHA_ZERO && effects === 0) {
      continue;
    }
    //johnfitz

    // add to the packetentities
    if (pack.numEntities >= MAX_PACKET_ENTITIES) {
      continue; // all full
    }

    const state = _state;
    state.number = e;
    state.flags = 0;
    svSetStateSolid(state, ent, clent);
    state.origin[0] = ent.v.origin[0];
    state.origin[1] = ent.v.origin[1];
    state.origin[2] = ent.v.origin[2];
    state.angles[0] = ent.v.angles[0];
    state.angles[1] = ent.v.angles[1];
    state.angles[2] = ent.v.angles[2];
    state.modelindex = ent.v.modelindex;
    state.frame = ent.v.frame;
    state.colormap = ent.v.colormap;
    state.skin = ent.v.skin;
    state.effects = effects;
    state.alpha = ent.alpha;
    // the rest are fields of the delta (svWriteDelta), whatever they were
    // for the entity before: _state is reused
    state.scale = svEntScale(ent); // QuakeSpasm sv_main.c: ent->scale
    state.colormod = svEntColormod(ent);
    state.tagEntity = svTagEntityWire(ent);
    state.tagIndex = state.tagEntity === 0 ? 0 : svTagIndexWire(ent);
    state.lerpFinish = svLerpFinishWire(ent);
    state.trailEffect = svTrailEffect(ent);
    state.emitEffect = svEmitEffect(ent);
    state.pushStop = svPushStopWire(ent);
    pack.store(pack.numEntities++, state);
  }

  // encode the packet entities as a delta from the
  // last packetentities acknowledged by the client
  svEmitPacketEntities(client, pack, msg);
}

/**
 * QuakeSpasm sv_main.c SV_WriteEntitiesToClient: U_LERPFINISH for an entity
 * svPhysics marked (svSetSendInterval), because its think interval isn't the
 * 0.1 s the client assumes. QuakeSpasm sends (nextthink - sv.time) * 255 in a
 * byte, which changes with every snapshot; this is the moment of the think,
 * nextthink, which doesn't (momentToWire). 0 for none.
 * Deviation: a moment is never 0, as a wire value 0 means none.
 */
export function svLerpFinishWire(ent: Edict): number {
  if (ent.sendinterval === false) {
    return 0;
  }
  return momentToWire(ent.v.nextthink);
}

/**
 * QuakeSpasm sv_main.c SV_WriteEntitiesToClient: ENTSCALE_ENCODE of the
 * "scale" field, or ENTSCALE_DEFAULT when the progs lacks it. QuakeSpasm
 * stores it in ent->scale; nothing else here reads it, so it isn't kept.
 */
export function svEntScale(ent: Edict): number {
  if (prExtfields.scale < 0) {
    return ENTSCALE_DEFAULT;
  }
  return entScaleEncode(ent._fieldAccessor.getFloat(prExtfields.scale));
}

/**
 * `.tag_entity` as an entity number for PE_TAGINFO, 0 for none. A number past
 * what the wire holds (a short) is none.
 */
function svTagEntityWire(ent: Edict): number {
  const num = svTagEntity(ent);
  return num > 0 && num <= 0xFFFF ? num : 0;
}

/** `.tag_index` as the byte PE_TAGINFO holds, 0 for none */
function svTagIndexWire(ent: Edict): number {
  const at = prExtfields.tag_index;
  if (at < 0) return 0;
  const index = ent._fieldAccessor.getFloat(at);
  return index >= 0 && index <= 255 ? index | 0 : 0;
}

/**
 * Quakespasm-Spiked sv_main.c SV_BuildEntityState: the "colormod" field as
 * colormodEncode packs it, or 0 (untinted) when the progs lacks it or it is
 * 0 0 0.
 */
export function svEntColormod(ent: Edict): number {
  const at = prExtfields.colormod;
  if (at < 0) {
    return 0;
  }
  const fields = ent._fieldAccessor;
  return colormodEncode(
    fields.getFloat(at),
    fields.getFloat(at + 1),
    fields.getFloat(at + 2),
  );
}

/**
 * QuakeWorld-style delta compression for usercmd_t, from the command in the
 * base's state of the player (`fi` at `fat`) to this one's (`ti` at `tat`)
 * @see QW/client/common.c MSG_WriteDeltaUsercmd
 */
function msgWriteDeltaUsercmd(
  buf: SizeBufLike,
  fi: Int32Array,
  fat: number,
  ti: Int32Array,
  tat: number,
): void {
  let bits = 0;
  if (ti[tat + PS_ANGLES] !== fi[fat + PS_ANGLES]) bits |= CM_ANGLE1;
  if (ti[tat + PS_ANGLES + 1] !== fi[fat + PS_ANGLES + 1]) bits |= CM_ANGLE2;
  if (ti[tat + PS_ANGLES + 2] !== fi[fat + PS_ANGLES + 2]) bits |= CM_ANGLE3;
  if (ti[tat + PS_FORWARD] !== fi[fat + PS_FORWARD]) bits |= CM_FORWARD;
  if (ti[tat + PS_SIDE] !== fi[fat + PS_SIDE]) bits |= CM_SIDE;
  if (ti[tat + PS_UP] !== fi[fat + PS_UP]) bits |= CM_UP;
  if (ti[tat + PS_BUTTONS] !== fi[fat + PS_BUTTONS]) bits |= CM_BUTTONS;
  if (ti[tat + PS_IMPULSE] !== fi[fat + PS_IMPULSE]) bits |= CM_IMPULSE;

  msgWriteByte(buf, bits);

  if (bits & CM_ANGLE1) msgWriteShort(buf, ti[tat + PS_ANGLES]);
  if (bits & CM_ANGLE2) msgWriteShort(buf, ti[tat + PS_ANGLES + 1]);
  if (bits & CM_ANGLE3) msgWriteShort(buf, ti[tat + PS_ANGLES + 2]);
  if (bits & CM_FORWARD) msgWriteShort(buf, ti[tat + PS_FORWARD]);
  if (bits & CM_SIDE) msgWriteShort(buf, ti[tat + PS_SIDE]);
  if (bits & CM_UP) msgWriteShort(buf, ti[tat + PS_UP]);
  if (bits & CM_BUTTONS) msgWriteByte(buf, ti[tat + PS_BUTTONS]);
  if (bits & CM_IMPULSE) msgWriteByte(buf, ti[tat + PS_IMPULSE]);
}

/** An angle as msgWriteAngle16 sends it, read back as a signed short */
function angle16Wire(f: number): number {
  return wireShort(((f * 65536 / 360) | 0) & 65535);
}

/**
 * Player model index for checking if model changed
 * @see QW/server/sv_send.c sv_playermodel
 */
let svPlayermodel = 0;

/** A new map's player model is looked up again. */
export function svResetPlayerModel(): void {
  svPlayermodel = 0;
}

// The state of a player who wasn't in the base (slot 0)
const _defaultPlayer = new SnapshotPlayers();

/**
 * QuakeWorld-style player info for client-side prediction. Revision 21: each
 * player is a delta from their state in the snapshot svc_serversequence named
 * (svSnapshotBaseAge), which this frame's record keeps for later ones.
 * @see QW/server/sv_ents.c SV_WritePlayersToClient
 */
export function svWritePlayersToClient(
  client: Client,
  clent: Edict,
  pvs: Uint8Array,
  msg: SizeBufLike,
): void {
  // Find player model index if not cached
  if (svPlayermodel === 0) {
    // -1, no model's number, without a player model: each player's is sent
    const playerModel = svPlayerModel();
    svPlayermodel = playerModel !== null ? svModelIndex(playerModel) : -1;
  }
  psSetDefault(_defaultPlayer, svPlayermodel);

  // what this snapshot sends, and the snapshot it is a delta from
  const record = client.frames[client.outgoingSequence & PE_UPDATE_MASK]
    .players;
  record.present = 0;
  const age = svSnapshotBaseAge(client);
  const base = age !== 0 ?
    client.frames[(client.outgoingSequence - age) & PE_UPDATE_MASK].players :
    null;
  const ti = record.ints;
  const tf = record.floats;

  // The slot of the player this snapshot is for, or -1. A player is only
  // written if the player's own entry, when it comes later, still has its
  // room: prediction needs it, so the others are left out of this snapshot.
  // The loop starts at a different slot each snapshot (a slot byte names each
  // player, so the order is free), so it is not always the same slots that
  // are left out when the datagram is full.
  let selfSlot = -1;
  for (let j = 0; j < svs.maxclients; j++) {
    if (svs.clients[j].edict === clent) {
      selfSlot = j;
      break;
    }
  }

  const count = svs.maxclients;
  const start = client.outgoingSequence % count;
  const selfPos = selfSlot >= 0 ? (selfSlot - start + count) % count : -1;
  for (let n = 0; n < count; n++) {
    const j = start + n < count ? start + n : start + n - count;
    const cl = svs.clients[j];
    const ent = cl.edict;
    if (ent == null || ent.v == null) {
      continue;
    }

    // A client that left, or has not spawned yet, keeps the body the progs
    // left in its edict, as in QuakeSpasm, which sends every edict with a
    // model: otherwise it vanishes at once. It goes out as a dead player, so
    // the client neither moves it nor collides with it, from the edict's own
    // state, not the leaver's last move.
    // A held player (its connection lost, its place kept) is a silent client:
    // alive and solid to prediction, with no live command
    const held = cl.hold.held === true && cl.hold.inLevel === true;
    const gone = held ? false : cl.active === false || cl.spawned === false;
    const still = gone || held; // no moves: not aged, no stale command
    if (gone && (ent.free || svHasNoModel(ent))) {
      continue;
    }

    // Visibility check (skip for self and spectators)
    if (ent !== clent) {
      // a player always gets their own state, which prediction needs
      const custom = svCustomizer(ent);
      if (custom !== 0 && !svCustomizeEntity(custom, ent, clent)) continue;
      if (svHiddenFromClient(ent, prEdictToProg(clent))) continue;

      // Check PVS - skip if not visible
      if (!svTouchesPVS(ent, pvs)) continue;
    }

    // leave room for this player and an empty packetentities after it;
    // C has no playerinfo, so this mirrors its per-entity overflow check.
    // The players after it are not in this snapshot, and a player's own
    // entry, if it comes after this one, keeps its room.
    const room = msg.maxsize - msg.cursize;
    if (room < MAX_PLAYERINFO_BYTES + MIN_PACKETENTITIES_BYTES) {
      conPrintf("packet overflow\n");
      return;
    }
    // no room for this player and the player's own entry after it: this
    // one is left out, as the one above leaves out the rest, and the loop
    // goes on to the own entry
    if (
      selfPos > n &&
      room < 2 * MAX_PLAYERINFO_BYTES + MIN_PACKETENTITIES_BYTES
    ) {
      conPrintf("packet overflow\n");
      continue;
    }

    // the base: the player's state in it, or the default if not there
    const inBase = base !== null && (base.present & (1 << j)) !== 0;
    const fi = inBase ? base.ints : _defaultPlayer.ints;
    const ff = inBase ? base.floats : _defaultPlayer.floats;
    const fat = inBase ? j * PS_FIELDS : 0;
    const tat = j * PS_FIELDS;
    const self = ent === clent;

    // This snapshot's state, as the wire carries it
    // Not in QW: other players at this tick's time, however many of their
    // moves it holds (client_move.ts svPlayerTickOrigin)
    const origin = self || still ? ent.v.origin : svPlayerTickOrigin(cl);
    for (let i = 0; i < 3; i++) {
      tf[tat + PS_ORIGIN + i] = origin[i]; // QW: a 1/8 coord; rounding shows as prediction error
    }
    ti[tat + PS_FRAME] = (ent.v.frame | 0) & 0xFFFF; // QW: a byte (Ironwail's U_FRAME2)

    // For self, don't send msec/command (already known), but send weaponframe
    if (self) {
      ti.fill(0, tat + PS_ANGLES, tat + PS_IMPULSE + 1);
    } else {
      // a gone client's last command is a stale one
      const lastcmd = still ? null : cl.move.last;
      ti[tat + PS_FORWARD] = lastcmd !== null ?
        wireShort(lastcmd.forwardmove | 0) :
        0;
      ti[tat + PS_SIDE] = lastcmd !== null ?
        wireShort(lastcmd.sidemove | 0) :
        0;
      ti[tat + PS_UP] = lastcmd !== null ? wireShort(lastcmd.upmove | 0) : 0;
      // Deviation: QW's server never sends buttons. The jump bit (2) is
      // set while a held jump button can still act: not yet used (QC
      // clears FL_JUMPRELEASED when it jumps), or swimming. So the
      // client's extrapolation, which starts with the button released,
      // doesn't jump again for a held button.
      const jumps = !still && ent.v.button2 !== 0 && ent.v.health > 0 &&
        ((ent.v.flags & FL_JUMPRELEASED) !== 0 || ent.v.waterlevel >= 2);
      ti[tat + PS_BUTTONS] = jumps ? 2 : 0;
      ti[tat + PS_IMPULSE] = 0;
      // Copy angles from edict if dead (don't show corpse looking around)
      if (ent.v.health <= 0 || still) {
        ti[tat + PS_ANGLES] = 0;
        ti[tat + PS_ANGLES + 1] = angle16Wire(ent.v.angles[1]);
        ti[tat + PS_ANGLES + 2] = 0;
      } else {
        for (let i = 0; i < 3; i++) {
          ti[tat + PS_ANGLES + i] = angle16Wire(cl.move.last.angles[i]);
        }
      }
    }
    for (let i = 0; i < 3; i++) {
      ti[tat + PS_VELOCITY + i] = wireShort(ent.v.velocity[i] | 0);
    }
    ti[tat + PS_WEAPONFRAME] = self ? (ent.v.weaponframe | 0) & 0xFFFF : 0;
    ti[tat + PS_EFFECTS] = svWireEffects(ent.v.effects);
    ti[tat + PS_MODEL] = (ent.v.modelindex | 0) & 0xFFFF;
    ti[tat + PS_SKIN] = (ent.v.skin | 0) & 0xFF;
    svUpdateEntAlpha(ent);
    ti[tat + PS_ALPHA] = ent.alpha & 0xFF;
    // QuakeSpasm sends players with the other entities, U_SCALE and
    // U_LERPFINISH included (svPlayerExtension)
    ti[tat + PS_SCALE] = svEntScale(ent) & 0xFF;
    ti[tat + PS_LERPFINISH] = svLerpFinishWire(ent) & 0xFFFF;
    ti[tat + PS_TRAILEFFECT] = svTrailEffect(ent) & 0xFFFF;
    ti[tat + PS_EMITEFFECT] = svEmitEffect(ent) & 0xFFFF;
    ti[tat + PS_COLORMOD] = svEntColormod(ent);
    // the box prediction moves and clips this player by, exactly
    for (let i = 0; i < 3; i++) {
      tf[tat + PS_MINS + i] = ent.v.mins[i];
      tf[tat + PS_MAXS + i] = ent.v.maxs[i];
    }

    // the delta bits: what differs from the base
    let pflags = 0;
    for (let i = 0; i < 3; i++) {
      if (tf[tat + PS_ORIGIN + i] !== ff[fat + PS_ORIGIN + i]) {
        pflags |= PF_ORIGIN1 << i;
      }
      if (ti[tat + PS_VELOCITY + i] !== fi[fat + PS_VELOCITY + i]) {
        pflags |= PF_VELOCITY1 << i;
      }
    }
    if (ti[tat + PS_FRAME] !== fi[fat + PS_FRAME]) pflags |= PF_FRAME;
    for (let k = PS_ANGLES; k <= PS_IMPULSE; k++) {
      if (ti[tat + k] !== fi[fat + k]) {
        pflags |= PF_COMMAND;
        break;
      }
    }
    if (ti[tat + PS_WEAPONFRAME] !== fi[fat + PS_WEAPONFRAME]) {
      pflags |= PF_WEAPONFRAME;
    }
    if (ti[tat + PS_EFFECTS] !== fi[fat + PS_EFFECTS]) pflags |= PF_EFFECTS;
    if (ti[tat + PS_MODEL] !== fi[fat + PS_MODEL]) pflags |= PF_MODEL;
    if (ti[tat + PS_SKIN] !== fi[fat + PS_SKIN]) pflags |= PF_SKINNUM;
    if (ti[tat + PS_ALPHA] !== fi[fat + PS_ALPHA]) pflags |= PF_ALPHA;
    if (ti[tat + PS_SCALE] !== fi[fat + PS_SCALE]) pflags |= PF_SCALE;
    if (ti[tat + PS_LERPFINISH] !== fi[fat + PS_LERPFINISH]) {
      pflags |= PF_LERPFINISH;
    }
    if (ti[tat + PS_TRAILEFFECT] !== fi[fat + PS_TRAILEFFECT]) {
      pflags |= PF_TRAILEFFECT;
    }
    if (ti[tat + PS_EMITEFFECT] !== fi[fat + PS_EMITEFFECT]) {
      pflags |= PF_EMITEFFECT;
    }
    if (ti[tat + PS_COLORMOD] !== fi[fat + PS_COLORMOD]) {
      pflags |= PF_COLORMOD;
    }

    for (let i = 0; i < 3; i++) {
      if (
        tf[tat + PS_MINS + i] !== ff[fat + PS_MINS + i] ||
        tf[tat + PS_MAXS + i] !== ff[fat + PS_MAXS + i]
      ) {
        pflags |= PF_SIZE;
        break;
      }
    }

    // the value bits: the state, in every message
    if (ent.v.health <= 0 || gone) {
      pflags |= PF_DEAD;
    }
    if (ent.v.mins[2] !== -24) {
      pflags |= PF_GIB;
    }
    if (svPmoveNoPredict(cl, ent)) {
      pflags |= PF_NOPREDICT;
    }
    let msec = 0;
    let teleport = 0;
    if (self) {
      // for prediction (pmove.ts pmNQPlayerMove)
      if (ent.v.movetype === MOVETYPE_NOCLIP) {
        pflags |= PF_NOCLIP;
      } else if (ent.v.movetype === MOVETYPE_FLY) {
        pflags |= PF_FLY;
      }
      // svAirMove's back-move lock after a teleporter, and waterjump
      if (ent.v.teleport_time > sv.time) {
        teleport = Math.min(
          255,
          Math.ceil((ent.v.teleport_time - sv.time) * 100),
        );
        pflags |= PF_TELEPORT;
      }
    } else {
      // how old the state sent is: none once moved to the tick
      msec = cl.move.age !== 0 || still ?
        0 :
        (1000 * (sv.time - (cl.localtime || 0))) | 0;
      if (msec > 255) msec = 255;
      if (msec < 0) msec = 0;
      if (msec !== 0) pflags |= PF_MSEC;
    }

    // the bytes of bits 16 to 23 and 24 to 31, when one of them is set
    if ((pflags & 0xFF000000) !== 0) pflags |= PF_EXTEND2;
    if ((pflags & 0xFFFF0000) !== 0) pflags |= PF_EXTEND;

    msgWriteByte(msg, svc_playerinfo);
    msgWriteByte(msg, j);
    msgWriteShort(msg, pflags & 0xFFFF);
    if (pflags & PF_EXTEND) msgWriteByte(msg, pflags >> 16);
    if (pflags & PF_EXTEND2) msgWriteByte(msg, pflags >>> 24);

    // the fields, in bit order
    for (let i = 0; i < 3; i++) {
      if (pflags & (PF_ORIGIN1 << i)) {
        msgWriteFloat(msg, tf[tat + PS_ORIGIN + i]);
      }
    }
    if (pflags & PF_FRAME) msgWriteShort(msg, ti[tat + PS_FRAME]);
    if (pflags & PF_COMMAND) msgWriteDeltaUsercmd(msg, fi, fat, ti, tat);
    if (pflags & PF_MSEC) msgWriteByte(msg, msec);
    for (let i = 0; i < 3; i++) {
      if (pflags & (PF_VELOCITY1 << i)) {
        msgWriteShort(msg, ti[tat + PS_VELOCITY + i]);
      }
    }
    if (pflags & PF_WEAPONFRAME) {
      msgWriteShort(msg, ti[tat + PS_WEAPONFRAME]); // QW: a byte
    }
    if (pflags & PF_EFFECTS) msgWriteLong(msg, ti[tat + PS_EFFECTS]);
    if (pflags & PF_MODEL) {
      msgWriteShort(msg, ti[tat + PS_MODEL]); // QW: a byte (MAX_MODELS 4096 here)
    }
    if (pflags & PF_SKINNUM) msgWriteByte(msg, ti[tat + PS_SKIN]);
    if (pflags & PF_ALPHA) msgWriteByte(msg, ti[tat + PS_ALPHA]);
    if (pflags & PF_TELEPORT) msgWriteByte(msg, teleport);
    if (pflags & PF_SCALE) msgWriteByte(msg, ti[tat + PS_SCALE]);
    if (pflags & PF_LERPFINISH) msgWriteShort(msg, ti[tat + PS_LERPFINISH]);
    if (pflags & PF_TRAILEFFECT) msgWriteShort(msg, ti[tat + PS_TRAILEFFECT]);
    if (pflags & PF_EMITEFFECT) msgWriteShort(msg, ti[tat + PS_EMITEFFECT]);
    if (pflags & PF_COLORMOD) {
      const colormod = ti[tat + PS_COLORMOD];
      msgWriteByte(msg, colormod & 0xFF);
      msgWriteByte(msg, (colormod >> 8) & 0xFF);
      msgWriteByte(msg, (colormod >> 16) & 0xFF);
    }
    if (pflags & PF_SIZE) {
      for (let i = 0; i < 3; i++) msgWriteFloat(msg, tf[tat + PS_MINS + i]);
      for (let i = 0; i < 3; i++) msgWriteFloat(msg, tf[tat + PS_MAXS + i]);
    }

    record.present |= 1 << j;
  }
}
