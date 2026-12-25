// A brush entity's liquid faces (id gl_rsurf.c R_DrawBrushModel and
// R_RenderBrushPoly; QuakeSpasm R_DrawTextureChains_Water, Ironwail
// R_DrawBrushModels_Water). The map is synthetic: commercial data must never
// be committed.

import { assertEqual, assertExists } from "../support/assert.ts";
import * as THREE from "three";
import { Entity } from "../../src/sim/entity_types.ts";
import type { Model } from "../../src/sim/model/types.ts";
import { rState } from "../../src/render/render_state.ts";
import { handPack } from "../support/hand_pack.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/brush_draw.ts");
const { drawCache } = await import("../../src/render/draw_cache.ts");
const { drawBrush, fillMaterials } = await import(
  "../support/brush_draw.ts"
);
const { instanceKey } = await import("../../src/render/frontend/instances.ts");
/** The render key record scene_passes.ts draws a brush entity with. */
const brushCache = (e: Entity) => drawCache(instanceKey(e));
const { r_litwater } = await import("../../src/render/frontend/refdef.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");
await import("../../src/render/water.ts");
await import("../../src/render/scene_passes.ts");
const { rEntAlphaApply } = await import("../../src/render/entity_alpha.ts");
const refdef = await import("../../src/render/frontend/refdef.ts");
const { r_wateralpha } = refdef;
const model_mod = await import("../../src/sim/model/load.ts");
const bspfile = await import("../../src/sim/model/bspfile.ts");
const { cl } = await import("../../src/client/session.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const {
  entAlphaDecode,
  ENTALPHA_DEFAULT,
  entAlphaEncode,
} = await import("../../src/sim/limits.ts");
const { SURF_DRAWTURB } = await import("../../src/sim/model/types_brush.ts");
const { writeMap, smallMap } = await import(
  "../../tools/formats/synthetic_bsp.ts"
);
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../support/render_bind.ts"
);
const { rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
const { glSubdivideSurface } = await import(
  "../../src/render/frontend/warp.ts"
);
await import("../support/model_bind.ts");
TR_BindClient();

let mapSerial = 0;

type LiquidNames = [lit: string, tiled: string];

/** smallMap with a lit *water1 on face 0 and a tiled *slime0 on face 1 */
function loadLiquidMap(names: LiquidNames): Model {
  const map = {
    ...smallMap(),
    texinfo: 2,
    textures: [
      { name: names[0], flags: 0 },
      { name: names[1], flags: bspfile.TEX_SPECIAL },
    ],
    lighting: new Uint8Array(128).fill(100),
  };
  map.faces[0].texinfo = 0;
  map.faces[0].lightofs = 0;
  map.faces[1].texinfo = 1;

  const name = "maps/__brushwater_" + (mapSerial++) + ".bsp";
  const bytes = writeMap(false, map);
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
  }));
  return model_mod.modForName(name, true);
}

/** Runs fn with the map loaded, as the world and as a brush entity's model. */
function withLiquidModel(
  fn: (mod: Model) => void,
  names: LiquidNames = ["*water1", "*slime0"],
): void {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldScene = rState.scene;
  const oldWaterAlpha = r_wateralpha.value;
  const oldLitWater = r_litwater.value;
  const mod = loadLiquidMap(names);

  try {
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();
    rState.scene = new THREE.Scene();
    fn(mod);
  } finally {
    r_wateralpha.value = oldWaterAlpha;
    r_litwater.value = oldLitWater;
    TR_BuildLightmaps(); // drops the brush groups and materials
    rState.scene = oldScene;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
  }
}

function makeEntity(model: Model, x = 0): Entity {
  const entity = new Entity();
  entity.origin[0] = x;
  entity.model = model;
  return entity;
}

/** What scene_passes.ts rDrawBrushModel does for one entity. */
function draw(entity: Entity): void {
  const cache = brushCache(entity);
  drawBrush(entity, cache);
  rEntAlphaApply(entity.alpha, cache);
}

type LiquidMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

function isLiquid(object: THREE.Object3D): object is LiquidMesh {
  return object instanceof THREE.Mesh &&
    object.material instanceof THREE.Material &&
    object.material.userData.quakeKind.startsWith("turb");
}

function liquidMeshes(entity: Entity): LiquidMesh[] {
  const { brushGroup } = brushCache(entity);
  assertExists(brushGroup);
  return brushGroup.children.filter(isLiquid);
}

function liquidTriangles(model: Model): number {
  assertExists(model.surfaces);
  let tris = 0;
  for (let i = 0; i < model.nummodelsurfaces; i++) {
    const surf = model.firstmodelsurface + i;
    if ((model.surfaces.flags[surf] & SURF_DRAWTURB) === 0) continue;
    for (let p = glSubdivideSurface(model, surf); p; p = p.next) {
      tris += p.numverts - 2;
    }
  }
  return tris;
}

