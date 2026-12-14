// Origin: Ironwail Quake/gl_fog.c; Ironwail Quake/gl_sky.c
//
// Deliberate deviation: WinQuake and GLQuake have no fog. The 2021 rerelease
// maps set it with the worldspawn "fog" key and (mg1, mg3, dopa) with
// stuffcmd( "fog ..." ) from QuakeC, so this follows FitzQuake/Ironwail.
// See docs/archive/port-review.md section 7.
//
// This module is the client-side fog state (docs/design/engine-interfaces.md 2.6,
// decision 3) and does not import three: fogFillFrame resolves this frame's
// density, colour and sky fog into clFog, the RenderFrame's fog, and the
// renderer applies it (scene_passes.ts rSetupFog). fogInit binds the client's
// clock; until then the fades run against time 0, as with no client before.
// The rerelease QuakeC sets fog with stuffcmd, which reaches the client's
// command buffer. svc_fog (Fog_ParseServerMessage) comes only from FitzQuake
// 666 and RMQ 999 demos.
// Volumetric fog (r_vfog) is a stub in Ironwail and is left out.

import { SERVER_OK } from "../../platform/trust.ts";
import { ComParser, qAtof } from "../../util/tokenize.ts";
import { conPrintf } from "../../console/print.ts";
import { msgReadByte, msgReadShort } from "../../net/msg_read.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { qFormatFloat } from "../../vm/qc_sprintf.ts";
import type { Model } from "../../sim/model/types.ts";
import type { RenderFog } from "../../platform/ports/render_port.ts";

//  GLOBAL FOG

const DEFAULT_DENSITY = 0.0;
const DEFAULT_GRAY = 0.3;

/** @see Ironwail Quake/gl_fog.c fog_density */
let fogDensity = DEFAULT_DENSITY;
/** @see Ironwail Quake/gl_fog.c fog_red */
let fogRed = DEFAULT_GRAY;
/** @see Ironwail Quake/gl_fog.c fog_green */
let fogGreen = DEFAULT_GRAY;
/** @see Ironwail Quake/gl_fog.c fog_blue */
let fogBlue = DEFAULT_GRAY;

/** @see Ironwail Quake/gl_fog.c old_density */
let oldDensity = DEFAULT_DENSITY;
/** @see Ironwail Quake/gl_fog.c old_red */
let oldRed = DEFAULT_GRAY;
/** @see Ironwail Quake/gl_fog.c old_green */
let oldGreen = DEFAULT_GRAY;
/** @see Ironwail Quake/gl_fog.c old_blue */
let oldBlue = DEFAULT_GRAY;

/** @see Ironwail Quake/gl_fog.c fade_time */
let fadeTime = 0; // duration of fade
/** @see Ironwail Quake/gl_fog.c fade_done */
let fadeDone = 0; // time when fade will be done

// gl_sky.c
// SERVER_OK: Copper, Alkaline, progs_dump fog.qc; AD globalfog.qc
export const r_skyfog = new Cvar("r_skyfog", "0.5", false, false, SERVER_OK);
let skyfog = 0.5; // ericw
// r_skyfog's value when it last applied. Ironwail's cvar callback
// (R_SetSkyfog_f) overrides the worldspawn's skyfog when the cvar is set;
// this port's cvars have no callbacks, so fogFillFrame applies a change.
let _seenSkyFog = 0.5;

// The client's clock (cl.time through the RenderFrame), bound by fogInit.
/** What the fades read of the client: cl.time */
interface FogClock {
  readonly time: number;
}

let _clock: FogClock | null = null;

/** Binds the clock the fades run against (tests pass `cl`). */
export function fogSetClock(clock: FogClock | null): void {
  _clock = clock;
}

/** What fogGetState returns: the current fog and the fade it is in */
interface FogState {
  density: number;
  red: number;
  green: number;
  blue: number;
  oldDensity: number;
  oldRed: number;
  oldGreen: number;
  oldBlue: number;
  fadeTime: number;
  fadeDone: number;
  skyfog: number;
}

