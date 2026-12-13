// Origin: Ironwail Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_rmain.c; Quakespasm-Spiked Quake/mathlib.c
// Skyboxes: skyLoadSkyBox, skyNewMap, skySkyCommandF and skyClearAll.
// Skyrooms (Quakespasm-Spiked): the skyroom settings and its camera;
// gl_rmain.ts draws it behind the sky surfaces.
//
// Not in WinQuake: id's GLQuake draws only the scrolling sky (gl_warp.c).
// The skyfog part of skyNewMap is skyParseSkyfog in gl_fog.ts, and the
// scrolling sky is drawn by rDrawSkyChain in gl_skychain.ts, which also draws
// the box: Ironwail's cubemap path (R_DrawBrushModels_SkyCubemap) samples the
// box on the sky surfaces themselves.
//
// Deliberate deviations from Ironwail:
// - The faces are fetched on demand (pak.ts defers image files), so the box
//   appears once they arrive; the scrolling sky shows until then.
// - Ironwail draws faces that aren't all square and the same size as six
//   separate box sides. The rerelease add-ons ship only square, same-size
//   faces, so such a set warns and keeps the scrolling sky.
// - Ironwail keeps every box loaded since the last map unload; this keeps
//   only the current one, and drops it on a map that doesn't use it.
// - r_fastsky, r_skyalpha and the skywind commands are not ported.

import { SERVER_OK } from "../platform/trust.ts";
import * as THREE from "three";
import { conPrintf } from "../console/print.ts";
import { qAtof } from "../util/tokenize.ts";
import { parseWorldspawn } from "../sim/worldspawn.ts";
import {
  angleVectors,
  rotatePointAroundVector,
  vectorNormalize,
} from "../sim/mathlib.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { urlCfgAssetPathIsSafe } from "../platform/sys.ts";
import {
  type DecodedImage,
  imageFindExternal,
  imageLoadExternal,
} from "../sim/model/image.ts";

const suf = ["rt", "bk", "lf", "ft", "up", "dn"];

// The GL cubemap faces (+X, -X, +Y, -Y, +Z, -Z) as indices into suf:
// ft/bk/up/dn/rt/lf. rDrawSkyChain's shader looks the box up with
// ( -dir.y, dir.z, dir.x ) for the Quake-space direction dir, as Ironwail's.
/** @see Ironwail Quake/gl_sky.c cubemap_order */
export const cubemapOrder: number[] = [3, 1, 4, 5, 0, 2];

/** A loaded box: its name and the cubemap built from its faces. */
interface SkyBox {
  name: string;
  cubemap: THREE.CubeTexture;
}

/** skyLoadSkyBoxFaces' result: the six RGBA faces in cubemapOrder. */
interface SkyBoxFaces {
  size: number;
  faces: (Uint8Array | null)[];
}

// The loaded box, or null for the scrolling sky
let skybox: SkyBox | null = null;
// The box asked for, loaded or still being fetched ('' for none)
/** @see Quakespasm-Spiked Quake/gl_sky.c skybox_name */
let skyboxName = "";
// Bumped by every change of skyboxName, so a fetch that completes after the
// map or the sky changed is dropped
let skyboxSerial = 0;
// The last loaded box, reused when a map asks for it again
let skyboxCache: SkyBox | null = null;

function skySkyBoxFilename(name: string, i: number): string {
  return "gfx/env/" + name + suf[i];
}

/**
 * The image part of skyLoadSkyBox, from the faces already read. Returns
 * { size, faces } with faces the six RGBA faces in cubemapOrder (null for a
 * missing one, which is drawn black), or null when no face loaded or they
 * aren't all square and the same size.
 */
export function skyLoadSkyBoxFaces(
  name: string,
  data: readonly (DecodedImage | null)[],
): SkyBoxFaces | null {
  let numloaded = 0;
  let samesize = 0;

  for (let i = 0; i < 6; i++) {
    const image = data[i];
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
      conPrintf("Couldn't load " + skySkyBoxFilename(name, i) + "\n");
    }
  }

  if (numloaded === 0) { // go back to scrolling sky if skybox is totally missing
    return null;
  }

  if (samesize <= 0) {
    conPrintf(
      "Skybox " + name + ": the faces are not all square and the same size\n",
    );
    return null;
  }

  const faces: (Uint8Array | null)[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const image = data[cubemapOrder[i]];
    faces[i] = image !== null ? image.data : null;
  }

  return { size: samesize, faces };
}

