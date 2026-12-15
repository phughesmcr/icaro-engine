// Origin: Ironwail Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_sky.c
// Skyboxes: skyLoadSkyBox, skyNewMap, skySkyCommandF and skyClearAll.
// Skyrooms (Quakespasm-Spiked) are in frontend/sky_room.ts; the map's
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
//   separate box sides. The rerelease add-ons ship only square, same-size
//   faces, so such a set warns and keeps the scrolling sky.
// - Ironwail keeps every box loaded since the last map unload; this keeps
//   only the current one, and drops it on a map that doesn't use it.
// - r_fastsky, r_skyalpha and the skywind commands are not ported.

import { SERVER_OK } from "../platform/trust.ts";
import * as THREE from "three";
import { conPrintf } from "../console/print.ts";
import { parseWorldspawn } from "../sim/worldspawn.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { urlCfgAssetPathIsSafe } from "../platform/sys.ts";
import {
  type DecodedImage,
  imageFindExternal,
  imageLoadExternal,
} from "../fs/image.ts";
import {
  skyroom,
  skyRoomSet,
  skySkyRoomCommandF,
} from "./frontend/sky_room.ts";

const suf = ["rt", "bk", "lf", "ft", "up", "dn"];

// The GL cubemap faces (+X, -X, +Y, -Y, +Z, -Z) as indices into suf:
// ft/bk/up/dn/rt/lf. rDrawSkySurfaces's shader looks the box up with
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
}

/**
 * The box rDrawSkySurfaces draws, { name, cubemap }, or null for the scrolling
 * sky
 */
export function skyGetSkyBox(): SkyBox | null {
  return skybox;
}
