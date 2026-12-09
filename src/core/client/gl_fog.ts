// Origin: Ironwail Quake/gl_fog.c; Ironwail Quake/gl_sky.c
//
// Deliberate deviation: WinQuake and GLQuake have no fog. The 2021 rerelease
// maps set it with the worldspawn "fog" key and (mg1, mg3, dopa) with
// stuffcmd( "fog ..." ) from QuakeC, so this follows FitzQuake/Ironwail.
// See docs/archive/port-review.md section 7.
//
// This module is the client-side fog state (docs/design/engine-interfaces.md 2.6,
// decision 3) and does not import three: Fog_FillFrame resolves this frame's
// density, colour and sky fog into cl_fog, the RenderFrame's fog, and the
// renderer applies it (gl_rmain.ts R_SetupFog). Fog_Init binds the client's
// clock; until then the fades run against time 0, as with no client before.
// The rerelease QuakeC sets fog with stuffcmd, which reaches the client's
// command buffer. svc_fog (Fog_ParseServerMessage) comes only from FitzQuake
// 666 and RMQ 999 demos.
// Volumetric fog (r_vfog) is a stub in Ironwail and is left out.

import { SERVER_OK } from "../../platform/trust.ts";
import {
  ComParser,
  Con_Printf,
  MSG_ReadByte,
  MSG_ReadShort,
  Q_atof,
} from "../common/common.ts";
import { Cmd_AddCommand, Cmd_Argc, Cmd_Argv } from "../console/cmd.ts";
import { Cvar_RegisterVariable, cvar_t } from "../console/cvar.ts";
import { Q_FormatFloat } from "../progs/pr_sprintf.ts";
import type { model_t } from "../model/mod_types.ts";
import type { RenderFog } from "../render_port.ts";

//  GLOBAL FOG

const DEFAULT_DENSITY = 0.0;
const DEFAULT_GRAY = 0.3;

let fog_density = DEFAULT_DENSITY;
let fog_red = DEFAULT_GRAY;
let fog_green = DEFAULT_GRAY;
let fog_blue = DEFAULT_GRAY;

let old_density = DEFAULT_DENSITY;
let old_red = DEFAULT_GRAY;
let old_green = DEFAULT_GRAY;
let old_blue = DEFAULT_GRAY;

let fade_time = 0; // duration of fade
let fade_done = 0; // time when fade will be done

// gl_sky.c
// SERVER_OK: Copper, Alkaline, progs_dump fog.qc; AD globalfog.qc
export const r_skyfog = new cvar_t("r_skyfog", "0.5", false, false, SERVER_OK);
let skyfog = 0.5; // ericw
// r_skyfog's value when it last applied. Ironwail's cvar callback
// (R_SetSkyfog_f) overrides the worldspawn's skyfog when the cvar is set;
// this port's cvars have no callbacks, so Fog_FillFrame applies a change.
let _seenSkyFog = 0.5;

// The client's clock (cl.time through the RenderFrame), bound by Fog_Init.
/** What the fades read of the client: cl.time */
export interface FogClock {
  readonly time: number;
}

let _clock: FogClock | null = null;

/** Binds the clock the fades run against (tests pass `cl`). */
export function Fog_SetClock(clock: FogClock | null): void {
  _clock = clock;
}

/** What Fog_GetState returns: the current fog and the fade it is in */
export interface FogState {
  density: number;
  red: number;
  green: number;
  blue: number;
  old_density: number;
  old_red: number;
  old_green: number;
  old_blue: number;
  fade_time: number;
  fade_done: number;
  skyfog: number;
}

export function Fog_GetState(): FogState {
  return {
    density: fog_density,
    red: fog_red,
    green: fog_green,
    blue: fog_blue,
    old_density,
    old_red,
    old_green,
    old_blue,
    fade_time,
    fade_done,
    skyfog,
  };
}

