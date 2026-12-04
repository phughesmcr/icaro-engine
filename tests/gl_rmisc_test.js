// gl_rmisc.ts: R_Init's cvars, player skins and the far clip.
import { assert, assertEqual } from "./assert.js";
import { cl_state } from "../src/core/client/cl_state.ts";
import { r_state } from "../src/render/r_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const gl_rmain = await import("../src/render/gl_rmain.ts");
const gl_rmisc = await import("../src/render/gl_rmisc.ts");
const gl_rsurf = await import("../src/render/gl_rsurf.ts");
const { cl, cl_static_entities, cl_visedicts, cl_entities } = await import(
  "../src/core/client/client.ts"
);
const { SPR_SINGLE } = await import("../src/core/gl_model.ts");
const { TR_BindClient, cl_world } = await import("./render_bind.js");
TR_BindClient();
const { mod_alias, mod_sprite } = await import("../src/render/gl_rmain.ts");
const glquake = await import("../src/render/glquake.ts");
const { d_8to24table } = await import("../src/platform/vid_state.ts");
const { Cmd_ExecuteString, src_command } = await import("../src/core/cmd.ts");
const { Cvar_FindVar, Cvar_Set } = await import("../src/core/cvar.ts");
const { r_refdef } = await import("../src/core/render.ts");

function captureRendererState() {
  const worldEntity = r_state.r_worldentity;
  return {
    frame: r_state.r_framecount,
    visFrame: r_state.r_visframecount,
    viewLeaf: r_state.r_viewleaf,
    oldViewLeaf: r_state.r_oldviewleaf,
    worldEntity: worldEntity,
    worldEntityDescriptors: worldEntity != null ?
      Object.getOwnPropertyDescriptors(worldEntity) :
      null,
    mirrorTextureNum: r_state.mirrortexturenum,
  };
}

function restoreRendererState(state) {
  if (state.worldEntity != null && state.worldEntityDescriptors != null) {
    for (const key of Object.keys(state.worldEntity)) {
      delete state.worldEntity[key];
    }
    Object.defineProperties(state.worldEntity, state.worldEntityDescriptors);
  }
  r_state.r_worldentity = state.worldEntity;
  r_state.r_framecount = state.frame;
  r_state.r_visframecount = state.visFrame;
  r_state.r_viewleaf = state.viewLeaf;
  r_state.r_oldviewleaf = state.oldViewLeaf;
  r_state.mirrortexturenum = state.mirrorTextureNum;
}

