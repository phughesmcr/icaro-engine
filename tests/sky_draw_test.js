// Which SURF_DRAWSKY surfaces gl_rsurf.ts draws.
import { r_state } from "../src/render/r_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../src/render/gl_rsurf.ts");
await import("../src/render/gl_rmain.ts");
const { gl_texsort } = await import("../src/render/glquake.ts");
const { cl } = await import("../src/core/client/client.ts");
const { SURF_DRAWSKY, SURF_DRAWTILED, SURF_PLANEBACK } = await import(
  "../src/core/mod_types.ts"
);
const { r_refdef } = await import("../src/core/render.ts");
const { ENTSCALE_DEFAULT, ENTSCALE_ENCODE } = await import(
  "../src/core/engine_defs.ts"
);
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();

function assert(condition, message) {
  if (condition !== true) throw new Error(message);
}

/** A sky face on the plane z = 0, as Mod_SubdivideSurface leaves it. */
function makeSkySurface(texture) {
  return {
    flags: SURF_DRAWSKY | SURF_DRAWTILED,
    texinfo: { texture },
    texturechain: null,
    plane: { type: 2, normal: new Float32Array([0, 0, 1]), dist: 0 },
    polys: {
      next: null,
      numverts: 3,
      verts: [
        new Float32Array([0, 0, 0, 0, 0, 0, 0]),
        new Float32Array([0, 64, 0, 0, 0, 0, 0]),
        new Float32Array([64, 0, 0, 0, 0, 0, 0]),
      ],
    },
  };
}

/** Runs fn with a world of nothing but the given textures. */
function withWorld(textures, fn) {
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = r_state.r_worldentity;
  const oldSkyTextureNum = r_state.skytexturenum;
  const oldTexsort = gl_texsort.value;

  try {
    gl_texsort.value = 1;
    r_state.r_worldentity = { model: null, frame: 0 };
    cl.worldmodel = {
      nodes: [{ contents: -2 }], // CONTENTS_SOLID: nothing to recurse into
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
      numtextures: textures.length,
      textures,
    };
    fn();
  } finally {
    gl_rsurf.GL_BuildLightmaps(); // drops the sky meshes and their geometry
    gl_texsort.value = oldTexsort;
    r_state.skytexturenum = oldSkyTextureNum;
    r_state.r_worldentity = oldWorldentity;
    cl.worldmodel = oldWorldmodel;
  }
}

Deno.test("every sky texture's chain is drawn, not only the last one's", () => {
  const textures = ["sky1", "sky4"].map((name) => ({
    name,
    anim_total: 0,
    texturechain: null,
  }));

  withWorld(textures, () => {
    const surfaces = textures.map(makeSkySurface);
    textures.forEach((t, i) => t.texturechain = surfaces[i]);
    r_state.skytexturenum = 1; // R_NewMap keeps the last sky texture

    gl_rsurf.R_DrawWorld();

    surfaces.forEach((s, i) => {
      assert(
        s._skyMesh != null && s._skyMesh.parent !== null,
        `${textures[i].name} surface is not drawn`,
      );
      assert(textures[i].texturechain === null, "chain was not cleared");
    });
    // one cloud layer pair per map (QuakeSpasm Sky_LoadTexture)
    assert(
      surfaces[0]._skyMesh.material === surfaces[1]._skyMesh.material,
      "sky surfaces do not share the map's sky material",
    );
  });
});

// QuakeSpasm Sky_ProcessEntities: a brush entity's front-facing sky faces,
// moved into world space.
Deno.test("a brush entity's sky faces are drawn in world space", () => {
  const texture = { name: "sky4", anim_total: 0, texturechain: null };
  const front = makeSkySurface(texture);
  const back = makeSkySurface(texture);
  back.flags |= SURF_PLANEBACK;
  const model = {
    mins: new Float32Array([0, 0, -1]),
    maxs: new Float32Array([64, 64, 1]),
    radius: 96,
    firstmodelsurface: 0,
    nummodelsurfaces: 2,
    surfaces: [front, back],
  };
  const makeEntity = (x) => ({
    origin: new Float32Array([x, 0, 0]),
    angles: new Float32Array(3),
    frame: 0,
    scale: ENTSCALE_DEFAULT,
    model,
  });
  const meshOf = (entity, i) => entity._brushSky.faces[i].world._skyMesh;
  const vertex = (mesh, i) =>
    Array.from(mesh.geometry.attributes.position.array.slice(i * 3, i * 3 + 3))
      .map((v) => Math.round(v)).join(" ");
  const oldVieworg = Array.from(r_refdef.vieworg);
  const oldModels = cl.model_precache.slice();

  withWorld([], () => {
    try {
      cl.model_precache.fill(null);
      r_refdef.vieworg.set([100, 10, 10]);
      gl_rsurf.R_DrawWorld(); // creates the world group

      const entity = makeEntity(100);
      gl_rsurf.R_DrawBrushModel(entity);
      const mesh = meshOf(entity, 0);
      assert(mesh != null && mesh.parent !== null, "sky face is not drawn");
      assert(meshOf(entity, 1) == null, "back-facing sky face was drawn");
      assert(vertex(mesh, 2) === "164 0 0", `at origin: ${vertex(mesh, 2)}`);
      assert(front.polys.verts[2][0] === 64, "model polys were moved");

      // a second entity of the same model has geometry of its own
      const other = makeEntity(300);
      r_refdef.vieworg.set([300, 10, 10]);
      gl_rsurf.R_DrawBrushModel(other);
      assert(meshOf(other, 0) !== mesh, "entities share a sky mesh");
      assert(vertex(mesh, 2) === "164 0 0", "first entity's sky moved");

      const geometry = mesh.geometry;
      entity.origin[0] = 200;
      entity.angles[1] = 90; // yaw
      r_refdef.vieworg.set([200, 10, 10]);
      gl_rsurf.R_DrawBrushModel(entity);
      assert(mesh.geometry === geometry, "moving rebuilt the geometry");
      assert(vertex(mesh, 2) === "200 64 0", `moved: ${vertex(mesh, 2)}`);
      const center = geometry.boundingSphere.center;
      assert(center.x > 150, "bounding sphere was not updated");

      // the entity's scale, as on its other faces (Ironwail
      // R_InitBModelInstance); a change of scale alone moves them
      entity.scale = ENTSCALE_ENCODE(2);
      gl_rsurf.R_DrawBrushModel(entity);
      assert(vertex(mesh, 2) === "200 128 0", `scaled: ${vertex(mesh, 2)}`);

      // seen from between the face's plane and the scaled face's: behind it
      const raised = makeEntity(0);
      raised.scale = ENTSCALE_ENCODE(2);
      front.plane.dist = 8;
      r_refdef.vieworg.set([0, 0, 12]);
      gl_rsurf.R_DrawBrushModel(raised);
      assert(meshOf(raised, 0) == null, "face behind its scaled plane drawn");
      front.plane.dist = 0;

      // a frame without the entity takes its sky out of the scene
      gl_rsurf.R_DrawWorld();
      gl_rsurf.R_CleanupWaterMeshes();
      assert(mesh.parent === null, "sky of an undrawn entity stayed");
    } finally {
      r_refdef.vieworg.set(oldVieworg);
      for (let i = 0; i < oldModels.length; i++) {
        cl.model_precache[i] = oldModels[i];
      }
    }
  });
});
