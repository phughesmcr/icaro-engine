// Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/server/pr_cmds.c
/**
 * The server's `te_*` builtins, besides rain and snow (particles.ts): the
 * temporary entities a mod shows without writing the message itself, sent as
 * `multicast` sends. The client draws each code (games/shared/temp_entities.ts).
 *
 * Quakespasm-Spiked sends id's codes for #418-431, the quad effects and
 * `te_plasmaburn`, and so does this. Its `te_spark`, `te_smallflash`,
 * `te_customflash`, `te_bloodshower`, `te_explosionrgb` and `te_particlecube`
 * are stubs, so those are FTEQW's, with DarkPlaces' codes.
 *
 * @module
 */

import {
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteShort,
} from "../../net/msg_write.ts";
import {
  svc_temp_entity,
  TE_BEAM,
  TE_EXPLOSION,
  TE_EXPLOSION2,
  TE_GUNSHOT,
  TE_KNIGHTSPIKE,
  TE_LAVASPLASH,
  TE_LIGHTNING1,
  TE_LIGHTNING2,
  TE_LIGHTNING3,
  TE_SPIKE,
  TE_SUPERSPIKE,
  TE_TAREXPLOSION,
  TE_TELEPORT,
  TE_WIZSPIKE,
  TEDP_BLOODSHOWER,
  TEDP_CUSTOMFLASH,
  TEDP_EXPLOSIONRGB,
  TEDP_PARTICLECUBE,
  TEDP_SMALLFLASH,
  TEDP_SPARK,
} from "../../net/protocol/protocol_defs.ts";
import { EF_MUZZLEFLASH } from "../../sim/model/types.ts";
import { vec3Origin } from "../../sim/mathlib.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_PARM6,
} from "../../vm/opcodes.ts";
import { prGlobalEdict, prGlobalEdictNum } from "../../vm/edict_mem.ts";
import { prGlobalFloat, prGlobalVector } from "../../vm/progs.ts";
import type { SizeBuf } from "../../net/sizebuf.ts";
import { svStartParticle } from "../messages.ts";
import { svMulticastBuffer } from "../state.ts";
import { MULTICAST_PHS_U, MULTICAST_PVS_U, svMulticast } from "./write.ts";

// Starts a temp entity in the multicast buffer
function begin(type: number): SizeBuf {
  const msg = svMulticastBuffer();
  msgWriteByte(msg, svc_temp_entity);
  msgWriteByte(msg, type);
  return msg;
}

function coords(msg: SizeBuf, ofs: number): void {
  const v = prGlobalVector(ofs);
  for (let i = 0; i < 3; i++) msgWriteCoord(msg, v[i]);
}

function byteOf(f: number, min = 0): number {
  return Math.min(255, Math.max(min, f | 0));
}

// a type and an origin, to whoever the origin is in the PVS or PHS of
function point(type: number, to: number): () => void {
  return () => {
    coords(begin(type), OFS_PARM0);
    svMulticast(prGlobalVector(OFS_PARM0), to);
  };
}

export const pfTeSpike = point(TE_SPIKE, MULTICAST_PVS_U);
export const pfTeSuperspike = point(TE_SUPERSPIKE, MULTICAST_PVS_U);
export const pfTeGunshot = point(TE_GUNSHOT, MULTICAST_PVS_U);
export const pfTeExplosion = point(TE_EXPLOSION, MULTICAST_PHS_U);
export const pfTeTarexplosion = point(TE_TAREXPLOSION, MULTICAST_PHS_U);
export const pfTeWizspike = point(TE_WIZSPIKE, MULTICAST_PHS_U);
export const pfTeKnightspike = point(TE_KNIGHTSPIKE, MULTICAST_PHS_U);
export const pfTeLavasplash = point(TE_LAVASPLASH, MULTICAST_PHS_U);
export const pfTeTeleport = point(TE_TELEPORT, MULTICAST_PHS_U);
export const pfTeSmallflash = point(TEDP_SMALLFLASH, MULTICAST_PVS_U);

/**
 * te_explosion2 (org, color, colorlength). Deviation: Quakespasm-Spiked takes
 * the length from the colour's parameter.
 */
export function pfTeExplosion2(): void {
  const msg = begin(TE_EXPLOSION2);
  coords(msg, OFS_PARM0);
  msgWriteByte(msg, byteOf(prGlobalFloat(OFS_PARM1)));
  msgWriteByte(msg, byteOf(prGlobalFloat(OFS_PARM2)));
  svMulticast(prGlobalVector(OFS_PARM0), MULTICAST_PHS_U);
}

// (entity, start, end)
function beam(type: number): () => void {
  return () => {
    const msg = begin(type);
    msgWriteShort(msg, prGlobalEdictNum(OFS_PARM0));
    coords(msg, OFS_PARM1);
    coords(msg, OFS_PARM2);
    svMulticast(prGlobalVector(OFS_PARM1), MULTICAST_PHS_U);
  };
}