Deno.test("map setup runs the canonical renderer reset", () => {
  const rendererState = captureRendererState();
  const oldLightstyles = gl_rmain.d_lightstylevalue.slice();
  const oldSkyTextureNum = r_state.skytexturenum;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const efrag = {};
  const worldmodel = {
    numleafs: 1,
    leafs: [{ efrags: efrag }, { contents: -2 }],
    numtextures: 2,
    textures: [
      { name: "stone", texturechain: {} },
      { name: "window02_1", texturechain: {} },
    ],
    firstmodelsurface: 0,
    nummodelsurfaces: 0,
    numsurfaces: 0,
    surfaces: [],
  };

  try {
    cl.worldmodel = worldmodel;
    cl.model_precache.fill(null);
    r_state.r_framecount = 99;
    r_state.r_viewleaf = {};
    r_state.r_oldviewleaf = {};

    const result = gl_rmisc.R_NewMap(cl_world);
    const worldEntity = r_state.r_worldentity;

    assertEqual(r_state.r_framecount, 1, "renderer frame reset");
    assertEqual(r_state.r_viewleaf, null, "view leaf reset");
    assertEqual(r_state.r_oldviewleaf, null, "old view leaf reset");
    assertEqual(worldmodel.leafs[0].efrags, null, "world efrag reset");
    if (rendererState.worldEntity != null) {
      assertEqual(
        worldEntity,
        rendererState.worldEntity,
        "existing world entity identity",
      );
    }
    assertEqual(worldEntity.model, worldmodel, "world entity model");
    assertEqual(result.worldEntity, worldEntity, "published world entity");
    assertEqual(result.mirrortexturenum, 1, "published mirror texture index");
    assertEqual(r_state.mirrortexturenum, 1, "renderer mirror texture index");
    assertEqual(
      worldmodel.textures[1].texturechain,
      null,
      "mirror texture chain reset",
    );

    worldEntity.frame = 7;
    worldEntity._brushGroup = {};
    const nextWorldmodel = {
      ...worldmodel,
      leafs: [{ efrags: {} }],
      numtextures: 1,
      textures: [{ name: "stone", texturechain: {} }],
    };
    cl.worldmodel = nextWorldmodel;
    const nextResult = gl_rmisc.R_NewMap(cl_world);

    assertEqual(
      r_state.r_worldentity,
      worldEntity,
      "stable world entity identity",
    );
    assertEqual(
      nextResult.worldEntity,
      worldEntity,
      "stable published world entity",
    );
    assertEqual(
      worldEntity.model,
      nextWorldmodel,
      "updated world entity model",
    );
    assertEqual(worldEntity.frame, 0, "reset world entity frame");
    assertEqual(
      Object.hasOwn(worldEntity, "_brushGroup"),
      false,
      "reset world entity renderer cache",
    );
    assertEqual(
      nextResult.mirrortexturenum,
      -1,
      "published missing mirror index",
    );
    assertEqual(r_state.mirrortexturenum, -1, "renderer missing mirror index");
  } finally {
    restoreRendererState(rendererState);
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.model_precache[i] = oldModels[i];
    }
    gl_rmain.d_lightstylevalue.set(oldLightstyles);
    r_state.skytexturenum = oldSkyTextureNum;
  }
});

Deno.test("map teardown clears persistent entity mesh caches", () => {
  const rendererState = captureRendererState();
  const entity = cl_static_entities[0];
  const oldDescriptors = Object.getOwnPropertyDescriptors(entity);
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const disposalCounts = new Map();
  const detachCounts = new Map();
  function disposable(name) {
    const value = {
      dispose() {
        disposalCounts.set(name, (disposalCounts.get(name) ?? 0) + 1);
      },
    };
    disposalCounts.set(name, 0);
    return value;
  }
  function mesh(name, geometry) {
    const value = {
      geometry: geometry,
      parent: {
        remove(child) {
          if (child !== value) throw new Error(`wrong ${name} detach target`);
          detachCounts.set(name, (detachCounts.get(name) ?? 0) + 1);
          child.parent = null;
        },
      },
    };
    detachCounts.set(name, 0);
    return value;
  }
  const spriteGeometry = disposable("sprite geometry");
  const aliasGeometry = disposable("alias geometry");
  const shadowGeometry = disposable("shadow geometry");
  const viewmodelMaterial = disposable("viewmodel material");
  const playerMaterial = disposable("player material");
  const spriteMesh = mesh("sprite mesh", spriteGeometry);
  const aliasMesh = mesh("alias mesh", aliasGeometry);
  const shadowMesh = mesh("shadow mesh", shadowGeometry);
  const worldmodel = {
    numleafs: 1,
    leafs: [{ efrags: null }],
    numtextures: 0,
    textures: [],
    firstmodelsurface: 0,
    nummodelsurfaces: 0,
    numsurfaces: 0,
    surfaces: [],
  };

  try {
    entity._spriteMesh = spriteMesh;
    entity._aliasMesh = aliasMesh;
    entity._aliasGeo = aliasGeometry;
    entity._aliasColorArray = new Float32Array(3);
    entity._aliasPaliashdr = {};
    entity._aliasPosenum = 7;
    entity._aliasShadowMesh = shadowMesh;
    entity._aliasShadowGeo = shadowGeometry;
    entity._aliasShadowPosArray = new Float32Array(3);
    entity._aliasShadowVertCount = 1;
    entity._viewmodelMaterials = new Map([[{}, viewmodelMaterial]]);
    entity._playerMaterial = playerMaterial;
    entity._playerSkinTexture = {};
    cl.worldmodel = worldmodel;
    cl.model_precache.fill(null);

    gl_rmain.R_NewMap();
    for (const [name, count] of disposalCounts) {
      assertEqual(count, 1, `${name} disposal`);
    }
    for (const [name, count] of detachCounts) {
      assertEqual(count, 1, `${name} detach`);
    }
    assertEqual(entity._spriteMesh, null, "sprite mesh cache");
    assertEqual(entity._aliasMesh, null, "alias mesh cache");
    assertEqual(entity._aliasGeo, null, "alias geometry cache");
    assertEqual(entity._aliasColorArray, null, "alias color cache");
    assertEqual(entity._aliasPaliashdr, null, "alias header cache");
    assertEqual(entity._aliasPosenum, undefined, "alias pose cache");
    assertEqual(entity._aliasShadowMesh, null, "shadow mesh cache");
    assertEqual(entity._aliasShadowGeo, null, "shadow geometry cache");
    assertEqual(entity._aliasShadowPosArray, null, "shadow position cache");
    assertEqual(entity._aliasShadowVertCount, undefined, "shadow count cache");
    assertEqual(entity._viewmodelMaterials, null, "viewmodel material cache");
    assertEqual(entity._playerMaterial, null, "player material cache");
    assertEqual(entity._playerSkinTexture, null, "player skin cache");

    gl_rmain.R_NewMap();
    for (const [name, count] of disposalCounts) {
      assertEqual(count, 1, `idempotent ${name} disposal`);
    }
    for (const [name, count] of detachCounts) {
      assertEqual(count, 1, `idempotent ${name} detach`);
    }
  } finally {
    restoreRendererState(rendererState);
    for (const key of Object.keys(entity)) delete entity[key];
    Object.defineProperties(entity, oldDescriptors);
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.model_precache[i] = oldModels[i];
    }
  }
});

