// Origin: WinQuake/cl_tent.c; Quakespasm-Spiked Quake/cl_tent.c
// client side temporary entities

import { conPrintf } from "../../core/common/common.ts";
import { hostError } from "../../core/host/host.ts";
import {
  msgReadByte,
  msgReadChar,
  msgReadCoord,
  msgReadShort,
  msgReadString,
} from "../../core/common/common.ts";
import {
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
  TEDP_BLOOD,
  TEDP_BLOODSHOWER,
  TEDP_CUSTOMFLASH,
  TEDP_EXPLOSIONQUAD,
  TEDP_EXPLOSIONRGB,
  TEDP_FLAMEJET,
  TEDP_GUNSHOTQUAD,
  TEDP_PARTICLECUBE,
  TEDP_PARTICLERAIN,
  TEDP_PARTICLESNOW,
  TEDP_PLASMABURN,
  TEDP_SMALLFLASH,
  TEDP_SPARK,
  TEDP_SPIKEQUAD,
  TEDP_SUPERSPIKEQUAD,
  TEFTE_EXPLOSION_SPRITE,
  TEFTE_GUNSHOT_COUNT,
  TENEH_EXPLOSION3,
  TENEH_LIGHTNING4,
} from "./protocol.ts";
import {
  cl,
  clBeams,
  clEntities,
  clTempEntities,
  clVisedicts,
  MAX_BEAMS,
  MAX_TEMP_ENTITIES,
} from "../../core/client/client.ts";
import { MAX_VISEDICTS } from "../../core/common/engine_defs.ts";
import { clAllocDlight } from "../../core/client/cl_slots.ts";
import {
  pscriptBeamImpact,
  pscriptRunEffect,
  pscriptTrail,
} from "../../core/client/part_script.ts";
import {
  M_PI,
  vec3Origin,
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
} from "../../core/common/mathlib.ts";
import { sPrecacheSound, sStartSound } from "../../core/sound/snd_dma.ts";
import { clParticles } from "../../core/client/cl_frame.ts";
import { clState } from "../../core/client/cl_state.ts";
import { modForName } from "../../core/model/model.ts";
import type { Model } from "../../core/model/mod_types.ts";
import type { Sfx } from "../../core/sound/sound.ts";
import type { TempEntities } from "../../core/game/game_module.ts";

/** @see WinQuake/cl_tent.c num_temp_entities */
let numTempEntities = 0;

/** @see WinQuake/cl_tent.c cl_sfx_wizhit */
let clSfxWizhit: Sfx | null = null;
/** @see WinQuake/cl_tent.c cl_sfx_knighthit */
let clSfxKnighthit: Sfx | null = null;
/** @see WinQuake/cl_tent.c cl_sfx_tink1 */
let clSfxTink1: Sfx | null = null;
/** @see WinQuake/cl_tent.c cl_sfx_ric1 */
let clSfxRic1: Sfx | null = null;
/** @see WinQuake/cl_tent.c cl_sfx_ric2 */
let clSfxRic2: Sfx | null = null;
/** @see WinQuake/cl_tent.c cl_sfx_ric3 */
let clSfxRic3: Sfx | null = null;
/** @see WinQuake/cl_tent.c cl_sfx_r_exp3 */
let clSfxRExp3: Sfx | null = null;

/** @see WinQuake/cl_tent.c CL_InitTEnts */
export function clInitTEnts(): void {
  clSfxWizhit = sPrecacheSound("wizard/hit.wav");
  clSfxKnighthit = sPrecacheSound("hknight/hit.wav");
  clSfxTink1 = sPrecacheSound("weapons/tink1.wav");
  clSfxRic1 = sPrecacheSound("weapons/ric1.wav");
  clSfxRic2 = sPrecacheSound("weapons/ric2.wav");
  clSfxRic3 = sPrecacheSound("weapons/ric3.wav");
  clSfxRExp3 = sPrecacheSound("weapons/r_exp3.wav");
}