export function fogGetState(): FogState {
  return {
    density: fogDensity,
    red: fogRed,
    green: fogGreen,
    blue: fogBlue,
    oldDensity,
    oldRed,
    oldGreen,
    oldBlue,
    fadeTime,
    fadeDone,
    skyfog,
  };
}

/**
 * update internal variables
 * @see Ironwail Quake/gl_fog.c Fog_Update
 */
export function fogUpdate(
  density: number,
  red: number,
  green: number,
  blue: number,
  time: number,
): void {
  const clTime = _clock !== null ? _clock.time : 0;
  // save previous settings for fade
  if (time > 0) {
    // check for a fade in progress
    if (_clock !== null && fadeDone > clTime) {
      const f = (fadeDone - clTime) / fadeTime;
      oldDensity = f * oldDensity + (1.0 - f) * fogDensity;
      oldRed = f * oldRed + (1.0 - f) * fogRed;
      oldGreen = f * oldGreen + (1.0 - f) * fogGreen;
      oldBlue = f * oldBlue + (1.0 - f) * fogBlue;
    } else {
      oldDensity = fogDensity;
      oldRed = fogRed;
      oldGreen = fogGreen;
      oldBlue = fogBlue;
    }
  }

  fogDensity = density;
  fogRed = red;
  fogGreen = green;
  fogBlue = blue;
  fadeTime = time;
  fadeDone = clTime + time;
}

/**
 * handle an SVC_FOG message from server
 * @see Ironwail Quake/gl_fog.c Fog_ParseServerMessage
 */
export function fogParseServerMessage(): void {
  const density = msgReadByte() / 255.0;
  const red = msgReadByte() / 255.0;
  const green = msgReadByte() / 255.0;
  const blue = msgReadByte() / 255.0;
  let time = msgReadShort() / 100.0;
  if (time < 0.0) time = 0.0;

  fogUpdate(density, red, green, blue, time);
}

function _g(v: number) {
  return qFormatFloat("g", 0, -1, -1, v);
}

/**
 * handle the 'fog' console command
 * @see Ironwail Quake/gl_fog.c Fog_FogCommand_f
 */
export function fogFogCommandF(): void {
  let d, r, g, b, t;

  switch (cmdArgc()) {
    default:
    case 1:
      conPrintf("usage:\n");
      conPrintf("   fog <density>\n");
      conPrintf("   fog <red> <green> <blue>\n");
      conPrintf("   fog <density> <red> <green> <blue>\n");
      conPrintf("current values:\n");
      conPrintf('   "density" is "' + _g(fogDensity) + '"\n');
      conPrintf('   "red"     is "' + _g(fogRed) + '"\n');
      conPrintf('   "green"   is "' + _g(fogGreen) + '"\n');
      conPrintf('   "blue"    is "' + _g(fogBlue) + '"\n');
      return;
    case 2:
      d = qAtof(cmdArgv(1));
      t = 0.0;
      r = fogRed;
      g = fogGreen;
      b = fogBlue;
      break;
    case 3: // TEST
      d = qAtof(cmdArgv(1));
      t = qAtof(cmdArgv(2));
      r = fogRed;
      g = fogGreen;
      b = fogBlue;
      break;
    case 4:
      d = fogDensity;
      t = 0.0;
      r = qAtof(cmdArgv(1));
      g = qAtof(cmdArgv(2));
      b = qAtof(cmdArgv(3));
      break;
    case 5:
      d = qAtof(cmdArgv(1));
      r = qAtof(cmdArgv(2));
      g = qAtof(cmdArgv(3));
      b = qAtof(cmdArgv(4));
      t = 0.0;
      break;
    case 6: // TEST
      d = qAtof(cmdArgv(1));
      r = qAtof(cmdArgv(2));
      g = qAtof(cmdArgv(3));
      b = qAtof(cmdArgv(4));
      t = qAtof(cmdArgv(5));
      break;
  }

  if (d < 0.0) d = 0.0;
  if (r < 0.0) r = 0.0;
  else if (r > 1.0) r = 1.0;
  if (g < 0.0) g = 0.0;
  else if (g > 1.0) g = 1.0;
  if (b < 0.0) b = 0.0;
  else if (b > 1.0) b = 1.0;
  fogUpdate(d, r, g, b, t);
}

