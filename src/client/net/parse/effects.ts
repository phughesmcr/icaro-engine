// Origin: WinQuake/cl_parse.c; WinQuake/r_part.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c; Quakespasm-Spiked Quake/r_part.c; FTEQW engine/client/cl_parse.c
// Sounds, particle effects, static entities and static sounds.

import { LERP_RESETANIM, MAX_EDICTS, MAX_SOUNDS } from "../../../sim/limits.ts";
import { Entity } from "../../../sim/entity_types.ts";
import { EF_ADDITIVE } from "../../../sim/model/types.ts";
import { conDPrintf, conPrintf } from "../../../console/print.ts";
import {
  msgReadByte,
  msgReadChar,
  msgReadCoord,
  msgReadShort,
} from "../../../net/msg_read.ts";
import {
  DEFAULT_SOUND_PACKET_ATTENUATION,
  DEFAULT_SOUND_PACKET_VOLUME,
  PEXT2_REPLACEMENTDELTAS,
  PROTOCOL_ICARO,
  SND_ATTENUATION,
  SND_FTE_MOREFLAGS,
  SND_LARGEENTITY,
  SND_LARGESOUND,
  SND_VOLUME,
} from "../../../net/protocol/protocol_defs.ts";
import { cl, clStaticEntities } from "../../session.ts";
import { vectorCopy } from "../../../sim/mathlib.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { clientEffects } from "../../effect_calls.ts";
import { clParticles } from "../../frame.ts";
import { clState } from "../../client_state.ts";
import { clFte, fteReadUInt64, fteSkipSoundExtras } from "../fte.ts";
import { rAddEfrags } from "../../../render/frontend/efrags.ts";
import { cl_shownet } from "../../cvars.ts";
import {
  sLocalSound,
  sStartSound,
  sStaticSound,
} from "../../../audio/output.ts";
import { clParseBaseline, VERSION_NETQUAKE } from "./entities.ts";

