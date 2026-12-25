// Origin: WinQuake/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c
// svc_clientdata, QuakeWorld playerinfo and move acknowledgements.

import { clientHostCalls } from "../../host_calls.ts";
import {
  ENTALPHA_DEFAULT,
  LERP_RESETANIM,
  MAX_MODELS,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_HEALTH,
  STAT_IDEALPITCH,
  STAT_ITEMS,
  STAT_SHELLS,
  STAT_VIEWHEIGHT,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
} from "../../../sim/limits.ts";
import {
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
  PF_COLORMOD,
  PF_COMMAND,
  PF_EFFECTS,
  PF_EMITEFFECT,
  PF_EXTEND,
  PF_EXTEND2,
  PF_FRAME,
  PF_KNOWN,
  PF_LERPFINISH,
  PF_MODEL,
  PF_MSEC,
  PF_ORIGIN1,
  PF_SCALE,
  PF_SIZE,
  PF_SKINNUM,
  PF_STATE,
  PF_TELEPORT,
  PF_TRAILEFFECT,
  PF_VELOCITY1,
  PF_WEAPONFRAME,
  SU_ACTIVEWEAPON,
  SU_AMMO,
  SU_AMMO2,
  SU_ARMOR,
  SU_ARMOR2,
  SU_CELLS2,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_HEALTH,
  SU_ICARO_KNOWN,
  SU_ICARO_WEAPONALPHA,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_ITEMS,
  SU_NAILS2,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_ROCKETS2,
  SU_SHELLS,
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
import { clSetPlayerExt } from "./entity_ext.ts";
import {
  CD_ACTIVEWEAPON,
  CD_AMMO,
  CD_ARMOR,
  CD_HEALTH,
  CD_IDEALPITCH,
  CD_ITEMS,
  CD_PUNCH,
  CD_SHELLS,
  CD_VELOCITY,
  CD_VIEWHEIGHT,
  CD_WEAPON,
  CD_WEAPONALPHA,
  CD_WEAPONFRAME,
  cdSetDefault,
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
  QUAKE_CLIENTDATA_FIELDS,
  SnapshotPlayers,
} from "../../../net/protocol/snapshot_state.ts";
import {
  clSnapshotApplies,
  clSnapshotClientdataFrom,
  clSnapshotClientdataTo,
  clSnapshotPlayersFrom,
  clSnapshotPlayersTo,
} from "./snapshot.ts";

// Reused by every clParsePlayerInfo: one runs for each player in a snapshot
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

// What id's and FitzQuake's svc_clientdata decodes into, and the quake
// profile's defaults, the base of a revision 21 message that has none
const _cdOld = new Int32Array(QUAKE_CLIENTDATA_FIELDS);
const _cdDefault = new Int32Array(QUAKE_CLIENTDATA_FIELDS);
cdSetDefault(_cdDefault);

/**
 * Server information pertaining to this client only, in id's layout and
 * FitzQuake's (protocols 15, 666 and 999): a clear bit is the field's default.
 * @see WinQuake/cl_parse.c CL_ParseClientdata
 */
export function clParseClientdata(bits: number): void {
  //johnfitz -- PROTOCOL_FITZQUAKE (Ironwail reads the bits here: unsigned short)
  bits &= 0xFFFF;
  if (bits & SU_EXTEND1) {
    bits |= msgReadByte() << 16;
  }
  if (bits & SU_EXTEND2) {
    bits |= msgReadByte() << 24;
  }
  //johnfitz

  const w = _cdOld;
  w[CD_VIEWHEIGHT] = (bits & SU_VIEWHEIGHT) ?
    msgReadChar() :
    DEFAULT_VIEWHEIGHT;
  w[CD_IDEALPITCH] = (bits & SU_IDEALPITCH) ? msgReadChar() : 0;
  for (let i = 0; i < 3; i++) {
    w[CD_PUNCH + i] = (bits & (SU_PUNCH1 << i)) ? msgReadChar() : 0;
    w[CD_VELOCITY + i] = (bits & (SU_VELOCITY1 << i)) ? msgReadChar() : 0;
  }
  // [always sent]  if (bits & SU_ITEMS)
  w[CD_ITEMS] = msgReadLong();
  w[CD_WEAPONFRAME] = (bits & SU_WEAPONFRAME) ? msgReadByte() : 0;
  w[CD_ARMOR] = (bits & SU_ARMOR) ? msgReadByte() : 0;
  w[CD_WEAPON] = (bits & SU_WEAPON) ? msgReadByte() : 0;
  w[CD_HEALTH] = msgReadShort();
  w[CD_AMMO] = msgReadByte();
  for (let i = 0; i < 4; i++) {
    w[CD_SHELLS + i] = msgReadByte();
  }
  // NetQuake's byte: a bit number in a mission pack (no weapon is 255, which
  // no bit has), else the weapon cut to 8 bits
  const active = msgReadByte();
  w[CD_ACTIVEWEAPON] = comArgsState.missionPack === false ?
    active :
    active < 32 ?
    1 << active :
    0;

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & SU_WEAPON2) {
    w[CD_WEAPON] |= msgReadByte() << 8;
  }
  if (bits & SU_ARMOR2) {
    w[CD_ARMOR] |= msgReadByte() << 8;
  }
  if (bits & SU_AMMO2) {
    w[CD_AMMO] |= msgReadByte() << 8;
  }
  if (bits & SU_SHELLS2) {
    w[CD_SHELLS] |= msgReadByte() << 8;
  }
  if (bits & SU_NAILS2) {
    w[CD_SHELLS + 1] |= msgReadByte() << 8;
  }
  if (bits & SU_ROCKETS2) {
    w[CD_SHELLS + 2] |= msgReadByte() << 8;
  }
  if (bits & SU_CELLS2) {
    w[CD_SHELLS + 3] |= msgReadByte() << 8;
  }
  if (bits & SU_WEAPONFRAME2) {
    w[CD_WEAPONFRAME] |= msgReadByte() << 8;
  }
  w[CD_WEAPONALPHA] = (bits & SU_WEAPONALPHA) ?
    msgReadByte() :
    ENTALPHA_DEFAULT;
  //johnfitz

  clApplyClientdata(w, (bits & SU_ONGROUND) !== 0, (bits & SU_INWATER) !== 0);
}