/**
 * sscanf( value, "%f %f %f %f", ... ): fills the outputs left to right and stops
 * at the first field that isn't a number, so later fields keep their values.
 */
const _scanFloat = /\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;

export function fogScanFloats(value: string, out: number[]): number {
  _scanFloat.lastIndex = 0;
  let n = 0;
  while (n < out.length) {
    const m = _scanFloat.exec(value);
    if (m === null) {
      break;
    }
    out[n++] = parseFloat(m[1]);
  }

  return n;
}

const _fogScan = [0, 0, 0, 0];

// worldspawn key: a leading '_' and trailing spaces removed
function _worldspawnKey(token: string) {
  return (token.charAt(0) === "_" ? token.substring(1) : token).replace(
    / +$/,
    "",
  );
}

/**
 * called at map load
 * @see Ironwail Quake/gl_fog.c Fog_ParseWorldspawn
 */
export function fogParseWorldspawn(entities: string | null | undefined): void {
  // initially no fog
  fogDensity = DEFAULT_DENSITY;
  fogRed = DEFAULT_GRAY;
  fogGreen = DEFAULT_GRAY;
  fogBlue = DEFAULT_GRAY;

  oldDensity = DEFAULT_DENSITY;
  oldRed = DEFAULT_GRAY;
  oldGreen = DEFAULT_GRAY;
  oldBlue = DEFAULT_GRAY;

  fadeTime = 0.0;
  fadeDone = 0.0;

  if (entities === null || entities === undefined) {
    return;
  }

  const parser = new ComParser(entities);
  if (parser.next() === false) {
    return; // error
  }
  if (parser.token.charAt(0) !== "{") {
    return; // error
  }
  while (true) {
    if (parser.next() === false) {
      return; // error
    }
    if (parser.token.charAt(0) === "}") {
      break; // end of worldspawn
    }
    const key = _worldspawnKey(parser.token);
    if (parser.next() === false) {
      return; // error
    }

    if (key === "fog") {
      _fogScan[0] = fogDensity;
      _fogScan[1] = fogRed;
      _fogScan[2] = fogGreen;
      _fogScan[3] = fogBlue;
      fogScanFloats(parser.token, _fogScan);
      fogDensity = _fogScan[0];
      fogRed = _fogScan[1];
      fogGreen = _fogScan[2];
      fogBlue = _fogScan[3];
    }
  }
}

// Sky_NewMap (gl_sky.c), the skyfog part
//
// The worldspawn "skyfog" key overrides r_skyfog for this map. The skybox
// part ("sky") is skyNewMap in sky.ts.
export function skyParseSkyfog(entities: string | null | undefined): void {
  skyfog = r_skyfog.value;
  _seenSkyFog = r_skyfog.value;

  if (entities === null || entities === undefined) {
    return;
  }

  const parser = new ComParser(entities);
  if (parser.next() === false) {
    return; // error
  }
  if (parser.token.charAt(0) !== "{") {
    return; // error
  }
  while (true) {
    if (parser.next() === false) {
      return; // error
    }
    if (parser.token.charAt(0) === "}") {
      break; // end of worldspawn
    }
    const key = _worldspawnKey(parser.token);
    if (parser.next() === false) {
      return; // error
    }

    if (key === "skyfog") {
      const v = parseFloat(parser.token); // atof
      skyfog = Number.isNaN(v) ? 0 : v;
    }
  }
}