/** update internal variables */
export function Fog_Update(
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
    if (_clock !== null && fade_done > clTime) {
      const f = (fade_done - clTime) / fade_time;
      old_density = f * old_density + (1.0 - f) * fog_density;
      old_red = f * old_red + (1.0 - f) * fog_red;
      old_green = f * old_green + (1.0 - f) * fog_green;
      old_blue = f * old_blue + (1.0 - f) * fog_blue;
    } else {
      old_density = fog_density;
      old_red = fog_red;
      old_green = fog_green;
      old_blue = fog_blue;
    }
  }

  fog_density = density;
  fog_red = red;
  fog_green = green;
  fog_blue = blue;
  fade_time = time;
  fade_done = clTime + time;
}

/** handle an SVC_FOG message from server */
export function Fog_ParseServerMessage(): void {
  const density = MSG_ReadByte() / 255.0;
  const red = MSG_ReadByte() / 255.0;
  const green = MSG_ReadByte() / 255.0;
  const blue = MSG_ReadByte() / 255.0;
  let time = MSG_ReadShort() / 100.0;
  if (time < 0.0) time = 0.0;

  Fog_Update(density, red, green, blue, time);
}

function _g(v: number) {
  return Q_FormatFloat("g", 0, -1, -1, v);
}

/** handle the 'fog' console command */
export function Fog_FogCommand_f(): void {
  let d, r, g, b, t;

  switch (Cmd_Argc()) {
    default:
    case 1:
      Con_Printf("usage:\n");
      Con_Printf("   fog <density>\n");
      Con_Printf("   fog <red> <green> <blue>\n");
      Con_Printf("   fog <density> <red> <green> <blue>\n");
      Con_Printf("current values:\n");
      Con_Printf('   "density" is "' + _g(fog_density) + '"\n');
      Con_Printf('   "red"     is "' + _g(fog_red) + '"\n');
      Con_Printf('   "green"   is "' + _g(fog_green) + '"\n');
      Con_Printf('   "blue"    is "' + _g(fog_blue) + '"\n');
      return;
    case 2:
      d = Q_atof(Cmd_Argv(1));
      t = 0.0;
      r = fog_red;
      g = fog_green;
      b = fog_blue;
      break;
    case 3: // TEST
      d = Q_atof(Cmd_Argv(1));
      t = Q_atof(Cmd_Argv(2));
      r = fog_red;
      g = fog_green;
      b = fog_blue;
      break;
    case 4:
      d = fog_density;
      t = 0.0;
      r = Q_atof(Cmd_Argv(1));
      g = Q_atof(Cmd_Argv(2));
      b = Q_atof(Cmd_Argv(3));
      break;
    case 5:
      d = Q_atof(Cmd_Argv(1));
      r = Q_atof(Cmd_Argv(2));
      g = Q_atof(Cmd_Argv(3));
      b = Q_atof(Cmd_Argv(4));
      t = 0.0;
      break;
    case 6: // TEST
      d = Q_atof(Cmd_Argv(1));
      r = Q_atof(Cmd_Argv(2));
      g = Q_atof(Cmd_Argv(3));
      b = Q_atof(Cmd_Argv(4));
      t = Q_atof(Cmd_Argv(5));
      break;
  }

  if (d < 0.0) d = 0.0;
  if (r < 0.0) r = 0.0;
  else if (r > 1.0) r = 1.0;
  if (g < 0.0) g = 0.0;
  else if (g > 1.0) g = 1.0;
  if (b < 0.0) b = 0.0;
  else if (b > 1.0) b = 1.0;
  Fog_Update(d, r, g, b, t);
}

/**
 * sscanf( value, "%f %f %f %f", ... ): fills the outputs left to right and stops
 * at the first field that isn't a number, so later fields keep their values.
 */
const _scanFloat = /\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;

export function Fog_ScanFloats(value: string, out: number[]): number {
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

/** called at map load */
export function Fog_ParseWorldspawn(entities: string | null | undefined): void {
  // initially no fog
  fog_density = DEFAULT_DENSITY;
  fog_red = DEFAULT_GRAY;
  fog_green = DEFAULT_GRAY;
  fog_blue = DEFAULT_GRAY;

  old_density = DEFAULT_DENSITY;
  old_red = DEFAULT_GRAY;
  old_green = DEFAULT_GRAY;
  old_blue = DEFAULT_GRAY;

  fade_time = 0.0;
  fade_done = 0.0;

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
      _fogScan[0] = fog_density;
      _fogScan[1] = fog_red;
      _fogScan[2] = fog_green;
      _fogScan[3] = fog_blue;
      Fog_ScanFloats(parser.token, _fogScan);
      fog_density = _fogScan[0];
      fog_red = _fogScan[1];
      fog_green = _fogScan[2];
      fog_blue = _fogScan[3];
    }
  }
}