/**
 * The quake profile's svc_clientdata under PROTOCOL_ICARO (revision 21): each
 * bit a field that differs from the base's client data (snapshot.ts), the
 * defaults where there is none. The whole state is applied, as it may differ
 * from cl.* where a newer snapshot than the base was received.
 */
export function clParseClientdataIcaro(): void {
  let bits = msgReadShort() & 0xFFFF;
  if (bits & SU_EXTEND1) {
    bits |= msgReadByte() << 16;
  }
  if (bits & SU_EXTEND2) {
    bits |= msgReadByte() << 24;
  }
  if ((bits & ~SU_ICARO_KNOWN) !== 0) {
    clientHostCalls.hostError(
      "CL_ParseClientdata: unknown bits 0x" + (bits >>> 0).toString(16),
    );
  }

  const base = clSnapshotClientdataFrom(QUAKE_CLIENTDATA_FIELDS);
  const from = base !== null ? base : _cdDefault;
  const to = clSnapshotClientdataTo(QUAKE_CLIENTDATA_FIELDS);
  to[CD_VIEWHEIGHT] = (bits & SU_VIEWHEIGHT) !== 0 ?
    msgReadChar() :
    from[CD_VIEWHEIGHT];
  to[CD_IDEALPITCH] = (bits & SU_IDEALPITCH) !== 0 ?
    msgReadChar() :
    from[CD_IDEALPITCH];
  for (let i = 0; i < 3; i++) {
    to[CD_PUNCH + i] = (bits & (SU_PUNCH1 << i)) !== 0 ?
      msgReadChar() :
      from[CD_PUNCH + i];
  }
  for (let i = 0; i < 3; i++) {
    to[CD_VELOCITY + i] = (bits & (SU_VELOCITY1 << i)) !== 0 ?
      msgReadChar() :
      from[CD_VELOCITY + i];
  }
  to[CD_HEALTH] = (bits & SU_HEALTH) !== 0 ? msgReadShort() : from[CD_HEALTH];
  to[CD_ITEMS] = (bits & SU_ITEMS) !== 0 ? msgReadLong() : from[CD_ITEMS];
  to[CD_WEAPONFRAME] = (bits & SU_WEAPONFRAME) !== 0 ?
    msgReadShort() & 0xFFFF :
    from[CD_WEAPONFRAME];
  to[CD_ARMOR] = (bits & SU_ARMOR) !== 0 ?
    msgReadShort() & 0xFFFF :
    from[CD_ARMOR];
  // a short under PROTOCOL_ICARO (MAX_MODELS 4096)
  to[CD_WEAPON] = (bits & SU_WEAPON) !== 0 ?
    msgReadShort() & 0xFFFF :
    from[CD_WEAPON];
  to[CD_AMMO] = (bits & SU_AMMO) !== 0 ?
    msgReadShort() & 0xFFFF :
    from[CD_AMMO];
  for (let i = 0; i < 4; i++) {
    to[CD_SHELLS + i] = (bits & (SU_SHELLS << i)) !== 0 ?
      msgReadShort() & 0xFFFF :
      from[CD_SHELLS + i];
  }
  to[CD_ACTIVEWEAPON] = (bits & SU_ACTIVEWEAPON) !== 0 ?
    msgReadLong() :
    from[CD_ACTIVEWEAPON];
  to[CD_WEAPONALPHA] = (bits & SU_ICARO_WEAPONALPHA) !== 0 ?
    msgReadByte() :
    from[CD_WEAPONALPHA];

  // a refused snapshot is a lost packet
  if (clSnapshotApplies() === false) return;
  clApplyClientdata(
    to,
    (bits & SU_ONGROUND) !== 0,
    (bits & SU_INWATER) !== 0,
  );
}

