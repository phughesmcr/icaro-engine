// Origin: WinQuake/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c
// svc_clientdata, QuakeWorld playerinfo and move acknowledgements.

import { clientHostCalls } from "../../host_calls.ts";
import {
  ENTALPHA_DEFAULT,
  ENTSCALE_DEFAULT,
  LERP_RESETANIM,
  MAX_MODELS,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_HEALTH,
  STAT_IDEALPITCH,
  STAT_ITEMS,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SHELLS,
  STAT_VIEWHEIGHT,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
} from "../../../sim/limits.ts";
import {
  msgReadAngle16,
  msgReadByte,
  msgReadChar,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
} from "../../../net/msg_read.ts";
import {
  CM_ANGLE1,
  CM_ANGLE2,
  CM_ANGLE3,
  CM_BUTTONS,
  CM_FORWARD,
  CM_IMPULSE,
  CM_SIDE,
  CM_UP,
  DEFAULT_VIEWHEIGHT,
  PF_ALPHA,
  PF_COMMAND,
  PF_EFFECTS,
  PF_EMITEFFECT,
  PF_EXTEND,
  PF_EXTEND_KNOWN,
  PF_LERPFINISH,
  PF_MODEL,
  PF_MSEC,
  PF_SCALE,
  PF_SKINNUM,
  PF_TELEPORT,
  PF_TRAILEFFECT,
  PF_VELOCITY1,
  PF_VELOCITY2,
  PF_VELOCITY3,
  PF_WEAPONFRAME,
  SU_AMMO2,
  SU_ARMOR,
  SU_ARMOR2,
  SU_CELLS2,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_NAILS2,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_ROCKETS2,
  SU_SHELLS2,
  SU_VELOCITY1,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPON2,
  SU_WEAPONALPHA,
  SU_WEAPONFRAME,
  SU_WEAPONFRAME2,
} from "../../../net/protocol/protocol_defs.ts";
import { cl, clEntities, cls } from "../../session.ts";
import { SIGNONS } from "../../../host/client_port.ts";
import { vectorCopy } from "../../../sim/mathlib.ts";
import { vStopPitchDrift, vUpdatePunchAngles } from "../../view/view.ts";
import {
  clAcknowledgeMove,
  clGetFrame,
  clGetIncomingSequence,
  clSetPlayerInfo,
  clSetServerState,
  MAX_CLIENTS,
} from "../../predict/prediction.ts";
import { clState } from "../../client_state.ts";
import { netDiagSetLatency } from "../../../net/diagnostics.ts";
import { comArgsState } from "../../../console/args_state.ts";
import { VERSION_ICARO, VERSION_NETQUAKE } from "./entities.ts";
import { clSetPlayerExt } from "./entity_ext.ts";