function skyCreateCubemap(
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

/** @see Ironwail Quake/gl_sky.c Sky_FreeSkyBox */
function skyFreeSkyBox(sky: SkyBox | null): void {
  if (sky !== null) {
    sky.cubemap.dispose();
  }
}

/** The end of skyLoadSkyBox, once the faces are available */
function skyInstallSkyBox(
  name: string,
  images: readonly (DecodedImage | null)[],
): void {
  const loaded = skyLoadSkyBoxFaces(name, images);
  if (loaded === null) {
    skybox = null;
    skyboxName = ""; // so asking again retries, as Ironwail does
    return;
  }

  // skybox is null while a fetch is pending, so the cache is not in use
  skyFreeSkyBox(skyboxCache);

  skybox = { name, cubemap: skyCreateCubemap(loaded.size, loaded.faces) };
  skyboxCache = skybox;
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
    skybox = null;
    return Promise.resolve();
  }

  // check if already loaded
  if (skyboxCache !== null && skyboxCache.name === name) {
    skybox = skyboxCache;
    return Promise.resolve();
  }

  // the scrolling sky until the faces arrive
  skybox = null;

  const serial = skyboxSerial;
  const reads: Promise<DecodedImage | null>[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const stem = skySkyBoxFilename(name, i);
    // a targa the search path doesn't know of is still asked for by name
    reads[i] = imageLoadExternal(imageFindExternal(stem) ?? stem + ".tga");
  }

  return Promise.all(reads).then((images) => {
    if (serial === skyboxSerial) {
      skyInstallSkyBox(name, images);
    }
  });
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
  skybox = null;
  skyboxName = "";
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
      skySetSkyRoom(value.trim().split(/\s+/));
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
function skySetSkyRoom(args: readonly string[]): void {
  const arg = (i: number) => i < args.length ? qAtof(args[i]) : 0;
  for (let i = 0; i < 4; i++) skyroom.origin[i] = arg(i);
  skyroom.orientation[3] = arg(4);
  for (let i = 0; i < 3; i++) skyroom.orientation[i] = arg(5 + i);
  skyroom.enabled = true;
}

/** @see Quakespasm-Spiked Quake/gl_sky.c Sky_SkyRoomCommand_f */
export function skySkyRoomCommandF(): void {
  const argc = cmdArgc();
  if (argc === 1) {
    const o = skyroom.origin;
    const r = skyroom.orientation;
    const text = skyroom.enabled ?
      [o[0], o[1], o[2], o[3], r[3], r[0], r[1], r[2]]
        .map((x) => x.toFixed(6)).join(" ") :
      "";
    conPrintf('"skyroom" is "' + text + '"\n');
  } else if (argc >= 4 && argc <= 9) {
    const args: string[] = [];
    for (let i = 1; i < argc; i++) args.push(cmdArgv(i));
    skySetSkyRoom(args);
  } else if (
    argc === 2 && (cmdArgv(1) === "" || cmdArgv(1).toLowerCase() === "off")
  ) {
    skyroom.enabled = false;
  } else {
    conPrintf(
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
export function skySkyRoomView(
  vieworg: Float32Array,
  viewangles: Float32Array,
  time: number,
): void {
  const o = skyroom.origin;
  for (let i = 0; i < 3; i++) vieworg[i] = o[i] + o[3] * vieworg[i];

  skyTurnView(
    viewangles,
    skyroom.orientation[0],
    skyroom.orientation[1],
    skyroom.orientation[2],
    skyroom.orientation[3] * time,
  );
}

/**
 * Turns a view's angles (in place) by degrees about an axis (a zero axis is
 * straight up). The C turns the last drawn view's axes; these are this view's.
 */
export function skyTurnView(
  viewangles: Float32Array,
  x: number,
  y: number,
  z: number,
  degrees: number,
): void {
  if (degrees === 0) return;
  _skyAxis[0] = x;
  _skyAxis[1] = y;
  _skyAxis[2] = z;
  if (x === 0 && y === 0 && z === 0) _skyAxis[2] = 1;
  vectorNormalize(_skyAxis);
  angleVectors(viewangles, _skyForward, _skyRight, _skyUp);
  rotatePointAroundVector(_skyTurnedForward, _skyAxis, _skyForward, degrees);
  rotatePointAroundVector(_skyTurnedUp, _skyAxis, _skyUp, degrees);
  skyVectorAngles(_skyTurnedForward, _skyTurnedUp, viewangles);
}

/** @see Quakespasm-Spiked Quake/mathlib.c VectorAngles */
function skyVectorAngles(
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

/**
 * The skybox part: r_skyfog is registered by fogInit (gl_fog.ts)
 * @see Ironwail Quake/gl_sky.c Sky_Init
 */
export function skyInit(): void {
  // SERVER_OK: AD targets.qc, Alkaline misc.qc: skybox changes
  cmdAddCommand("sky", skySkyCommandF, SERVER_OK);
  cmdAddCommand("skyroom", skySkyRoomCommandF, SERVER_OK);
}

/**
 * The box rDrawSkyChain draws, { name, cubemap }, or null for the scrolling
 * sky
 */
export function skyGetSkyBox(): SkyBox | null {
  return skybox;
}