Deno.test("map teardown retains owners after entities leave the PVS", () => {
  const rendererState = captureRendererState();
  const oldVisedicts = cl_visedicts.slice();
  const oldNumVisedicts = cl_state.cl_numvisedicts;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const texture = {};
  const sprite = {
    type: 0,
    numframes: 1,
    frames: [{
      type: SPR_SINGLE,
      frameptr: {
        gl_texturenum: texture,
        left: -1,
        right: 1,
        up: 1,
        down: -1,
      },
    }],
  };
  const entity = {
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    frame: 0,
    syncbase: 0,
    model: { type: gl_rmain.mod_sprite, cache: { data: sprite } },
  };
  const worldmodel = {
    numleafs: 1,
    leafs: [{ efrags: null }],
    numtextures: 0,
    textures: [],
    firstmodelsurface: 0,
    nummodelsurfaces: 0,
    numsurfaces: 0,
    surfaces: [],
  };
  let geometryDisposals = 0;

  try {
    cl_visedicts.fill(null);
    cl_visedicts[0] = entity;
    cl_state.cl_numvisedicts = 1;
    gl_rmain.R_DrawEntitiesOnList();
    const mesh = entity._spriteMesh;
    if (mesh == null) throw new Error("sprite owner fixture was not rendered");
    mesh.geometry.dispose = () => {
      geometryDisposals++;
    };

    // Simulate CL_ClearState replacing the entity after it left the PVS.
    cl_visedicts[0] = null;
    cl_state.cl_numvisedicts = 0;
    entity._spriteMesh._quakeOwner = null;
    cl.worldmodel = worldmodel;
    cl.model_precache.fill(null);

    gl_rmain.R_NewMap();
    assertEqual(geometryDisposals, 1, "unreachable sprite geometry disposal");
    assertEqual(entity._spriteMesh, null, "unreachable sprite owner cache");
  } finally {
    gl_rmain.R_NewMap();
    restoreRendererState(rendererState);
    for (let i = 0; i < oldVisedicts.length; i++) {
      cl_visedicts[i] = oldVisedicts[i];
    }
    cl_state.cl_numvisedicts = oldNumVisedicts;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.model_precache[i] = oldModels[i];
    }
  }
});

