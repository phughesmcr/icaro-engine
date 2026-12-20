// Origin: WinQuake/cl_parse.c; QW/client/cl_ents.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c; FTEQW engine/client/cl_ents.c
// Entity updates: baselines, fast updates and packet entities.

import { clEntityNum, clTranslatePlayerSkin } from "../../slots.ts";
import {
  ENTALPHA_DEFAULT,
  entAlphaEncode,
  ENTSCALE_DEFAULT,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  MAX_EDICTS,
  MAX_MODELS,
} from "../../../sim/limits.ts";
import { Entity, EntityState } from "../../../sim/entity_types.ts";
import { clLerpAddSnapshot } from "../../lerp.ts";
import { conDPrintf, conPrintf, conWarning } from "../../../console/print.ts";
import {
  msgReadAngle,
  msgReadByte,
  msgReadCoord,
  msgReadFloat,
  msgReadShort,
  msgState,
} from "../../../net/msg_read.ts";
import {
  B_ALPHA,
  B_EMITEFFECT,
  B_LARGEFRAME,
  B_LARGEMODEL,
  B_SCALE,
  MAX_PACKET_ENTITIES,
  PacketEntities,
  PE_ALPHA,
  PE_ANGLE1,
  PE_ANGLE2,
  PE_ANGLE3,
  PE_COLORMAP,
  PE_EFFECTS,
  PE_EMITEFFECT,
  PE_ENT_MASK,
  PE_EXTEND2,
  PE_EXTEND2_KNOWN,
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
  PE_TRAILEFFECT,
  PE_UPDATE_BACKUP,
  PROTOCOL_ICARO,
  PROTOCOL_VERSION,
  PS_BOX,
  U_ALPHA,
  U_ANGLE1,
  U_ANGLE2,
  U_ANGLE3,
  U_COLORMAP,
  U_EFFECTS,
  U_EXTEND1,
  U_EXTEND2,
  U_FRAME,
  U_FRAME2,
  U_LERPFINISH,
  U_LONGENTITY,
  U_MODEL,
  U_MODEL2,
  U_MOREBITS,
  U_NOLERP,
  U_ORIGIN1,
  U_ORIGIN2,
  U_ORIGIN3,
  U_SCALE,
  U_SKIN,
  U_TRANS,
} from "../../../net/protocol/protocol_defs.ts";
import { cl, clEnsureEntities, clEntities, cls } from "../../session.ts";
import { SIGNONS } from "../../../host/client_port.ts";
import { vectorCopy } from "../../../sim/mathlib.ts";
import {
  clGetEntityFrame,
  clGetServerSequence,
  clSetValidSequence,
} from "../../predict/prediction.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { clState } from "../../client_state.ts";
import { fteReadBaseline } from "../fte.ts";
import { netDiagSetInvalid } from "../../../net/diagnostics.ts";
import { clPublishEntityExt } from "./entity_ext.ts";

/**
 * A model index from the server, checked as CL_ParseUpdate checks U_MODEL's.
 * Deliberate deviation: QuakeSpasm and Ironwail don't check a baseline's
 * index (they index model_precache past its end), and QW's packet entities
 * read a byte. Here a larger one would leave `undefined` in ent.model, which
 * the renderer reads as a model.
 */
function clCheckModnum(modnum: number): void {
  if (modnum >= MAX_MODELS) {
    clientHostCalls.hostError("CL_ParseModel: bad modnum");
  }
}

/**
 * Parse a QW-style delta-compressed entity state.
 * Can delta from either a baseline or a previous packet_entity.
 * Ported from: QW/client/cl_ents.c
 *
 * Deviation: QW packs the entity number and the high bits into one short.
 * Icaro's word is the entity number (and PE_REMOVE) alone, and the bits
 * follow in one to three bytes (see PE_* in protocol.ts). The model index is a
 * short, PE_ALPHA adds an alpha byte at the end and PE_FRAME2 the frame's
 * high byte after it (Ironwail U_ALPHA and U_FRAME2). The third byte's fields
 * (PE_SCALE and on) follow those.
 * @see QW/client/cl_ents.c CL_ParseDelta
 */
