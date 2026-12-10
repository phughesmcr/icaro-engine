// Origin: Ironwail Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_rmain.c; Quakespasm-Spiked Quake/mathlib.c
// Skyboxes: Sky_LoadSkyBox, Sky_NewMap, Sky_SkyCommand_f and Sky_ClearAll.
// Skyrooms (Quakespasm-Spiked): the skyroom settings and its camera;
// gl_rmain.ts draws it behind the sky surfaces.
//
// Not in WinQuake: id's GLQuake draws only the scrolling sky (gl_warp.c).
// The skyfog part of Sky_NewMap is Sky_ParseSkyfog in gl_fog.ts, and the
// scrolling sky is drawn by R_DrawSkyChain in gl_skychain.ts, which also draws
// the box: Ironwail's cubemap path (R_DrawBrushModels_SkyCubemap) samples the
// box on the sky surfaces themselves.
//
// Deliberate deviations from Ironwail:
// - The faces are fetched on demand (pak.ts defers .tga files), so the box
//   appears once they arrive; the scrolling sky shows until then.
// - Ironwail draws faces that aren't all square and the same size as six
//   separate box sides. The rerelease add-ons ship only square, same-size
//   faces, so such a set warns and keeps the scrolling sky.
// - Ironwail keeps every box loaded since the last map unload; this keeps
//   only the current one, and drops it on a map that doesn't use it.
// - r_fastsky, r_skyalpha and the skywind commands are not ported.

import { SERVER_OK } from "../platform/trust.ts";
import * as THREE from "three";
import { Con_Printf, Q_atof } from "../core/common/common.ts";
import { parseWorldspawn } from "../core/common/worldspawn.ts";
import {
  AngleVectors,
  RotatePointAroundVector,
  VectorNormalize,
} from "../core/common/mathlib.ts";
import { Cmd_AddCommand, Cmd_Argc, Cmd_Argv } from "../core/console/cmd.ts";
import {} from "../core/console/cvar.ts";
import { COM_EnsureFile } from "../core/pak/pak.ts";
import { URLCfg_AssetPathIsSafe } from "../platform/sys.ts";
import { Image_LoadImage, type image_t } from "../core/draw/image.ts";

const suf = ["rt", "bk", "lf", "ft", "up", "dn"];

// The GL cubemap faces (+X, -X, +Y, -Y, +Z, -Z) as indices into suf:
// ft/bk/up/dn/rt/lf. R_DrawSkyChain's shader looks the box up with
// ( -dir.y, dir.z, dir.x ) for the Quake-space direction dir, as Ironwail's.
export const cubemap_order: number[] = [3, 1, 4, 5, 0, 2];

/** A loaded box: its name and the cubemap built from its faces. */
interface SkyBox {
  name: string;
  cubemap: THREE.CubeTexture;
}

/** Sky_LoadSkyBoxFaces' result: the six RGBA faces in cubemap_order. */
interface SkyBoxFaces {
  size: number;
  faces: (Uint8Array | null)[];
}

// The loaded box, or null for the scrolling sky
let skybox: SkyBox | null = null;
// The box asked for, loaded or still being fetched ('' for none)
let skybox_name = "";
// Bumped by every change of skybox_name, so a fetch that completes after the
// map or the sky changed is dropped
let skybox_serial = 0;
// The last loaded box, reused when a map asks for it again
let skybox_cache: SkyBox | null = null;

function Sky_SkyBoxFilename(name: string, i: number): string {
  return "gfx/env/" + name + suf[i];
}

/**
 * The image part of Sky_LoadSkyBox, from files already fetched. Returns
 * { size, faces } with faces the six RGBA faces in cubemap_order (null for a
 * missing one, which is drawn black), or null when no face loaded or they
 * aren't all square and the same size.
 */
export function Sky_LoadSkyBoxFaces(name: string): SkyBoxFaces | null {
  const data: (image_t | null)[] = new Array(6);
  let numloaded = 0;
  let samesize = 0;

  for (let i = 0; i < 6; i++) {
    const filename = Sky_SkyBoxFilename(name, i);
    const image = Image_LoadImage(filename);
    data[i] = image;
    if (image !== null) {
      numloaded++;
      if (image.width !== image.height) {
        samesize = -1;
      } else if (samesize === 0) {
        samesize = image.width;
      } else if (samesize !== image.width) {
        samesize = -1;
      }
    } else {
      Con_Printf("Couldn't load " + filename + "\n");
    }
  }

  if (numloaded === 0) { // go back to scrolling sky if skybox is totally missing
    return null;
  }

  if (samesize <= 0) {
    Con_Printf(
      "Skybox " + name + ": the faces are not all square and the same size\n",
    );
    return null;
  }

  const faces: (Uint8Array | null)[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const image = data[cubemap_order[i]];
    faces[i] = image !== null ? image.data : null;
  }

  return { size: samesize, faces };
}