/** @see WinQuake/cl_parse.c CL_ParseStartSoundPacket */
export function clParseStartSoundPacket(): void {
  const pos = _soundPos;

  const fieldMask = msgReadByte();
  // Quakespasm-Spiked reads these under any protocol; here only a stream with
  // FTE extensions sets the bits
  const more = clFte.pext2 !== 0 && (fieldMask & SND_FTE_MOREFLAGS) !== 0 ?
    fteReadUInt64() :
    0;

  let volume;
  if (fieldMask & SND_VOLUME) {
    volume = msgReadByte();
  } else {
    volume = DEFAULT_SOUND_PACKET_VOLUME;
  }

  let attenuation;
  if (fieldMask & SND_ATTENUATION) {
    attenuation = msgReadByte() / 64.0;
  } else {
    attenuation = DEFAULT_SOUND_PACKET_ATTENUATION;
  }
  if ((clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0) {
    fteSkipSoundExtras(fieldMask, more);
  }

  // Ironwail cl_parse.c: large entity / large sound flags
  let ent, ch;
  if (fieldMask & SND_LARGEENTITY) {
    ent = msgReadShort() & 0xFFFF;
    ch = msgReadByte();
  } else {
    const channel = msgReadShort() & 0xFFFF;
    ent = channel >> 3;
    ch = channel & 7;
  }

  let soundNum;
  if (fieldMask & SND_LARGESOUND) {
    soundNum = msgReadShort() & 0xFFFF;
  } else {
    soundNum = msgReadByte();
  }

  if (ent >= MAX_EDICTS) {
    clientHostCalls.hostError("CL_ParseStartSoundPacket: ent = %i", ent);
  }

  for (let i = 0; i < 3; i++) {
    pos[i] = msgReadCoord();
  }

  // null without audio output (sPrecacheSound): sStartSound skips it, as C does
  const sfx = cl.soundPrecache[soundNum] ?? null;

  // Debug: log parsed sound packet
  if (sfx !== null && cl_shownet.value >= 2) {
    conPrintf(
      "svc_sound: %s (num=%d ent=%d ch=%d)\n",
      sfx.name,
      soundNum,
      ent,
      ch,
    );
  }

  // CSQC_Event_Sound; its flags are the mask without its low byte
  const hook = clState.csqcEventSound;
  if (
    sfx !== null && hook !== null &&
    hook(ent, ch, sfx.name, volume, attenuation, pos, fieldMask >> 8)
  ) return;

  sStartSound(ent, ch, sfx, pos, volume / 255.0, attenuation);
}

// clParseLocalSound - for 2021 rerelease
//
// Ported from Ironwail's cl_parse.c.
/** @see QuakeSpasm Quake/cl_parse.c CL_ParseLocalSound */
export function clParseLocalSound(): void {
  const fieldMask = msgReadByte();
  const soundNum = (fieldMask & SND_LARGESOUND) ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();

  // null without audio output (sPrecacheSound), or never in the sound list,
  // where C dereferences it
  const sfx = cl.soundPrecache[soundNum] ?? null;
  if (sfx !== null) sLocalSound(sfx.name);
}

// Reusable vectors for per-frame parsing (avoid per-call allocations)
const _soundPos = new Float32Array(3);
const _staticSoundOrg = new Float32Array(3);

// r_part.c R_ParseParticleEffect, client-side since the Renderer port: the
// client reads the message and hands the effect to the renderer. Every read
// runs with no renderer too, so the message stays in step. Module scratch
// replaces the two Float32Arrays that were allocated per call (Golden Rule #4).
const _ppeOrg = new Float32Array(3);
const _ppeDir = new Float32Array(3);

export function clParseParticleEffect() {
  for (let i = 0; i < 3; i++) {
    _ppeOrg[i] = msgReadCoord();
  }
  for (let i = 0; i < 3; i++) {
    _ppeDir[i] = msgReadChar() * (1.0 / 16);
  }

  const msgcount = msgReadByte();
  const color = msgReadByte();

  // QSS r_part.c R_ParseParticleEffect: a loaded effect takes id's place
  const world = cl.worldmodel;
  if (msgcount === 255) {
    if (
      clientEffects.pscriptRunEffect(
        world,
        "te_explosion",
        _ppeOrg,
        _ppeDir,
        1,
        cl.time,
      )
    ) return;
  } else if (
    clientEffects.pscriptRunParticle(
      world,
      _ppeOrg,
      _ppeDir,
      color,
      msgcount,
      cl.time,
    )
  ) return;
  const count = msgcount === 255 ? 1024 : msgcount;
  clParticles.runParticleEffect(_ppeOrg, _ppeDir, color, count);
}

/** @see WinQuake/cl_parse.c CL_ParseStatic */
export function clParseStatic(version: number): void { // Ironwail added the argument
  // No cap: QuakeSpasm-Spiked and FTEQW grow the list (cl_parse.c
  // CL_ParseStatic), where id's and Ironwail's stop at MAX_STATIC_ENTITIES
  const i = cl.numStatics;
  if (i === clStaticEntities.length) clStaticEntities.push(new Entity());
  const ent = clStaticEntities[i];
  cl.numStatics++;
  ent.emiteffectnum = 0; // an FTE or Icaro baseline sets it
  clParseBaseline(ent, version);

  // copy it to the current state
  ent.model = cl.modelPrecache[ent.baseline.modelindex] ?? null;
  ent.lerpflags |= LERP_RESETANIM; //johnfitz -- lerping
  ent.frame = ent.baseline.frame;
  ent.colormap = 0; // vid.colormap
  ent.skinnum = ent.baseline.skin;
  ent.effects = ent.baseline.effects;
  ent.additive = cl.protocol === PROTOCOL_ICARO &&
    (ent.baseline.effects & EF_ADDITIVE) !== 0;
  ent.alpha = ent.baseline.alpha; //johnfitz -- alpha (Ironwail cl_parse.c)
  ent.scale = ent.baseline.scale; // QuakeSpasm cl_parse.c
  ent.colormod = ent.baseline.colormod; // PE_COLORMOD (svc_icaro_static)

  vectorCopy(ent.baseline.origin, ent.origin);
  vectorCopy(ent.baseline.angles, ent.angles);
  rAddEfrags(ent);
}

/** @see WinQuake/cl_parse.c CL_ParseStaticSound */
export function clParseStaticSound(version: number): void { // Ironwail added the argument
  const org = _staticSoundOrg;
  for (let i = 0; i < 3; i++) {
    org[i] = msgReadCoord();
  }
  // a short under svc_spawnstaticsound2 (MAX_SOUNDS 2048)
  const soundNum = version === VERSION_NETQUAKE ?
    msgReadByte() :
    (msgReadShort() & 0xFFFF);
  const vol = msgReadByte();
  const atten = msgReadByte();

  // As FTEQW: the short can name a slot past MAX_SOUNDS, which Ironwail reads
  // out of bounds and Icaro read as undefined, so sLoadSound threw
  if (soundNum >= MAX_SOUNDS) {
    conDPrintf("CL_ParseStaticSound: sound_num %d out of range\n", soundNum);
    return;
  }

  sStaticSound(cl.soundPrecache[soundNum], org, vol, atten);
}
