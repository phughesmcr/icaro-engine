// A brush entity's liquid faces (id gl_rsurf.c R_DrawBrushModel and
// R_RenderBrushPoly; QuakeSpasm R_DrawTextureChains_Water, Ironwail
// R_DrawBrushModels_Water). The map is synthetic: commercial data must never
// be committed.
import { assertEqual } from "../support/assert.js";
import * as THREE from "three";
import { r_state } from "../../src/render/r_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../../src/render/gl_rsurf.ts");
const gl_brush = await import("../../src/render/gl_brush.ts");
const gl_water = await import("../../src/render/gl_water.ts");
await import("../../src/render/gl_rmain.ts");
const { R_EntAlpha_Apply } = await import("../../src/render/gl_entalpha.ts");
const { r_wateralpha } = await import("../../src/render/glquake.ts");
const model_mod = await import("../../src/core/model/model.ts");
const bspfile = await import("../../src/core/model/bspfile.ts");
const { cl } = await import("../../src/core/client/client.ts");
const { COM_AddPack } = await import("../../src/core/pak/pak.ts");
const {
  ENTALPHA_DECODE,
  ENTALPHA_DEFAULT,
  ENTALPHA_ENCODE,
  ENTSCALE_DEFAULT,
} = await import("../../src/core/common/engine_defs.ts");
const { SURF_DRAWTURB } = await import("../../src/core/model/mod_types.ts");
const { writeMap, smallMap } = await import(
  "../../tools/formats/synthetic_bsp.js"
);
const { TR_BindClient } = await import("../support/render_bind.js");
TR_BindClient();

let mapSerial = 0;

/** smallMap with a lit *water1 on face 0 and a tiled *slime0 on face 1 */
function loadLiquidMap() {
  const map = smallMap();
  map.texinfo = 2;
  map.textures = [
    { name: "*water1", flags: 0 },
    { name: "*slime0", flags: bspfile.TEX_SPECIAL },
  ];
  map.faces[0].texinfo = 0;
  map.faces[0].lightofs = 0;
  map.faces[1].texinfo = 1;
  map.lighting = new Uint8Array(128).fill(100);

  const name = "maps/__brushwater_" + (mapSerial++) + ".bsp";
  const bytes = writeMap(false, map);
  COM_AddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
  });
  return model_mod.Mod_ForName(name, true);
}

/** Runs fn with the map loaded, as the world and as a brush entity's model. */
function withLiquidModel(fn) {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const oldScene = r_state.scene;
  const oldWaterAlpha = r_wateralpha.value;
  const oldLitWater = gl_water.r_litwater.value;
  const mod = loadLiquidMap();

  try {
    cl.worldmodel = mod;
    cl.model_precache.fill(null);
    cl.model_precache[1] = mod;
    gl_rsurf.GL_BuildLightmaps();
    r_state.scene = new THREE.Scene();
    fn(mod);
  } finally {
    r_wateralpha.value = oldWaterAlpha;
    gl_water.r_litwater.value = oldLitWater;
    gl_rsurf.GL_BuildLightmaps(); // drops the brush groups and materials
    r_state.scene = oldScene;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.model_precache[i] = oldModels[i];
    }
  }
}

function makeEntity(model, x = 0) {
  return {
    origin: new Float32Array([x, 0, 0]),
    angles: new Float32Array(3),
    frame: 0,
    alpha: ENTALPHA_DEFAULT,
    scale: ENTSCALE_DEFAULT,
    model,
  };
}

/** What gl_rmain.ts R_DrawBrushModel does for one entity. */
function draw(entity) {
  gl_brush.R_DrawBrushModel(entity);
  R_EntAlpha_Apply(entity);
}

function liquidMeshes(entity) {
  return entity._brushGroup.children.filter((mesh) =>
    mesh.material.userData.quakeKind.startsWith("turb")
  );
}

function liquidTriangles(model) {
  let tris = 0;
  for (let i = 0; i < model.nummodelsurfaces; i++) {
    const surf = model.surfaces[model.firstmodelsurface + i];
    if ((surf.flags & SURF_DRAWTURB) === 0) continue;
    for (let p = surf.polys; p; p = p.next) tris += p.numverts - 2;
  }
  return tris;
}

function drawnTriangles(entity) {
  return liquidMeshes(entity).reduce(
    (sum, mesh) => sum + mesh.geometry.attributes.position.count / 3,
    0,
  );
}