/** @see WinQuake/cl_tent.c CL_ParseBeam */
function clParseBeam(
  m: Model | null,
  trailName: string,
  impactName: string,
) {
  const start = new Float32Array(3);
  const end = new Float32Array(3);

  const ent = msgReadShort();

  start[0] = msgReadCoord();
  start[1] = msgReadCoord();
  start[2] = msgReadCoord();

  end[0] = msgReadCoord();
  end[1] = msgReadCoord();
  end[2] = msgReadCoord();

  // cl_tent.c CL_ParseBeam: b->endtime = cl.time + 0.2. Prediction runs
  // on its own clock and leaves cl.time alone, so the C timing works.
  const beamTime = cl.time;

  pscriptBeamImpact(cl.worldmodel, impactName, start, end, cl.time);

  // override any beam with the same entity
  for (let i = 0; i < MAX_BEAMS; i++) {
    const b = clBeams[i];
    if (b.entity === ent) {
      b.entity = ent;
      b.model = m;
      b.trailName = trailName;
      b.endtime = beamTime + 0.2;
      vectorCopy(start, b.start);
      vectorCopy(end, b.end);
      return;
    }
  }

  // find a free beam (fix Golden Rule #2: use explicit null check)
  for (let i = 0; i < MAX_BEAMS; i++) {
    const b = clBeams[i];
    if (b.model == null || b.endtime < beamTime) {
      b.entity = ent;
      b.model = m;
      b.trailName = trailName;
      b.endtime = beamTime + 0.2;
      vectorCopy(start, b.start);
      vectorCopy(end, b.end);
      return;
    }
  }

  conPrintf("beam list overflow!\n");
}

const _mins = new Float32Array(3);
const _maxs = new Float32Array(3);
const _dir = new Float32Array(3);

function clReadCoords(out: Float32Array) {
  for (let i = 0; i < 3; i++) out[i] = msgReadCoord();
}

function clSkipCoords(count: number) {
  for (let i = 0; i < count; i++) msgReadCoord();
}

/**
 * Draws the loaded scripted effect of this name at `pos`; false when there is
 * none, and the caller draws id's.
 * @see Quakespasm-Spiked Quake/cl_tent.c CL_ParseTEnt
 */
function scripted(
  name: string,
  pos: Float32Array,
  count = 1,
  dir: Float32Array | null = null,
): boolean {
  return pscriptRunEffect(cl.worldmodel, name, pos, dir, count, cl.time);
}

/**
 * A DarkPlaces temp entity, which only a scripted effect of its name draws:
 * `TEDP_BLOOD` runs `TE_BLOOD`
 * @see Quakespasm-Spiked Quake/cl_tent.c CL_ParseTEnt
 */
function darkPlaces(
  name: string,
  pos: Float32Array,
  count = 1,
  dir: Float32Array | null = null,
): void {
  if (scripted(name, pos, count, dir)) return;
  conPrintf("CL_ParseTEnt: TEDP_" + name.slice(3) + " unavailable\n");
}

