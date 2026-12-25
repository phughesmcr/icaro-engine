// The front-end's startup and new map: its cvars, timerefresh and player skins.

import * as THREE from "three";
import { assertEqual } from "../../support/assert.ts";
import { makeBrushModel } from "../../support/brush_model.ts";
import {
  fakeRenderer,
  makeEntity,
  makeModel,
  makeQuakeTexture,
  meshOf,
} from "../../support/render_fakes.ts";
import { clState } from "../../../src/client/client_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const gl_rmain = await import("../../../src/render/scene_passes.ts");
const { drawCache, drawCaches } = await import(
  "../../../src/render/draw_cache.ts"
);
const { drawBrush, loadBrushModels } = await import(
  "../../support/brush_draw.ts"
);
const { instanceKey, instancesFillEntities } = await import(
  "../../../src/render/frontend/instances.ts"
);
const { threeScene } = await import("../../../src/render/three_scene.ts");
const { frontState } = await import("../../../src/render/frontend/state.ts");
const { AliasMaterial } = await import(
  "../../../src/render/materials/alias.ts"
);
const { rTextureAdd, rTextureDispose } = await import(
  "../../../src/render/texture_handles.ts"
);
const { mod_sprite } = await import("../../../src/sim/model/types.ts");
const { rCreateBrowserRenderer } = await import(
  "../../../apps/web/src/render_browser.ts"
);
const { renderer } = rCreateBrowserRenderer();
const { backendScene } = await import("../../../src/render/scene.ts");
const { timeRefresh } = await import(
  "../../../src/render/frontend/startup.ts"
);
await import("../../../src/render/brush_draw.ts");
const { cl, clVisedicts } = await import(
  "../../../src/client/session.ts"
);
const { MSprite, MSpriteFrame, MSpriteFrameDesc, SPR_SINGLE } = await import(
  "../../../src/sim/model/types_sprite.ts"
);
const { clFrame, clWorld, TR_BindClient, TR_BuildLightmaps, TR_NewMap } =
  await import(
    "../../support/render_bind.ts"
  );
TR_BindClient();
const glquake = await import("../../../src/render/definitions.ts");
const { cmdExecuteString } = await import("../../../src/console/cmd.ts");
const { srcCommand } = await import("../../../src/console/cmd_state.ts");
const { cvarFindVar, cvarSet } = await import(
  "../../../src/console/cvar.ts"
);

function captureRendererState() {
  const worldEntity = frontState.rWorldEntity;
  return {
    frame: frontState.rFrameCount,
    visFrame: frontState.rVisFrameCount,
    viewLeaf: frontState.rViewLeaf,
    oldViewLeaf: frontState.rOldViewLeaf,
    worldEntity,
    worldEntityDescriptors: worldEntity != null ?
      Object.getOwnPropertyDescriptors(worldEntity) :
      null,
    mirrorTextureNum: frontState.mirrortexturenum,
  };
}

function restoreRendererState(
  state: ReturnType<typeof captureRendererState>,
): void {
  if (state.worldEntity != null && state.worldEntityDescriptors != null) {
    for (const key of Object.keys(state.worldEntity)) {
      Reflect.deleteProperty(state.worldEntity, key);
    }
    Object.defineProperties(state.worldEntity, state.worldEntityDescriptors);
  }
  frontState.rWorldEntity = state.worldEntity;
  frontState.rFrameCount = state.frame;
  frontState.rVisFrameCount = state.visFrame;
  frontState.rViewLeaf = state.viewLeaf;
  frontState.rOldViewLeaf = state.oldViewLeaf;
  frontState.mirrortexturenum = state.mirrorTextureNum;
}

