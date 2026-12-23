// Origin: Quakespasm-Spiked Quake/cl_parse.c; Quakespasm-Spiked Quake/common.c
/**
 * Reading side of FTE's replacement deltas and the stats that come with them,
 * which Quakespasm-Spiked records into its demos by default. Icaro never offers
 * these extensions to a server and never sends them, so only a demo brings
 * them. parse/message.ts reads the serverinfo prefix and dispatches the messages.
 *
 * Fields Icaro has no use for (prediction input, collision size, tags, lights,
 * colour tints) are read and dropped.
 */

import {
  EFLAGS_ONGROUND,
  EFLAGS_STEP,
  PEXT2_NEWSIZEENCODING,
  PEXT2_PREDINFO,
  PEXT2_REPLACEMENTDELTAS,
  SND_DP_PITCH,
  SND_FTE_PITCHADJ,
  SND_FTE_TIMEOFS,
  SND_FTE_VELOCITY,
  UF_16BIT,
  UF_ALPHA,
  UF_ANGLESXZ,
  UF_ANGLESY,
  UF_BONEDATA,
  UF_COLORMAP,
  UF_COLORMOD,
  UF_DRAWFLAGS,
  UF_EFFECTS,
  UF_EFFECTS2,
  UF_EXTEND1,
  UF_EXTEND2,
  UF_EXTEND3,
  UF_FATNESS,
  UF_FLAGS,
  UF_FRAME,
  UF_GLOW,
  UF_GRAVITYDIR,
  UF_LIGHT,
  UF_MODEL,
  UF_MODELINDEX2,
  UF_ORIGINXY,
  UF_ORIGINZ,
  UF_PREDINFO,
  UF_RESET,
  UF_SCALE,
  UF_SKIN,
  UF_SOLID,
  UF_TAGINFO,
  UF_TRAILEFFECT,
  UF_UNUSED1,
  UF_UNUSED2,
  UFP_FORWARD,
  UFP_MOVETYPE,
  UFP_MSEC,
  UFP_SIDE,
  UFP_UP,
  UFP_VELOCITYXY,
  UFP_VELOCITYZ,
  UFP_VIEWANGLE,
} from "../../net/protocol/protocol_defs.ts";
import {
  colormodFromBytes,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETMOVE,
  MAX_CL_STATS,
  MAX_MODELS,
  MAX_PARTICLETYPES,
  STAT_IDEALPITCH,
  STAT_ITEMS,
  STAT_PUNCHANGLE_X,
  STAT_VIEWHEIGHT,
} from "../../sim/limits.ts";
import {
  EntityState,
  entRestartSyncOnFrame,
  entSyncBaseForModel,
} from "../../sim/entity_types.ts";
import { conDPrintf } from "../../console/print.ts";
import {
  MSG_ANGLE_FLOAT,
  msgReadAngle,
  msgReadAngle16,
  msgReadByte,
  msgReadCoord,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgState,
} from "../../net/msg_read.ts";
import { vectorCopy } from "../../sim/mathlib.ts";
import { cl, clEntities, cls } from "../session.ts";
import { SIGNONS } from "../../host/client_port.ts";
import { clState } from "../client_state.ts";
import { v_gunkick, vUpdatePunchAngles } from "../view/view.ts";
import {
  clEntityNum,
  clSetEntityEffects,
  clTranslatePlayerSkin,
} from "../slots.ts";
import { clientHostCalls } from "../host_calls.ts";

/**
 * An entity as the delta stream last left it.
 * @see Quakespasm-Spiked Quake/protocol.h entity_state_t
 */
class FteEntityState extends EntityState {
  /** `EFLAGS_*` */
  eflags = 0;
  /** The player's velocity in eighths of a unit per second */
  velocity = new Int16Array(3);

  override copyFrom(other: EntityState): void {
    super.copyFrom(other);
    if (other instanceof FteEntityState) {
      this.eflags = other.eflags;
      this.velocity[0] = other.velocity[0];
      this.velocity[1] = other.velocity[1];
      this.velocity[2] = other.velocity[2];
    }
  }
}

/** One entity's delta state */
type FteEntity = {
  /** The last svcfte_updateentities state; deltas apply to it */
  netstate: FteEntityState;
  baseline: FteEntityState;
  /** In the stream and not removed (C: entity_t.update_type) */
  active: boolean;
};

/**
 * The extensions the last svc_serverinfo named, and what replacement deltas
 * keep between messages.
 */