function Sky_CreateCubemap(
  size: number,
  faces: (Uint8Array | null)[],
): THREE.CubeTexture {
  const images: THREE.DataTexture[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const pixels = faces[i] !== null ?
      faces[i] :
      new Uint8Array(size * size * 4);
    images[i] = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  }

  // flipY stays false: the rows go up top first, as Ironwail's TexMgr does
  const cubemap = new THREE.CubeTexture(images);
  cubemap.format = THREE.RGBAFormat;
  cubemap.colorSpace = THREE.SRGBColorSpace;
  cubemap.magFilter = THREE.LinearFilter;
  cubemap.minFilter = THREE.LinearMipmapLinearFilter; // TEXPREF_MIPMAP
  cubemap.generateMipmaps = true;
  cubemap.needsUpdate = true;
  return cubemap;
}

function Sky_FreeSkyBox(sky: SkyBox | null): void {
  if (sky !== null) {
    sky.cubemap.dispose();
  }
}

/** The end of Sky_LoadSkyBox, once the faces are available */
function Sky_InstallSkyBox(name: string): void {
  const loaded = Sky_LoadSkyBoxFaces(name);
  if (loaded === null) {
    skybox = null;
    skybox_name = ""; // so asking again retries, as Ironwail does
    return;
  }

  // skybox is null while a fetch is pending, so the cache is not in use
  Sky_FreeSkyBox(skybox_cache);

  skybox = { name, cubemap: Sky_CreateCubemap(loaded.size, loaded.faces) };
  skybox_cache = skybox;
}

/**
 * Returns a Promise that settles when the box is in place (or failed), for
 * the tests; callers don't need to wait for it.
 */
export function Sky_LoadSkyBox(name: string): Promise<void> {
  // Deviation: the name comes from a map or a server and goes into a fetched
  // path, so one that could leave gfx/env/ turns the box off. A final "/"
  // names a folder of faces
  if (name !== "" && !URLCfg_AssetPathIsSafe(name.replace(/\/$/, ""))) {
    Con_Printf("Bad skybox name\n");
    name = "";
  }

  if (skybox_name === name) {
    return Promise.resolve(); // no change
  }

  skybox_serial++;
  skybox_name = name;

  // turn off skybox if sky is set to ""
  if (name === "") {
    skybox = null;
    return Promise.resolve();
  }

  // check if already loaded
  if (skybox_cache !== null && skybox_cache.name === name) {
    skybox = skybox_cache;
    return Promise.resolve();
  }

  // the scrolling sky until the faces arrive
  skybox = null;

  const serial = skybox_serial;
  const fetches: Promise<boolean>[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    fetches[i] = COM_EnsureFile(Sky_SkyBoxFilename(name, i) + ".tga");
  }

  return Promise.all(fetches).then(() => {
    if (serial === skybox_serial) {
      Sky_InstallSkyBox(name);
    }
  });
}

/**
 * Called on map unload/game change. Ironwail frees every box here; this
 * keeps the last one for a map that asks for it again (Sky_NewMap frees it
 * otherwise).
 */
export function Sky_ClearAll(): void {
  skyroom.enabled = false;
  skybox_serial++;
  skybox = null;
  skybox_name = "";
}

/**
 * The skybox part. Ironwail reads the worldspawn's "sky" key (with or without
 * the leading '_' mappers use), and also accepts Half-Life's "skyname" and
 * Quake Live's "qlsky". Returns the Promise from Sky_LoadSkyBox.
 */
export function Sky_NewMap(
  entities: string | null | undefined,
): Promise<void> {
  Sky_ClearAll();

  let name = "";
  parseWorldspawn(entities, (key: string, value: string) => {
    if (key === "sky" || key === "skyname" || key === "qlsky") {
      name = value;
    } else if (key === "skyroom") {
      // "_skyroom" "x y z paralax speed axis_x axis_y axis_z"
      Sky_SetSkyRoom(value.trim().split(/\s+/));
    }
  });

  if (skybox_cache !== null && skybox_cache.name !== name) {
    Sky_FreeSkyBox(skybox_cache);
    skybox_cache = null;
  }

  return Sky_LoadSkyBox(name);
}

export function Sky_SkyCommand_f(): void {
  switch (Cmd_Argc()) {
    case 1:
      Con_Printf('"sky" is "' + skybox_name + '"\n');
      break;
    case 2:
      Sky_LoadSkyBox(Cmd_Argv(1));
      break;
    default:
      Con_Printf("usage: sky <skyname>\n");
  }
}

/**
 * The map's skyroom: a part of the world drawn behind the sky surfaces, from a
 * camera at `origin` (x, y, z), which follows the view by `origin[3]` (paralax)
 * and turns about the axis `orientation[0..2]` at `orientation[3]` degrees a
 * second.
 *
 * @see Quakespasm-Spiked Quake/gl_sky.c skyroom_enabled, skyroom_origin,
 * skyroom_orientation
 */