Deno.test("map teardown invalidates cached brush entity groups", () => {
  const rendererState = captureRendererState();
  const oldFrame = r_state.r_framecount;
  const oldBrushPolys = r_state.c_brush_polys;
  const oldModels = cl.model_precache.slice();
  const poly = {
    numverts: 3,
    verts: new Float32Array([
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      1,
      0,
      1,
      0,
      0,
      1,
      0,
      0,
      1,
      0,
      1,
    ]),
  };
  const surface = {
    flags: 0,
    styles: new Uint8Array([255, 255, 255, 255]),
    cached_light: new Int32Array(4),
    dlightframe: -1,
    dlightbits: new Uint32Array(2),
    cached_dlight: false,
    polys: poly,
    lightmaptexturenum: 0,
    plane: { normal: new Float32Array([0, 0, 1]) },
    texinfo: {
      texture: { anim_total: 0, alternate_anims: null, gl_texture: null },
    },
  };
  const model = {
    mins: new Float32Array([-1, -1, -1]),
    maxs: new Float32Array([1, 1, 1]),
    radius: 2,
    firstmodelsurface: 0,
    nummodelsurfaces: 1,
    surfaces: [surface],
  };
  const entity = {
    origin: new Float32Array(3),
    angles: new Float32Array([0, 1, 0]),
    frame: 0,
    scale: 16, // ENTSCALE_DEFAULT
    model: model,
  };
  let oldGroup = null;
  let disposals = 0;

  try {
    cl.model_precache.fill(null);
    gl_rsurf.R_DrawBrushModel(entity);
    oldGroup = entity._brushGroup;
    if (oldGroup == null || oldGroup.children.length !== 1) {
      throw new Error("brush cache fixture was not built");
    }
    oldGroup.children[0].geometry.dispose = () => {
      disposals++;
    };

    gl_rsurf.GL_BuildLightmaps();
    assertEqual(disposals, 1, "old brush geometry disposal");
    assertEqual(entity._brushGroup, null, "brush group owner invalidation");
    assertEqual(
      entity._brushGroupFrame,
      undefined,
      "brush frame owner invalidation",
    );
    assertEqual(
      entity._brushAnimSurfaces,
      null,
      "brush animation owner invalidation",
    );

    gl_rsurf.R_DrawBrushModel(entity);
    if (entity._brushGroup === oldGroup) {
      throw new Error("disposed brush group was reused");
    }
  } finally {
    gl_rsurf.GL_BuildLightmaps();
    restoreRendererState(rendererState);
    for (let i = 0; i < oldModels.length; i++) {
      cl.model_precache[i] = oldModels[i];
    }
    r_state.r_framecount = oldFrame;
    r_state.c_brush_polys = oldBrushPolys;
  }
});

Deno.test("timerefresh reports and skips when no map is loaded", () => {
  const savedWorld = cl.worldmodel;
  const savedLog = console.log;
  const lines = [];
  try {
    cl.worldmodel = null;
    console.log = (...args) => lines.push(args.join(" "));
    gl_rmisc.R_TimeRefresh_f();
  } finally {
    console.log = savedLog;
    cl.worldmodel = savedWorld;
  }

  assertEqual(
    lines.join("|").includes("no map loaded"),
    true,
    "prints the reason",
  );
  assertEqual(lines.join("|").includes("fps"), false, "no timing printed");
});