function clParseDelta(
  from: EntityState,
  to: EntityState,
  word: number,
) {
  // set everything to the state we are delta'ing from
  to.copyFrom(from);

  to.number = word & PE_ENT_MASK;

  let bits = msgReadByte();
  if (bits & PE_MOREBITS) {
    // read in the high order bits
    const i = msgReadByte();
    bits |= i << 8;
    if (bits & PE_EXTEND2) {
      const extra = msgReadByte();
      if (extra & ~(PE_EXTEND2_KNOWN >> 16)) {
        clientHostCalls.hostError(
          "CL_ParseDelta: unknown bits 0x" + extra.toString(16) +
            " in the third byte of entity " + to.number,
        );
      }
      bits |= extra << 16;
    }
  }

  to.flags = bits & 0xFFFF; // PacketEntities.flags is a short; nothing reads it

  if (bits & PE_MODEL) {
    to.modelindex = msgReadShort() & 0xFFFF;
    clCheckModnum(to.modelindex);
  }

  if (bits & PE_FRAME) {
    to.frame = msgReadByte();
  }

  if (bits & PE_COLORMAP) {
    to.colormap = msgReadByte();
  }

  if (bits & PE_SKIN) {
    to.skin = msgReadByte();
  }

  if (bits & PE_EFFECTS) {
    to.effects = msgReadByte();
  }

  if (bits & PE_ORIGIN1) {
    to.origin[0] = msgReadCoord();
  }

  if (bits & PE_ANGLE1) {
    to.angles[0] = msgReadAngle();
  }

  if (bits & PE_ORIGIN2) {
    to.origin[1] = msgReadCoord();
  }

  if (bits & PE_ANGLE2) {
    to.angles[1] = msgReadAngle();
  }

  if (bits & PE_ORIGIN3) {
    to.origin[2] = msgReadCoord();
  }

  if (bits & PE_ANGLE3) {
    to.angles[2] = msgReadAngle();
  }

  // prediction info, delta'd (see PE_SOLID in protocol.ts)
  if (bits & PE_SOLID) {
    to.solid = msgReadByte();
    if (to.solid & PS_BOX) {
      for (let i = 0; i < 3; i++) {
        to.mins[i] = msgReadCoord();
      }
      for (let i = 0; i < 3; i++) {
        to.maxs[i] = msgReadCoord();
      }
    }
  }

  if (bits & PE_ALPHA) {
    to.alpha = msgReadByte();
  }

  // Ironwail cl_parse.c CL_ParseUpdate: U_FRAME2. PE_FRAME set the low
  // byte and cleared the high one.
  if (bits & PE_FRAME2) {
    to.frame = (to.frame & 0x00FF) | (msgReadByte() << 8);
  }

  // the fields of the third byte
  if (bits & PE_SCALE) {
    to.scale = msgReadByte();
  }
  if (bits & PE_LERPFINISH) {
    to.lerpFinish = msgReadShort() & 0xFFFF;
  }
  if (bits & PE_TRAILEFFECT) {
    to.trailEffect = msgReadShort() & 0xFFFF;
  }
  if (bits & PE_EMITEFFECT) {
    to.emitEffect = msgReadShort() & 0xFFFF;
  }
  if (bits & PE_PUSHSTOP) {
    to.pushStop = msgReadShort() & 0xFFFF;
  }
}

// The state a delta starts from and the one it makes, when an end of it is in a
// snapshot's arrays
const _from = new EntityState();
const _to = new EntityState();

// flushEntityPacket
//
// Read and discard all entity data in the packet (on parse error).
// Ported from: QW/client/cl_ents.c
const _flushOlde = new EntityState();
const _flushNewe = new EntityState();

/** @see QW/client/cl_ents.c FlushEntityPacket */
function flushEntityPacket() {
  conDPrintf("FlushEntityPacket\n");

  clSetValidSequence(0); // can't render a frame

  const seq = clGetServerSequence();
  clGetEntityFrame(seq).invalid = true;
  netDiagSetInvalid(cls.netcon); // QW's netgraph shows it blue

  // read it all, but ignore it
  while (true) {
    const word = msgReadShort() & 0xFFFF;
    if (msgState.msgBadRead) {
      clientHostCalls.hostEndGame("msg_badread in packetentities");
      return;
    }

    if (word === 0) {
      break; // done
    }

    if (word & PE_REMOVE) {
      continue; // a removal carries no bits
    }

    clParseDelta(_flushOlde, _flushNewe, word);
  }
}