Deno.test("map teardown disposes every render key's draw cache", () => {
  const rendererState = captureRendererState();
  const entity = makeEntity();
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const disposalCounts = new Map<string, number>();
  const detachCounts = new Map<string, number>();
  /** `value`, whose disposals are counted instead of done */
  function disposable<T extends { dispose(): void }>(
    name: string,
    value: T,
  ): T {
    disposalCounts.set(name, 0);
    value.dispose = () => {
      disposalCounts.set(name, (disposalCounts.get(name) ?? 0) + 1);
    };
    return value;
  }
  /** `object` under a parent, counting the times it is taken out */
  function attached<T extends THREE.Object3D>(name: string, object: T): T {
    detachCounts.set(name, 0);
    new THREE.Group().add(object);
    object.addEventListener("removed", () => {
      detachCounts.set(name, (detachCounts.get(name) ?? 0) + 1);
    });
    return object;
  }
  const spriteGeometry = disposable(
    "sprite geometry",
    new THREE.BufferGeometry(),
  );
  const aliasGeometry = disposable(
    "alias geometry",
    new THREE.BufferGeometry(),
  );
  const shadowGeometry = disposable(
    "shadow geometry",
    new THREE.BufferGeometry(),
  );
  const viewmodelMaterial = disposable(
    "viewmodel material",
    new AliasMaterial(),
  );
  const playerMaterial = disposable("player material", new AliasMaterial());
  const spriteMesh = attached("sprite mesh", new THREE.Mesh(spriteGeometry));
  const aliasMesh = attached(
    "alias mesh",
    new THREE.Mesh(aliasGeometry, new AliasMaterial()),
  );
  const shadowMesh = attached("shadow mesh", new THREE.Mesh(shadowGeometry));
  // no children: its geometry is its model's (brush_meshes.ts)
  const brushGroup = attached("brush group", new THREE.Group());
  const brushSkyGeometry = disposable(
    "brush sky geometry",
    new THREE.BufferGeometry(),
  );
  const worldmodel = makeBrushModel({
    surfaces: [],
    root: { contents: -1 },
    textures: [],
  });

  try {
    const key = instanceKey(entity);
    const cache = drawCache(key);
    cache.spriteMesh = spriteMesh;
    cache.aliasMesh = aliasMesh;
    cache.aliasGeo = aliasGeometry;
    cache.aliasMeshHandle = 3;
    cache.aliasPosenum = 7;
    cache.aliasShadowMesh = shadowMesh;
    cache.aliasShadowGeo = shadowGeometry;
    cache.aliasShadowPosArray = new Float32Array(3);
    cache.aliasShadowVertCount = 1;
    cache.viewmodelMaterials = new Map([[
      new AliasMaterial(),
      viewmodelMaterial,
    ]]);
    cache.playerMaterial = playerMaterial;
    cache.playerSkinTexture = makeQuakeTexture();
    cache.brushGroup = brushGroup;
    cache.brushSky = {
      source: [],
      faces: [{
        _skyGeoCache: { geometry: brushSkyGeometry, vertexCount: 0 },
      }],
      pose: new Float64Array(8),
    };
    cl.worldmodel = worldmodel;
    cl.modelPrecache.fill(null);

    TR_NewMap();
    for (const [name, count] of disposalCounts) {
      assertEqual(count, 1, `${name} disposal`);
    }
    for (const [name, count] of detachCounts) {
      assertEqual(count, 1, `${name} detach`);
    }
    assertEqual(drawCaches()[key] ?? null, null, "the record goes");
    assertEqual(entity.renderKey, 0, "and the key");
    assertEqual(
      drawCache(instanceKey(entity)) !== cache,
      true,
      "the key's next record is a new one",
    );

    TR_NewMap();
    for (const [name, count] of disposalCounts) {
      assertEqual(count, 1, `idempotent ${name} disposal`);
    }
    for (const [name, count] of detachCounts) {
      assertEqual(count, 1, `idempotent ${name} detach`);
    }
  } finally {
    restoreRendererState(rendererState);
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
  const handle = rTextureAdd(makeQuakeTexture());
  const sprite = Object.assign(new MSprite(), {
    type: 0,
    numframes: 1,
    frames: [
      Object.assign(new MSpriteFrameDesc(), {
        type: SPR_SINGLE,
        frameptr: Object.assign(new MSpriteFrame(), {
          glTextureNum: handle,
          left: -1,
          right: 1,
          up: 1,
          down: -1,
        }),
      }),
    ],
  });
  const entity = makeEntity({
    model: makeModel({ type: mod_sprite, cache: { data: sprite } }),
  });
  const worldmodel = makeBrushModel({
    surfaces: [],
    root: { contents: -1 },
    textures: [],
  });
  let geometryDisposals = 0;

  try {
    clVisedicts.fill(null);
    clVisedicts[0] = entity;
    clState.clNumvisedicts = 1;
    const { instances } = threeScene.tables;
    instancesFillEntities(instances, clFrame, worldmodel, frontState);
    gl_rmain.rDrawEntitiesOnList();
    const key = entity.renderKey;
    const mesh = drawCache(key).spriteMesh;
    if (mesh === null) throw new Error("sprite owner fixture was not rendered");
    mesh.geometry.dispose = () => {
      geometryDisposals++;
    };

    // Simulate clClearState replacing the entity after it left the PVS.
    clVisedicts[0] = null;
    clState.clNumvisedicts = 0;
    cl.worldmodel = worldmodel;
    cl.modelPrecache.fill(null);

    TR_NewMap();
    assertEqual(geometryDisposals, 1, "unreachable sprite geometry disposal");
    assertEqual(
      drawCaches()[key] ?? null,
      null,
      "unreachable sprite owner cache",
    );
  } finally {
    TR_NewMap();
    rTextureDispose(handle);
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
  const oldFrame = frontState.rFrameCount;
  const oldBrushPolys = frontState.cBrushPolys;
  const oldModels = cl.modelPrecache.slice();
  const model = makeBrushModel({
    mins: new Float32Array([-1, -1, -1]),
    maxs: new Float32Array([1, 1, 1]),
    radius: 2,
    surfaces: [{
      verts: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      styles: [255, 255, 255, 255],
      texinfo: { texture: { name: "wall", animTotal: 0 } },
    }],
  });
  const entity = makeEntity({ angles: new Float32Array([0, 1, 0]), model });
  let oldGroup = null;
  let disposals = 0;

  try {
    cl.modelPrecache.fill(null);
    const cache = drawCache(instanceKey(entity));
    loadBrushModels();
    drawBrush(entity, cache);
    oldGroup = cache.brushGroup;
    if (oldGroup == null || oldGroup.children.length !== 1) {
      throw new Error("brush cache fixture was not built");
    }
    meshOf(oldGroup.children[0]).geometry.dispose = () => {
      disposals++;
    };

    TR_BuildLightmaps();
    assertEqual(disposals, 1, "old brush geometry disposal");
    assertEqual(cache.brushGroup, null, "brush group owner invalidation");
    assertEqual(cache.brushGroupFrame, -1, "brush frame owner invalidation");
    assertEqual(
      cache.brushAnimSurfaces,
      null,
      "brush animation owner invalidation",
    );

    loadBrushModels();
    drawBrush(entity, cache);
    if (cache.brushGroup === oldGroup) {
      throw new Error("disposed brush group was reused");
    }
  } finally {
    TR_BuildLightmaps();
    restoreRendererState(rendererState);
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    frontState.rFrameCount = oldFrame;
    frontState.cBrushPolys = oldBrushPolys;
  }
});

Deno.test("timerefresh reports and skips when no map is loaded", () => {
  const savedWorld = cl.worldmodel;
  const savedLog = console.log;
  const lines: string[] = [];
  try {
    cl.worldmodel = null;
    console.log = (...args) => lines.push(args.join(" "));
    timeRefresh(backendScene, clFrame, clWorld, null);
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

Deno.test("timerefresh draws to the screen after a CSQC view into a target", async () => {
  const { threeTables } = await import("../../../src/render/scene_tables.ts");
  const { rRefdef } = await import("../../../src/render/frontend/refdef.ts");
  const { vidState } = await import("../../../src/platform/vid_state.ts");
  const { d2dFlushList, d2dList } = await import("../../../src/ui/draw2d.ts");
  const view = threeTables.view;
  const savedWorld = cl.worldmodel;
  const savedEntity = frontState.rWorldEntity;
  const savedLog = console.log;
  const savedYaw = rRefdef.viewangles[1];
  const savedRenderer = vidState.renderer;
  const savedDrawn = clFrame.viewsdrawn;
  try {
    // the last frame's 2D, which the timed views leave alone
    d2dList.quads = 2;
    d2dList.batchCount = 1;
    vidState.renderer = fakeRenderer({
      getRenderTarget() {
        throw new Error("drew the 2D");
      },
    });
    clFrame.viewsdrawn = 1; // and its views
    // the last view went into a target page; renderscene has since put the
    // frame's target back to the screen
    view.viewtarget = 3;
    clFrame.viewtarget = null;
    cl.worldmodel = makeModel();
    // frontInit's, before a map: each view is refused at once
    frontState.rWorldEntity = makeEntity();
    console.log = () => {};
    timeRefresh(backendScene, clFrame, clWorld, null);
    assertEqual(view.viewtarget, -1, "the record says the screen");
    assertEqual(view.viewsdrawn, 0, "each is the first of its frame");
    // each of the 128 draws turns the view: the record has the last turn
    assertEqual(view.angles[1], 127 / 128 * 360, "the last frame's yaw");
  } finally {
    console.log = savedLog;
    cl.worldmodel = savedWorld;
    frontState.rWorldEntity = savedEntity;
    view.viewtarget = -1;
    view.viewsdrawn = 0;
    clFrame.viewsdrawn = savedDrawn;
    vidState.renderer = savedRenderer;
    d2dFlushList();
    rRefdef.viewangles[1] = savedYaw;
  }
});

Deno.test("gl_doubleeyes keeps the original console spelling", () => {
  renderer.init();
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
