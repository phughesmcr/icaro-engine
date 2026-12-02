import { r_state } from "../src/render/r_state.ts";
// Water turbulence and the sky scroll run in TSL NodeMaterials
// (gl_materials.ts). These check that the TSL materials wire the shared
// uniforms, that the turbulence expression matches gl_warp.c turbsin, and that
// drawing a water surface sets the wrapped turbulence clock without CPU UV
// uploads.

const gl_rsurf = await import("../src/render/gl_rsurf.js");
const gl_rmain = await import("../src/render/gl_rmain.js");
const gl_materials = await import("../src/render/gl_materials.ts");
const THREE = await import("three");
const { cl } = await import("../src/core/client/client.js");
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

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
  const { turbsin } = await import("../src/render/gl_warp.js");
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