/** @see WinQuake/cl_tent.c CL_ParseTEnt */
export function clParseTEnt(): void {
  const pos = new Float32Array(3);

  const type = msgReadByte();
  switch (type) {
    case TE_WIZSPIKE: // spike hitting wall
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (!scripted("te_wizspike", pos)) {
        clParticles.runParticleEffect(pos, vec3Origin, 20, 30);
      }
      sStartSound(-1, 0, clSfxWizhit, pos, 1, 1);
      break;

    case TE_KNIGHTSPIKE: // spike hitting wall
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (!scripted("te_knightspike", pos)) {
        clParticles.runParticleEffect(pos, vec3Origin, 226, 20);
      }
      sStartSound(-1, 0, clSfxKnighthit, pos, 1, 1);
      break;

    case TEDP_SPIKEQUAD:
    case TE_SPIKE: // spike hitting wall
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (
        !scripted(type === TE_SPIKE ? "te_spike" : "te_spikequad", pos)
      ) {
        clParticles.runParticleEffect(pos, vec3Origin, 0, 10);
      }
      if (Math.random() * 5 | 0) {
        sStartSound(-1, 0, clSfxTink1, pos, 1, 1);
      } else {
        const rnd = Math.random() * 4 | 0; // rand() & 3: ric3 on 0 and 3
        if (rnd === 1) {
          sStartSound(-1, 0, clSfxRic1, pos, 1, 1);
        } else if (rnd === 2) {
          sStartSound(-1, 0, clSfxRic2, pos, 1, 1);
        } else {
          sStartSound(-1, 0, clSfxRic3, pos, 1, 1);
        }
      }

      break;

    case TEDP_SUPERSPIKEQUAD:
    case TE_SUPERSPIKE: // super spike hitting wall
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (
        !scripted(
          type === TE_SUPERSPIKE ? "te_superspike" : "te_superspikequad",
          pos,
        )
      ) {
        clParticles.runParticleEffect(pos, vec3Origin, 0, 20);
      }
      if (Math.random() * 5 | 0) {
        sStartSound(-1, 0, clSfxTink1, pos, 1, 1);
      } else {
        const rnd = Math.random() * 4 | 0; // rand() & 3: ric3 on 0 and 3
        if (rnd === 1) {
          sStartSound(-1, 0, clSfxRic1, pos, 1, 1);
        } else if (rnd === 2) {
          sStartSound(-1, 0, clSfxRic2, pos, 1, 1);
        } else {
          sStartSound(-1, 0, clSfxRic3, pos, 1, 1);
        }
      }

      break;

    case TEDP_GUNSHOTQUAD:
    case TEFTE_GUNSHOT_COUNT: // a [byte] of shots, before the origin
    case TE_GUNSHOT: { // bullet hitting wall
      const count = type === TEFTE_GUNSHOT_COUNT ? 20 * msgReadByte() : 20;
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      const name = type === TEDP_GUNSHOTQUAD ? "te_gunshotquad" : "te_gunshot";
      if (!scripted(name, pos, count)) {
        clParticles.runParticleEffect(pos, vec3Origin, 0, count);
      }
      break;
    }

    case TEFTE_EXPLOSION_SPRITE: // without its sprite
    case TEDP_EXPLOSIONQUAD:
    case TENEH_EXPLOSION3:
    case TE_EXPLOSION: { // rocket explosion
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      const name = type === TEDP_EXPLOSIONQUAD ?
        "te_explosionquad" :
        "te_explosion";
      if (!scripted(name, pos)) clParticles.particleExplosion(pos);
      const dl = clAllocDlight(0);
      vectorCopy(pos, dl.origin);
      dl.radius = 350;
      dl.die = cl.time + 0.5;
      dl.decay = 300;
      if (type === TENEH_EXPLOSION3) {
        // twice the value, as DarkPlaces expects (Quakespasm-Spiked)
        for (let i = 0; i < 3; i++) dl.color[i] = msgReadCoord() * 2;
      }
      sStartSound(-1, 0, clSfxRExp3, pos, 1, 1);
      break;
    }

    case TE_TAREXPLOSION: // tarbaby explosion
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (!scripted("te_tarexplosion", pos)) clParticles.blobExplosion(pos);
      sStartSound(-1, 0, clSfxRExp3, pos, 1, 1);
      break;

    case TE_LIGHTNING1: // lightning bolts
      clParseBeam(
        modForName("progs/bolt.mdl", true),
        "te_lightning1",
        "te_lightning1_end",
      );
      break;

    case TE_LIGHTNING2: // lightning bolts
      clParseBeam(
        modForName("progs/bolt2.mdl", true),
        "te_lightning2",
        "te_lightning2_end",
      );
      break;

    case TE_LIGHTNING3: // lightning bolts
      clParseBeam(
        modForName("progs/bolt3.mdl", true),
        "te_lightning3",
        "te_lightning3_end",
      );
      break;

    // PGM 01/21/97
    case TE_BEAM: // grappling hook beam
      clParseBeam(
        modForName("progs/beam.mdl", true),
        "te_beam",
        "te_beam_end",
      );
      break;
    // PGM 01/21/97

    case TE_LAVASPLASH:
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (!scripted("te_lavasplash", pos)) clParticles.lavaSplash(pos);
      break;

    case TE_TELEPORT:
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      if (!scripted("te_teleport", pos)) clParticles.teleportSplash(pos);
      break;

    case TE_EXPLOSION2: { // color mapped explosion
      pos[0] = msgReadCoord();
      pos[1] = msgReadCoord();
      pos[2] = msgReadCoord();
      const colorStart = msgReadByte();
      const colorLength = msgReadByte();
      if (!scripted(`te_explosion2_${colorStart}_${colorLength}`, pos)) {
        clParticles.particleExplosion2(pos, colorStart, colorLength);
      }
      const dl2 = clAllocDlight(0);
      vectorCopy(pos, dl2.origin);
      dl2.radius = 350;
      dl2.die = cl.time + 0.5;
      dl2.decay = 300;
      sStartSound(-1, 0, clSfxRExp3, pos, 1, 1);
      break;
    }

    case TENEH_LIGHTNING4:
      clParseBeam(
        modForName(msgReadString(), false),
        "te_lightning4",
        "te_lightning4_end",
      );
      break;

    case TEDP_CUSTOMFLASH: {
      const dl = clAllocDlight(0);
      for (let i = 0; i < 3; i++) dl.origin[i] = msgReadCoord();
      dl.radius = 8 * msgReadByte();
      const life = (msgReadByte() + 1) / 256;
      dl.decay = dl.radius / life;
      dl.die = cl.time + life;
      for (let i = 0; i < 3; i++) dl.color[i] = msgReadByte() / 127;
      break;
    }

    // The rest are read and not drawn: Quakespasm-Spiked draws them with
    // scripted particles, or not at all
    case TEDP_PARTICLERAIN:
    case TEDP_PARTICLESNOW: {
      clReadCoords(_mins);
      clReadCoords(_maxs);
      clReadCoords(_dir);
      const count = msgReadShort() & 0xffff;
      const colour = msgReadByte();
      clParticles.particleWeather(
        _mins,
        _maxs,
        _dir,
        count,
        colour,
        type === TEDP_PARTICLERAIN ? "rain" : "snow",
      );
      break;
    }

    case TEDP_BLOOD:
    case TEDP_SPARK:
      clReadCoords(pos);
      for (let i = 0; i < 3; i++) _dir[i] = msgReadChar();
      darkPlaces(
        type === TEDP_BLOOD ? "TE_BLOOD" : "TE_SPARK",
        pos,
        msgReadByte(),
        _dir,
      );
      break;

    case TEDP_SMALLFLASH:
    case TEDP_PLASMABURN:
      clReadCoords(pos);
      darkPlaces(
        type === TEDP_SMALLFLASH ? "TE_SMALLFLASH" : "TE_PLASMABURN",
        pos,
      );
      break;

    case TEDP_BLOODSHOWER:
      clSkipCoords(7); // mins, maxs, speed
      msgReadShort(); // count
      break;

    case TEDP_EXPLOSIONRGB:
      clSkipCoords(3);
      for (let i = 0; i < 3; i++) msgReadByte(); // colour
      break;

    case TEDP_PARTICLECUBE:
      clSkipCoords(9); // mins, maxs, direction
      msgReadShort(); // count
      msgReadByte(); // first colour
      msgReadByte(); // random colours
      clSkipCoords(1); // speed
      break;

    case TEDP_FLAMEJET:
      clReadCoords(pos);
      clReadCoords(_dir);
      darkPlaces("TE_FLAMEJET", pos, msgReadByte(), _dir);
      break;

    default:
      // Deviation: Sys_Error in id's C and Ironwail, which in the browser
      // replaces the page. Bad server data drops to the console instead.
      hostError("CL_ParseTEnt: bad type");
  }
}