// Cached buffers for clParsePlayerInfo (Golden Rule #4)
const _playerinfoOrigin = new Float32Array(3);
const _playerinfoVelocity = new Float32Array(3);
const _playerinfoCmdAngles = new Float32Array(3);
const _playerinfoCmd = {
  msec: 0,
  angles: _playerinfoCmdAngles,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

/**
 * Server information pertaining to this client only. `version` picks the
 * weapon model's size: a byte in id's layout, a short in Icaro's.
 * @see WinQuake/cl_parse.c CL_ParseClientdata
 */
export function clParseClientdata(
  bits: number,
  version = VERSION_NETQUAKE,
): void {
  //johnfitz -- PROTOCOL_FITZQUAKE (Ironwail reads the bits here: unsigned short)
  bits &= 0xFFFF;
  if (bits & SU_EXTEND1) {
    bits |= msgReadByte() << 16;
  }
  if (bits & SU_EXTEND2) {
    bits |= msgReadByte() << 24;
  }
  //johnfitz

  // Quakespasm-Spiked's CL_SetStati: the stats follow too, for a client
  // program's getstatf(STAT_VIEWHEIGHT) and getstatf(STAT_IDEALPITCH)
  cl.viewheight = (bits & SU_VIEWHEIGHT) ? msgReadChar() : DEFAULT_VIEWHEIGHT;
  cl.statsf[STAT_VIEWHEIGHT] = cl.stats[STAT_VIEWHEIGHT] = cl.viewheight;

  cl.idealpitch = (bits & SU_IDEALPITCH) ? msgReadChar() : 0;
  cl.statsf[STAT_IDEALPITCH] = cl.stats[STAT_IDEALPITCH] = cl.idealpitch;

  // Deliberate deviation, from QuakeSpasm/Ironwail (cl_parse.c
  // CL_ParseClientdata): preserve initial angles (mostly for savegames)
  if (cls.signon < SIGNONS) {
    vStopPitchDrift();
  }

  vectorCopy(cl.mvelocity[0], cl.mvelocity[1]);
  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) {
      cl.punchangle[i] = msgReadChar();
    } else {
      cl.punchangle[i] = 0;
    }
    if (bits & (SU_VELOCITY1 << i)) {
      cl.mvelocity[0][i] = msgReadChar() * 16;
    } else {
      cl.mvelocity[0][i] = 0;
    }
  }

  //johnfitz -- update v_punchangles (Ironwail, for v_gunkick 2)
  vUpdatePunchAngles();

  // [always sent]  if (bits & SU_ITEMS)
  let i = msgReadLong();

  if (cl.items !== i) {
    // set flash times
    for (let j = 0; j < 32; j++) {
      if ((i & (1 << j)) && !(cl.items & (1 << j))) {
        cl.itemGettime[j] = cl.time;
      }
    }
    cl.items = i;
    cl.stats[STAT_ITEMS] = i; // Ironwail: not in statsf
  }

  cl.onground = (bits & SU_ONGROUND) !== 0;
  cl.inwater = (bits & SU_INWATER) !== 0;

  if (bits & SU_WEAPONFRAME) {
    cl.stats[STAT_WEAPONFRAME] = msgReadByte();
  } else {
    cl.stats[STAT_WEAPONFRAME] = 0;
  }

  if (bits & SU_ARMOR) {
    i = msgReadByte();
  } else {
    i = 0;
  }
  if (cl.stats[STAT_ARMOR] !== i) {
    cl.stats[STAT_ARMOR] = i;
  }

  if (bits & SU_WEAPON) { // a short under PROTOCOL_ICARO (MAX_MODELS 4096)
    i = version === VERSION_ICARO ? (msgReadShort() & 0xFFFF) : msgReadByte();
  } else {
    i = 0;
  }
  if (cl.stats[STAT_WEAPON] !== i) {
    cl.stats[STAT_WEAPON] = i;
  }

  i = msgReadShort();
  if (cl.stats[STAT_HEALTH] !== i) {
    cl.stats[STAT_HEALTH] = i;
  }

  i = msgReadByte();
  if (cl.stats[STAT_AMMO] !== i) {
    cl.stats[STAT_AMMO] = i;
  }

  for (i = 0; i < 4; i++) {
    const j = msgReadByte();
    if (cl.stats[STAT_SHELLS + i] !== j) {
      cl.stats[STAT_SHELLS + i] = j;
    }
  }

  i = msgReadByte();

  if (comArgsState.missionPack === false) {
    if (cl.stats[STAT_ACTIVEWEAPON] !== i) {
      cl.stats[STAT_ACTIVEWEAPON] = i;
    }
  } else {
    // Not in C: 255 is no weapon (the server sends it for weapon 0)
    const weapon = i < 32 ? 1 << i : 0;
    if (cl.stats[STAT_ACTIVEWEAPON] !== weapon) {
      cl.stats[STAT_ACTIVEWEAPON] = weapon;
    }
  }

  //johnfitz -- PROTOCOL_FITZQUAKE (Icaro sends only the last two; see
  // SU_EXTEND1 in protocol.ts)
  if (bits & SU_WEAPON2) {
    cl.stats[STAT_WEAPON] |= msgReadByte() << 8;
  }
  if (bits & SU_ARMOR2) {
    cl.stats[STAT_ARMOR] |= msgReadByte() << 8;
  }
  if (bits & SU_AMMO2) {
    cl.stats[STAT_AMMO] |= msgReadByte() << 8;
  }
  if (bits & SU_SHELLS2) {
    cl.stats[STAT_SHELLS] |= msgReadByte() << 8;
  }
  if (bits & SU_NAILS2) {
    cl.stats[STAT_NAILS] |= msgReadByte() << 8;
  }
  if (bits & SU_ROCKETS2) {
    cl.stats[STAT_ROCKETS] |= msgReadByte() << 8;
  }
  if (bits & SU_CELLS2) {
    cl.stats[STAT_CELLS] |= msgReadByte() << 8;
  }
  if (bits & SU_WEAPONFRAME2) {
    cl.stats[STAT_WEAPONFRAME] |= msgReadByte() << 8;
  }
  if (bits & SU_WEAPONALPHA) {
    cl.viewent.alpha = msgReadByte();
  } else {
    cl.viewent.alpha = ENTALPHA_DEFAULT;
  }
  //johnfitz

  // Ironwail CL_SetHudStat
  cl.statsf[STAT_WEAPONFRAME] = cl.stats[STAT_WEAPONFRAME];
  cl.statsf[STAT_ARMOR] = cl.stats[STAT_ARMOR];
  cl.statsf[STAT_WEAPON] = cl.stats[STAT_WEAPON];
  cl.statsf[STAT_ACTIVEWEAPON] = cl.stats[STAT_ACTIVEWEAPON];
  cl.statsf[STAT_HEALTH] = cl.stats[STAT_HEALTH];
  cl.statsf[STAT_AMMO] = cl.stats[STAT_AMMO];
  for (let j = STAT_SHELLS; j < STAT_SHELLS + 4; j++) {
    cl.statsf[j] = cl.stats[j];
  }

  //johnfitz -- lerping
  if (cl.viewent.model !== (cl.modelPrecache[cl.stats[STAT_WEAPON]] ?? null)) {
    cl.viewent.lerpflags |= LERP_RESETANIM; //don't lerp animation across model changes
  }
  //johnfitz

  // Update client-side prediction with authoritative server state
  // This provides the base position/velocity for prediction to build on
  if (cl.playerentity >= 1 && cl.playerentity < clEntities.length) {
    // QuakeWorld-style reconciliation baseline: the newest move the server
    // says it read
    if (cls.netcon != null && clMoveack >= 0) {
      clAcknowledgeMove(clMoveack);
    }

    // r_netgraph's column height: the newest acknowledged move's round trip
    const acked = clGetFrame(clGetIncomingSequence());
    if (acked.receivedtime !== -1) {
      netDiagSetLatency(cls.netcon, acked.receivedtime - acked.senttime);
    }

    // Then set the server state on the newly acknowledged frame
    // This provides the base position/velocity for prediction replay
    const ent = clEntities[cl.playerentity];
    clSetServerState(ent.msgOrigins[0], cl.mvelocity[0], cl.onground);
  }
}

