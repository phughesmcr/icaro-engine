// gl_rmisc.ts: rInit's cvars, player skins and the far clip.
import { assert, assertEqual } from "../support/assert.js";
import { clState } from "../../src/core/client/cl_state.ts";
import { rState } from "../../src/render/r_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/gl_rsurf.ts");
const gl_rmain = await import("../../src/render/gl_rmain.ts");
const { mod_alias, mod_sprite } = await import(
  "../../src/core/model/mod_types.ts"
);
const gl_rmisc = await import("../../src/render/gl_rmisc.ts");
const gl_playerskin = await import("../../src/render/gl_playerskin.ts");
const gl_rsurf = await import("../../src/render/gl_rsurf.ts");
const gl_brush = await import("../../src/render/gl_brush.ts");
const { cl, clStaticEntities, clVisedicts, clEntities } = await import(
  "../../src/core/client/client.ts"
);
const { SPR_SINGLE } = await import(
  "../../src/core/model/mod_types.ts"
);
const { TR_BindClient, clWorld } = await import("../support/render_bind.js");
TR_BindClient();
const glquake = await import("../../src/render/glquake.ts");
const { d8to24table } = await import("../../src/platform/vid_state.ts");
const { cmdExecuteString } = await import("../../src/core/console/cmd.ts");
const { srcCommand } = await import("../../src/core/console/cmd_state.ts");
const { cvarFindVar, cvarSet } = await import(
  "../../src/core/console/cvar.ts"
);
const { rRefdef } = await import("../../src/core/draw/render.ts");

function captureRendererState() {
  const worldEntity = rState.rWorldEntity;
  return {
    frame: rState.rFrameCount,
    visFrame: rState.rVisFrameCount,
    viewLeaf: rState.rViewLeaf,
    oldViewLeaf: rState.rOldViewLeaf,
    worldEntity: worldEntity,
    worldEntityDescriptors: worldEntity != null ?
      Object.getOwnPropertyDescriptors(worldEntity) :
      null,
    mirrorTextureNum: rState.mirrortexturenum,
  };
}

function restoreRendererState(state) {
  if (state.worldEntity != null && state.worldEntityDescriptors != null) {
    for (const key of Object.keys(state.worldEntity)) {
      delete state.worldEntity[key];
    }
    Object.defineProperties(state.worldEntity, state.worldEntityDescriptors);
  }
  rState.rWorldEntity = state.worldEntity;
  rState.rFrameCount = state.frame;
  rState.rVisFrameCount = state.visFrame;
  rState.rViewLeaf = state.viewLeaf;
  rState.rOldViewLeaf = state.oldViewLeaf;
  rState.mirrortexturenum = state.mirrorTextureNum;
}

Deno.test("map setup runs the canonical renderer reset", () => {
  const rendererState = captureRendererState();
  const oldLightstyles = glquake.dLightStyleValue.slice();
  const oldSkyTextureNum = rState.skytexturenum;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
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
    cl.modelPrecache.fill(null);
    rState.rFrameCount = 99;
    rState.rViewLeaf = {};
    rState.rOldViewLeaf = {};

    const result = gl_rmisc.rNewMap(clWorld);
    const worldEntity = rState.rWorldEntity;

    assertEqual(rState.rFrameCount, 1, "renderer frame reset");
    assertEqual(rState.rViewLeaf, null, "view leaf reset");
    assertEqual(rState.rOldViewLeaf, null, "old view leaf reset");
    assertEqual(worldmodel.leafs[0].efrags, null, "world efrag reset");
    assertEqual(worldEntity.model, worldmodel, "world entity model");
    assertEqual(result.worldEntity, worldEntity, "published world entity");
    assertEqual(result.mirrortexturenum, 1, "published mirror texture index");
    assertEqual(rState.mirrortexturenum, 1, "renderer mirror texture index");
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
    const nextResult = gl_rmisc.rNewMap(clWorld);

    assertEqual(
      rState.rWorldEntity,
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
    assertEqual(rState.mirrortexturenum, -1, "renderer missing mirror index");
  } finally {
    restoreRendererState(rendererState);
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    glquake.dLightStyleValue.set(oldLightstyles);
    rState.skytexturenum = oldSkyTextureNum;
  }
});

