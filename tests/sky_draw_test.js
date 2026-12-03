// Which SURF_DRAWSKY surfaces gl_rsurf.ts draws.
import { r_state } from "../src/render/r_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../src/render/gl_rsurf.ts");
await import("../src/render/gl_rmain.ts");
const { gl_texsort } = await import("../src/render/glquake.ts");
const { cl } = await import("../src/core/client/client.ts");
const { SURF_DRAWSKY, SURF_DRAWTILED } = await import(
  "../src/core/mod_types.ts"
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