/**
 * The client's own state from svc_clientdata's fields as the wire carries
 * them (snapshot_state.ts CD_*), whichever layout brought them.
 * @see WinQuake/cl_parse.c CL_ParseClientdata
 */
function clApplyClientdata(
  w: Int32Array,
  onground: boolean,
  inwater: boolean,
): void {
  // Quakespasm-Spiked's CL_SetStati: the stats follow too, for a client
  // program's getstatf(STAT_VIEWHEIGHT) and getstatf(STAT_IDEALPITCH)
  cl.viewheight = w[CD_VIEWHEIGHT];
  cl.statsf[STAT_VIEWHEIGHT] = cl.stats[STAT_VIEWHEIGHT] = cl.viewheight;

  cl.idealpitch = w[CD_IDEALPITCH];
  cl.statsf[STAT_IDEALPITCH] = cl.stats[STAT_IDEALPITCH] = cl.idealpitch;

  // Deliberate deviation, from QuakeSpasm/Ironwail (cl_parse.c
  // CL_ParseClientdata): preserve initial angles (mostly for savegames)
  if (cls.signon < SIGNONS) {
    vStopPitchDrift();
  }

  vectorCopy(cl.mvelocity[0], cl.mvelocity[1]);
  for (let i = 0; i < 3; i++) {
    cl.punchangle[i] = w[CD_PUNCH + i];
    cl.mvelocity[0][i] = w[CD_VELOCITY + i] * 16;
  }

  //johnfitz -- update v_punchangles (Ironwail, for v_gunkick 2)
  vUpdatePunchAngles();

  const items = w[CD_ITEMS];
  if (cl.items !== items) {
    // set flash times
    for (let j = 0; j < 32; j++) {
      if ((items & (1 << j)) && !(cl.items & (1 << j))) {
        cl.itemGettime[j] = cl.time;
      }
    }
    cl.items = items;
    cl.stats[STAT_ITEMS] = items; // Ironwail: not in statsf
  }

  cl.onground = onground;
  cl.inwater = inwater;

  cl.stats[STAT_WEAPONFRAME] = w[CD_WEAPONFRAME];
  cl.stats[STAT_ARMOR] = w[CD_ARMOR];
  cl.stats[STAT_WEAPON] = w[CD_WEAPON];
  cl.stats[STAT_HEALTH] = w[CD_HEALTH];
  cl.stats[STAT_AMMO] = w[CD_AMMO];
  for (let i = 0; i < 4; i++) {
    cl.stats[STAT_SHELLS + i] = w[CD_SHELLS + i];
  }

  cl.stats[STAT_ACTIVEWEAPON] = w[CD_ACTIVEWEAPON];
  cl.viewent.alpha = w[CD_WEAPONALPHA];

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

// The state of a player who wasn't in the base (slot 0), and where a slot
// past MAX_CLIENTS is read to
const _psDefault = new SnapshotPlayers();
const _psDropped = new SnapshotPlayers();

/**
 * QuakeWorld-style player info for client-side prediction, revision 21: a
 * delta from the player's state in the base (snapshot.ts), or from the
 * default state where they weren't in it. The whole state is applied.
 * @see QW/client/cl_ents.c CL_ParsePlayerinfo
 */
export function clParsePlayerInfo() {
  const playernum = msgReadByte();
  // a short, and PF_EXTEND's and PF_EXTEND2's bytes for the bits above it
  let flags = msgReadShort() & 0xFFFF;
  if (flags & PF_EXTEND) {
    flags |= msgReadByte() << 16;
  }
  if (flags & PF_EXTEND2) {
    flags |= msgReadByte() << 24;
  }
  if ((flags & ~PF_KNOWN) !== 0) {
    clientHostCalls.hostError(
      "CL_ParsePlayerInfo: unknown bits 0x" + (flags >>> 0).toString(16),
    );
  }

  // a slot clSetPlayerInfo drops (or a bad read's -1) is read and dropped
  const valid = playernum >= 0 && playernum < MAX_CLIENTS;
  const base = valid ? clSnapshotPlayersFrom() : null;
  const inBase = base !== null && (base.present & (1 << playernum)) !== 0;
  psSetDefault(_psDefault, clState.clPlayerindex);
  const fi = inBase ? base.ints : _psDefault.ints;
  const ff = inBase ? base.floats : _psDefault.floats;
  const fat = inBase ? playernum * PS_FIELDS : 0;
  const record = valid ? clSnapshotPlayersTo() : _psDropped;
  const ti = record.ints;
  const tf = record.floats;
  const tat = valid ? playernum * PS_FIELDS : 0;

  for (let i = 0; i < 3; i++) {
    tf[tat + PS_ORIGIN + i] = (flags & (PF_ORIGIN1 << i)) !== 0 ?
      msgReadFloat() : // QW: 1/8 coords
      ff[fat + PS_ORIGIN + i];
  }
  ti[tat + PS_FRAME] = (flags & PF_FRAME) !== 0 ?
    msgReadShort() & 0xFFFF : // QW: a byte (protocol.ts)
    fi[fat + PS_FRAME];

  // the usercmd, CM_* bits against the base's
  if (flags & PF_COMMAND) {
    const cmdbits = msgReadByte();
    for (let i = 0; i < 3; i++) {
      // CM_ANGLE1, CM_ANGLE2 and CM_ANGLE3 are bits 0, 7 and 1
      const bit = i === 0 ? CM_ANGLE1 : i === 1 ? CM_ANGLE2 : CM_ANGLE3;
      ti[tat + PS_ANGLES + i] = (cmdbits & bit) !== 0 ?
        msgReadShort() :
        fi[fat + PS_ANGLES + i];
    }
    ti[tat + PS_FORWARD] = (cmdbits & CM_FORWARD) !== 0 ?
      msgReadShort() :
      fi[fat + PS_FORWARD];
    ti[tat + PS_SIDE] = (cmdbits & CM_SIDE) !== 0 ?
      msgReadShort() :
      fi[fat + PS_SIDE];
    ti[tat + PS_UP] = (cmdbits & CM_UP) !== 0 ?
      msgReadShort() :
      fi[fat + PS_UP];
    ti[tat + PS_BUTTONS] = (cmdbits & CM_BUTTONS) !== 0 ?
      msgReadByte() :
      fi[fat + PS_BUTTONS];
    ti[tat + PS_IMPULSE] = (cmdbits & CM_IMPULSE) !== 0 ?
      msgReadByte() :
      fi[fat + PS_IMPULSE];
  } else {
    for (let k = PS_ANGLES; k <= PS_IMPULSE; k++) ti[tat + k] = fi[fat + k];
  }

  const msec = (flags & PF_MSEC) !== 0 ? msgReadByte() : 0;

  for (let i = 0; i < 3; i++) {
    ti[tat + PS_VELOCITY + i] = (flags & (PF_VELOCITY1 << i)) !== 0 ?
      msgReadShort() :
      fi[fat + PS_VELOCITY + i];
  }
  ti[tat + PS_WEAPONFRAME] = (flags & PF_WEAPONFRAME) !== 0 ?
    msgReadShort() & 0xFFFF : // QW: a byte
    fi[fat + PS_WEAPONFRAME];
  ti[tat + PS_EFFECTS] = (flags & PF_EFFECTS) !== 0 ?
    msgReadLong() :
    fi[fat + PS_EFFECTS];
  if (flags & PF_MODEL) { // a short (MAX_MODELS 4096); only Icaro servers send playerinfo
    const modelindex = msgReadShort() & 0xFFFF;
    if (modelindex >= MAX_MODELS) {
      clientHostCalls.hostError("CL_ParsePlayerInfo: bad modelindex");
    }
    ti[tat + PS_MODEL] = modelindex;
  } else {
    ti[tat + PS_MODEL] = fi[fat + PS_MODEL];
  }
  ti[tat + PS_SKIN] = (flags & PF_SKINNUM) !== 0 ?
    msgReadByte() :
    fi[fat + PS_SKIN];
  // Ironwail sends players with U_ALPHA
  ti[tat + PS_ALPHA] = (flags & PF_ALPHA) !== 0 ?
    msgReadByte() :
    fi[fat + PS_ALPHA];
  // teleport_time left (view player), 10 ms units
  const teleport = (flags & PF_TELEPORT) !== 0 ? msgReadByte() : 0;
  ti[tat + PS_SCALE] = (flags & PF_SCALE) !== 0 ?
    msgReadByte() :
    fi[fat + PS_SCALE];
  ti[tat + PS_LERPFINISH] = (flags & PF_LERPFINISH) !== 0 ?
    msgReadShort() & 0xFFFF :
    fi[fat + PS_LERPFINISH];
  ti[tat + PS_TRAILEFFECT] = (flags & PF_TRAILEFFECT) !== 0 ?
    msgReadShort() & 0xFFFF :
    fi[fat + PS_TRAILEFFECT];
  ti[tat + PS_EMITEFFECT] = (flags & PF_EMITEFFECT) !== 0 ?
    msgReadShort() & 0xFFFF :
    fi[fat + PS_EMITEFFECT];
  if (flags & PF_COLORMOD) {
    const r = msgReadByte();
    const g = msgReadByte();
    ti[tat + PS_COLORMOD] = r | (g << 8) | (msgReadByte() << 16);
  } else {
    ti[tat + PS_COLORMOD] = fi[fat + PS_COLORMOD];
  }
  // the box, six floats; the base's, or the standard, where it isn't sent
  if (flags & PF_SIZE) {
    for (let i = 0; i < 3; i++) tf[tat + PS_MINS + i] = msgReadFloat();
    for (let i = 0; i < 3; i++) tf[tat + PS_MAXS + i] = msgReadFloat();
  } else {
    for (let i = 0; i < 3; i++) {
      tf[tat + PS_MINS + i] = ff[fat + PS_MINS + i];
      tf[tat + PS_MAXS + i] = ff[fat + PS_MAXS + i];
    }
  }

  if (valid === false) return;
  record.present |= 1 << playernum;
  // a refused snapshot is a lost packet
  if (clSnapshotApplies() === false) return;

  const origin = _playerinfoOrigin;
  const velocity = _playerinfoVelocity;
  for (let i = 0; i < 3; i++) {
    origin[i] = tf[tat + PS_ORIGIN + i];
    velocity[i] = ti[tat + PS_VELOCITY + i];
  }
  // the receiver's command is never sent: their own moves stand for it
  let cmd = null;
  if (playernum + 1 !== cl.playerentity) {
    cmd = _playerinfoCmd;
    cmd.msec = 0;
    for (let i = 0; i < 3; i++) {
      cmd.angles[i] = ti[tat + PS_ANGLES + i] * (360.0 / 65536);
    }
    cmd.forwardmove = ti[tat + PS_FORWARD];
    cmd.sidemove = ti[tat + PS_SIDE];
    cmd.upmove = ti[tat + PS_UP];
    cmd.buttons = ti[tat + PS_BUTTONS];
    cmd.impulse = ti[tat + PS_IMPULSE];
  }

  clSetPlayerExt(
    playernum + 1,
    ti[tat + PS_SCALE],
    ti[tat + PS_LERPFINISH],
    ti[tat + PS_TRAILEFFECT],
    ti[tat + PS_EMITEFFECT],
    ti[tat + PS_COLORMOD],
  );

  // Store the player info for prediction and rendering; its flags are the
  // state's, which every message carries
  clSetPlayerInfo(
    playernum,
    origin,
    velocity,
    ti[tat + PS_FRAME],
    flags & PF_STATE,
    ti[tat + PS_SKIN],
    ti[tat + PS_EFFECTS],
    ti[tat + PS_WEAPONFRAME],
    msec,
    cmd,
    ti[tat + PS_MODEL],
    teleport,
    ti[tat + PS_ALPHA],
    tf,
    tat,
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