export const clFte: {
  pext1: number;
  /** Not 0 only for a stream with FTE2 extensions */
  pext2: number;
  /**
   * Set by svc_serverinfo until the stream removes the world, which resets
   * every entity; signon waits for it.
   * @see Quakespasm-Spiked Quake/client.h client_state_t.requestresend
   */
  requestResend: boolean;
  /** By entity number; sparse */
  entities: (FteEntity | undefined)[];
} = { pext1: 0, pext2: 0, requestResend: false, entities: [] };

const _nullState = new FteEntityState();
const _baseline = new FteEntityState();

/** For each svc_serverinfo: forgets the last stream's extensions and entities */
export function fteReset(): void {
  clFte.pext1 = 0;
  clFte.pext2 = 0;
  clFte.requestResend = false;
  clFte.entities.length = 0;
}

function fteEntity(num: number): FteEntity {
  let entity = clFte.entities[num];
  if (entity === undefined) {
    entity = {
      netstate: new FteEntityState(),
      baseline: new FteEntityState(),
      active: false,
    };
    clFte.entities[num] = entity;
  }
  return entity;
}

/** @see Quakespasm-Spiked Quake/common.c MSG_ReadEntity */
function fteReadEntityNum(): number {
  let num = msgReadShort() & 0xffff;
  if ((clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0 && (num & 0x8000) !== 0) {
    num = ((num & 0x7fff) << 8) | msgReadByte();
  }
  return num;
}

/** @see Quakespasm-Spiked Quake/common.c MSG_ReadAngle16 */
export function fteReadAngle16(): number {
  return msgState.msgAngleMode === MSG_ANGLE_FLOAT ?
    msgReadFloat() :
    msgReadAngle16();
}

/**
 * svc_sound's number after SND_FTE_MOREFLAGS: the leading one bits of the first
 * byte count the bytes that follow it.
 * @see Quakespasm-Spiked Quake/common.c MSG_ReadUInt64
 */
export function fteReadUInt64(): number {
  let first = msgReadByte();
  let count = 0;
  for (let bit = 0x80; (first & bit) !== 0; bit >>= 1) {
    first -= bit;
    count++;
  }
  let value = first * 256 ** count;
  while (count-- > 0) value += msgReadByte() * 256 ** count;
  return value;
}

/**
 * Reads the FTE sound fields QSS's mixer drops too: speed, delay, velocity and
 * pitch. `more` is the number after SND_FTE_MOREFLAGS, whose bit 0 is
 * SND_FTE_VELOCITY.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStartSoundPacket
 */
export function fteSkipSoundExtras(fieldMask: number, more: number): void {
  if ((fieldMask & SND_FTE_PITCHADJ) !== 0) msgReadByte();
  if ((fieldMask & SND_FTE_TIMEOFS) !== 0) msgReadShort();
  if (more % 2 === SND_FTE_VELOCITY >> 8) {
    msgReadShort();
    msgReadShort();
    msgReadShort();
  }
  if ((fieldMask & SND_DP_PITCH) !== 0) msgReadShort();
}

/** @see Quakespasm-Spiked Quake/cl_parse.c MSG_ReadSize16 */
function skipSize(enc: number): void {
  if (enc === 16) msgReadShort();
  else if (enc === 32) msgReadLong();
  else if (enc > 3) clientHostCalls.hostError("Solid+Size encoding not known");
}

/**
 * Reads one entity delta into `to`, from `from` (null: the stream has no state
 * for this entity yet, which its reset should have brought).
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ReadDelta
 */
function fteReadDelta(
  num: number,
  to: FteEntityState,
  from: FteEntityState | null,
  baseline: FteEntityState,
): void {
  const predinfo = (clFte.pext2 & PEXT2_PREDINFO) !== 0;
  let bits = msgReadByte();
  if ((bits & UF_EXTEND1) !== 0) bits |= msgReadByte() << 8;
  if ((bits & UF_EXTEND2) !== 0) bits |= msgReadByte() << 16;
  if ((bits & UF_EXTEND3) !== 0) bits |= msgReadByte() << 24;

  if ((bits & UF_RESET) !== 0) {
    to.copyFrom(baseline);
  } else if (from === null) {
    conDPrintf("New entity %i without reset\n", num);
    to.copyFrom(_nullState);
  } else if (from !== to) {
    to.copyFrom(from);
  }
  const wide = (bits & UF_16BIT) !== 0;

  if ((bits & UF_FRAME) !== 0) {
    to.frame = wide ? msgReadShort() & 0xffff : msgReadByte();
  }
  if ((bits & UF_ORIGINXY) !== 0) {
    to.origin[0] = msgReadCoord();
    to.origin[1] = msgReadCoord();
  }
  if ((bits & UF_ORIGINZ) !== 0) to.origin[2] = msgReadCoord();

  // predicted entities get more precise angles
  const precise = (bits & UF_PREDINFO) !== 0 && !predinfo;
  if ((bits & UF_ANGLESXZ) !== 0) {
    to.angles[0] = precise ? fteReadAngle16() : msgReadAngle();
    to.angles[2] = precise ? fteReadAngle16() : msgReadAngle();
  }
  if ((bits & UF_ANGLESY) !== 0) {
    to.angles[1] = precise ? fteReadAngle16() : msgReadAngle();
  }

  if ((bits & UF_EFFECTS) !== 0 && (bits & UF_EFFECTS2) !== 0) {
    to.effects = msgReadLong() >>> 0;
  } else if ((bits & UF_EFFECTS2) !== 0) {
    to.effects = msgReadShort() & 0xffff;
  } else if ((bits & UF_EFFECTS) !== 0) {
    to.effects = msgReadByte();
  }

  to.velocity.fill(0);
  if ((bits & UF_PREDINFO) !== 0) {
    const pred = msgReadByte();
    if ((pred & UFP_FORWARD) !== 0) msgReadShort();
    if ((pred & UFP_SIDE) !== 0) msgReadShort();
    if ((pred & UFP_UP) !== 0) msgReadShort();
    if ((pred & UFP_MOVETYPE) !== 0) msgReadByte();
    if ((pred & UFP_VELOCITYXY) !== 0) {
      to.velocity[0] = msgReadShort();
      to.velocity[1] = msgReadShort();
    }
    if ((pred & UFP_VELOCITYZ) !== 0) to.velocity[2] = msgReadShort();
    if ((pred & UFP_MSEC) !== 0) msgReadByte();
    if ((pred & UFP_VIEWANGLE) !== 0) {
      if (predinfo) {
        if ((bits & UF_ANGLESXZ) !== 0) {
          msgReadShort();
          msgReadShort();
        }
        if ((bits & UF_ANGLESY) !== 0) msgReadShort();
      } else if ((msgReadByte() & 0x80) !== 0) { // UFP_WEAPONFRAME_OLD
        msgReadByte();
      }
    }
  }

  if ((bits & UF_MODEL) !== 0) {
    to.modelindex = wide ? msgReadShort() & 0xffff : msgReadByte();
  }
  if ((bits & UF_SKIN) !== 0) {
    to.skin = (wide ? msgReadShort() : msgReadByte()) & 0xff;
  }
  if ((bits & UF_COLORMAP) !== 0) to.colormap = msgReadByte();
  if ((bits & UF_SOLID) !== 0) { // the entity's size, for prediction
    if ((clFte.pext2 & PEXT2_NEWSIZEENCODING) !== 0) skipSize(msgReadByte());
    else msgReadShort();
  }
  if ((bits & UF_FLAGS) !== 0) to.eflags = msgReadByte();
  if ((bits & UF_ALPHA) !== 0) to.alpha = (msgReadByte() + 1) & 0xff;
  if ((bits & UF_SCALE) !== 0) to.scale = msgReadByte();
  if ((bits & UF_BONEDATA) !== 0) {
    const flags = msgReadByte();
    if ((flags & 0x80) !== 0) {
      for (let i = msgReadByte() * 7; i > 0; i--) msgReadShort();
    }
    if ((flags & 0x40) !== 0) {
      msgReadByte();
      msgReadShort();
    }
    if ((flags & 0x3f) !== 0) {
      clientHostCalls.hostEndGame("unsupported entity delta info\n");
    }
  }
  if ((bits & UF_DRAWFLAGS) !== 0) {
    if ((msgReadByte() & 7) === 7) msgReadByte(); // MLS_ABSLIGHT
  }
  if ((bits & UF_TAGINFO) !== 0) {
    const tagEntity = fteReadEntityNum();
    to.tagEntity = tagEntity > 0 && tagEntity <= 0xFFFF ? tagEntity : 0;
    to.tagIndex = msgReadByte();
  }
  if ((bits & UF_LIGHT) !== 0) {
    for (let i = 0; i < 4; i++) msgReadShort();
    msgReadByte();
    msgReadByte();
  }
  if ((bits & UF_TRAILEFFECT) !== 0) {
    const v = msgReadShort() & 0xffff;
    const trail = v & 0x3fff;
    const emit = (v & 0x8000) !== 0 ? msgReadShort() & 0x3fff : 0;
    to.trailEffect = trail < MAX_PARTICLETYPES ? trail : 0;
    to.emitEffect = emit < MAX_PARTICLETYPES ? emit : 0;
  }
  if ((bits & UF_COLORMOD) !== 0) {
    const r = msgReadByte();
    const g = msgReadByte();
    to.colormod = colormodFromBytes(r, g, msgReadByte());
  }
  if ((bits & UF_GLOW) !== 0) {
    for (let i = 0; i < 5; i++) msgReadByte();
  }
  if ((bits & UF_FATNESS) !== 0) msgReadByte();
  if ((bits & UF_MODELINDEX2) !== 0) {
    if (wide) msgReadShort();
    else msgReadByte();
  }
  if ((bits & UF_GRAVITYDIR) !== 0) {
    msgReadByte();
    msgReadByte();
  }
  if ((bits & UF_UNUSED2) !== 0) {
    clientHostCalls.hostEndGame("UF_UNUSED2 bit\n");
  }
  if ((bits & UF_UNUSED1) !== 0) {
    clientHostCalls.hostEndGame("UF_UNUSED1 bit\n");
  }
}

/**
 * A baseline (svcfte_spawnbaseline2 and svcfte_spawnstatic2 carry one as a
 * delta from nothing), in a scratch state the next call overwrites.
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseBaseline
 */
export function fteReadBaseline(): FteEntityState {
  fteReadDelta(0, _baseline, _nullState, _nullState);
  return _baseline;
}

/** svcfte_spawnbaseline2 */
export function fteParseSpawnBaseline(): void {
  const num = fteReadEntityNum();
  // must use clEntityNum() to force cl.numEntities up
  const ent = clEntityNum(num);
  const state = fteEntity(num).baseline;
  state.copyFrom(fteReadBaseline());
  ent.baseline.copyFrom(state);
}

/**
 * Links every entity the stream holds from its delta state, as
 * clParseUpdate does from a fast update.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_EntitiesDeltaed
 */
function fteEntitiesDeltaed(): void {
  for (let num = 1; num < cl.numEntities; num++) {
    const entity = clFte.entities[num];
    if (entity === undefined || !entity.active) continue;
    const ent = clEntities[num];
    const state = entity.netstate;
    let forcelink = false;

    // a same-time packet is a fragment: don't disturb the lerp
    if (ent.msgtime !== cl.mtime[0]) {
      forcelink = ent.msgtime !== cl.mtime[1]; // no previous frame to lerp from
      //johnfitz -- lerping
      if (ent.msgtime + 0.2 < cl.mtime[0]) ent.lerpflags |= LERP_RESETANIM;
      ent.msgtime = cl.mtime[0];
      vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
      vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);
      vectorCopy(state.origin, ent.msgOrigins[0]);
      vectorCopy(state.angles, ent.msgAngles[0]);
    }
    ent.skinnum = state.skin;
    ent.effects = state.effects;

    //johnfitz -- lerping for movetype_step entities
    if ((state.eflags & EFLAGS_STEP) !== 0) {
      ent.lerpflags |= LERP_MOVESTEP;
      ent.forcelink = true;
    } else {
      ent.lerpflags &= ~LERP_MOVESTEP;
    }
    ent.alpha = state.alpha;
    ent.scale = state.scale;
    ent.colormod = state.colormod;
    ent.tagEntity = state.tagEntity;
    ent.tagIndex = state.tagIndex;
    if (state.tagEntity === 0) ent.eflags = 0;
    ent.lerpflags &= ~LERP_FINISH;
    clSetEntityEffects(num, state.trailEffect, state.emitEffect);

    ent.colormap = state.colormap >= 1 && state.colormap <= cl.maxclients ?
      state.colormap :
      0;

    if (state.modelindex >= MAX_MODELS) {
      clientHostCalls.hostError("CL_ParseModel: bad modnum");
    }
    const model = cl.modelPrecache[state.modelindex] ?? null;
    if (model !== ent.model) {
      ent.model = model;
      if (model !== null) {
        ent.syncbase = entSyncBaseForModel(model, cl.time);
      } else {
        forcelink = true; // hack to make null model players work
      }
      if (num <= cl.maxclients) clTranslatePlayerSkin(num - 1);
      ent.lerpflags |= LERP_RESETANIM; //johnfitz -- don't lerp animation across model changes
    }
    if (ent.frame !== state.frame) {
      ent.frame = state.frame;
      entRestartSyncOnFrame(ent, cl.time);
    }

    if (forcelink) {
      // didn't have an update last message
      vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
      vectorCopy(ent.msgOrigins[0], ent.origin);
      vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);
      vectorCopy(ent.msgAngles[0], ent.angles);
      ent.forcelink = true;
    }
  }
}