// fogGetColor
//
// calculates fog color for this frame, taking into account fade times
const _fogColor = new Float32Array(4);

/** @see Ironwail Quake/gl_fog.c Fog_GetColor */
export function fogGetColor(): Float32Array {
  const c = _fogColor;
  const clTime = _clock !== null ? _clock.time : 0;

  if (fadeDone > clTime) {
    const f = (fadeDone - clTime) / fadeTime;
    c[0] = f * oldRed + (1.0 - f) * fogRed;
    c[1] = f * oldGreen + (1.0 - f) * fogGreen;
    c[2] = f * oldBlue + (1.0 - f) * fogBlue;
    c[3] = 1.0;
  } else {
    c[0] = fogRed;
    c[1] = fogGreen;
    c[2] = fogBlue;
    c[3] = 1.0;
  }

  for (let i = 0; i < 3; i++) {
    c[i] = Math.min(Math.max(c[i], 0), 1);
  }

  // find closest 24-bit RGB value, so solid-colored sky can match the fog perfectly
  for (let i = 0; i < 3; i++) {
    c[i] = Math.round(c[i] * 255) / 255;
  }

  return c;
}

/**
 * returns current density of fog
 * @see Ironwail Quake/gl_fog.c Fog_GetDensity
 */
export function fogGetDensity(): number {
  const clTime = _clock !== null ? _clock.time : 0;
  if (fadeDone > clTime) {
    const f = (fadeDone - clTime) / fadeTime;
    return f * oldDensity + (1.0 - f) * fogDensity;
  }

  return fogDensity;
}

/**
 * The RenderFrame's fog (docs/design/engine-interfaces.md 2.6). One object for the
 * client's lifetime: `color` is fogGetColor's own array, so the renderer's
 * fog uniforms change values, never identity (#346).
 */
export const clFog: RenderFog = { density: 0, color: _fogColor, skyfog: 0.5 };

/**
 * Ironwail Fog_SetupFrame, steps 1 and 2: the r_skyfog change and this
 * frame's density and colour, into clFog. vRenderView calls it before
 * renderView, and clParseServerInfo before the warm-up, so the warm-up
 * compiles with the first frame's fog. The renderer applies clFog
 * (scene_passes.ts rSetupFog: glSetSkyFog and the scene's FogExp2).
 */
export function fogFillFrame(): void {
  if (r_skyfog.value !== _seenSkyFog) {
    _seenSkyFog = r_skyfog.value;
    skyfog = r_skyfog.value; // R_SetSkyfog_f
  }

  clFog.density = fogGetDensity();
  fogGetColor(); // fills clFog.color
  clFog.skyfog = skyfog;
}

//  INIT

/**
 * called whenever a map is loaded
 * @see Ironwail Quake/gl_fog.c Fog_NewMap
 */
export function fogNewMap(worldmodel: Model | null | undefined): void {
  const entities = worldmodel !== null && worldmodel !== undefined ?
    worldmodel.entities :
    null;
  skyParseSkyfog(entities); // gl_sky.c Sky_NewMap
  fogParseWorldspawn(entities); // for global fog
}

/**
 * called when quake initializes. Web port: the client calls it (it was in
 * rInit) with its clock, so hosts without a renderer keep the fog state.
 * @see Ironwail Quake/gl_fog.c Fog_Init
 */
export function fogInit(clock: FogClock | null = null): void {
  _clock = clock;
  // SERVER_OK: quakec_mg1/mg3 fog.qc, Copper, Alkaline, progs_dump, AD
  cmdAddCommand("fog", fogFogCommandF, SERVER_OK);
  cvarRegisterVariable(r_skyfog); // gl_sky.c Sky_Init

  // set up global fog
  fogDensity = DEFAULT_DENSITY;
  fogRed = DEFAULT_GRAY;
  fogGreen = DEFAULT_GRAY;
  fogBlue = DEFAULT_GRAY;
}
