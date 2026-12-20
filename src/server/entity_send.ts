// Origin: WinQuake/sv_main.c; QW/server/sv_ents.c; QW/server/sv_send.c; QW/client/common.c; QuakeSpasm Quake/sv_main.c; QuakeSpasm Quake/pr_cmds.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/sv_main.c
// The entities and players a client is sent, static ones included.

import { svEmitEffect, svTrailEffect } from "./builtins/particles.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { EF_BLUE, EF_RED } from "../sim/model/types.ts";
import { conPrintf } from "../console/print.ts";
import {
  msgWriteAngle16,
  msgWriteByte,
  msgWriteFloat,
  msgWriteShort,
} from "../net/msg_write.ts";
import {
  ENTALPHA_DEFAULT,
  ENTALPHA_ZERO,
  ENTSCALE_DEFAULT,
  entScaleEncode,
  MAX_EDICTS,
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
  PF_COMMAND,
  PF_DEAD,
  PF_EFFECTS,
  PF_EMITEFFECT,
  PF_EXTEND,
  PF_FLY,
  PF_GIB,
  PF_LERPFINISH,
  PF_MODEL,
  PF_MSEC,
  PF_NOCLIP,
  PF_NOPREDICT,
  PF_SCALE,
  PF_SKINNUM,
  PF_TELEPORT,
  PF_TRAILEFFECT,
  PF_VELOCITY1,
  PF_WEAPONFRAME,
  PUSHSTOP_HORIZON_MS,
  PUSHSTOP_NONE,
  PUSHSTOP_STILL,
  PUSHSTOP_UNCAPPED,
  svc_playerinfo,
} from "../net/protocol/protocol_defs.ts";
import { Client, sv, svs } from "./state.ts";
import { svPmoveNoPredict } from "./pmove_driver.ts";
import {
  EF_QEX_PENTALIGHT,
  EF_QEX_QUADLIGHT,
  FL_JUMPRELEASED,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_PUSH,
} from "../sim/edict_constants.ts";
import { prExtfields } from "../vm/edict.ts";
import { type Edict, MAX_ENT_LEAFS, prEdictToProg } from "../vm/progs.ts";
import { svCsqcActive, svCsqcIsEntity } from "./csqc.ts";
import { svPlayerTickOrigin } from "./player.ts";
import { qcvm } from "../vm/progs_state.ts";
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
} from "./entity_delta.ts";
import { svUpdateEntAlpha } from "./client_data.ts";
import { svPlayerModel } from "./server_init.ts";
import { EntityState } from "../sim/entity_types.ts";

/**
 * Whether the fields that name a client keep an entity from this one.
 * Entity flags for a view model or the viewer's own body aren't in the
 * protocol, so, as Quakespasm-Spiked for a client without them, an entity
 * with a .viewmodelforclient goes to nobody, and one with an
 * .exteriormodeltoclient not to that client.
 * Quakespasm-Spiked sv_main.c SV_WriteEntitiesToClient
 */