/** @see WinQuake/cl_tent.c CL_NewTempEntity */
function clNewTempEntity() {
  if (clState.clNumvisedicts === MAX_VISEDICTS) {
    return null;
  }
  if (numTempEntities === MAX_TEMP_ENTITIES) {
    return null;
  }

  const ent = clTempEntities[numTempEntities];

  // clear entity
  ent.forcelink = false;
  ent.model = null;
  ent.frame = 0;
  ent.colormap = null;
  ent.skinnum = 0;
  ent.effects = 0;
  ent.origin.fill(0);
  ent.angles.fill(0);

  numTempEntities++;
  clVisedicts[clState.clNumvisedicts] = ent;
  clState.clNumvisedicts++;

  ent.colormap = null; // vid.colormap
  return ent;
}

// clTEntRand
//
// Stands in for C's srand/rand in CL_UpdateTEnts (mulberry32). The seed is
// mixed, so neighbouring seeds give unrelated rolls, as rand() does.
let _tentSeed = 0;

export function clTEntSRand(seed: number): void {
  _tentSeed = seed | 0;
}

export function clTEntRand(): number {
  _tentSeed = (_tentSeed + 0x6D2B79F5) | 0;
  let t = _tentSeed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) & 0x7fffffff;
}

// Golden Rule #4: scratch vectors for clUpdateTEnts
const _beamDist = new Float32Array(3);
const _beamOrg = new Float32Array(3);