Deno.test("player skin translation recolours alias skins and leaves other models alone", () => {
  const oldScores = cl.scores;
  const oldModel = cl_entities[1].model;
  const oldSkinNum = cl_entities[1].skinnum;
  const oldPalette = [d_8to24table[64], d_8to24table[48]];

  try {
    d_8to24table[64] = 0x00030201;
    d_8to24table[48] = 0x00060504;
    // colors 0x43: shirt range (16..31) to 64.., pants range (96..111) to 48..
    cl.scores = [{ colors: 0x43 }];
    cl_entities[1].skinnum = 0;
    cl_entities[1].model = {
      type: mod_alias,
      cache: {
        data: {
          numskins: 1,
          skinwidth: 2,
          skinheight: 1,
          texels: [new Uint8Array([16, 96])],
        },
      },
    };

    gl_rmisc.R_TranslatePlayerSkin(0, cl.scores[0].colors);
    const skin = gl_rmisc.R_GetPlayerSkinTexture(0);
    assert(skin !== null, "alias skin translated");
    assertEqual(
      Array.from(skin.image.data).join(),
      "1,2,3,255,4,5,6,255",
      "translated texels",
    );

    cl_entities[1].model = {
      type: mod_sprite,
      cache: {
        data: {
          numskins: 1,
          skinwidth: 2,
          skinheight: 1,
          texels: [new Uint8Array([16, 96])],
        },
      },
    };
    gl_rmisc.R_TranslatePlayerSkin(0, cl.scores[0].colors);
    assertEqual(
      gl_rmisc.R_GetPlayerSkinTexture(0),
      skin,
      "a sprite leaves the skin alone",
    );
  } finally {
    d_8to24table[64] = oldPalette[0];
    d_8to24table[48] = oldPalette[1];
    cl.scores = oldScores;
    cl_entities[1].model = oldModel;
    cl_entities[1].skinnum = oldSkinNum;
  }
});

Deno.test("gl_doubleeyes keeps the original console spelling", () => {
  gl_rmisc.R_Init();
  const oldString = glquake.gl_doubleeyes.string;

  try {
    assertEqual(
      Cvar_FindVar("gl_doubleeys"),
      glquake.gl_doubleeyes,
      "double-eyes cvar identity",
    );
    assertEqual(
      Cvar_FindVar("gl_doubleeyes"),
      null,
      "noncanonical corrected spelling",
    );

    Cmd_ExecuteString("gl_doubleeys 0", src_command);
    assertEqual(glquake.gl_doubleeyes.value, 0, "console-updated value");
  } finally {
    Cvar_Set("gl_doubleeys", oldString);
  }
});

// QuakeSpasm and Ironwail gl_rmain.c. id's 4096 clips the sky of large maps.
Deno.test("gl_farclip is registered, archived and defaults to 65536", () => {
  gl_rmisc.R_Init();
  assertEqual(Cvar_FindVar("gl_farclip"), gl_rmain.gl_farclip, "cvar identity");
  assertEqual(gl_rmain.gl_farclip.archive, true, "archived");
  // not .string: a saved value replaces it, and Deno keeps localStorage
  // between runs (CI caches it)
  assertEqual(gl_rmain.gl_farclip.default_string, "65536", "default");
});

Deno.test("R_SetupGL takes the far plane from gl_farclip", () => {
  gl_rmisc.R_Init();
  const oldString = gl_rmain.gl_farclip.string;
  const defaultString = gl_rmain.gl_farclip.default_string;
  r_refdef.vrect.x = 0;
  r_refdef.vrect.y = 0;
  r_refdef.vrect.width = 320;
  r_refdef.vrect.height = 200;
  r_refdef.fov_y = 70;

  try {
    Cvar_Set("gl_farclip", defaultString);
    gl_rmain.R_SetupGL();
    assertEqual(r_state.camera.near, 4, "near on creation");
    assertEqual(r_state.camera.far, 65536, "far on creation");

    Cvar_Set("gl_farclip", "4096");
    gl_rmain.R_SetupGL();
    assertEqual(r_state.camera.far, 4096, "far after gl_farclip 4096");
  } finally {
    Cvar_Set("gl_farclip", oldString);
  }
});