export const skyroom = {
  enabled: false,
  origin: new Float32Array(4),
  orientation: new Float32Array(4),
};

// origin x y z paralax, then speed axis_x axis_y axis_z; the rest are 0
function Sky_SetSkyRoom(args: readonly string[]): void {
  const arg = (i: number) => i < args.length ? Q_atof(args[i]) : 0;
  for (let i = 0; i < 4; i++) skyroom.origin[i] = arg(i);
  skyroom.orientation[3] = arg(4);
  for (let i = 0; i < 3; i++) skyroom.orientation[i] = arg(5 + i);
  skyroom.enabled = true;
}

/** @see Quakespasm-Spiked Quake/gl_sky.c Sky_SkyRoomCommand_f */
export function Sky_SkyRoomCommand_f(): void {
  const argc = Cmd_Argc();
  if (argc === 1) {
    const o = skyroom.origin;
    const r = skyroom.orientation;
    const text = skyroom.enabled ?
      [o[0], o[1], o[2], o[3], r[3], r[0], r[1], r[2]]
        .map((x) => x.toFixed(6)).join(" ") :
      "";
    Con_Printf('"skyroom" is "' + text + '"\n');
  } else if (argc >= 4 && argc <= 9) {
    const args: string[] = [];
    for (let i = 1; i < argc; i++) args.push(Cmd_Argv(i));
    Sky_SetSkyRoom(args);
  } else if (
    argc === 2 && (Cmd_Argv(1) === "" || Cmd_Argv(1).toLowerCase() === "off")
  ) {
    skyroom.enabled = false;
  } else {
    Con_Printf(
      "usage: skyroom origin_x origin_y origin_z paralax_scale speed " +
        "axis_x axis_y axis_z\n",
    );
  }
}

const _skyForward = new Float32Array(3);
const _skyRight = new Float32Array(3);
const _skyUp = new Float32Array(3);
const _skyAxis = new Float32Array(3);
const _skyTurnedForward = new Float32Array(3);
const _skyTurnedUp = new Float32Array(3);

/**
 * Moves a view (in place) into the skyroom.
 *
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
export function Sky_SkyRoomView(
  vieworg: Float32Array,
  viewangles: Float32Array,
  time: number,
): void {
  const o = skyroom.origin;
  for (let i = 0; i < 3; i++) vieworg[i] = o[i] + o[3] * vieworg[i];

  const speed = skyroom.orientation[3];
  if (speed === 0) return;
  _skyAxis[0] = skyroom.orientation[0];
  _skyAxis[1] = skyroom.orientation[1];
  _skyAxis[2] = skyroom.orientation[2];
  if (_skyAxis[0] === 0 && _skyAxis[1] === 0 && _skyAxis[2] === 0) {
    _skyAxis[2] = 1;
  }
  VectorNormalize(_skyAxis);
  // the C turns the last drawn view's axes; these are this view's
  AngleVectors(viewangles, _skyForward, _skyRight, _skyUp);
  const degrees = speed * time;
  RotatePointAroundVector(_skyTurnedForward, _skyAxis, _skyForward, degrees);
  RotatePointAroundVector(_skyTurnedUp, _skyAxis, _skyUp, degrees);
  Sky_VectorAngles(_skyTurnedForward, _skyTurnedUp, viewangles);
}

/** @see Quakespasm-Spiked Quake/mathlib.c VectorAngles */
function Sky_VectorAngles(
  forward: Float32Array,
  up: Float32Array,
  angles: Float32Array,
): void {
  const toDegrees = 180 / Math.PI;
  if (forward[0] === 0 && forward[1] === 0) {
    const sign = forward[2] > 0 ? -1 : 1;
    angles[0] = sign * 90;
    angles[1] = Math.atan2(sign * up[1], sign * up[0]) * toDegrees;
    angles[2] = 0;
    return;
  }
  const pitch = -Math.atan2(forward[2], Math.hypot(forward[0], forward[1]));
  const yaw = Math.atan2(forward[1], forward[0]);
  const sp = Math.sin(pitch), cp = Math.cos(pitch);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const left = -up[0] * sy + up[1] * cy;
  const level = up[0] * sp * cy + up[1] * sp * sy + up[2] * cp;
  angles[0] = pitch * toDegrees;
  angles[1] = yaw * toDegrees;
  angles[2] = -Math.atan2(left, level) * toDegrees;
}

/** The skybox part: r_skyfog is registered by Fog_Init (gl_fog.ts) */
export function Sky_Init(): void {
  // SERVER_OK: AD targets.qc, Alkaline misc.qc: skybox changes
  Cmd_AddCommand("sky", Sky_SkyCommand_f, SERVER_OK);
  Cmd_AddCommand("skyroom", Sky_SkyRoomCommand_f, SERVER_OK);
}

/**
 * The box R_DrawSkyChain draws, { name, cubemap }, or null for the scrolling
 * sky
 */
export function Sky_GetSkyBox(): SkyBox | null {
  return skybox;
}
