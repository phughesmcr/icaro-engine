// gl_warp.ts: water warp and its shader.
import { assertEqual } from "./assert.js";
import { r_state } from "../src/render/r_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const gl_warp = await import("../src/render/gl_warp.ts");
const { Con_SetPrintFunctions } = await import("../src/core/common.ts");
const gl_rsurf = await import("../src/render/gl_rsurf.ts");
const gl_rmain = await import("../src/render/gl_rmain.ts");
const gl_materials = await import("../src/render/gl_materials.ts");
const THREE = await import("three");
const { cl } = await import("../src/core/client/client.ts");
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();

// Runs fn and returns what it printed through Con_Printf
function capturePrints(fn) {
  const printed = [];
  Con_SetPrintFunctions((text) => printed.push(text), null);
  try {
    fn();
  } finally {
    Con_SetPrintFunctions(null, null);
  }

  return printed.join("");
}

// Palette where index p is the colour ( p, p, p ) with full alpha
const palette = new Uint32Array(256);

for (let p = 0; p < 256; p++) {
  palette[p] = (0xff << 24) | (p << 16) | (p << 8) | p;
}

// Left half (front, masked) is index 1 except a 0 at the first texel;
// right half (back, solid) is index 7.
function makeSky(width, height) {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = x < width / 2 ? 1 : 7;
    }
  }
  data[0] = 0;
  return data;
}

Deno.test("R_InitSky splits a 256x128 sky into two 128x128 layers", () => {
  let sky = null;
  const printed = capturePrints(() => {
    sky = gl_warp.R_InitSky({
      data: makeSky(256, 128),
      offsets: [0],
      width: 256,
      height: 128,
    }, palette);
  });
  assertEqual(printed, "", "no warning for a 256x128 sky");
  assertEqual(sky.solidTexture.image.width, 128, "solid width");
  assertEqual(sky.solidTexture.image.height, 128, "solid height");
  assertEqual(sky.solidTexture.image.data[0], 7, "solid texel");
  assertEqual(sky.alphaTexture.image.data[3], 0, "masked texel alpha");
  assertEqual(
    sky.alphaTexture.image.data[0],
    7,
    "masked texel takes the back average",
  );
  assertEqual(sky.alphaTexture.image.data[4], 1, "front texel");
  assertEqual(sky.alphaTexture.image.data[7], 255, "front texel alpha");
});

Deno.test("R_InitSky uses width/2 layers for other sizes, as QuakeSpasm does", () => {
  const width = 64, height = 32;
  let sky = null;
  const printed = capturePrints(() => {
    sky = gl_warp.R_InitSky({
      data: makeSky(width, height),
      offsets: [0],
      width,
      height,
      name: "sky_small",
    }, palette);
  });
  assertEqual(
    printed,
    "Sky texture sky_small is 64 x 32, expected 256 x 128\n",
    "size warning",
  );
  assertEqual(sky.solidTexture.image.width, 32, "solid width");
  assertEqual(sky.solidTexture.image.height, 32, "solid height");
  assertEqual(sky.alphaTexture.image.width, 32, "alpha width");
  assertEqual(sky.alphaTexture.image.data.length, 32 * 32 * 4, "alpha size");
  // Last texel of each layer comes from the right row and half
  const last = (32 * 32 - 1) * 4;
  assertEqual(sky.solidTexture.image.data[last], 7, "last solid texel");
  assertEqual(sky.alphaTexture.image.data[last], 1, "last front texel");
});

Deno.test("R_InitSky gives no sky for a texture too small to split", () => {
  let sky;
  capturePrints(() => {
    sky = gl_warp.R_InitSky({
      data: new Uint8Array(1),
      offsets: [0],
      width: 1,
      height: 1,
    }, palette);
  });
  assertEqual(sky, null, "sky");
});

Deno.test("BoundPoly bounds vertices beyond 9999 units", () => {
  const verts = new Float32Array([
    20000,
    20000,
    20000,
    30000,
    30000,
    30000,
    25000,
    25000,
    25000,
  ]);
  const mins = new Float32Array(3);
  const maxs = new Float32Array(3);
  gl_warp.BoundPoly(3, verts, mins, maxs);
  assertEqual(mins[0], 20000, "mins");
  assertEqual(maxs[2], 30000, "maxs");

  verts.fill(-20000);
  gl_warp.BoundPoly(3, verts, mins, maxs);
  assertEqual(mins[1], -20000, "negative mins");
  assertEqual(maxs[1], -20000, "negative maxs");
});