/**
 * An svc_packetentities has just been parsed, deal with the
 * rest of the data stream.
 * Ported from: QW/client/cl_ents.c
 * @see QW/client/cl_ents.c CL_ParsePacketEntities
 */
export function clParsePacketEntities(delta: boolean) {
  // Only PROTOCOL_ICARO's handler table has packet entities
  // First entity update completes the signon process
  // (same as clParseUpdate does for NQ-style updates)
  if (cls.signon === SIGNONS - 1) {
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }

  const seq = clGetServerSequence();
  const eframe = clGetEntityFrame(seq);
  const newp = eframe.packetEntities;

  let oldpacket;
  if (delta) {
    const from = msgReadByte();
    oldpacket = from;
  } else {
    oldpacket = -1;
  }

  let full = false;
  let oldp;
  if (oldpacket !== -1) {
    let frameDiff = (seq & 255) - oldpacket;
    if (frameDiff < 0) frameDiff += 256;
    // Deviation: QW checks only the age. As FTEQW does (cl_ents.c
    // CL_ParsePacketEntities, inframes[].invalid and frameid), refuse a base
    // that was flushed, or that never arrived and so holds another sequence's
    // entities (or this one's, at age 0). flushEntityPacket clears
    // validsequence, so the next clc_move asks for a full update.
    const oldframe = clGetEntityFrame(oldpacket);
    if (
      frameDiff === 0 || frameDiff >= PE_UPDATE_BACKUP - 1 ||
      oldframe.invalid || oldframe.serverSequence === -1 ||
      (oldframe.serverSequence & 255) !== oldpacket
    ) {
      // we can't use this: too old, or not what the server deltas from
      flushEntityPacket();
      return;
    }

    clSetValidSequence(seq);
    oldp = oldframe.packetEntities;
  } else {
    // this is a full update that we can start delta compressing from now
    oldp = _emptyPacket;
    clSetValidSequence(seq);
    full = true;
  }
  eframe.invalid = false;
  eframe.serverSequence = seq;

  let oldindex = 0;
  let newindex = 0;
  newp.numEntities = 0;

  while (true) {
    const word = msgReadShort() & 0xFFFF;
    if (msgState.msgBadRead) {
      clientHostCalls.hostEndGame("msg_badread in packetentities");
      return;
    }

    if (word === 0) {
      // copy all the rest of the entities from the old packet
      while (oldindex < oldp.numEntities) {
        if (newindex >= MAX_PACKET_ENTITIES) {
          clientHostCalls.hostEndGame(
            "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
          );
          return;
        }

        newp.copy(newindex, oldp, oldindex);
        newindex++;
        oldindex++;
      }

      break;
    }

    const newnum = word & PE_ENT_MASK;
    let oldnum = oldindex >= oldp.numEntities ?
      PE_NUM_END :
      oldp.number[oldindex];

    // copy unchanged old entities that sort before this new entry
    while (newnum > oldnum) {
      if (full) {
        conPrintf("WARNING: oldcopy on full update");
        flushEntityPacket();
        return;
      }

      // copy one of the old entities over to the new packet unchanged
      if (newindex >= MAX_PACKET_ENTITIES) {
        clientHostCalls.hostEndGame(
          "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
        );
        return;
      }

      newp.copy(newindex, oldp, oldindex);
      newindex++;
      oldindex++;
      oldnum = oldindex >= oldp.numEntities ?
        PE_NUM_END :
        oldp.number[oldindex];
    }

    if (newnum < oldnum) {
      // new from baseline
      if (word & PE_REMOVE) {
        if (full) {
          clSetValidSequence(0);
          conPrintf("WARNING: U_REMOVE on full update\n");
          flushEntityPacket();
          return;
        }

        continue;
      }

      if (newindex >= MAX_PACKET_ENTITIES) {
        clientHostCalls.hostEndGame(
          "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
        );
        return;
      }

      clParseDelta(clEntityBaseline(newnum), _to, word);
      newp.store(newindex, _to);
      newindex++;
      continue;
    }

    if (newnum === oldnum) {
      // delta from previous
      if (full) {
        clSetValidSequence(0);
        conPrintf("WARNING: delta on full update");
      }

      if (word & PE_REMOVE) {
        oldindex++;
        continue;
      }

      if (newindex >= MAX_PACKET_ENTITIES) {
        clientHostCalls.hostEndGame(
          "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
        );
        return;
      }

      clParseDelta(oldp.load(oldindex, _from), _to, word);
      newp.store(newindex, _to);
      newindex++;
      oldindex++;
    }
  }

  newp.numEntities = newindex;
  // scale, think times, effects and pusher stops, for the accessors the rest
  // of the client reads them through (entity_ext.ts)
  clPublishEntityExt(newp, cl.mtime[0]);
  // sorted by number, as the delta above needs: clLinkPacketEntities looks
  // them up in the snapshots each side of the render time
  clLerpAddSnapshot(seq, cl.mtime[0]);
}

