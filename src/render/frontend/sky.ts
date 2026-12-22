// Origin: Ironwail Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_sky.c
// Skyboxes: skyLoadSkyBox, skyNewMap, skySkyCommandF and skyClearAll, and
// their wind (Ironwail's skywind commands and r_skywind, skySetupFrame).
// Skyrooms (Quakespasm-Spiked) are in sky_room.ts; the map's
// worldspawn key and the command are read and registered here.
//
// Not in WinQuake: id's GLQuake draws only the scrolling sky (gl_warp.c).
// The skyfog part of skyNewMap is skyParseSkyfog in fog.ts, and the
// scrolling sky is drawn by rDrawSkySurfaces in sky_chain.ts, which also draws
// the box: Ironwail's cubemap path (R_DrawBrushModels_SkyCubemap) samples the
// box on the sky surfaces themselves.
//
// Deliberate deviations from Ironwail:
// - The faces are fetched on demand (game_files.ts defers image files), so the box
//   appears once they arrive; the scrolling sky shows until then.
// - Ironwail draws faces that aren't all square and the same size as six
//   separate box sides. Here each is stretched to one square, so the box
//   keeps its single cube-map path (see skyLoadSkyBoxFaces).
// - Ironwail keeps every box loaded since the last map unload; this keeps
//   only the current one, and drops it on a map that doesn't use it.
// - A box's wind file is fetched, so it may arrive after the box does. A box
//   from a pak has its wind file only if a pak or a listing names it: nothing
//   is asked for over HTTP, which most boxes would answer with a 404.
// - The skywind commands are local (no SERVER_OK), and say so without a box
//   even before a map, where Ironwail does nothing while not connected.
// - No skywind_save: there is no writing into the game directory here.

import { SERVER_OK } from "../../platform/trust.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import { parseWorldspawn } from "../../sim/worldspawn.ts";
import { comParse, parseState } from "../../util/tokenize.ts";
import { qFormatFloat } from "../../vm/qc_sprintf.ts";
import {
  comEnsureCompanion,
  comLoadFileAsString,
} from "../../fs/game_files.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { urlCfgAssetPathIsSafe } from "../../platform/sys.ts";
import {
  type DecodedImage,
  imageFindExternal,
  imageLoadExternal,
} from "../../fs/image.ts";
import type { SceneResources } from "../../platform/ports/scene_port.ts";
import { skyroom, skyRoomSet, skySkyRoomCommandF } from "./sky_room.ts";
import { r_skywind, rRefdef } from "./refdef.ts";
import { gl_max_size } from "../shared/cvars.ts";

const suf = ["rt", "bk", "lf", "ft", "up", "dn"];

// The GL cubemap faces (+X, -X, +Y, -Y, +Z, -Z) as indices into suf:
// ft/bk/up/dn/rt/lf. rDrawSkySurfaces's shader looks the box up with
// ( -dir.y, dir.z, dir.x ) for the Quake-space direction dir, as Ironwail's.
/** @see Ironwail Quake/gl_sky.c cubemap_order */
export const cubemapOrder: number[] = [3, 1, 4, 5, 0, 2];

/** @see Ironwail Quake/gl_sky.c skybox_t wind_dist and the rest */
export interface SkyWind {
  dist: number;
  yaw: number;
  period: number;
  pitch: number;
}

/** A loaded box: its name, its cube texture's handle and its wind. */
interface SkyBox {
  name: string;
  cube: number;
  wind: SkyWind;
  /** Bumped by each load of the wind, so an earlier one's file is dropped */
  windSerial: number;
  /** A map change since the wind was loaded, so it is read again */
  windStale: boolean;
}

/** skyLoadSkyBoxFaces' result: the six RGBA faces in cubemapOrder. */
interface SkyBoxFaces {
  size: number;
  faces: (Uint8Array | null)[];
}

let _resources: SceneResources | null = null;

/**
 * The resources the box is made with and shown by: the backend binds its own
 * when its scene is made (three_scene.ts). Unbound, no box loads.
 */
export function skyBind(resources: SceneResources | null): void {
  _resources = resources;
}

// The box asked for, loaded or still being fetched ('' for none)
/** @see Quakespasm-Spiked Quake/gl_sky.c skybox_name */
let skyboxName = "";
// Bumped by every change of skyboxName, so a fetch that completes after the
// map or the sky changed is dropped
let skyboxSerial = 0;
// The last loaded box, reused when a map asks for it again
let skyboxCache: SkyBox | null = null;
// The box being drawn, or null: the one the skywind commands change
let skyboxShown: SkyBox | null = null;

