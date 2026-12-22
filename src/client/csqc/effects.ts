/**
 * CSQC's effects and sound: `sound` and its kin, the listener, light styles,
 * dynamic lights, particles by effect number, and the `te_*` temp entities.
 * The sound goes through `output.ts`, the particles through `particle_script.ts`
 * and the temp entities through the game module's `TempEntities`, so a
 * program's effects are the ones the server's messages have.
 *
 * Every builtin runs with the client's VM active (`prSwitchQCVM`).
 * Deviations from Quakespasm-Spiked, each noted where it is: `sound` takes a
 * volume of 0 to 1 and `ambientsound` sane arguments, `te_explosion2` reads
 * its colour length, and `trailparticles` takes the program's own effects.
 *
 * Origin: Quakespasm-Spiked Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/cl_tent.c
 *
 * @module
 */
import { conDPrintf } from "../../console/print.ts";
import {
  MAX_EDICTS,
  MAX_PARTICLETYPES,
  MAX_STYLESTRING,
} from "../../sim/limits.ts";
import { angleVectors, vec3Origin, vectorCopy } from "../../sim/mathlib.ts";
import { gameClientState } from "../../host/game_client.ts";
import type { TempEntityArgs } from "../../game-api/game_module.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { prRunError } from "../../vm/exec.ts";
import {
  type Builtin,
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import {
  prEdictNum,
  prEdictToProg,
  prProgToEdict,
} from "../../vm/edict_mem.ts";
import { prGlobalString, prSetTempString } from "../../vm/progs_strings.ts";
import { sLoadSound } from "../../audio/sample_cache.ts";
import {
  sPrecacheSound,
  sStartSound,
  sStaticSound,
  sStopSound,
} from "../../audio/output.ts";
import { SND_SPEED } from "../../audio/channels.ts";
import { clAllocDlight } from "../slots.ts";
import { clParticles } from "../frame.ts";
import { cl, clLightstyle, MAX_CL_LIGHTSTYLES } from "../session.ts";
import { clientEffects } from "../effect_calls.ts";

/** The edict a parameter holds; the program's own table is the active one */
function edictParm(ofs: number) {
  return prProgToEdict(prGlobalInt(ofs));
}

/** An edict's number as the client's sounds and beams name it: negated */
function negatedNumber(ed: { index: number }): number {
  // 0 is the world, and has no negative
  return ed.index === 0 ? 0 : -ed.index;
}

// sound -- Quakespasm-Spiked pr_cmds.c PF_cl_sound, pr_ext.c

/**
 * sound #8: (entity, channel, sample, volume, attenuation). Quakespasm-Spiked
 * passes the volume times 255 to S_StartSound, which multiplies it again, so
 * the volume it plays at is not the program's; deviation: the volume is the
 * program's 0 to 1. As there, the entity number is negated, so a program's
 * entity never shares a channel or the listener's "own sound" with a server
 * one, and the origin is the middle of the box.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_sound
 */
function pfSound(): void {
  const ed = edictParm(OFS_PARM0);
  const channel = prGlobalFloat(OFS_PARM1) | 0;
  const sample = prGlobalString(OFS_PARM2);
  const volume = prGlobalFloat(OFS_PARM3);
  const attenuation = prGlobalFloat(OFS_PARM4);

  const v = ed.v;
  const origin = _origin;
  for (let i = 0; i < 3; i++) {
    origin[i] = v.origin[i] + 0.5 * (v.mins[i] + v.maxs[i]);
  }
  sStartSound(
    negatedNumber(ed),
    channel,
    sPrecacheSound(sample),
    origin,
    Math.min(Math.max(volume, 0), 1),
    attenuation,
  );
}

const _origin = new Float32Array(3);

/**
 * pointsound #483: (origin, sample, volume, attenuation), on entity 0's
 * channel 0, which replaces nothing
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_pointsound
 */
function pfPointsound(): void {
  const org = prGlobalVector(OFS_PARM0);
  const sample = prGlobalString(OFS_PARM1);
  sStartSound(
    0,
    0,
    sPrecacheSound(sample),
    org,
    prGlobalFloat(OFS_PARM2),
    prGlobalFloat(OFS_PARM3),
  );
}

/**
 * localsound #177: (sample, [channel, [volume]]), for the player alone. The
 * channel is -1 unless given, which replaces any other sound of the view
 * entity.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_localsound
 */
function pfLocalsound(): void {
  const argc = qcvm.prArgc;
  const sample = prGlobalString(OFS_PARM0);
  const channel = argc > 1 ? prGlobalFloat(OFS_PARM1) | 0 : -1;
  const volume = argc > 2 ? prGlobalFloat(OFS_PARM2) : 1;
  sStartSound(
    cl.viewentity,
    channel,
    sPrecacheSound(sample),
    vec3Origin,
    volume,
    0,
  );
}

/**
 * precache_sound #19: loads the sound and returns its name; there is no
 * index, and no relation to the server's sound list
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_precache_sound
 */
function pfPrecacheSound(): void {
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
  const name = prGlobalString(OFS_PARM0);
  if (name.length === 0 || name.charCodeAt(0) <= 32) {
    prRunError("Bad string");
  }
  sPrecacheSound(name);
}

/**
 * soundlength #534: the sound's length in seconds, 0 when it is not (yet)
 * decoded or there is no audio
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_soundlength
 */
function pfSoundlength(): void {
  const sfx = sPrecacheSound(prGlobalString(OFS_PARM0));
  const cache = sfx !== null ? sLoadSound(sfx) : null;
  prSetGlobalFloat(OFS_RETURN, cache !== null ? cache.length / SND_SPEED : 0);
}

/**
 * ambientsound #74: (origin, sample, volume, attenuation), a looping sound.
 * Quakespasm-Spiked passes the program's floats as the wire's bytes, so its
 * volume of 1 plays at 1/255; deviation: the volume is 0 to 1 and the
 * attenuation as `sound`'s.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_ambientsound
 */
function pfAmbientsound(): void {
  const org = prGlobalVector(OFS_PARM0);
  const sfx = sPrecacheSound(prGlobalString(OFS_PARM1));
  if (sfx === null) return;
  const volume = Math.min(Math.max(prGlobalFloat(OFS_PARM2), 0), 1);
  sStaticSound(
    sfx,
    org,
    (volume * 255) | 0,
    (prGlobalFloat(OFS_PARM3) * 64) | 0,
  );
}

/**
 * stopsound (by name): (entity, channel)
 * @see FTEQW engine/client/pr_csqc.c PF_cs_stopsound
 */
function pfStopsound(): void {
  sStopSound(negatedNumber(edictParm(OFS_PARM0)), prGlobalFloat(OFS_PARM1) | 0);
}

/**
 * The listener a program set for this frame (SetListener), which replaces
 * the view's until the frame's sound is updated
 * @see Quakespasm-Spiked Quake/client.h client_state_t.listener_defined
 */
export const csqcListener = {
  defined: false,
  origin: new Float32Array(3),
  forward: new Float32Array(3),
  right: new Float32Array(3),
  up: new Float32Array(3),
  /** the reverb slot to hear (setup_reverb), 0 for none */
  reverb: 0,
};

/**
 * SetListener #351: (origin, forward, right, up, [reverb slot], [velocity]),
 * for this frame only; call it every frame, or the view's is used again. The
 * slot is one set up with setup_reverb (0, or none given, is no reverb); the
 * velocity is not read.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_setlistener
 * @see FTEQW engine/client/pr_csqc.c PF_cs_setlistener
 */
function pfSetlistener(): void {
  vectorCopy(prGlobalVector(OFS_PARM0), csqcListener.origin);
  vectorCopy(prGlobalVector(OFS_PARM1), csqcListener.forward);
  vectorCopy(prGlobalVector(OFS_PARM2), csqcListener.right);
  vectorCopy(prGlobalVector(OFS_PARM3), csqcListener.up);
  csqcListener.reverb = qcvm.prArgc > 4 ? prGlobalFloat(OFS_PARM4) | 0 : 0;
  csqcListener.defined = true;
}

// light styles -- Quakespasm-Spiked pr_cmds.c PF_cl_lightstyle, FTEQW pr_csqc.c

/**
 * lightstyle #35: (style, pattern). A style past the table is ignored; as in
 * Quakespasm-Spiked a third argument (a colour) is not read.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_lightstyle
 */
function pfLightstyle(): void {
  const style = prGlobalFloat(OFS_PARM0) | 0;
  if (style < 0 || style >= MAX_CL_LIGHTSTYLES) return;
  const map = prGlobalString(OFS_PARM1).slice(0, MAX_STYLESTRING - 1);
  clLightstyle[style].map = map;
  clLightstyle[style].length = map.length;
}

/**
 * getlightstyle (by name): (style, out rgb) returns the pattern, or the null
 * string for an empty one or a style past the table; the colour is white, as
 * styles have none here
 * @see FTEQW engine/client/pr_csqc.c PF_getlightstyle
 */
function pfGetlightstyle(): void {
  const style = prGlobalFloat(OFS_PARM0) | 0;
  const rgb = prGlobalVector(OFS_PARM1);
  rgb[0] = rgb[1] = rgb[2] = 1;
  if (
    style < 0 || style >= MAX_CL_LIGHTSTYLES || clLightstyle[style].length === 0
  ) {
    prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(clLightstyle[style].map));
}

/**
 * getlightstylergb (by name): (style) the style's colour times its brightness
 * now, 1 at "m", as the renderer's `rAnimateLight` has it without lerping
 * @see FTEQW engine/client/pr_csqc.c PF_getlightstylergb
 */
function pfGetlightstylergb(): void {
  const style = prGlobalFloat(OFS_PARM0) | 0;
  const out = prGlobalVector(OFS_RETURN);
  let value = 256;
  if (style >= 0 && style < MAX_CL_LIGHTSTYLES) {
    const s = clLightstyle[style];
    if (s.length > 0) {
      const c = s.map.charCodeAt(Math.floor(cl.time * 10) % s.length) - 97;
      value = c * 22;
    }
  } else {
    conDPrintf("getlightstylergb: style %d out of range\n", style);
  }
  out[0] = out[1] = out[2] = value / 256;
}

// dynamic lights -- FTEQW pr_csqc.c PF_cs_dynamiclight_add

/**
 * dynamiclight_add #305 and adddynamiclight (by name): (origin, radius,
 * [colour]) a light for this frame, white unless given. Not its style, cubemap
 * or flags.
 * @see FTEQW engine/client/pr_csqc.c PF_cs_dynamiclight_add
 */
function pfDynamiclightAdd(): void {
  const dl = clAllocDlight(0);
  vectorCopy(prGlobalVector(OFS_PARM0), dl.origin);
  dl.radius = prGlobalFloat(OFS_PARM1);
  dl.die = cl.time; // drawn this frame, gone at the next
  dl.decay = 0;
  if (qcvm.prArgc > 2) {
    vectorCopy(prGlobalVector(OFS_PARM2), dl.color);
  }
  prSetGlobalFloat(OFS_RETURN, 0);
}

// persistent lights -- FTEQW pr_csqc.c PF_R_DynamicLight_Set

/** `dynamiclight_get` and `_set` fields. @see FTEQW engine/common/pr_common.h lightfield_e */
const LFIELD_ORIGIN = 0;
const LFIELD_COLOUR = 1;
const LFIELD_RADIUS = 2;
const LFIELD_FLAGS = 3;
const LFIELD_STYLE = 4;
const LFIELD_ANGLES = 5;
const LFIELD_FOV = 6;
const LFIELD_CORONA = 7;
const LFIELD_CORONASCALE = 8;
const LFIELD_CUBEMAPNAME = 9;
const LFIELD_AMBIENTSCALE = 10;
const LFIELD_DIFFUSESCALE = 11;
const LFIELD_SPECULARSCALE = 12;
const LFIELD_ROTATION = 13;
const LFIELD_DIETIME = 14;
const LFIELD_RGBDECAY = 15;
const LFIELD_RADIUSDECAY = 16;
const LFIELD_STYLESTRING = 17;
const LFIELD_NEARCLIP = 18;
const LFIELD_OWNER = 19;

/** FTEQW's cap on a program's light numbers */
const MAX_CSQC_LIGHTS = 1000;
/** Lights drawn at once: they share the client's dynamic light slots */
const MAX_DRAWN_LIGHTS = 32;
/** The dynamic light key of persistent light 0; the program's entity keys are negative */
const LIGHT_KEY_BASE = 0x40000000;

/**
 * A light the program keeps: `dynamiclight_spawnstatic` or a `dynamiclight_set`
 * of a number it has not used. Every field FTEQW stores is kept and read back;
 * a light is drawn as one of the client's dynamic lights (origin, colour,
 * radius, style, die time and the decays), as the other fields (flags, cone,
 * cubemap, corona, the shadow scales) belong to FTEQW's real-time lighting.
 */
class CsqcLight {
  origin = new Float32Array(3);
  colour = new Float32Array([1, 1, 1]);
  radius = 0;
  flags = 3; // LFLAG_NORMALMODE | LFLAG_REALTIMEMODE
  style = -1;
  angles = new Float32Array(3);
  fov = 0;
  nearclip = 0;
  corona = 0;
  coronascale = 0;
  cubemapname = "";
  stylestring = "";
  ambientscale = 0;
  diffusescale = 1;
  specularscale = 1;
  rotation = new Float32Array(3);
  die = 0;
  rgbdecay = new Float32Array(3);
  radiusdecay = 0;
  owner = 0; // a negated edict number, or 0
}

/** The program's lights; a light with no radius is unused */
const csqcLights: CsqcLight[] = [];

/** The lights' last update, for their decays */
let lightsTime = 0;

/** A style's scale as `getlightstylergb`: 'm' is 1.03, 'a' is 0 */
function lightStyleScale(style: number): number {
  if (style < 0 || style >= MAX_CL_LIGHTSTYLES) return 1;
  const s = clLightstyle[style];
  if (s.length === 0) return 1;
  return (s.map.charCodeAt(Math.floor(cl.time * 10) % s.length) - 97) * 22 /
    256;
}

/**
 * Puts the program's lights into the client's dynamic lights for the frame:
 * applies their die time and decays, and gives each its key, so a light
 * keeps its slot from frame to frame. Not drawn beyond MAX_DRAWN_LIGHTS.
 */
export function csqcLightsUpdate(): void {
  const dt = Math.max(0, cl.time - lightsTime);
  lightsTime = cl.time;
  let drawn = 0;
  for (let i = 0; i < csqcLights.length; i++) {
    const l = csqcLights[i];
    if (l.radius <= 0) continue;
    if (l.die > 0 && cl.time >= l.die) {
      l.radius = 0;
      continue;
    }
    if (l.radiusdecay !== 0) {
      l.radius = Math.max(0, l.radius - l.radiusdecay * dt);
    }
    for (let c = 0; c < 3; c++) {
      if (l.rgbdecay[c] !== 0) {
        l.colour[c] = Math.max(0, l.colour[c] - l.rgbdecay[c] * dt);
      }
    }
    if (l.radius <= 0 || drawn >= MAX_DRAWN_LIGHTS) continue;
    drawn++;
    const dl = clAllocDlight(LIGHT_KEY_BASE + i);
    vectorCopy(l.origin, dl.origin);
    dl.radius = l.radius;
    dl.die = cl.time + 0.2;
    dl.decay = 0;
    const scale = lightStyleScale(l.style);
    for (let c = 0; c < 3; c++) dl.color[c] = l.colour[c] * scale;
  }
}

/**
 * float(vector org, float radius, vector rgb) dynamiclight_spawnstatic: a
 * light that stays until its radius is set to 0; its number
 * @see FTEQW engine/client/pr_csqc.c PF_R_DynamicLight_AddStatic
 */
function pfDynamiclightSpawnstatic(): void {
  let lno = csqcLights.findIndex((l) => l.radius <= 0);
  if (lno < 0) {
    if (csqcLights.length >= MAX_CSQC_LIGHTS) {
      prSetGlobalFloat(OFS_RETURN, -1);
      return;
    }
    lno = csqcLights.length;
    csqcLights.push(new CsqcLight());
  } else {
    csqcLights[lno] = new CsqcLight();
  }
  const l = csqcLights[lno];
  vectorCopy(prGlobalVector(OFS_PARM0), l.origin);
  l.radius = prGlobalFloat(OFS_PARM1);
  vectorCopy(prGlobalVector(OFS_PARM2), l.colour);
  if (qcvm.prArgc > 3) l.style = prGlobalFloat(OFS_PARM3);
  if (qcvm.prArgc > 4) l.cubemapname = prGlobalString(OFS_PARM4);
  prSetGlobalFloat(OFS_RETURN, lno);
}

/**
 * void(float lno, float fld, __variant value) dynamiclight_set. Numbers past
 * the last make lights up to 1000, as FTEQW's does.
 * @see FTEQW engine/client/pr_csqc.c PF_R_DynamicLight_Set
 */
function pfDynamiclightSet(): void {
  const lno = prGlobalFloat(OFS_PARM0);
  const field = prGlobalFloat(OFS_PARM1) | 0;
  if (!(lno >= 0) || lno > MAX_CSQC_LIGHTS) return;
  const n = lno | 0;
  while (csqcLights.length <= n) csqcLights.push(new CsqcLight());
  const l = csqcLights[n];
  switch (field) {
    case LFIELD_ORIGIN:
      vectorCopy(prGlobalVector(OFS_PARM2), l.origin);
      break;
    case LFIELD_COLOUR:
      vectorCopy(prGlobalVector(OFS_PARM2), l.colour);
      break;
    case LFIELD_RADIUS:
      l.radius = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_FLAGS:
      l.flags = prGlobalFloat(OFS_PARM2) | 0;
      break;
    case LFIELD_STYLE:
      l.style = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_ANGLES:
      vectorCopy(prGlobalVector(OFS_PARM2), l.angles);
      break;
    case LFIELD_FOV:
      l.fov = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_NEARCLIP:
      l.nearclip = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_CORONA:
      l.corona = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_CORONASCALE:
      l.coronascale = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_CUBEMAPNAME:
      l.cubemapname = prGlobalString(OFS_PARM2);
      break;
    case LFIELD_STYLESTRING:
      l.stylestring = prGlobalString(OFS_PARM2);
      break;
    case LFIELD_AMBIENTSCALE:
      l.ambientscale = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_DIFFUSESCALE:
      l.diffusescale = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_SPECULARSCALE:
      l.specularscale = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_ROTATION:
      vectorCopy(prGlobalVector(OFS_PARM2), l.rotation);
      break;
    case LFIELD_DIETIME:
      l.die = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_RGBDECAY:
      vectorCopy(prGlobalVector(OFS_PARM2), l.rgbdecay);
      break;
    case LFIELD_RADIUSDECAY:
      l.radiusdecay = prGlobalFloat(OFS_PARM2);
      break;
    case LFIELD_OWNER:
      l.owner = negatedNumber(edictParm(OFS_PARM2));
      break;
    default:
      break;
  }
}

/**
 * __variant(float lno, float fld) dynamiclight_get: a field of a light, or for
 * (-1, -1) the number of lights. A number with no light answers 0.
 * Deviation: `LFIELD_NEARCLIP` answers its value (FTEQW writes it into the
 * argument, so the program reads 0).
 * @see FTEQW engine/client/pr_csqc.c PF_R_DynamicLight_Get
 */
function pfDynamiclightGet(): void {
  const lno = prGlobalFloat(OFS_PARM0);
  const field = prGlobalFloat(OFS_PARM1) | 0;
  const out = prGlobalVector(OFS_RETURN);
  if (!(lno >= 0) || lno >= csqcLights.length) {
    if (field === -1) prSetGlobalFloat(OFS_RETURN, csqcLights.length);
    else prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  const l = csqcLights[lno | 0];
  switch (field) {
    case LFIELD_ORIGIN:
      vectorCopy(l.origin, out);
      break;
    case LFIELD_COLOUR:
      vectorCopy(l.colour, out);
      break;
    case LFIELD_RADIUS:
      prSetGlobalFloat(OFS_RETURN, l.radius);
      break;
    case LFIELD_FLAGS:
      prSetGlobalFloat(OFS_RETURN, l.flags);
      break;
    case LFIELD_STYLE:
      prSetGlobalFloat(OFS_RETURN, l.style);
      break;
    case LFIELD_ANGLES:
      vectorCopy(l.angles, out);
      break;
    case LFIELD_FOV:
      prSetGlobalFloat(OFS_RETURN, l.fov);
      break;
    case LFIELD_NEARCLIP:
      prSetGlobalFloat(OFS_RETURN, l.nearclip);
      break;
    case LFIELD_CORONA:
      prSetGlobalFloat(OFS_RETURN, l.corona);
      break;
    case LFIELD_CORONASCALE:
      prSetGlobalFloat(OFS_RETURN, l.coronascale);
      break;
    case LFIELD_CUBEMAPNAME:
      prSetGlobalInt(OFS_RETURN, prSetTempString(l.cubemapname));
      break;
    case LFIELD_STYLESTRING:
      prSetGlobalInt(OFS_RETURN, prSetTempString(l.stylestring));
      break;
    case LFIELD_AMBIENTSCALE:
      prSetGlobalFloat(OFS_RETURN, l.ambientscale);
      break;
    case LFIELD_DIFFUSESCALE:
      prSetGlobalFloat(OFS_RETURN, l.diffusescale);
      break;
    case LFIELD_SPECULARSCALE:
      prSetGlobalFloat(OFS_RETURN, l.specularscale);
      break;
    case LFIELD_ROTATION:
      vectorCopy(l.rotation, out);
      break;
    case LFIELD_DIETIME:
      prSetGlobalFloat(OFS_RETURN, l.die);
      break;
    case LFIELD_RGBDECAY:
      vectorCopy(l.rgbdecay, out);
      break;
    case LFIELD_RADIUSDECAY:
      prSetGlobalFloat(OFS_RETURN, l.radiusdecay);
      break;
    case LFIELD_OWNER:
      prSetGlobalInt(OFS_RETURN, prEdictToProg(prEdictNum(-l.owner)));
      break;
    default:
      prSetGlobalInt(OFS_RETURN, 0);
      break;
  }
}

const _fwd = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);

/**
 * te_muzzleflash (by name): (entity) a short light in front of the entity
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_te_muzzleflash
 */
function pfTeMuzzleflash(): void {
  const ed = edictParm(OFS_PARM0);
  const dl = clAllocDlight(-ed.index);
  const v = ed.v;
  angleVectors(v.angles, _fwd, _right, _up);
  for (let i = 0; i < 3; i++) {
    dl.origin[i] = v.origin[i] + (i === 2 ? 16 : 0) + 18 * _fwd[i];
  }
  dl.radius = 200 + ((Math.random() * 32) | 0);
  dl.minlight = 32;
  dl.die = cl.time + 0.1;
}

// particles -- Quakespasm-Spiked pr_ext.c PF_cl_particleeffectnum

/**
 * The effects the program named itself: its `particleeffectnum` of a name the
 * server has not numbered gives the index here, negated. Slot 0 is unused.
 */
const localEffects: string[] = [""];

/**
 * The name of the effect a number stands for: the server's for a positive and
 * the program's for a negative; null for none
 */
function effectName(num: number): string | null {
  if (num > 0) return cl.particlePrecache[num] ?? null;
  if (num < 0) return -num < localEffects.length ? localEffects[-num] : null;
  return null;
}

/**
 * particleeffectnum #335: the number of an effect by name, 0 for an empty
 * name. The server's own number when it has one, else a negative one of the
 * program's, whether or not the effect exists.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_particleeffectnum
 */
function pfParticleeffectnum(): void {
  const name = prGlobalString(OFS_PARM0).toLowerCase();
  if (name.length === 0) {
    prSetGlobalFloat(OFS_RETURN, 0);
    return;
  }
  const server = cl.particlePrecache.indexOf(name);
  if (server > 0) {
    prSetGlobalFloat(OFS_RETURN, server);
    return;
  }
  let i = localEffects.indexOf(name, 1);
  if (i < 0) {
    if (localEffects.length >= MAX_PARTICLETYPES) {
      prRunError("PF_cl_particleeffectnum: overflow");
    }
    i = localEffects.push(name) - 1;
    clientEffects.pscriptPrecacheEffect(name);
  }
  prSetGlobalFloat(OFS_RETURN, -i);
}

/**
 * pointparticles #337: (effect, origin, [velocity, [count]]) once
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_pointparticles
 */
function pfPointparticles(): void {
  const argc = qcvm.prArgc;
  const name = effectName(prGlobalFloat(OFS_PARM0) | 0);
  const count = argc < 4 ? 1 : prGlobalFloat(OFS_PARM3) | 0;
  if (name === null || count <= 0) return;
  clientEffects.pscriptRunEffect(
    cl.worldmodel,
    name,
    prGlobalVector(OFS_PARM1),
    argc < 3 ? vec3Origin : prGlobalVector(OFS_PARM2),
    count,
    cl.time,
  );
}

/** The trail key of an entity of the program: below the beams' and the server's */
const TRAIL_KEYS = -0x10000;

/**
 * trailparticles #336: (effect, entity, start, end) along a line, under the
 * entity's own key in the program's namespace. Quakespasm-Spiked returns for
 * an effect number of 0 or below, which are all the program's own effects;
 * deviation: only 0 is refused. DarkPlaces' order, with the entity first, is
 * recognised as the server's is: a float's bits are no entity number.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_trailparticles
 */
function pfTrailparticles(): void {
  const entityFirst = prGlobalInt(OFS_PARM1) >>> 0 >= MAX_EDICTS;
  const efnum = prGlobalFloat(entityFirst ? OFS_PARM1 : OFS_PARM0) | 0;
  const name = effectName(efnum);
  if (name === null) return;
  clientEffects.pscriptTrail(
    cl.worldmodel,
    name,
    TRAIL_KEYS - edictParm(entityFirst ? OFS_PARM0 : OFS_PARM1).index,
    prGlobalVector(OFS_PARM2),
    prGlobalVector(OFS_PARM3),
    cl.time - cl.oldtime,
    cl.time,
    0,
  );
}

/**
 * particle #48: (origin, direction, colour, count), a scripted effect of
 * `pe_<colour>` or id's. A count of 255 is an explosion, as on the wire.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_particle
 */
function pfParticle(): void {
  const org = prGlobalVector(OFS_PARM0);
  const dir = prGlobalVector(OFS_PARM1);
  const color = prGlobalFloat(OFS_PARM2);
  let count = prGlobalFloat(OFS_PARM3);

  const world = cl.worldmodel;
  if (count === 255) {
    count = clientEffects.pscriptRunEffect(
        world,
        "te_explosion",
        org,
        dir,
        1,
        cl.time,
      ) ?
      0 :
      1024;
  } else if (
    clientEffects.pscriptRunParticle(world, org, dir, color, count | 0, cl.time)
  ) {
    count = 0;
  }
  if (count > 0) clParticles.runParticleEffect(org, dir, color, count | 0);
}

// temp entities -- Quakespasm-Spiked pr_ext.c PF_cl_te_*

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

/** The arguments of a point effect at the origin in the first parameter */
function pointArgs(): TempEntityArgs {
  const a = _args;
  a.count = 20;
  a.entity = 0;
  a.colorStart = a.colorLength = 0;
  a.radius = a.life = 0;
  a.hasRgb = false;
  a.model = null;
  vectorCopy(prGlobalVector(OFS_PARM0), a.pos);
  return a;
}

/** A builtin that draws the temp entity of this name at its origin */
function teAtOrigin(name: string): Builtin {
  return () => {
    gameClientState.tempEntities?.spawn(name, pointArgs());
  };
}

/** A builtin that draws a beam of this name: (owner, start, end) */
function teBeam(name: string): Builtin {
  return () => {
    const a = pointArgs();
    a.entity = negatedNumber(edictParm(OFS_PARM0));
    vectorCopy(prGlobalVector(OFS_PARM1), a.pos);
    vectorCopy(prGlobalVector(OFS_PARM2), a.end);
    gameClientState.tempEntities?.spawn(name, a);
  };
}

/**
 * te_explosion2 #427: (origin, colour, colour length). Quakespasm-Spiked
 * reads the length from the colour's parameter; deviation: the third.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_te_explosion2
 */
function pfTeExplosion2(): void {
  const a = pointArgs();
  a.colorStart = prGlobalFloat(OFS_PARM1) | 0;
  a.colorLength = prGlobalFloat(OFS_PARM2) | 0;
  gameClientState.tempEntities?.spawn("te_explosion2", a);
}

/**
 * te_customflash #417: (origin, radius, lifetime, colour)
 * @see DarkPlaces cl_parse.c CL_ParseTempEntity
 */
function pfTeCustomflash(): void {
  const a = pointArgs();
  a.radius = prGlobalFloat(OFS_PARM1);
  a.life = Math.max(prGlobalFloat(OFS_PARM2), 1 / 256);
  vectorCopy(prGlobalVector(OFS_PARM3), a.rgb);
  gameClientState.tempEntities?.spawn("te_customflash", a);
}

/**
 * te_particlerain #409 and te_particlesnow #410: (mins, maxs, velocity, count,
 * colour)
 */
function teWeather(name: string): Builtin {
  return () => {
    const a = pointArgs();
    vectorCopy(prGlobalVector(OFS_PARM1), a.end);
    vectorCopy(prGlobalVector(OFS_PARM2), a.dir);
    a.count = prGlobalFloat(OFS_PARM3) | 0;
    a.colorStart = prGlobalFloat(OFS_PARM4) | 0;
    gameClientState.tempEntities?.spawn(name, a);
  };
}

/**
 * The client's rows for effects and sound: name, builtin, number (0 counts
 * down from the table's end, reached by name). Only what draws or plays is
 * here: `checkextension` answers for a name once its number is bound, so
 * `te_blood`, `te_spark`, `te_smallflash`, `te_plasmaburn` and `te_flamejet`
 * (scripted effects only), `te_bloodshower`, `te_explosionrgb`,
 * `te_particlecube` and `effect` (not drawn) stay unbound.
 */
export const csqcFxRows: [string, Builtin, number][] = [
  ["sound", pfSound, 8],
  ["precache_sound", pfPrecacheSound, 19],
  ["lightstyle", pfLightstyle, 35],
  ["particle", pfParticle, 48],
  ["ambientsound", pfAmbientsound, 74],
  ["precache_sound2", pfPrecacheSound, 76],
  ["localsound", pfLocalsound, 177],
  ["dynamiclight_add", pfDynamiclightAdd, 305],
  ["dynamiclight_get", pfDynamiclightGet, 372],
  ["dynamiclight_set", pfDynamiclightSet, 373],
  ["particleeffectnum", pfParticleeffectnum, 335],
  ["trailparticles", pfTrailparticles, 336],
  ["pointparticles", pfPointparticles, 337],
  ["SetListener", pfSetlistener, 351],
  ["te_customflash", pfTeCustomflash, 417],
  ["te_gunshot", teAtOrigin("te_gunshot"), 418],
  ["te_spike", teAtOrigin("te_spike"), 419],
  ["te_superspike", teAtOrigin("te_superspike"), 420],
  ["te_explosion", teAtOrigin("te_explosion"), 421],
  ["te_tarexplosion", teAtOrigin("te_tarexplosion"), 422],
  ["te_wizspike", teAtOrigin("te_wizspike"), 423],
  ["te_knightspike", teAtOrigin("te_knightspike"), 424],
  ["te_lavasplash", teAtOrigin("te_lavasplash"), 425],
  ["te_teleport", teAtOrigin("te_teleport"), 426],
  ["te_explosion2", pfTeExplosion2, 427],
  ["te_lightning1", teBeam("te_lightning1"), 428],
  ["te_lightning2", teBeam("te_lightning2"), 429],
  ["te_lightning3", teBeam("te_lightning3"), 430],
  ["te_beam", teBeam("te_beam"), 431],
  ["te_gunshotquad", teAtOrigin("te_gunshotquad"), 412],
  ["te_spikequad", teAtOrigin("te_spikequad"), 413],
  ["te_superspikequad", teAtOrigin("te_superspikequad"), 414],
  ["te_explosionquad", teAtOrigin("te_explosionquad"), 415],
  ["te_particlerain", teWeather("te_particlerain"), 409],
  ["te_particlesnow", teWeather("te_particlesnow"), 410],
  ["pointsound", pfPointsound, 483],
  ["soundlength", pfSoundlength, 534],
  // by name
  ["adddynamiclight", pfDynamiclightAdd, 0],
  ["dynamiclight_spawnstatic", pfDynamiclightSpawnstatic, 0],
  ["getlightstyle", pfGetlightstyle, 0],
  ["getlightstylergb", pfGetlightstylergb, 0],
  ["stopsound", pfStopsound, 0],
  ["te_muzzleflash", pfTeMuzzleflash, 0],
];

/** Drops what a program left: its effect names and the listener it set */
export function csqcFxClear(): void {
  localEffects.length = 1;
  csqcLights.length = 0;
  csqcListener.defined = false;
  csqcListener.reverb = 0;
}