Deno.test("a brush entity's liquid faces are drawn", () => {
  withLiquidModel((mod) => {
    const tris = liquidTriangles(mod);
    if (tris === 0) throw new Error("the map has no liquid");

    const entity = makeEntity(mod, 8);
    draw(entity);
    assertEqual(entity._brushGroup.parent, r_state.scene, "in the scene");
    assertEqual(drawnTriangles(entity), tris, "every liquid triangle");
    assertEqual(entity._brushGroup.position.x, 8, "posed with the entity");
    for (const mesh of liquidMeshes(entity)) {
      // R_DrawBrushModel draws only the faces turned to the viewer
      assertEqual(mesh.material.side, THREE.FrontSide, "front faces only");
    }

    // surfaces belong to the model: a second entity must not take them
    const other = makeEntity(mod, 64);
    draw(other);
    assertEqual(drawnTriangles(other), tris, "the second entity");
    assertEqual(drawnTriangles(entity), tris, "the first keeps its own");
  });
});

// QuakeSpasm and Ironwail R_TextureAnimation (base, frame): a brush entity's
// frame picks its textures' alternate animation, as a button's does
Deno.test("a brush entity's frame picks its liquid's alternate texture", () => {
  withLiquidModel((mod) => {
    const water = mod.textures.find((t) => t !== null && t.name === "*water1");
    const alternate = {
      ...water,
      name: "+awater1",
      gl_texture: new THREE.Texture(),
      anim_total: 0,
      alternate_anims: null,
    };
    water.alternate_anims = alternate;
    const entity = makeEntity(mod);
    const materials = () => liquidMeshes(entity).map((m) => m.material);

    draw(entity);
    const primary = materials();
    entity.frame = 1;
    draw(entity);
    const alternated = materials();
    assertEqual(
      alternated.filter((m, i) => m !== primary[i]).length,
      1,
      "frame 1 changes the water's material, not the slime's",
    );
    entity.frame = 0;
    draw(entity);
    assertEqual(
      materials().every((m, i) => m === primary[i]),
      true,
      "frame 0 goes back to the primary texture",
    );
  });
});

Deno.test("a brush entity's liquid follows r_litwater", () => {
  withLiquidModel((mod) => {
    const entity = makeEntity(mod);
    const kinds = () =>
      liquidMeshes(entity).map((m) => m.material.userData.quakeKind).sort()
        .join();

    gl_water.r_litwater.value = 1;
    draw(entity);
    // face 0 is lit water; TEX_SPECIAL slime stays fullbright
    assertEqual(kinds().includes("turb-lit"), true, "lit water");
    assertEqual(kinds().split(",").includes("turb"), true, "unlit slime");

    gl_water.r_litwater.value = 0;
    draw(entity);
    assertEqual(kinds().includes("turb-lit"), false, "r_litwater 0");
  });
});

// QuakeSpasm GL_WaterAlphaForEntitySurface, Ironwail
// GL_WaterAlphaForEntityTextureType: the entity's own alpha replaces the
// liquid's.
Deno.test("a brush entity's liquid takes its alpha, else the water alpha", () => {
  withLiquidModel((mod) => {
    gl_water.GL_WaterAlphaForSurface(mod.surfaces[0]); // reads the map's keys
    r_wateralpha.value = 0.4;
    const plain = makeEntity(mod);
    const faded = makeEntity(mod, 64);
    faded.alpha = ENTALPHA_ENCODE(0.7);
    const opaque = makeEntity(mod, 128);
    opaque.alpha = ENTALPHA_ENCODE(1);

    const check = (entity, alpha, message) => {
      assertEqual(liquidMeshes(entity).length, 2, `${message} meshes`);
      for (const mesh of liquidMeshes(entity)) {
        assertEqual(mesh.material.opacity, alpha, `${message} opacity`);
        assertEqual(mesh.material.transparent, alpha < 1, `${message} blend`);
        assertEqual(mesh.material.depthWrite, alpha === 1, `${message} depth`);
      }
    };

    // both orders: the entities must not share one mutated material
    for (const entity of [plain, faded, opaque, plain]) draw(entity);
    check(plain, 0.4, "r_wateralpha");
    check(faded, ENTALPHA_DECODE(faded.alpha), "entity alpha");
    check(opaque, 1, "opaque entity");

    faded.alpha = ENTALPHA_DEFAULT;
    draw(faded);
    check(faded, 0.4, "alpha gone");
  });
});