Deno.test("map teardown clears persistent entity mesh caches", () => {
  const rendererState = captureRendererState();
  const entity = clStaticEntities[0];
  const oldDescriptors = Object.getOwnPropertyDescriptors(entity);
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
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
    cl.modelPrecache.fill(null);

    gl_rmain.rNewMap();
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

    gl_rmain.rNewMap();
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
      cl.modelPrecache[i] = oldModels[i];
    }
  }
});

Deno.test("map teardown retains owners after entities leave the PVS", () => {
  const rendererState = captureRendererState();
  const oldVisedicts = clVisedicts.slice();
  const oldNumVisedicts = clState.clNumvisedicts;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const texture = {};
  const sprite = {
    type: 0,
    numframes: 1,
    frames: [{
      type: SPR_SINGLE,
      frameptr: {
        glTextureNum: texture,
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
    model: { type: mod_sprite, cache: { data: sprite } },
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
    clVisedicts.fill(null);
    clVisedicts[0] = entity;
    clState.clNumvisedicts = 1;
    gl_rmain.rDrawEntitiesOnList();
    const mesh = entity._spriteMesh;
    if (mesh == null) throw new Error("sprite owner fixture was not rendered");
    mesh.geometry.dispose = () => {
      geometryDisposals++;
    };

    // Simulate clClearState replacing the entity after it left the PVS.
    clVisedicts[0] = null;
    clState.clNumvisedicts = 0;
    entity._spriteMesh._quakeOwner = null;
    cl.worldmodel = worldmodel;
    cl.modelPrecache.fill(null);

    gl_rmain.rNewMap();
    assertEqual(geometryDisposals, 1, "unreachable sprite geometry disposal");
    assertEqual(entity._spriteMesh, null, "unreachable sprite owner cache");
  } finally {
    gl_rmain.rNewMap();
    restoreRendererState(rendererState);
    for (let i = 0; i < oldVisedicts.length; i++) {
      clVisedicts[i] = oldVisedicts[i];
    }
    clState.clNumvisedicts = oldNumVisedicts;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
  }
});

Deno.test("map teardown invalidates cached brush entity groups", () => {
  const rendererState = captureRendererState();
  const oldFrame = rState.rFrameCount;
  const oldBrushPolys = rState.cBrushPolys;
  const oldModels = cl.modelPrecache.slice();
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
    dlightframe: -1,
    dlightbits: new Uint32Array(2),
    cachedDlight: false,
    polys: poly,
    lightmaptexturenum: 0,
    plane: { normal: new Float32Array([0, 0, 1]) },
    texinfo: {
      texture: { animTotal: 0, alternateAnims: null, glTexture: null },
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
    cl.modelPrecache.fill(null);
    gl_brush.rDrawBrushModel(entity);
    oldGroup = entity._brushGroup;
    if (oldGroup == null || oldGroup.children.length !== 1) {
      throw new Error("brush cache fixture was not built");
    }
    oldGroup.children[0].geometry.dispose = () => {
      disposals++;
    };

    gl_rsurf.glBuildLightmaps();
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

    gl_brush.rDrawBrushModel(entity);
    if (entity._brushGroup === oldGroup) {
      throw new Error("disposed brush group was reused");
    }
  } finally {
    gl_rsurf.glBuildLightmaps();
    restoreRendererState(rendererState);
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    rState.rFrameCount = oldFrame;
    rState.cBrushPolys = oldBrushPolys;
  }
});

Deno.test("timerefresh reports and skips when no map is loaded", () => {
  const savedWorld = cl.worldmodel;
  const savedLog = console.log;
  const lines = [];
  try {
    cl.worldmodel = null;
    console.log = (...args) => lines.push(args.join(" "));
    gl_rmisc.rTimeRefreshF();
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
  const oldModel = clEntities[1].model;
  const oldSkinNum = clEntities[1].skinnum;
  const oldPalette = [d8to24table[64], d8to24table[48]];

  try {
    d8to24table[64] = 0x00030201;
    d8to24table[48] = 0x00060504;
    // colors 0x43: shirt range (16..31) to 64.., pants range (96..111) to 48..
    cl.scores = [{ colors: 0x43 }];
    clEntities[1].skinnum = 0;
    clEntities[1].model = {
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

    gl_playerskin.rTranslatePlayerSkin(0, cl.scores[0].colors);
    const aliasHdr = clEntities[1].model.cache.data;
    const skin = gl_playerskin.rGetPlayerSkin(0, aliasHdr, 0);
    assert(skin !== null, "alias skin translated");
    assertEqual(
      Array.from(skin.image.data).join(),
      "1,2,3,255,4,5,6,255",
      "translated texels",
    );

    clEntities[1].model = {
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
    gl_playerskin.rTranslatePlayerSkin(0, cl.scores[0].colors);
    assertEqual(
      gl_playerskin.rGetPlayerSkin(0, aliasHdr, 0) !== skin,
      true,
      "retranslating drops the slot's old skins",
    );
  } finally {
    d8to24table[64] = oldPalette[0];
    d8to24table[48] = oldPalette[1];
    cl.scores = oldScores;
    clEntities[1].model = oldModel;
    clEntities[1].skinnum = oldSkinNum;
  }
});

Deno.test("gl_doubleeyes keeps the original console spelling", () => {
  gl_rmisc.rInit();
  const oldString = glquake.gl_doubleeyes.string;

  try {
    assertEqual(
      cvarFindVar("gl_doubleeys"),
      glquake.gl_doubleeyes,
      "double-eyes cvar identity",
    );
    assertEqual(
      cvarFindVar("gl_doubleeyes"),
      null,
      "noncanonical corrected spelling",
    );

    cmdExecuteString("gl_doubleeys 0", srcCommand);
    assertEqual(glquake.gl_doubleeyes.value, 0, "console-updated value");
  } finally {
    cvarSet("gl_doubleeys", oldString);
  }
});

// QuakeSpasm and Ironwail gl_rmain.c. id's 4096 clips the sky of large maps.
Deno.test("R_SetupGL takes the far plane from gl_farclip", () => {
  gl_rmisc.rInit();
  const oldString = gl_rmain.gl_farclip.string;
  const defaultString = gl_rmain.gl_farclip.defaultString;
  rRefdef.vrect.x = 0;
  rRefdef.vrect.y = 0;
  rRefdef.vrect.width = 320;
  rRefdef.vrect.height = 200;
  rRefdef.fovY = 70;

  try {
    cvarSet("gl_farclip", defaultString);
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.near, 4, "near on creation");
    assertEqual(rState.camera.far, 65536, "far on creation");

    cvarSet("gl_farclip", "4096");
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.far, 4096, "far after gl_farclip 4096");
  } finally {
    cvarSet("gl_farclip", oldString);
  }
});

Deno.test("R_SetupGL puts the r_waterwarp 2 FOV scales on the camera", () => {
  gl_rmisc.rInit();
  rRefdef.vrect.x = 0;
  rRefdef.vrect.y = 0;
  rRefdef.vrect.width = 320;
  rRefdef.vrect.height = 200;
  rRefdef.fovY = 70;
  const oldX = rState.fovScaleX;
  const oldY = rState.fovScaleY;

  try {
    rState.fovScaleX = 1;
    rState.fovScaleY = 1;
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.fov, 70, "fov unscaled");
    assertEqual(rState.camera.aspect, 1.6, "aspect unscaled");

    rState.fovScaleX = 0.97;
    rState.fovScaleY = 1.03;
    gl_rmain.rSetupGL();
    const tanY = Math.tan(70 * Math.PI / 360) * 1.03;
    assertEqual(
      Math.abs(Math.tan(rState.camera.fov * Math.PI / 360) - tanY) < 1e-9,
      true,
      "tan( fov_y / 2 ) scaled by 1.03",
    );
    // the width scales by 0.97, whatever the height does
    const tanX = Math.tan(rState.camera.fov * Math.PI / 360) *
      rState.camera.aspect;
    const wantX = Math.tan(70 * Math.PI / 360) * 1.6 * 0.97;
    assertEqual(
      Math.abs(tanX - wantX) < 1e-9,
      true,
      "tan( fov_x / 2 ) by 0.97",
    );
  } finally {
    rState.fovScaleX = oldX;
    rState.fovScaleY = oldY;
    gl_rmain.rSetupGL();
  }
});