function skySkyBoxFilename(name: string, i: number): string {
  return "gfx/env/" + name + suf[i];
}

/**
 * A face of width by height RGBA texels at size by size: averaged when it
 * shrinks, bilinear when it grows. Not a hot path: a box loads once.
 */
function skyResizeFace(image: DecodedImage, size: number): Uint8Array {
  const { data, width, height } = image;
  const out = new Uint8Array(size * size * 4);
  const xs = width / size;
  const ys = height / size;
  for (let y = 0; y < size; y++) {
    const y0 = y * ys;
    const y1 = y0 + ys;
    for (let x = 0; x < size; x++) {
      const x0 = x * xs;
      const x1 = x0 + xs;
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      if (xs > 1 || ys > 1) {
        // shrinking an axis: the mean of the texels it covers
        for (
          let sy = Math.floor(y0);
          sy < Math.min(height, Math.ceil(y1));
          sy++
        ) {
          for (
            let sx = Math.floor(x0);
            sx < Math.min(width, Math.ceil(x1));
            sx++
          ) {
            const p = (sy * width + sx) * 4;
            r += data[p];
            g += data[p + 1];
            b += data[p + 2];
            a += data[p + 3];
            n++;
          }
        }
        const o = (y * size + x) * 4;
        out[o] = r / n + 0.5;
        out[o + 1] = g / n + 0.5;
        out[o + 2] = b / n + 0.5;
        out[o + 3] = a / n + 0.5;
      } else {
        // growing: bilinear between the four nearest texel centres
        const fx = Math.min(Math.max((x0 + x1) / 2 - 0.5, 0), width - 1);
        const fy = Math.min(Math.max((y0 + y1) / 2 - 0.5, 0), height - 1);
        const ix = Math.floor(fx), iy = Math.floor(fy);
        const jx = Math.min(ix + 1, width - 1),
          jy = Math.min(iy + 1, height - 1);
        const tx = fx - ix, ty = fy - iy;
        const o = (y * size + x) * 4;
        for (let k = 0; k < 4; k++) {
          const top = data[(iy * width + ix) * 4 + k] * (1 - tx) +
            data[(iy * width + jx) * 4 + k] * tx;
          const bot = data[(jy * width + ix) * 4 + k] * (1 - tx) +
            data[(jy * width + jx) * 4 + k] * tx;
          out[o + k] = top * (1 - ty) + bot * ty + 0.5;
        }
      }
    }
  }
  return out;
}

/** The most a box with faces of different shapes is stretched to, a side. */
const SKYBOX_STRETCH_MAX = 2048;

/**
 * The image part of skyLoadSkyBox, from the faces already read. Returns
 * { size, faces } with faces the six RGBA faces in cubemapOrder (null for a
 * missing one, which is drawn black), or null when no face loaded.
 *
 * gl_max_size caps the faces' size, as Ironwail's TexMgr_SafeTextureSize does
 * (it rounds the cap up to a power of two; gl_picmip doesn't apply to a box),
 * and a stretched box has a cap of its own, SKYBOX_STRETCH_MAX. Faces that aren't all square and the same size are
 * each stretched to one square, the largest side among them: Ironwail draws
 * them as six separate quads, each face over its side of the cube; stretched
 * to a cube map they look the same, and the box keeps one draw path.
 * @see Ironwail Quake/gl_sky.c Sky_LoadSkyBox
 */
export function skyLoadSkyBoxFaces(
  name: string,
  data: readonly (DecodedImage | null)[],
): SkyBoxFaces | null {
  let numloaded = 0;
  let size = 0;
  let samesize = true;

  for (let i = 0; i < 6; i++) {
    const image = data[i];
    if (image !== null) {
      numloaded++;
      if (
        image.width !== image.height || (size !== 0 && size !== image.width)
      ) {
        samesize = false;
      }
      if (size === 0) size = image.width;
      size = Math.max(size, image.width, image.height);
    } else {
      conPrintf("Couldn't load " + skySkyBoxFilename(name, i) + "\n");
    }
  }

  if (numloaded === 0) { // go back to scrolling sky if skybox is totally missing
    return null;
  }

  // 0 sets no cap
  const maxSize = gl_max_size.value | 0;
  if (maxSize > 0 && size > maxSize) size = maxSize;
  // A box that has to be stretched to a square is capped whatever gl_max_size
  // is: a 16384x1 face would else become a 1 GB square. (Sets that are all
  // square and one size are passed on as they are.)
  if (!samesize && size > SKYBOX_STRETCH_MAX) size = SKYBOX_STRETCH_MAX;

  const faces: (Uint8Array | null)[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const image = data[cubemapOrder[i]];
    if (image === null) {
      faces[i] = null;
    } else if (samesize && image.width === size) {
      faces[i] = image.data;
    } else {
      faces[i] = skyResizeFace(image, size);
    }
  }

  return { size, faces };
}