/**
 * What svc_clientdata brings without PEXT2_PREDINFO, taken from the view
 * entity's state and the stats.
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseEntitiesUpdate
 */
function fteViewState(): void {
  const state = clFte.entities[cl.viewentity]?.netstate ?? _nullState;
  vectorCopy(cl.mvelocity[0], cl.mvelocity[1]);
  for (let i = 0; i < 3; i++) cl.mvelocity[0][i] = state.velocity[i] / 8;
  cl.onground = (state.eflags & EFLAGS_ONGROUND) !== 0;
  // v_gunkick 1 truncates the extra precision, as vanilla and QS would
  const punch = v_gunkick.value === 1 ? cl.stats : cl.statsf;
  for (let i = 0; i < 3; i++) cl.punchangle[i] = punch[STAT_PUNCHANGLE_X + i];
  vUpdatePunchAngles();
}

/**
 * svcfte_updateentities: the frame's time and entity deltas, in svc_time's
 * place.
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseEntitiesUpdate
 */
export function fteParseEntitiesUpdate(): void {
  const predinfo = (clFte.pext2 & PEXT2_PREDINFO) !== 0;
  if (predinfo) msgReadShort(); // the server's ack of our move sequence

  const newtime = msgReadFloat();
  // don't mess up lerps if the server splits entities into several packets
  if (newtime !== cl.mtime[0]) {
    cl.mtime[1] = cl.mtime[0];
    cl.mtime[0] = newtime;
  }

  while (true) {
    let num = msgReadShort() & 0xffff;
    const remove = (num & 0x8000) !== 0;
    if ((num & 0x4000) !== 0) num = (num & 0x3fff) | (msgReadByte() << 14);
    else num &= ~0x8000;
    if ((num === 0 && !remove) || msgState.msgBadRead) break;

    const ent = clEntityNum(num);
    if (remove) {
      if (num === 0) {
        // removal of the world means forget all entities: a full reset
        for (let i = 1; i < cl.numEntities; i++) clEntities[i].model = null;
        clFte.requestResend = false;
        continue;
      }
      fteEntity(num).active = false;
      ent.model = null;
      continue;
    }
    const entity = fteEntity(num);
    if (entity.active) {
      fteReadDelta(num, entity.netstate, entity.netstate, entity.baseline);
    } else {
      entity.active = true;
      fteReadDelta(num, entity.netstate, null, entity.baseline);
      ent.lerpflags |= LERP_RESETMOVE | LERP_RESETANIM;
    }
  }

  fteEntitiesDeltaed();
  if (predinfo) fteViewState();

  if (!clFte.requestResend && cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }
}

/**
 * Stores a stat from the FTE stream. `value` is its int and `float` its float
 * form.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStatNumeric
 */
export function fteSetStat(i: number, value: number, float: number): void {
  if (i < 0 || i >= MAX_CL_STATS) {
    conDPrintf("svc_updatestat: %i is invalid\n", i);
    return;
  }
  cl.stats[i] = value;
  cl.statsf[i] = float;
  // Icaro's view reads these two from cl, not from the stats
  if ((clFte.pext2 & PEXT2_PREDINFO) !== 0) {
    if (i === STAT_VIEWHEIGHT) cl.viewheight = float;
    else if (i === STAT_IDEALPITCH) cl.idealpitch = float;
  }
}

/**
 * At the end of each message: items follow their stat, flashing the new ones.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseServerMessage
 */
export function fteSyncItems(): void {
  const items = cl.stats[STAT_ITEMS];
  if (cl.items === items) return;
  for (let i = 0; i < 32; i++) {
    if ((items & (1 << i)) !== 0 && (cl.items & (1 << i)) === 0) {
      cl.itemGettime[i] = cl.time;
    }
  }
  cl.items = items;
}