// Sky_NewMap (gl_sky.c), the skyfog part
//
// The worldspawn "skyfog" key overrides r_skyfog for this map. The skybox
// part ("sky") is Sky_NewMap in gl_sky.ts.
export function Sky_ParseSkyfog(entities: string | null | undefined): void {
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

// Fog_GetColor
//
// calculates fog color for this frame, taking into account fade times
const _fogColor = new Float32Array(4);

export function Fog_GetColor(): Float32Array {
  const c = _fogColor;
  const clTime = _clock !== null ? _clock.time : 0;

  if (fade_done > clTime) {
    const f = (fade_done - clTime) / fade_time;
    c[0] = f * old_red + (1.0 - f) * fog_red;
    c[1] = f * old_green + (1.0 - f) * fog_green;
    c[2] = f * old_blue + (1.0 - f) * fog_blue;
    c[3] = 1.0;
  } else {
    c[0] = fog_red;
    c[1] = fog_green;
    c[2] = fog_blue;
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

/** returns current density of fog */
export function Fog_GetDensity(): number {
  const clTime = _clock !== null ? _clock.time : 0;
  if (fade_done > clTime) {
    const f = (fade_done - clTime) / fade_time;
    return f * old_density + (1.0 - f) * fog_density;
  }

  return fog_density;
}

/**
 * The RenderFrame's fog (docs/design/engine-interfaces.md 2.6). One object for the
 * client's lifetime: `color` is Fog_GetColor's own array, so the renderer's
 * fog uniforms change values, never identity (#346).
 */
export const cl_fog: RenderFog = { density: 0, color: _fogColor, skyfog: 0.5 };

/**
 * Ironwail Fog_SetupFrame, steps 1 and 2: the r_skyfog change and this
 * frame's density and colour, into cl_fog. V_RenderView calls it before
 * renderView, and CL_ParseServerInfo before the warm-up, so the warm-up
 * compiles with the first frame's fog. The renderer applies cl_fog
 * (gl_rmain.ts R_SetupFog: GL_SetSkyFog and the scene's FogExp2).
 */
export function Fog_FillFrame(): void {
  if (r_skyfog.value !== _seenSkyFog) {
    _seenSkyFog = r_skyfog.value;
    skyfog = r_skyfog.value; // R_SetSkyfog_f
  }

  cl_fog.density = Fog_GetDensity();
  Fog_GetColor(); // fills cl_fog.color
  cl_fog.skyfog = skyfog;
}

//  INIT

/** called whenever a map is loaded */
export function Fog_NewMap(worldmodel: model_t | null | undefined): void {
  const entities = worldmodel !== null && worldmodel !== undefined ?
    worldmodel.entities :
    null;
  Sky_ParseSkyfog(entities); // gl_sky.c Sky_NewMap
  Fog_ParseWorldspawn(entities); // for global fog
}

/**
 * called when quake initializes. Web port: the client calls it (it was in
 * R_Init) with its clock, so hosts without a renderer keep the fog state.
 */
export function Fog_Init(clock: FogClock | null = null): void {
  _clock = clock;
  // SERVER_OK: quakec_mg1/mg3 fog.qc, Copper, Alkaline, progs_dump, AD
  Cmd_AddCommand("fog", Fog_FogCommand_f, SERVER_OK);
  Cvar_RegisterVariable(r_skyfog); // gl_sky.c Sky_Init

  // set up global fog
  fog_density = DEFAULT_DENSITY;
  fog_red = DEFAULT_GRAY;
  fog_green = DEFAULT_GRAY;
  fog_blue = DEFAULT_GRAY;
}