/** Makes `sky` the box the backend draws, or null for the scrolling sky. */
function skySetBox(sky: SkyBox | null): void {
  skyboxShown = sky;
  if (_resources !== null) {
    _resources.setSkyBox(sky !== null ? sky.cube : -1);
  }
}

/** @see Ironwail Quake/gl_sky.c Sky_FreeSkyBox */
function skyFreeSkyBox(sky: SkyBox | null): void {
  if (sky !== null && _resources !== null) {
    _resources.disposeTexture(sky.cube);
  }
}

function skyWindFilename(name: string): string {
  return "gfx/env/" + name + "wind.cfg";
}

/**
 * C's atof for what "%g" writes, exponents included. Hardening, not in C:
 * infinity reads as 0, as it would make the wind's uniforms NaN and the sky
 * black.
 */
function skyAtof(str: string): number {
  const v = Number.parseFloat(str);
  return Number.isFinite(v) ? v : 0;
}

function skyClamp(dist: number): number {
  return Math.min(Math.max(dist, -2), 2);
}

/** Ironwail's fmod(pitch + 90, 180) - 90, which C's sign leaves below -90 */
function skyWrapPitch(pitch: number): number {
  return (pitch + 90) % 180 - 90;
}

/**
 * "skywind distance yaw period pitch". A field left out keeps Skywind_Clear's
 * value; a file that doesn't start with "skywind" changes nothing.
 * @see Ironwail Quake/gl_sky.c Skywind_Load_f
 */
function skyParseWind(wind: SkyWind, text: string): void {
  let data = comParse(text);
  if (data === null) return;
  if (parseState.comToken !== "skywind") {
    conPrintf("Skywind_Load_f: first token must be 'skywind'.\n");
    return;
  }

  // Skywind_Clear
  wind.dist = 0;
  wind.yaw = 45;
  wind.pitch = 0;
  wind.period = 30;

  if ((data = comParse(data)) !== null) {
    wind.dist = skyClamp(skyAtof(parseState.comToken));
  }
  if ((data = comParse(data)) !== null) {
    wind.yaw = skyAtof(parseState.comToken) % 360;
  }
  if ((data = comParse(data)) !== null) {
    wind.period = skyAtof(parseState.comToken);
  }
  if (comParse(data) !== null) {
    wind.pitch = skyWrapPitch(skyAtof(parseState.comToken));
  }
}

/** Reads the box's wind file */
function skyLoadWind(sky: SkyBox): Promise<void> {
  const serial = ++sky.windSerial;
  const filename = skyWindFilename(sky.name);
  const stem = skySkyBoxFilename(sky.name, 0);
  const face = imageFindExternal(stem) ?? stem + ".tga";
  return comEnsureCompanion(filename, face).catch(() => {}).then(() => {
    if (serial !== sky.windSerial) return;
    const text = comLoadFileAsString(filename);
    if (text === null) {
      conDPrintf("Sky wind config not found '%s'.\n", filename);
    } else {
      skyParseWind(sky.wind, text);
    }
  });
}

/** A new box's wind, and a kept one's on a new map: none, then its file's */
function skyResetWind(sky: SkyBox): Promise<void> {
  sky.windStale = false;
  const wind = sky.wind;
  wind.dist =
    wind.yaw =
    wind.period =
    wind.pitch =
      0;
  return skyLoadWind(sky);
}

/** The end of skyLoadSkyBox, once the faces are available */
function skyInstallSkyBox(
  name: string,
  images: readonly (DecodedImage | null)[],
): Promise<void> {
  const loaded = skyLoadSkyBoxFaces(name, images);
  if (loaded === null || _resources === null) {
    skySetBox(null);
    skyboxName = ""; // so asking again retries, as Ironwail does
    return Promise.resolve();
  }

  // no box is drawn while a fetch is pending, so the cache is not in use
  skyFreeSkyBox(skyboxCache);

  const cube = _resources.createCubeTexture(loaded.size, loaded.faces);
  skyboxCache = {
    name,
    cube,
    wind: { dist: 0, yaw: 0, period: 0, pitch: 0 },
    windSerial: 0,
    windStale: false,
  };
  skySetBox(skyboxCache);
  return skyResetWind(skyboxCache);
}