// QW's 9999 sentinel: past every entity number (PE_ENT_MASK is 32767)
const PE_NUM_END = PE_ENT_MASK + 1;

/**
 * The baseline to delta a new entity from. QW indexes cl_baselines directly;
 * clEntities grows on demand here (client.ts clEnsureEntities), so make sure
 * the slot exists. Numbers past MAX_EDICTS are a bad message.
 */
function clEntityBaseline(num: number) {
  if (num >= MAX_EDICTS) {
    clientHostCalls.hostError(
      "CL_ParsePacketEntities: entity " + num + " >= MAX_EDICTS",
    );
  }
  clEnsureEntities(num + 1);
  return clEntities[num].baseline;
}

// Empty packet for full updates (no old data)
const _emptyPacket = new PacketEntities();

// clParseUpdate
//
// Parse an entity update message from the server
// If an entities model or origin changes from frame to frame, it must be
// relinked. Other attributes can change without relinking.
const bitcounts = new Int32Array(16);

/** Reset by svc_serverinfo (C: warn_about_nehahra_protocol) */
export const clNehahra = { warn: true };

/** @see WinQuake/cl_parse.c CL_ParseUpdate */
export function clParseUpdate(bits: number): void {
  if (cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }

  if (bits & U_MOREBITS) {
    const i = msgReadByte();
    bits |= i << 8;
  }

  let num;
  if (bits & U_LONGENTITY) {
    num = msgReadShort();
  } else {
    num = msgReadByte();
  }

  const ent = clEntityNum(num);

  for (let i = 0; i < 16; i++) {
    if (bits & (1 << i)) {
      bitcounts[i]++;
    }
  }

  let forcelink;
  if (ent.msgtime !== cl.mtime[1]) {
    forcelink = true; // no previous frame to lerp from
  } else {
    forcelink = false;
  }

  //johnfitz -- lerping
  if (ent.msgtime + 0.2 < cl.mtime[0]) { //more than 0.2 seconds since the last message (most entities think every 0.1 sec)
    ent.lerpflags |= LERP_RESETANIM; //if we missed a think, we'd be lerping from the wrong frame
  }
  //johnfitz

  ent.msgtime = cl.mtime[0];

  let modnum;
  if (bits & U_MODEL) {
    modnum = msgReadByte();
    if (modnum >= MAX_MODELS) {
      clientHostCalls.hostError("CL_ParseModel: bad modnum");
    }
  } else {
    modnum = ent.baseline.modelindex;
  }

  const model = cl.modelPrecache[modnum];
  if (model !== ent.model) {
    ent.model = model;
    // automatic animation (torches, etc) can be either all together
    // or randomized
    if (model != null) {
      if (model.synctype === 1) { // ST_RAND
        ent.syncbase = (Math.random() * 0x7fff | 0) / 0x7fff;
      } else {
        ent.syncbase = 0.0;
      }
    } else {
      forcelink = true; // hack to make null model players work
    }

    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }

    ent.lerpflags |= LERP_RESETANIM; //johnfitz -- don't lerp animation across model changes
  }

  if (bits & U_FRAME) {
    ent.frame = msgReadByte();
  } else {
    ent.frame = ent.baseline.frame;
  }

  let i;
  if (bits & U_COLORMAP) {
    i = msgReadByte();
  } else {
    i = ent.baseline.colormap;
  }
  if (i === 0) {
    ent.colormap = 0; // vid.colormap
  } else {
    // Deviation: id's C (and Ironwail) Sys_Error here, which in the browser
    // replaces the page. Bad server data drops to the console instead,
    // including the -1 of a read past the end, which C lets through.
    if (i < 0 || i > cl.maxclients) {
      clientHostCalls.hostError(
        "CL_ParseUpdate: colormap " + i + " >= cl.maxclients (entity " + num +
          ")",
      );
    }

    ent.colormap = i;
  }

  let skin;
  if (bits & U_SKIN) {
    skin = msgReadByte();
  } else {
    skin = ent.baseline.skin;
  }
  if (skin !== ent.skinnum) {
    ent.skinnum = skin;
    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }
  }

  if (bits & U_EFFECTS) {
    ent.effects = msgReadByte();
  } else {
    ent.effects = ent.baseline.effects;
  }

  // NetQuake 15 has no U_ALPHA (Fitz/Ironwail): keep the baseline's
  ent.alpha = ent.baseline.alpha;
  ent.scale = ent.baseline.scale; // nor U_SCALE (QuakeSpasm cl_parse.c)

  // shift the known values for interpolation
  vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
  vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);

  if (bits & U_ORIGIN1) {
    ent.msgOrigins[0][0] = msgReadCoord();
  } else {
    ent.msgOrigins[0][0] = ent.baseline.origin[0];
  }
  if (bits & U_ANGLE1) {
    ent.msgAngles[0][0] = msgReadAngle();
  } else {
    ent.msgAngles[0][0] = ent.baseline.angles[0];
  }

  if (bits & U_ORIGIN2) {
    ent.msgOrigins[0][1] = msgReadCoord();
  } else {
    ent.msgOrigins[0][1] = ent.baseline.origin[1];
  }
  if (bits & U_ANGLE2) {
    ent.msgAngles[0][1] = msgReadAngle();
  } else {
    ent.msgAngles[0][1] = ent.baseline.angles[1];
  }

  if (bits & U_ORIGIN3) {
    ent.msgOrigins[0][2] = msgReadCoord();
  } else {
    ent.msgOrigins[0][2] = ent.baseline.origin[2];
  }
  if (bits & U_ANGLE3) {
    ent.msgAngles[0][2] = msgReadAngle();
  } else {
    ent.msgAngles[0][2] = ent.baseline.angles[2];
  }

  // U_NOLERP is QS's U_STEP: the server sends it for MOVETYPE_STEP
  if (bits & U_NOLERP) {
    ent.lerpflags |= LERP_MOVESTEP; //johnfitz -- lerping for movetype_step entities
    ent.forcelink = true;
  } else {
    ent.lerpflags &= ~LERP_MOVESTEP;
  }

  // A protocol 15 stream that sets bit 15 is Nehahra's: floats for the
  // transparency follow (QuakeSpasm and Ironwail CL_ParseUpdate)
  if (cl.protocol === PROTOCOL_VERSION && (bits & U_TRANS) !== 0) {
    if (clNehahra.warn) {
      conWarning("nonstandard update bit, assuming Nehahra protocol\n");
      clNehahra.warn = false;
    }
    const a = msgReadFloat();
    const b = msgReadFloat(); // alpha
    if (a === 2) msgReadFloat(); // fullbright, which QuakeSpasm drops too
    ent.alpha = entAlphaEncode(b);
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

/**
 * Ironwail's CL_ParseUpdate under PROTOCOL_FITZQUAKE and PROTOCOL_RMQ: the
 * U_EXTEND1 and U_EXTEND2 bytes, and alpha, scale, a second frame and model
 * byte and the lerp finish time after the angles. The model is looked up
 * after U_MODEL2, as in Ironwail. Not ported: ST_FRAMETIME (types.ts has
 * no such synctype).
 */
export function clParseUpdateFitz(bits: number) {
  if (cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }

  if (bits & U_MOREBITS) {
    bits |= msgReadByte() << 8;
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & U_EXTEND1) {
    bits |= msgReadByte() << 16;
  }
  if (bits & U_EXTEND2) {
    bits |= msgReadByte() << 24;
  }
  //johnfitz

  let num;
  if (bits & U_LONGENTITY) {
    num = msgReadShort();
  } else {
    num = msgReadByte();
  }

  const ent = clEntityNum(num);

  for (let i = 0; i < 16; i++) {
    if (bits & (1 << i)) {
      bitcounts[i]++;
    }
  }

  let forcelink;
  if (ent.msgtime !== cl.mtime[1]) {
    forcelink = true; // no previous frame to lerp from
  } else {
    forcelink = false;
  }

  //johnfitz -- lerping
  if (ent.msgtime + 0.2 < cl.mtime[0]) { //more than 0.2 seconds since the last message (most entities think every 0.1 sec)
    ent.lerpflags |= LERP_RESETANIM; //if we missed a think, we'd be lerping from the wrong frame
  }
  //johnfitz

  ent.msgtime = cl.mtime[0];

  let modnum;
  if (bits & U_MODEL) {
    modnum = msgReadByte();
  } else {
    modnum = ent.baseline.modelindex;
  }

  if (bits & U_FRAME) {
    ent.frame = msgReadByte();
  } else {
    ent.frame = ent.baseline.frame;
  }

  let i;
  if (bits & U_COLORMAP) {
    i = msgReadByte();
  } else {
    i = ent.baseline.colormap;
  }
  if (i === 0) {
    ent.colormap = 0; // vid.colormap
  } else {
    // Deviation: Sys_Error in C (see CL_ParseUpdate)
    if (i < 0 || i > cl.maxclients) {
      clientHostCalls.hostError(
        "CL_ParseUpdate: colormap " + i + " >= cl.maxclients (entity " + num +
          ")",
      );
    }

    ent.colormap = i;
  }

  let skin;
  if (bits & U_SKIN) {
    skin = msgReadByte();
  } else {
    skin = ent.baseline.skin;
  }
  if (skin !== ent.skinnum) {
    ent.skinnum = skin;
    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }
  }

  if (bits & U_EFFECTS) {
    ent.effects = msgReadByte();
  } else {
    ent.effects = ent.baseline.effects;
  }

  // shift the known values for interpolation
  vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
  vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);

  if (bits & U_ORIGIN1) {
    ent.msgOrigins[0][0] = msgReadCoord();
  } else {
    ent.msgOrigins[0][0] = ent.baseline.origin[0];
  }
  if (bits & U_ANGLE1) {
    ent.msgAngles[0][0] = msgReadAngle();
  } else {
    ent.msgAngles[0][0] = ent.baseline.angles[0];
  }

  if (bits & U_ORIGIN2) {
    ent.msgOrigins[0][1] = msgReadCoord();
  } else {
    ent.msgOrigins[0][1] = ent.baseline.origin[1];
  }
  if (bits & U_ANGLE2) {
    ent.msgAngles[0][1] = msgReadAngle();
  } else {
    ent.msgAngles[0][1] = ent.baseline.angles[1];
  }

  if (bits & U_ORIGIN3) {
    ent.msgOrigins[0][2] = msgReadCoord();
  } else {
    ent.msgOrigins[0][2] = ent.baseline.origin[2];
  }
  if (bits & U_ANGLE3) {
    ent.msgAngles[0][2] = msgReadAngle();
  } else {
    ent.msgAngles[0][2] = ent.baseline.angles[2];
  }

  //johnfitz -- lerping for movetype_step entities
  if (bits & U_NOLERP) {
    ent.lerpflags |= LERP_MOVESTEP;
    ent.forcelink = true;
  } else {
    ent.lerpflags &= ~LERP_MOVESTEP;
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & U_ALPHA) {
    ent.alpha = msgReadByte();
  } else {
    ent.alpha = ent.baseline.alpha;
  }
  if (bits & U_SCALE) {
    ent.scale = msgReadByte();
  } else {
    ent.scale = ent.baseline.scale;
  }
  if (bits & U_FRAME2) {
    ent.frame = (ent.frame & 0x00FF) | (msgReadByte() << 8);
  }
  if (bits & U_MODEL2) {
    modnum = (modnum & 0x00FF) | (msgReadByte() << 8);
  }
  if (bits & U_LERPFINISH) {
    ent.lerpfinish = ent.msgtime + msgReadByte() / 255;
    ent.lerpflags |= LERP_FINISH;
  } else {
    ent.lerpflags &= ~LERP_FINISH;
  }
  //johnfitz

  // Deviation: Ironwail checks only the U_MODEL byte; the check moves here
  // so it covers U_MODEL2 too
  if (modnum >= MAX_MODELS) {
    clientHostCalls.hostError("CL_ParseModel: bad modnum");
  }

  //johnfitz -- moved here from above
  const model = cl.modelPrecache[modnum];
  if (model !== ent.model) {
    ent.model = model;
    // automatic animation (torches, etc) can be either all together
    // or randomized
    if (model != null) {
      if (model.synctype === 1) { // ST_RAND
        ent.syncbase = (Math.random() * 0x7fff | 0) / 0x7fff;
      } else {
        ent.syncbase = 0.0;
      }
    } else {
      forcelink = true; // hack to make null model players work
    }
    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }

    ent.lerpflags |= LERP_RESETANIM; //johnfitz -- don't lerp animation across model changes
  }
  //johnfitz

  if (forcelink) {
    // didn't have an update last message
    vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
    vectorCopy(ent.msgOrigins[0], ent.origin);
    vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);
    vectorCopy(ent.msgAngles[0], ent.angles);
    ent.forcelink = true;
  }
}