function drawnTriangles(entity: Entity): number {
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
    assertEqual(
      brushCache(entity).brushGroup?.parent,
      rState.scene,
      "in the scene",
    );
    assertEqual(drawnTriangles(entity), tris, "every liquid triangle");
    assertEqual(
      brushCache(entity).brushGroup?.position.x,
      8,
      "posed with the entity",
    );
    for (const mesh of liquidMeshes(entity)) {
      // rDrawBrushModel draws only the faces turned to the viewer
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
    const water = mod.textures?.find((t) => t !== null && t.name === "*water1");
    assertExists(water);
    const alternate = {
      ...water,
      name: "+awater1",
      glTexture: rTextureAdd(new THREE.Texture()),
      animTotal: 0,
      alternateAnims: null,
    };
    water.alternateAnims = alternate;
    TR_BuildLightmaps(); // reads the textures' animations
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

    r_litwater.value = 1;
    draw(entity);
    // face 0 is lit water; TEX_SPECIAL slime stays fullbright
    assertEqual(kinds().includes("turb-lit"), true, "lit water");
    assertEqual(kinds().split(",").includes("turb"), true, "unlit slime");

    r_litwater.value = 0;
    draw(entity);
    assertEqual(kinds().includes("turb-lit"), false, "r_litwater 0");

    // a map load picks the batches' materials by it, before any view
    for (const lit of [1, 0]) {
      r_litwater.value = lit;
      TR_BuildLightmaps();
      assertEqual(threeTables.view.litWater, lit === 1, "at load: " + lit);
    }
  });
});

// QuakeSpasm GL_WaterAlphaForEntitySurface, Ironwail
// GL_WaterAlphaForEntityTextureType: the entity's own alpha replaces the
// liquid's.
Deno.test("a brush entity's liquid takes its alpha, else the water alpha", () => {
  withLiquidModel((mod) => {
    fillMaterials(); // reads the map's keys
    r_wateralpha.value = 0.4;
    const plain = makeEntity(mod);
    const faded = makeEntity(mod, 64);
    faded.alpha = entAlphaEncode(0.7);
    const opaque = makeEntity(mod, 128);
    opaque.alpha = entAlphaEncode(1);

    const check = (entity: Entity, alpha: number, message: string) => {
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
    check(faded, entAlphaDecode(faded.alpha), "entity alpha");
    check(opaque, 1, "opaque entity");

    faded.alpha = ENTALPHA_DEFAULT;
    draw(faded);
    check(faded, 0.4, "alpha gone");
  });
});

Deno.test("r_waterstyle 2 makes a see-through brush liquid refract, and only that one", () => {
  const { r_waterstyle } = refdef;
  withLiquidModel((mod) => {
    fillMaterials();
    r_wateralpha.value = 0.4;
    const entity = makeEntity(mod);
    const refracting = () =>
      liquidMeshes(entity).map((m) => m.material.blending);
    try {
      draw(entity);
      assertEqual(threeTables.view.refractWater, false, "off by default");
      assertEqual(
        refracting().every((b) => b === THREE.NormalBlending),
        true,
        "style 1 blends",
      );

      r_waterstyle.value = 2;
      fillMaterials();
      draw(entity);
      assertEqual(threeTables.view.refractWater, true, "style 2 on");
      assertEqual(
        refracting().every((b) => b === THREE.NoBlending),
        true,
        "style 2 refracts",
      );

      r_wateralpha.value = 1;
      draw(entity);
      assertEqual(
        refracting().every((b) => b === THREE.NoBlending),
        false,
        "opaque water has nothing to bend",
      );

      // style 1 again
      r_wateralpha.value = 0.4;
      r_waterstyle.value = 1;
      fillMaterials();
      draw(entity);
      assertEqual(
        refracting().every((b) => b === THREE.NormalBlending),
        true,
        "style 1 blends again",
      );
    } finally {
      r_waterstyle.value = 1;
    }
  });
});

Deno.test("r_waterstyle 2 leaves lava and teleporters as they were, as FTEQW's defaults do", () => {
  const { r_waterstyle } = refdef;
  withLiquidModel((mod) => {
    fillMaterials();
    r_wateralpha.value = 0.4;
    const entity = makeEntity(mod);
    try {
      r_waterstyle.value = 2;
      fillMaterials();
      draw(entity);
      const meshes = liquidMeshes(entity);
      assertEqual(meshes.length, 2, "lava and teleporter faces");
      assertEqual(
        meshes.every((m) => m.material.blending === THREE.NormalBlending),
        true,
        "they still blend",
      );
    } finally {
      r_waterstyle.value = 1;
    }
  }, ["*lava1", "*teleport"]);
});