/**
 * Returns a Promise that settles when the box is in place (or failed), for
 * the tests; callers don't need to wait for it.
 * @see Ironwail Quake/gl_sky.c Sky_LoadSkyBox
 */
export function skyLoadSkyBox(name: string): Promise<void> {
  // Deviation: the name comes from a map or a server and goes into a fetched
  // path, so one that could leave gfx/env/ turns the box off. A final "/"
  // names a folder of faces
  if (name !== "" && !urlCfgAssetPathIsSafe(name.replace(/\/$/, ""))) {
    conPrintf("Bad skybox name\n");
    name = "";
  }

  if (skyboxName === name) {
    return Promise.resolve(); // no change
  }

  skyboxSerial++;
  skyboxName = name;

  // turn off skybox if sky is set to ""
  if (name === "") {
    skySetBox(null);
    return Promise.resolve();
  }

  // check if already loaded
  if (skyboxCache !== null && skyboxCache.name === name) {
    skySetBox(skyboxCache);
    return skyboxCache.windStale ?
      skyResetWind(skyboxCache) :
      Promise.resolve();
  }

  // the scrolling sky until the faces arrive
  skySetBox(null);

  const serial = skyboxSerial;
  const reads: Promise<DecodedImage | null>[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const stem = skySkyBoxFilename(name, i);
    // a targa the search path doesn't know of is still asked for by name
    reads[i] = imageLoadExternal(imageFindExternal(stem) ?? stem + ".tga");
  }

  return Promise.all(reads).then((images) =>
    serial === skyboxSerial ? skyInstallSkyBox(name, images) : undefined
  );
}

/**
 * Called on map unload/game change. Ironwail frees every box here; this
 * keeps the last one for a map that asks for it again (skyNewMap frees it
 * otherwise).
 * @see Ironwail Quake/gl_sky.c Sky_ClearAll
 */
export function skyClearAll(): void {
  skyroom.enabled = false;
  skyboxSerial++;
  skySetBox(null);
  skyboxName = "";
  // Ironwail frees the box, so its wind is read again
  if (skyboxCache !== null) skyboxCache.windStale = true;
}

/**
 * The frame's wind into `out`: its direction in the box's cube space (Ironwail
 * FrameData.WindDir) in xyz, and the phase, in [-0.5, 0.5), in w. All 0 while
 * the sky stands still.
 * @see Ironwail Quake/gl_sky.c Sky_IsAnimated and Sky_SetupFrame
 */
export function skySetupFrame(time: number, out: Float32Array): void {
  const wind = skyboxShown !== null ? skyboxShown.wind : null;
  const speed = r_skywind.value;
  if (wind === null || speed === 0 || wind.dist === 0) {
    out[0] =
      out[1] =
      out[2] =
      out[3] =
        0;
    return;
  }

  const yaw = wind.yaw * Math.PI / 180;
  const pitch = wind.pitch * Math.PI / 180;
  const dist = skyClamp(wind.dist);
  const cp = Math.cos(pitch);
  const period = wind.period / speed;
  let phase = period !== 0 ? time * 0.5 / period : 0.5;
  phase -= Math.floor(phase) + 0.5;
  // Hardening, not in C: a tiny period overflows, and NaN draws a black sky
  if (!Number.isFinite(phase)) phase = 0;

  out[0] = dist * cp * Math.sin(yaw);
  out[1] = dist * Math.sin(pitch);
  out[2] = -dist * cp * Math.cos(yaw);
  out[3] = phase;
}

/** The shown box, or null after saying there is none */
function skyWindBox(): SkyBox | null {
  if (skyboxShown === null) conPrintf("No skybox loaded\n");
  return skyboxShown;
}

function skyFormatG(v: number): string {
  return qFormatFloat("g", 0, -1, -1, v);
}