export const pfTeLightning1 = beam(TE_LIGHTNING1);
export const pfTeLightning2 = beam(TE_LIGHTNING2);
export const pfTeLightning3 = beam(TE_LIGHTNING3);
export const pfTeBeam = beam(TE_BEAM);

/** te_blood (org, dir, count) */
export function pfTeBlood(): void {
  svStartParticle(
    prGlobalVector(OFS_PARM0),
    prGlobalVector(OFS_PARM1),
    73,
    prGlobalFloat(OFS_PARM2),
  );
}

/** te_bloodqw (org, count) */
export function pfTeBloodqw(): void {
  svStartParticle(
    prGlobalVector(OFS_PARM0),
    vec3Origin,
    73,
    prGlobalFloat(OFS_PARM1) * 20,
  );
}

const down = new Float32Array([0, 0, -100]);

/** te_lightningblood (org) */
export function pfTeLightningblood(): void {
  svStartParticle(prGlobalVector(OFS_PARM0), down, 20, 225);
}

/** te_muzzleflash (ent) */
export function pfTeMuzzleflash(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  ent.v.effects = (ent.v.effects | 0) | EF_MUZZLEFLASH;
}

/** te_spark (org, vel, howmany) */
export function pfTeSpark(): void {
  const count = prGlobalFloat(OFS_PARM2);
  if (count < 1) return;
  const msg = begin(TEDP_SPARK);
  coords(msg, OFS_PARM0);
  const vel = prGlobalVector(OFS_PARM1);
  for (let i = 0; i < 3; i++) {
    msgWriteChar(msg, Math.min(127, Math.max(-128, vel[i] | 0)));
  }
  msgWriteByte(msg, byteOf(count));
  svMulticast(prGlobalVector(OFS_PARM0), MULTICAST_PVS_U);
}

/** te_customflash (org, radius, lifetime, color) */
export function pfTeCustomflash(): void {
  const radius = prGlobalFloat(OFS_PARM1);
  const lifetime = prGlobalFloat(OFS_PARM2);
  if (radius <= 0 || lifetime < 1 / 256) return;
  const msg = begin(TEDP_CUSTOMFLASH);
  coords(msg, OFS_PARM0);
  msgWriteByte(msg, byteOf(radius / 8 - 1));
  msgWriteByte(msg, byteOf(lifetime * 256 - 1));
  const color = prGlobalVector(OFS_PARM3);
  for (let i = 0; i < 3; i++) msgWriteByte(msg, byteOf(color[i] * 255));
  svMulticast(prGlobalVector(OFS_PARM0), MULTICAST_PVS_U);
}

// The last three are read and not drawn by the client, as Quakespasm-Spiked
// draws them only with scripted particles.

/**
 * te_explosionrgb (org, color). Deviation: FTEQW takes the colour from the
 * origin's parameter.
 */
export function pfTeExplosionrgb(): void {
  const msg = begin(TEDP_EXPLOSIONRGB);
  coords(msg, OFS_PARM0);
  const color = prGlobalVector(OFS_PARM1);
  for (let i = 0; i < 3; i++) msgWriteByte(msg, byteOf(color[i] * 255));
  svMulticast(prGlobalVector(OFS_PARM0), MULTICAST_PVS_U);
}

/** te_bloodshower (mincorner, maxcorner, explosionspeed, howmany) */
export function pfTeBloodshower(): void {
  const msg = begin(TEDP_BLOODSHOWER);
  coords(msg, OFS_PARM0);
  coords(msg, OFS_PARM1);
  msgWriteCoord(msg, prGlobalFloat(OFS_PARM2));
  msgWriteShort(
    msg,
    Math.min(65535, Math.max(0, prGlobalFloat(OFS_PARM3) | 0)),
  );
  svMulticast(prGlobalVector(OFS_PARM0), MULTICAST_PVS_U);
}

/**
 * te_particlecube (mincorner, maxcorner, vel, howmany, color, gravityflag,
 * randomveljitter)
 */
export function pfTeParticlecube(): void {
  const msg = begin(TEDP_PARTICLECUBE);
  coords(msg, OFS_PARM0);
  coords(msg, OFS_PARM1);
  coords(msg, OFS_PARM2);
  msgWriteShort(
    msg,
    Math.min(65535, Math.max(0, prGlobalFloat(OFS_PARM3) | 0)),
  );
  msgWriteByte(msg, byteOf(prGlobalFloat(OFS_PARM4)));
  msgWriteByte(msg, (prGlobalFloat(OFS_PARM5) | 0) !== 0 ? 1 : 0);
  msgWriteCoord(msg, prGlobalFloat(OFS_PARM6));
  svMulticast(prGlobalVector(OFS_PARM0), MULTICAST_PVS_U);
}