// The message layouts: Ironwail's version argument (1 for id's messages, 2
// for FitzQuake's svc_spawnbaseline2 and friends), and Icaro's own.
/** id's layouts (NetQuake 15) */
export const VERSION_NETQUAKE = 1;
/** FitzQuake's svc_spawnbaseline2, svc_spawnstatic2, svc_spawnstaticsound2 */
export const VERSION_FITZ = 2;
/** PROTOCOL_ICARO's clientdata layout (protocol.ts). Not in C. */
export const VERSION_ICARO = 3;
/** FTE's baselines, which are entity deltas (Quakespasm-Spiked's version 6) */
export const VERSION_FTE = 6;

/**
 * Ironwail added the version argument. Version 2 (FitzQuake) starts with a
 * byte of B_* bits; id's layout has none. B_SCALE
 * (QuakeSpasm) is valid only in 999 streams with PRFL_EDICTSCALE, but like
 * QuakeSpasm and QSS the byte is read whenever the bit is set.
 * @see WinQuake/cl_parse.c CL_ParseBaseline
 */
export function clParseBaseline(ent: Entity, version: number): void {
  if (version === VERSION_FTE) {
    const state = fteReadBaseline();
    clCheckModnum(state.modelindex);
    ent.baseline.copyFrom(state);
    ent.emiteffectnum = state.emitEffect;
    return;
  }
  let bits = 0;
  if (version === VERSION_FITZ) {
    bits = msgReadByte();
  }
  ent.baseline.modelindex = (bits & B_LARGEMODEL) !== 0 ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();
  clCheckModnum(ent.baseline.modelindex);
  ent.baseline.frame = (bits & B_LARGEFRAME) !== 0 ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();
  ent.baseline.colormap = msgReadByte();
  ent.baseline.skin = msgReadByte();
  for (let i = 0; i < 3; i++) {
    ent.baseline.origin[i] = msgReadCoord();
    ent.baseline.angles[i] = msgReadAngle();
  }

  ent.baseline.alpha = (bits & B_ALPHA) !== 0 ?
    msgReadByte() :
    ENTALPHA_DEFAULT;
  ent.baseline.scale = (bits & B_SCALE) !== 0 ?
    msgReadByte() :
    ENTSCALE_DEFAULT;
  // Icaro's own bit: a static's emit effect. 15, 666 and 999 never set it.
  ent.emiteffectnum = cl.protocol === PROTOCOL_ICARO &&
      (bits & B_EMITEFFECT) !== 0 ?
    msgReadShort() & 0x3fff :
    0;
  // what a packet entity delta starts from (the server's Edict.reset)
  ent.baseline.lerpFinish = 0;
  ent.baseline.trailEffect = 0;
  ent.baseline.emitEffect = 0;
  ent.baseline.pushStop = 0;
}