/** @see Ironwail Quake/gl_sky.c Skywind_f */
function skyWindCommandF(): void {
  const sky = skyWindBox();
  if (sky === null) return;
  const wind = sky.wind;
  const argc = cmdArgc();

  if (argc < 2) {
    conPrintf(
      "usage:\n" +
        "   " + cmdArgv(0) + " [distance] [yaw] [period] [pitch]\n" +
        "current values:\n" +
        '   "distance" is "' + skyFormatG(wind.dist) + '"\n' +
        '   "yaw"      is "' + skyFormatG(wind.yaw) + '"\n' +
        '   "period"   is "' + skyFormatG(wind.period) + '"\n' +
        '   "pitch"    is "' + skyFormatG(wind.pitch) + '"\n',
    );
    return;
  }

  wind.dist = skyClamp(skyAtof(cmdArgv(1)));
  if (argc >= 3) wind.yaw = skyAtof(cmdArgv(2)) % 360;
  if (argc >= 4) wind.period = skyAtof(cmdArgv(3));
  if (argc >= 5) wind.pitch = skyWrapPitch(skyAtof(cmdArgv(4)));
}

/** @see Ironwail Quake/gl_sky.c Skywind_Load_f */
function skyWindLoadF(): void {
  const sky = skyWindBox();
  if (sky !== null) skyLoadWind(sky);
}

/**
 * The wind comes from where the player looks. Deviation: the angles are the
 * drawn view's (punch and bob included), not cl.viewangles.
 * @see Ironwail Quake/gl_sky.c Skywind_LookDir_f
 */
function skyWindLookDirF(): void {
  const sky = skyWindBox();
  if (sky === null) return;
  const wind = sky.wind;
  const argc = cmdArgc();

  // invert the view direction, so that clouds move towards the player
  wind.yaw = (rRefdef.viewangles[1] + 180) % 360;
  wind.pitch = -rRefdef.viewangles[0];

  if (argc >= 2) wind.period = skyAtof(cmdArgv(1));
  else if (wind.period === 0) wind.period = 30;

  if (argc >= 3) wind.dist = skyClamp(skyAtof(cmdArgv(2)));
  else if (wind.dist === 0) wind.dist = 1;
}

/** @see Ironwail Quake/gl_sky.c Skywind_Rotate_f */
function skyWindRotateF(): void {
  const sky = skyWindBox();
  if (sky === null) return;
  const wind = sky.wind;
  const argc = cmdArgc();

  if (argc < 2) {
    conPrintf("usage:\n   " + cmdArgv(0) + " <yawdelta> [pitchdelta]\n");
    return;
  }

  wind.yaw = (wind.yaw + skyAtof(cmdArgv(1))) % 360;
  if (argc >= 3) {
    wind.pitch = skyWrapPitch(wind.pitch + skyAtof(cmdArgv(2)));
  }
}

/**
 * The skybox part. Ironwail reads the worldspawn's "sky" key (with or without
 * the leading '_' mappers use), and also accepts Half-Life's "skyname" and
 * Quake Live's "qlsky". Returns the Promise from skyLoadSkyBox.
 * @see Ironwail Quake/gl_sky.c Sky_NewMap
 */
export function skyNewMap(
  entities: string | null | undefined,
): Promise<void> {
  skyClearAll();

  let name = "";
  parseWorldspawn(entities, (key: string, value: string) => {
    if (key === "sky" || key === "skyname" || key === "qlsky") {
      name = value;
    } else if (key === "skyroom") {
      // "_skyroom" "x y z paralax speed axis_x axis_y axis_z"
      skyRoomSet(value.trim().split(/\s+/));
    }
  });

  if (skyboxCache !== null && skyboxCache.name !== name) {
    skyFreeSkyBox(skyboxCache);
    skyboxCache = null;
  }

  return skyLoadSkyBox(name);
}

/** @see Ironwail Quake/gl_sky.c Sky_SkyCommand_f */
export function skySkyCommandF(): void {
  switch (cmdArgc()) {
    case 1:
      conPrintf('"sky" is "' + skyboxName + '"\n');
      break;
    case 2:
      skyLoadSkyBox(cmdArgv(1));
      break;
    default:
      conPrintf("usage: sky <skyname>\n");
  }
}

/**
 * The skybox part: r_skyfog is registered by fogInit (fog.ts)
 * @see Ironwail Quake/gl_sky.c Sky_Init
 */
export function skyInit(): void {
  // SERVER_OK: AD targets.qc, Alkaline misc.qc: skybox changes
  cmdAddCommand("sky", skySkyCommandF, SERVER_OK);
  cmdAddCommand("skyroom", skySkyRoomCommandF, SERVER_OK);
  cmdAddCommand("skywind", skyWindCommandF);
  cmdAddCommand("skywind_load", skyWindLoadF);
  cmdAddCommand("skywind_lookdir", skyWindLookDirF);
  cmdAddCommand("skywind_rotate", skyWindRotateF);
}