/**
 * QuakeWorld-style player info for client-side prediction.
 * Parses svc_playerinfo message containing player state for other players.
 */
export function clParsePlayerInfo() {
  const playernum = msgReadByte();
  // a short, and PF_EXTEND's byte for the bits above it
  let flags = msgReadShort() & 0xFFFF;
  if (flags & PF_EXTEND) {
    const extra = msgReadByte();
    if (extra & ~(PF_EXTEND_KNOWN >> 16)) {
      clientHostCalls.hostError(
        "CL_ParsePlayerInfo: unknown bits 0x" + extra.toString(16) +
          " of PF_EXTEND",
      );
    }
    flags |= extra << 16;
  }

  // Always read origin and frame
  const origin = _playerinfoOrigin;
  origin[0] = msgReadFloat(); // QW: 1/8 coords
  origin[1] = msgReadFloat();
  origin[2] = msgReadFloat();

  const frame = msgReadShort() & 0xFFFF; // QW: a byte (protocol.ts)

  // Read optional msec
  let msec = 0;
  if (flags & PF_MSEC) {
    msec = msgReadByte();
  }

  // Read optional Usercmd (delta compressed)
  let cmd = null;
  if (flags & PF_COMMAND) {
    const cmdbits = msgReadByte();
    cmd = _playerinfoCmd;
    cmd.msec = 0;
    _playerinfoCmdAngles.fill(0);
    cmd.forwardmove = 0;
    cmd.sidemove = 0;
    cmd.upmove = 0;
    cmd.buttons = 0;
    cmd.impulse = 0;

    if (cmdbits & CM_ANGLE1) {
      cmd.angles[0] = msgReadAngle16();
    }
    if (cmdbits & CM_ANGLE2) {
      cmd.angles[1] = msgReadAngle16();
    }
    if (cmdbits & CM_ANGLE3) {
      cmd.angles[2] = msgReadAngle16();
    }
    if (cmdbits & CM_FORWARD) {
      cmd.forwardmove = msgReadShort();
    }
    if (cmdbits & CM_SIDE) {
      cmd.sidemove = msgReadShort();
    }
    if (cmdbits & CM_UP) {
      cmd.upmove = msgReadShort();
    }
    if (cmdbits & CM_BUTTONS) {
      cmd.buttons = msgReadByte();
    }
    if (cmdbits & CM_IMPULSE) {
      cmd.impulse = msgReadByte();
    }
  }

  // Read optional velocity
  const velocity = _playerinfoVelocity;
  velocity[0] = 0;
  velocity[1] = 0;
  velocity[2] = 0;
  if (flags & PF_VELOCITY1) {
    velocity[0] = msgReadShort();
  }
  if (flags & PF_VELOCITY2) {
    velocity[1] = msgReadShort();
  }
  if (flags & PF_VELOCITY3) {
    velocity[2] = msgReadShort();
  }

  // Read optional model (default to player model if not specified)
  let modelindex = clState.clPlayerindex;
  if (flags & PF_MODEL) { // a short (MAX_MODELS 4096); only Icaro servers send playerinfo
    modelindex = msgReadShort() & 0xFFFF;
    if (modelindex >= MAX_MODELS) {
      clientHostCalls.hostError("CL_ParsePlayerInfo: bad modelindex");
    }
  }

  // Read optional skin
  let skin = 0;
  if (flags & PF_SKINNUM) {
    skin = msgReadByte();
  }

  // Read optional effects
  let effects = 0;
  if (flags & PF_EFFECTS) {
    effects = msgReadByte();
  }

  // Read optional weaponframe
  let weaponframe = 0;
  if (flags & PF_WEAPONFRAME) {
    weaponframe = msgReadShort() & 0xFFFF; // QW: a byte
  }

  // Read optional teleport_time left (view player), 10 ms units
  let teleport = 0;
  if (flags & PF_TELEPORT) {
    teleport = msgReadByte();
  }

  // Read optional alpha (Ironwail sends players with U_ALPHA)
  let alpha = ENTALPHA_DEFAULT;
  if (flags & PF_ALPHA) {
    alpha = msgReadByte();
  }

  // PF_EXTEND's fields, last in the message
  const scale = (flags & PF_SCALE) !== 0 ? msgReadByte() : ENTSCALE_DEFAULT;
  const lerpFinish = (flags & PF_LERPFINISH) !== 0 ?
    msgReadShort() & 0xFFFF :
    0;
  const trailEffect = (flags & PF_TRAILEFFECT) !== 0 ?
    msgReadShort() & 0xFFFF :
    0;
  const emitEffect = (flags & PF_EMITEFFECT) !== 0 ?
    msgReadShort() & 0xFFFF :
    0;
  // a slot clSetPlayerInfo drops (or a bad read's -1) names no player entity
  if (playernum >= 0 && playernum < MAX_CLIENTS) {
    clSetPlayerExt(playernum + 1, scale, lerpFinish, trailEffect, emitEffect);
  }

  // Store the player info for prediction and rendering
  clSetPlayerInfo(
    playernum,
    origin,
    velocity,
    frame,
    flags,
    skin,
    effects,
    weaponframe,
    msec,
    cmd,
    modelindex,
    teleport,
    alpha,
  );
}

// This message's svc_moveack, or -1: svc_clientdata takes it
export let clMoveack = -1;

export function clSetMoveack(ack: number): void {
  clMoveack = ack;
}

export function clParseSvcMoveack(_cmd: number) {
  clMoveack = msgReadShort() & 0xffff;
}