function svHiddenFromClient(ent: Edict, viewer: number): boolean {
  const fields = prExtfields;
  const accessor = ent._fieldAccessor;
  if (
    fields.nodrawtoclient >= 0 &&
    accessor.getInt32(fields.nodrawtoclient) === viewer
  ) return true;
  if (fields.drawonlytoclient >= 0) {
    const only = accessor.getInt32(fields.drawonlytoclient);
    if (only !== 0 && only !== viewer) return true;
  }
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
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
function svWireEffects(value: number): number {
  let effects = value | 0;
  if (qcvm.brokenEffects === false) {
    return effects & qcvm.prEffectsMask;
  }
  if ((effects & 0xf0) !== 0) {
    effects &= ~0xf0;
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
    let visible = false;
    for (let i = 0; i < ent.numLeafs; i++) {
      const leafnum = ent.leafnums[i];
      if (pvs[leafnum >> 3] & (1 << (leafnum & 7))) {
        visible = true;
        break;
      }
    }

    // C skips the entity here even when it touches MAX_ENT_LEAFS leafs,
    // where svFindTouchedLeafs stopped counting and the visible leaf may
    // be one it never recorded. Like Ironwail (ericw), always send those.
    if (!visible && ent.numLeafs < MAX_ENT_LEAFS) {
      continue;
    }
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

// Per edict: its last think left it moving as it was moving before, and the
// freetime of the edict that did, so a reused slot starts unmarked
const svPushThroughThink = new Uint8Array(MAX_EDICTS);
const svPushThroughFreetime = new Float64Array(MAX_EDICTS);

/**
 * Notes a pusher's think, which SV_Physics_Pusher runs where it stops moving
 * it (svPhysicsPusher). One that moved before it and moves after it (a
 * rerelease func_bob, a train that turns at a corner with no wait) keeps
 * moving through its thinks, so svPushStopWire sends it uncapped. One that
 * stops at its think (a lift, a door, id1's train at a corner), or starts
 * from still at one (id1's train_next), keeps the stop.
 */
export function svNotePusherThink(ent: Edict, movedBefore: boolean): void {
  const v = ent.v.velocity;
  const moves = v[0] !== 0 || v[1] !== 0 || v[2] !== 0;
  const num = ent.index;
  if (num < 0 || num >= MAX_EDICTS) {
    return;
  }
  svPushThroughThink[num] = movedBefore && moves ? 1 : 0;
  svPushThroughFreetime[num] = ent.freetime;
}

/**
 * Not in C: clears every pusher's mark, for a new level: a never-freed edict has
 * freetime 0 on every level, so the freetime alone doesn't tell its marks apart
 */
export function svResetPusherMarks(): void {
  svPushThroughThink.fill(0);
  svPushThroughFreetime.fill(0);
}

/** Whether ent's last think left it moving on (svNotePusherThink) */
export function svPusherMovesOn(ent: Edict): boolean {
  const num = ent.index;
  return num >= 0 && num < MAX_EDICTS && svPushThroughThink[num] !== 0 &&
    svPushThroughFreetime[num] === ent.freetime;
}

/**
 * Not in C: PE_PUSHSTOP's value for an entity, which tells prediction where a
 * lift or a door stops (protocol_defs.ts, PUSHSTOP_*). A MOVETYPE_PUSH entity
 * with a velocity and a think ahead (nextthink > ltime) is moving, and
 * SV_Physics_Pusher moves it until that think (movetime stops at
 * nextthink - ltime), before the progs can stop or turn it: the value is the
 * moment it stops, sv.time + nextthink - ltime. A pusher that has kept moving
 * through its last think, or has more than PUSHSTOP_HORIZON_MS left, is
 * PUSHSTOP_UNCAPPED. One that isn't moving now but has been seen to move since
 * it was spawned (ent.pushSeen) is PUSHSTOP_STILL; one never seen to
 * (hipnotic's func_movewall, moved by setorigin with no velocity) and any
 * other entity is PUSHSTOP_NONE, which the client extrapolates as it does
 * any mover. An edict number reused by another entity starts from
 * PUSHSTOP_NONE, as Edict.reset clears pushSeen.
 *
 * The moment must not change from one snapshot to the next while it is the
 * same one: sv.time - ltime isn't constant, as ltime is a float32 that gains
 * the frame time in steps, so it wanders by microseconds and would cross a
 * millisecond now and then. ent.pushMoment, the last moment sent in
 * milliseconds, is kept while the new one is within PUSHSTOP_JITTER_MS of it;
 * a pusher blocked or stopped for a frame (its ltime doesn't advance) slides
 * by more than that and is sent again.
 * @see WinQuake/sv_phys.c SV_Physics_Pusher
 */
export function svPushStopWire(ent: Edict): number {
  if (ent.v.movetype !== MOVETYPE_PUSH) {
    return PUSHSTOP_NONE;
  }
  const v = ent.v.velocity;
  const left = ent.v.nextthink - ent.v.ltime;
  if ((v[0] === 0 && v[1] === 0 && v[2] === 0) || !(left > 0)) {
    ent.pushMoment = 0;
    return ent.pushSeen ? PUSHSTOP_STILL : PUSHSTOP_NONE;
  }
  ent.pushSeen = true;
  if (svPusherMovesOn(ent) || left * 1000 >= PUSHSTOP_HORIZON_MS) {
    ent.pushMoment = 0;
    return PUSHSTOP_UNCAPPED;
  }
  const moment = Math.round((sv.time + left) * 1000);
  if (Math.abs(moment - ent.pushMoment) > PUSHSTOP_JITTER_MS) {
    ent.pushMoment = moment;
  }
  return momentToWire(ent.pushMoment / 1000);
}

/** svPushStopWire keeps a moment this many ms off the one it is sent as */
const PUSHSTOP_JITTER_MS = 2;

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

/** The Usercmd fields msgWriteDeltaUsercmd reads (client.ts owns the class) */
interface UsercmdLike {
  msec: number;
  angles: ArrayLike<number>;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  buttons: number;
  impulse: number;
}

/**
 * Client plus lastcmd, which player.ts svReadClientMove adds the first
 * time it reads a move (Client does not declare it)
 */
type ClientLastCmd = Client & {
  lastcmd?: {
    forwardmove: number;
    sidemove: number;
    upmove: number;
    angles: ArrayLike<number>;
  } | null;
};

/**
 * QuakeWorld-style delta compression for usercmd_t
 * @see QW/client/common.c MSG_WriteDeltaUsercmd
 */
function msgWriteDeltaUsercmd(
  buf: SizeBufLike,
  from: UsercmdLike,
  cmd: UsercmdLike,
): void {
  let bits = 0;

  if (cmd.angles[0] !== from.angles[0]) {
    bits |= CM_ANGLE1;
  }
  if (cmd.angles[1] !== from.angles[1]) {
    bits |= CM_ANGLE2;
  }
  if (cmd.angles[2] !== from.angles[2]) {
    bits |= CM_ANGLE3;
  }
  if (cmd.forwardmove !== from.forwardmove) {
    bits |= CM_FORWARD;
  }
  if (cmd.sidemove !== from.sidemove) {
    bits |= CM_SIDE;
  }
  if (cmd.upmove !== from.upmove) {
    bits |= CM_UP;
  }
  if (cmd.buttons !== from.buttons) {
    bits |= CM_BUTTONS;
  }
  if (cmd.impulse !== from.impulse) {
    bits |= CM_IMPULSE;
  }

  msgWriteByte(buf, bits);

  if (bits & CM_ANGLE1) {
    msgWriteAngle16(buf, cmd.angles[0]);
  }
  if (bits & CM_ANGLE2) {
    msgWriteAngle16(buf, cmd.angles[1]);
  }
  if (bits & CM_ANGLE3) {
    msgWriteAngle16(buf, cmd.angles[2]);
  }
  if (bits & CM_FORWARD) {
    msgWriteShort(buf, cmd.forwardmove);
  }
  if (bits & CM_SIDE) {
    msgWriteShort(buf, cmd.sidemove);
  }
  if (bits & CM_UP) {
    msgWriteShort(buf, cmd.upmove);
  }
  if (bits & CM_BUTTONS) {
    msgWriteByte(buf, cmd.buttons);
  }
  if (bits & CM_IMPULSE) {
    msgWriteByte(buf, cmd.impulse);
  }
}

// null command for delta compression baseline
const nullcmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

// Cached player command for svWritePlayersToClient (avoid per-frame allocations)
const _playerCmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

/**
 * Player model index for checking if model changed
 * @see QW/server/sv_send.c sv_playermodel
 */
let svPlayermodel = 0;

/** A new map's player model is looked up again. */
export function svResetPlayerModel(): void {
  svPlayermodel = 0;
}

/**
 * QuakeWorld-style player info for client-side prediction
 * @see QW/server/sv_ents.c SV_WritePlayersToClient
 */
export function svWritePlayersToClient(
  _client: Client,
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

  for (let j = 0; j < svs.maxclients; j++) {
    const cl = svs.clients[j] as ClientLastCmd;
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
    const held = cl.held === true && cl.heldInLevel === true;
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
      let i;
      for (i = 0; i < ent.numLeafs; i++) {
        const leafnum = ent.leafnums[i];
        if (pvs[leafnum >> 3] & (1 << (leafnum & 7))) {
          break;
        }
      }

      // Ironwail's MAX_ENT_LEAFS exception, as in SV_WriteEntitiesToClient
      if (i === ent.numLeafs && ent.numLeafs < MAX_ENT_LEAFS) {
        continue; // not visible
      }
    }

    // leave room for this player and an empty packetentities after it;
    // C has no playerinfo, so this mirrors its per-entity overflow check
    if (
      msg.maxsize - msg.cursize <
        MAX_PLAYERINFO_BYTES + MIN_PACKETENTITIES_BYTES
    ) {
      conPrintf("packet overflow\n");
      return;
    }

    let pflags = PF_MSEC | PF_COMMAND;

    if (ent.v.modelindex !== svPlayermodel) {
      pflags |= PF_MODEL;
    }
    for (let i = 0; i < 3; i++) {
      if (ent.v.velocity[i] !== 0) {
        pflags |= PF_VELOCITY1 << i;
      }
    }

    const effects = svWireEffects(ent.v.effects);
    if (effects !== 0) {
      pflags |= PF_EFFECTS;
    }
    if (ent.v.skin !== 0) {
      pflags |= PF_SKINNUM;
    }
    if (ent.v.health <= 0 || gone) {
      pflags |= PF_DEAD;
    }
    if (ent.v.mins[2] !== -24) {
      pflags |= PF_GIB;
    }
    svUpdateEntAlpha(ent);
    if (ent.alpha !== ENTALPHA_DEFAULT) {
      pflags |= PF_ALPHA;
    }
    // QuakeSpasm sends players with the other entities, U_SCALE and
    // U_LERPFINISH included. A player isn't a delta, so these go in every
    // snapshot while they are set (svPlayerExtension)
    const scale = svEntScale(ent);
    const lerpFinish = svLerpFinishWire(ent);
    const trailEffect = svTrailEffect(ent);
    const emitEffect = svEmitEffect(ent);
    if (svPmoveNoPredict(cl, ent)) {
      pflags |= PF_NOPREDICT;
    }
    if (scale !== ENTSCALE_DEFAULT) {
      pflags |= PF_SCALE;
    }
    if (lerpFinish !== 0) {
      pflags |= PF_LERPFINISH;
    }
    if (trailEffect !== 0) {
      pflags |= PF_TRAILEFFECT;
    }
    if (emitEffect !== 0) {
      pflags |= PF_EMITEFFECT;
    }
    // the byte of bits 16 to 23, when one of them is set
    if (pflags & 0xFF0000) {
      pflags |= PF_EXTEND;
    }

    // For self, don't send msec/command (already known), but send weaponframe
    if (ent === clent) {
      pflags &= ~(PF_MSEC | PF_COMMAND);
      if (ent.v.weaponframe !== 0) {
        pflags |= PF_WEAPONFRAME;
      }
      // for prediction (pmove.ts pmNQPlayerMove)
      if (ent.v.movetype === MOVETYPE_NOCLIP) {
        pflags |= PF_NOCLIP;
      } else if (ent.v.movetype === MOVETYPE_FLY) {
        pflags |= PF_FLY;
      }
      // svAirMove's back-move lock after a teleporter, and waterjump
      if (ent.v.teleport_time > sv.time) {
        pflags |= PF_TELEPORT;
      }
    }

    msgWriteByte(msg, svc_playerinfo);
    msgWriteByte(msg, j);
    msgWriteShort(msg, pflags & 0xFFFF);
    if (pflags & PF_EXTEND) {
      msgWriteByte(msg, pflags >> 16);
    }

    // Not in QW: other players at this tick's time, however many of their
    // moves it holds (player.ts svPlayerTickOrigin)
    const origin = ent === clent || still ?
      ent.v.origin :
      svPlayerTickOrigin(cl);
    for (let i = 0; i < 3; i++) {
      msgWriteFloat(msg, origin[i]); // QW: a 1/8 coord; rounding shows as prediction error
    }

    msgWriteShort(msg, ent.v.frame); // QW: a byte (Ironwail's U_FRAME2)

    if (pflags & PF_MSEC) {
      // how old the state sent is: none once moved to the tick
      let msec = cl.moveAge !== 0 || still ?
        0 :
        (1000 * (sv.time - (cl.localtime || 0))) | 0;
      if (msec > 255) {
        msec = 255;
      }
      if (msec < 0) {
        msec = 0;
      }
      msgWriteByte(msg, msec);
    }

    if (pflags & PF_COMMAND) {
      // Get the client's last command (reuse cached object)
      _playerCmd.msec = 0;
      // a gone client's last command is a stale one
      const lastcmd = still ? null : cl.lastcmd;
      _playerCmd.forwardmove = lastcmd != null ? lastcmd.forwardmove : 0;
      _playerCmd.sidemove = lastcmd != null ? lastcmd.sidemove : 0;
      _playerCmd.upmove = lastcmd != null ? lastcmd.upmove : 0;
      // Deviation: QW's server never sends buttons. The jump bit (2) is
      // set while a held jump button can still act: not yet used (QC
      // clears FL_JUMPRELEASED when it jumps), or swimming. So the
      // client's extrapolation, which starts with the button released,
      // doesn't jump again for a held button.
      const jumps = !still && ent.v.button2 !== 0 && ent.v.health > 0 &&
        ((ent.v.flags & FL_JUMPRELEASED) !== 0 || ent.v.waterlevel >= 2);
      _playerCmd.buttons = jumps ? 2 : 0;
      _playerCmd.impulse = 0;
      const cmd = _playerCmd;

      // Copy angles from edict if dead (don't show corpse looking around)
      if (ent.v.health <= 0 || still) {
        cmd.angles[0] = 0;
        cmd.angles[1] = ent.v.angles[1];
        cmd.angles[2] = 0;
      } else if (cl.lastcmd) {
        cmd.angles[0] = cl.lastcmd.angles ? cl.lastcmd.angles[0] : 0;
        cmd.angles[1] = cl.lastcmd.angles ? cl.lastcmd.angles[1] : 0;
        cmd.angles[2] = cl.lastcmd.angles ? cl.lastcmd.angles[2] : 0;
      }

      msgWriteDeltaUsercmd(msg, nullcmd, cmd);
    }

    for (let i = 0; i < 3; i++) {
      if (pflags & (PF_VELOCITY1 << i)) {
        msgWriteShort(msg, ent.v.velocity[i]);
      }
    }

    if (pflags & PF_MODEL) {
      msgWriteShort(msg, ent.v.modelindex); // QW: a byte (MAX_MODELS 4096 here)
    }

    if (pflags & PF_SKINNUM) {
      msgWriteByte(msg, ent.v.skin);
    }

    if (pflags & PF_EFFECTS) {
      msgWriteByte(msg, effects);
    }

    if (pflags & PF_WEAPONFRAME) {
      msgWriteShort(msg, ent.v.weaponframe); // QW: a byte
    }

    if (pflags & PF_TELEPORT) {
      msgWriteByte(
        msg,
        Math.min(255, Math.ceil((ent.v.teleport_time - sv.time) * 100)),
      );
    }

    if (pflags & PF_ALPHA) {
      msgWriteByte(msg, ent.alpha);
    }

    // PF_EXTEND's fields, last in the message
    if (pflags & PF_SCALE) {
      msgWriteByte(msg, scale);
    }
    if (pflags & PF_LERPFINISH) {
      msgWriteShort(msg, lerpFinish);
    }
    if (pflags & PF_TRAILEFFECT) {
      msgWriteShort(msg, trailEffect);
    }
    if (pflags & PF_EMITEFFECT) {
      msgWriteShort(msg, emitEffect);
    }
  }
}
