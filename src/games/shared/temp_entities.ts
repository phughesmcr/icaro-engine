// Origin: WinQuake/cl_tent.c; Quakespasm-Spiked Quake/cl_tent.c
// client side temporary entities

import { conPrintf } from "../../console/print.ts";
import {
  msgReadByte,
  msgReadChar,
  msgReadCoord,
  msgReadShort,
  msgReadString,
} from "../../net/msg_read.ts";
import { hostError } from "../../host/abort.ts";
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
} from "../../client/session.ts";
import { MAX_VISEDICTS } from "../../sim/limits.ts";
import { clAllocDlight } from "../../client/slots.ts";
import {
  pscriptBeamImpact,
  pscriptRunEffect,
  pscriptTrail,
} from "../../fx/particle_script.ts";
import {
  M_PI,
  vec3Origin,
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { sPrecacheSound, sStartSound } from "../../audio/output.ts";
import { clParticles } from "../../client/frame.ts";
import { clState } from "../../client/client_state.ts";
import { modForName } from "../../sim/model/load.ts";
import { comFileUnfetched, comReleaseFile } from "../../fs/game_files.ts";
import { comFetchThen } from "../../fs/late_files.ts";
import type { Model } from "../../sim/model/types.ts";
import type { Sfx } from "../../audio/channels.ts";
import type {
  TempEntities,
  TempEntityArgs,
} from "../../game-api/game_module.ts";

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

/**
 * Starts or refreshes a beam of this owner.
 * @see WinQuake/cl_tent.c CL_ParseBeam
 */
function clAddBeam(
  m: Model | null,
  trailName: string,
  impactName: string,
  ent: number,
  start: Float32Array,
  end: Float32Array,
) {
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

/** A tink or a ricochet at a spike's impact */
function clSpikeSound(pos: Float32Array) {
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
}

/** A rocket's light */
function clExplosionLight(a: TempEntityArgs) {
  const dl = clAllocDlight(0);
  vectorCopy(a.pos, dl.origin);
  dl.radius = 350;
  dl.die = cl.time + 0.5;
  dl.decay = 300;
  if (a.hasRgb) {
    // twice the value, as DarkPlaces expects (Quakespasm-Spiked)
    for (let i = 0; i < 3; i++) dl.color[i] = a.rgb[i] * 2;
  }
}

// A te_lightning4 beam's model may be on no precache list, so a stored pak may
// have yet to be read for it: this beam goes undrawn, and the next has it. The
// model cache is asked first: once the model is loaded its file is let go, and
// it is the cache that has it from then on.
function clBeamModel(name: string): Model | null {
  const model = modForName(name, false);
  if (model !== null || !comFileUnfetched(name)) return model;
  const world = cl.worldmodel;
  comFetchThen(name, (found) => {
    if (!found || cl.worldmodel !== world) return;
    try {
      modForName(name, false);
    } finally {
      comReleaseFile(name);
    }
  });
  return null;
}

/**
 * Draws the temp entity of this `te_*` name, as the wire message of its type
 * does (the same particles, sound and light); false for a name the game has
 * none of. The CSQC builtins call it with their arguments.
 * @see Quakespasm-Spiked Quake/cl_tent.c CL_ParseTEnt
 */
export function clSpawnTEnt(name: string, a: TempEntityArgs): boolean {
  const pos = a.pos;
  switch (name) {
    case "te_wizspike": // spike hitting wall
      if (!scripted(name, pos)) {
        clParticles.runParticleEffect(pos, vec3Origin, 20, 30);
      }
      sStartSound(-1, 0, clSfxWizhit, pos, 1, 1);
      return true;

    case "te_knightspike": // spike hitting wall
      if (!scripted(name, pos)) {
        clParticles.runParticleEffect(pos, vec3Origin, 226, 20);
      }
      sStartSound(-1, 0, clSfxKnighthit, pos, 1, 1);
      return true;

    case "te_spikequad":
    case "te_spike": // spike hitting wall
      if (!scripted(name, pos)) {
        clParticles.runParticleEffect(pos, vec3Origin, 0, 10);
      }
      clSpikeSound(pos);
      return true;

    case "te_superspikequad":
    case "te_superspike": // super spike hitting wall
      if (!scripted(name, pos)) {
        clParticles.runParticleEffect(pos, vec3Origin, 0, 20);
      }
      clSpikeSound(pos);
      return true;

    case "te_gunshotquad":
    case "te_gunshot": // bullet hitting wall
      if (!scripted(name, pos, a.count)) {
        clParticles.runParticleEffect(pos, vec3Origin, 0, a.count);
      }
      return true;

    case "te_explosionquad":
    case "te_explosion": // rocket explosion
      if (!scripted(name, pos)) clParticles.particleExplosion(pos);
      clExplosionLight(a);
      sStartSound(-1, 0, clSfxRExp3, pos, 1, 1);
      return true;

    case "te_tarexplosion": // tarbaby explosion
      if (!scripted(name, pos)) clParticles.blobExplosion(pos);
      sStartSound(-1, 0, clSfxRExp3, pos, 1, 1);
      return true;

    case "te_lavasplash":
      if (!scripted(name, pos)) clParticles.lavaSplash(pos);
      return true;

    case "te_teleport":
      if (!scripted(name, pos)) clParticles.teleportSplash(pos);
      return true;

    case "te_explosion2": { // color mapped explosion
      if (
        !scripted(`te_explosion2_${a.colorStart}_${a.colorLength}`, pos)
      ) {
        clParticles.particleExplosion2(pos, a.colorStart, a.colorLength);
      }
      a.hasRgb = false;
      clExplosionLight(a);
      sStartSound(-1, 0, clSfxRExp3, pos, 1, 1);
      return true;
    }

    case "te_lightning1": // lightning bolts
    case "te_lightning2":
    case "te_lightning3":
    case "te_beam": // grappling hook beam (PGM 01/21/97)
      clAddBeam(
        modForName(
          name === "te_lightning1" ?
            "progs/bolt.mdl" :
            name === "te_lightning2" ?
            "progs/bolt2.mdl" :
            name === "te_lightning3" ?
            "progs/bolt3.mdl" :
            "progs/beam.mdl",
          true,
        ),
        name,
        name + "_end",
        a.entity,
        pos,
        a.end,
      );
      return true;

    case "te_lightning4":
      clAddBeam(
        clBeamModel(a.model ?? ""),
        name,
        name + "_end",
        a.entity,
        pos,
        a.end,
      );
      return true;

    case "te_customflash": {
      const dl = clAllocDlight(0);
      vectorCopy(pos, dl.origin);
      dl.radius = a.radius;
      dl.decay = a.radius / a.life;
      dl.die = cl.time + a.life;
      vectorCopy(a.rgb, dl.color);
      return true;
    }

    // The rest are drawn by a scripted effect of their name, or not at all
    case "te_particlerain":
    case "te_particlesnow":
      // the box is `pos` to `end`, falling along `dir`
      clParticles.particleWeather(
        pos,
        a.end,
        a.dir,
        a.count,
        a.colorStart,
        name === "te_particlerain" ? "rain" : "snow",
      );
      return true;

    case "te_blood":
    case "te_spark":
    case "te_flamejet":
      darkPlaces(name.toUpperCase(), pos, a.count, a.dir);
      return true;

    case "te_smallflash":
    case "te_plasmaburn":
      darkPlaces(name.toUpperCase(), pos);
      return true;

    default:
      return false;
  }
}

const _args: TempEntityArgs = {
  pos: new Float32Array(3),
  dir: new Float32Array(3),
  end: new Float32Array(3),
  rgb: new Float32Array(3),
  count: 1,
  entity: 0,
  colorStart: 0,
  colorLength: 0,
  radius: 0,
  life: 0,
  hasRgb: false,
  model: null,
};

/** Clears the arguments' scalars; the vectors are written by their reader */
function clTEntArgs(): TempEntityArgs {
  _args.count = 1;
  _args.entity = 0;
  _args.colorStart = 0;
  _args.colorLength = 0;
  _args.radius = 0;
  _args.life = 0;
  _args.hasRgb = false;
  _args.model = null;
  return _args;
}

/** Reads the origin, then draws the effect of this name there */
function clParsePointTEnt(name: string, a: TempEntityArgs) {
  clReadCoords(a.pos);
  clSpawnTEnt(name, a);
}

/** Reads a beam's owner, start and end, then draws it */
function clParseBeam(name: string, a: TempEntityArgs) {
  a.entity = msgReadShort();
  clReadCoords(a.pos);
  clReadCoords(a.end);
  clSpawnTEnt(name, a);
}

/** @see WinQuake/cl_tent.c CL_ParseTEnt */
export function clParseTEnt(): void {
  const a = clTEntArgs();

  const type = msgReadByte();
  switch (type) {
    case TE_WIZSPIKE: // spike hitting wall
      clParsePointTEnt("te_wizspike", a);
      break;

    case TE_KNIGHTSPIKE: // spike hitting wall
      clParsePointTEnt("te_knightspike", a);
      break;

    case TEDP_SPIKEQUAD:
    case TE_SPIKE: // spike hitting wall
      clParsePointTEnt(type === TE_SPIKE ? "te_spike" : "te_spikequad", a);
      break;

    case TEDP_SUPERSPIKEQUAD:
    case TE_SUPERSPIKE: // super spike hitting wall
      clParsePointTEnt(
        type === TE_SUPERSPIKE ? "te_superspike" : "te_superspikequad",
        a,
      );
      break;

    case TEDP_GUNSHOTQUAD:
    case TEFTE_GUNSHOT_COUNT: // a [byte] of shots, before the origin
    case TE_GUNSHOT: // bullet hitting wall
      a.count = type === TEFTE_GUNSHOT_COUNT ? 20 * msgReadByte() : 20;
      clParsePointTEnt(
        type === TEDP_GUNSHOTQUAD ? "te_gunshotquad" : "te_gunshot",
        a,
      );
      break;

    case TENEH_EXPLOSION3: // with its colour after the origin
      clReadCoords(a.pos);
      for (let i = 0; i < 3; i++) a.rgb[i] = msgReadCoord();
      a.hasRgb = true;
      clSpawnTEnt("te_explosion", a);
      break;

    case TEFTE_EXPLOSION_SPRITE: // without its sprite
    case TEDP_EXPLOSIONQUAD:
    case TE_EXPLOSION: // rocket explosion
      clParsePointTEnt(
        type === TEDP_EXPLOSIONQUAD ? "te_explosionquad" : "te_explosion",
        a,
      );
      break;

    case TE_TAREXPLOSION: // tarbaby explosion
      clParsePointTEnt("te_tarexplosion", a);
      break;

    case TE_LIGHTNING1: // lightning bolts
      clParseBeam("te_lightning1", a);
      break;

    case TE_LIGHTNING2: // lightning bolts
      clParseBeam("te_lightning2", a);
      break;

    case TE_LIGHTNING3: // lightning bolts
      clParseBeam("te_lightning3", a);
      break;

    // PGM 01/21/97
    case TE_BEAM: // grappling hook beam
      clParseBeam("te_beam", a);
      break;
    // PGM 01/21/97

    case TE_LAVASPLASH:
      clParsePointTEnt("te_lavasplash", a);
      break;

    case TE_TELEPORT:
      clParsePointTEnt("te_teleport", a);
      break;

    case TE_EXPLOSION2: // color mapped explosion
      clReadCoords(a.pos);
      a.colorStart = msgReadByte();
      a.colorLength = msgReadByte();
      clSpawnTEnt("te_explosion2", a);
      break;

    case TENEH_LIGHTNING4:
      a.model = msgReadString();
      clParseBeam("te_lightning4", a);
      break;

    case TEDP_CUSTOMFLASH:
      clReadCoords(a.pos);
      a.radius = 8 * msgReadByte();
      a.life = (msgReadByte() + 1) / 256;
      for (let i = 0; i < 3; i++) a.rgb[i] = msgReadByte() / 127;
      clSpawnTEnt("te_customflash", a);
      break;

    case TEDP_PARTICLERAIN:
    case TEDP_PARTICLESNOW:
      clReadCoords(a.pos);
      clReadCoords(a.end);
      clReadCoords(a.dir);
      a.count = msgReadShort() & 0xffff;
      a.colorStart = msgReadByte();
      clSpawnTEnt(
        type === TEDP_PARTICLERAIN ? "te_particlerain" : "te_particlesnow",
        a,
      );
      break;

    case TEDP_BLOOD:
    case TEDP_SPARK:
      clReadCoords(a.pos);
      for (let i = 0; i < 3; i++) a.dir[i] = msgReadChar();
      a.count = msgReadByte();
      clSpawnTEnt(type === TEDP_BLOOD ? "te_blood" : "te_spark", a);
      break;

    case TEDP_SMALLFLASH:
    case TEDP_PLASMABURN:
      clParsePointTEnt(
        type === TEDP_SMALLFLASH ? "te_smallflash" : "te_plasmaburn",
        a,
      );
      break;

    // These three are read and not drawn: Quakespasm-Spiked draws them with
    // scripted particles, or not at all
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
      clReadCoords(a.pos);
      clReadCoords(a.dir);
      a.count = msgReadByte();
      clSpawnTEnt("te_flamejet", a);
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
  ent.colormap = 0;
  ent.skinnum = 0;
  ent.effects = 0;
  ent.origin.fill(0);
  ent.angles.fill(0);

  numTempEntities++;
  clVisedicts[clState.clNumvisedicts] = ent;
  clState.clNumvisedicts++;

  ent.colormap = 0; // vid.colormap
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

/**
 * `localOrigin`: where the local player's beams start (the predicted origin,
 * which clPredictMove has only just worked out); null: the view entity's.
 * @see WinQuake/cl_tent.c CL_UpdateTEnts
 */
export function clUpdateTEnts(
  localOrigin: ArrayLike<number> | null = null,
): void {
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
      vectorCopy(
        localOrigin !== null ? localOrigin : clEntities[cl.viewentity].origin,
        b.start,
      );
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
 * protocol.h's temp entities, for the
 * game module's protocol.tempEntities. The engine client calls them through
 * gameClientState.tempEntities.
 */
export const quakeTempEntities: TempEntities = {
  init: clInitTEnts,
  parse: clParseTEnt,
  spawn: clSpawnTEnt,
  update: clUpdateTEnts,
};