Deno.test("turbulence TSL material uses NodeMaterial colorNode and shared clock", () => {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const mat = gl_materials.GL_CreateTurbMaterial({ diffuseMap: tex });

  assertEqual(mat.isMeshBasicNodeMaterial, true, "MeshBasicNodeMaterial");
  assertEqual(mat.colorNode !== null, true, "colorNode wired");
  assertEqual(mat.userData.quakeKind, "turb", "turb kind");
  assertEqual(mat.side, THREE.DoubleSide, "double-sided");
  assertEqual(mat.fog, true, "scene fog enabled");
});

function turbTslS(os, ot, time) {
  return (os +
    8.0 *
      Math.sin(
        Math.trunc((ot * 0.125 + time) * (128.0 / Math.PI)) * (Math.PI / 128.0),
      )) * (1.0 / 64.0);
}

Deno.test("the turbulence expression matches EmitWaterPolys and turbsin", async () => {
  const { turbsin } = await import("../src/render/gl_warp.ts");
  const TURBSCALE = 256.0 / (2 * Math.PI);

  for (const os of [0, 13.5, -200, 1024.25]) {
    for (const ot of [0, 7.25, -64.5, 900]) {
      for (const time of [0, 0.3, 1.7, 4.4, 6.2]) {
        // gl_warp.c EmitWaterPolys
        const c = (os + turbsin[((ot * 0.125 + time) * TURBSCALE | 0) & 255]) *
          (1.0 / 64);
        const tsl = turbTslS(os, ot, time);
        if (Math.abs(tsl - c) > 1e-5) {
          throw new Error(
            `os ${os} ot ${ot} time ${time}: shader ${tsl}, C ${c}`,
          );
        }
      }
    }
  }
});

Deno.test("sky TSL materials share origin and skyfog and keep separate speeds per layer", () => {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const solid = gl_materials.GL_CreateSkyMaterial({
    map: tex,
    layer: "solid",
  });
  const alpha = gl_materials.GL_CreateSkyMaterial({
    map: tex,
    layer: "alpha",
  });

  assertEqual(solid.isMeshBasicNodeMaterial, true, "solid NodeMaterial");
  assertEqual(alpha.isMeshBasicNodeMaterial, true, "alpha NodeMaterial");
  assertEqual(solid.fog, false, "solid opts out of scene fog (uses uSkyFog)");
  assertEqual(alpha.fog, false, "alpha opts out of scene fog (uses uSkyFog)");
  assertEqual(solid.transparent, false, "solid opaque");
  assertEqual(alpha.transparent, true, "alpha transparent");
  assertEqual(alpha.alphaTest, 0.05, "alpha cutout");

  gl_materials.GL_SetSkyOrigin(10, 20, 30);
  gl_materials.GL_SetSolidSkySpeed(4);
  gl_materials.GL_SetAlphaSkySpeed(12);
  assertEqual(gl_materials.GL_GetSkyOrigin().x, 10, "origin x");
  assertEqual(gl_materials.GL_GetSolidSkySpeed(), 4, "solid speed");
  assertEqual(gl_materials.GL_GetAlphaSkySpeed(), 12, "alpha speed separate");
});

Deno.test("drawing a water surface sets the wrapped turbulence clock", () => {
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const oldFrame = r_state.r_framecount;
  const geometry = {
    attributes: { uv: { needsUpdate: false } },
    morphAttributes: {},
    dispose() {},
  };
  const surface = {
    flags: gl_rmain.SURF_DRAWTURB,
    polys: {},
    texinfo: {
      texture: {
        anim_total: 0,
        gl_texture: new THREE.DataTexture(
          new Uint8Array(4),
          1,
          1,
          THREE.RGBAFormat,
        ),
      },
    },
    _waterGeoCache: { geometry: geometry, vertexCount: 0 },
  };

  try {
    cl.worldmodel = {
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
    };
    cl.model_precache.fill(null);
    gl_rsurf.GL_BuildLightmaps();

    cl.time = 10;
    gl_rsurf.R_DrawSequentialPoly(surface);
    const material = surface._waterMesh.material;
    assertEqual(material.isMeshBasicNodeMaterial, true, "water TSL material");
    assertEqual(material.userData.quakeKind, "turb", "water material kind");
    if (
      Math.abs(gl_materials.GL_GetTurbTime() - (10 - 2 * Math.PI)) > 1e-9
    ) {
      throw new Error(
        `clock: expected ${
          10 - 2 * Math.PI
        }, got ${gl_materials.GL_GetTurbTime()}`,
      );
    }
    assertEqual(
      geometry.attributes.uv.needsUpdate,
      false,
      "no per-frame UV upload",
    );
  } finally {
    gl_rsurf.GL_BuildLightmaps();
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    cl.model_precache.splice(0, cl.model_precache.length, ...oldModels);
    r_state.r_framecount = oldFrame;
  }
});