/** @see WinQuake/cl_tent.c CL_UpdateTEnts */
export function clUpdateTEnts(): void {
  numTempEntities = 0;

  clTEntSRand(Math.floor(cl.time * 1000)); //johnfitz -- freeze beams when paused

  // cl_tent.c: beams expire against cl.time, as set in CL_ParseBeam
  const beamTime = cl.time;

  // update lightning
  for (let i = 0; i < MAX_BEAMS; i++) {
    const b = clBeams[i];
    // Fix Golden Rule #2: use explicit null check instead of falsy check
    if (b.model == null || b.endtime < beamTime) {
      continue;
    }

    // if coming from the player, update the start position
    if (b.entity === cl.viewentity) {
      vectorCopy(clEntities[cl.viewentity].origin, b.start);
    }

    // a scripted trail is drawn in place of the models; each beam has its own,
    // under a key no entity has
    const scriptedTrail = pscriptTrail(
      cl.worldmodel,
      b.trailName,
      -1 - i,
      b.start,
      b.end,
      cl.time - cl.oldtime,
      cl.time,
      b.entity,
    );
    if (scriptedTrail) continue;

    // calculate pitch and yaw
    const dist = _beamDist;
    vectorSubtract(b.end, b.start, dist);

    let yaw, pitch;
    if (dist[1] === 0 && dist[0] === 0) {
      yaw = 0;
      if (dist[2] > 0) {
        pitch = 90;
      } else {
        pitch = 270;
      }
    } else {
      yaw = (Math.atan2(dist[1], dist[0]) * 180 / M_PI) | 0;
      if (yaw < 0) {
        yaw += 360;
      }

      const forward = Math.sqrt(dist[0] * dist[0] + dist[1] * dist[1]);
      pitch = (Math.atan2(dist[2], forward) * 180 / M_PI) | 0;
      if (pitch < 0) {
        pitch += 360;
      }
    }

    // add new entities for the lightning
    const org = _beamOrg;
    vectorCopy(b.start, org);
    let d = vectorNormalize(dist);
    while (d > 0) {
      const ent = clNewTempEntity();
      if (ent === null) {
        return;
      }
      vectorCopy(org, ent.origin);
      ent.model = b.model;
      ent.angles[0] = pitch;
      ent.angles[1] = yaw;
      ent.angles[2] = clTEntRand() % 360;

      for (let j = 0; j < 3; j++) {
        org[j] += dist[j] * 30;
      }
      d -= 30;
    }
  }
}

/**
 * protocol.h's temp entities (docs/design/engine-interfaces.md 2.7 TempEntities), for the
 * game module's protocol.tempEntities. The engine client calls them through
 * gameClientState.tempEntities.
 */
export const quakeTempEntities: TempEntities = {
  init: clInitTEnts,
  parse: clParseTEnt,
  update: clUpdateTEnts,
};
