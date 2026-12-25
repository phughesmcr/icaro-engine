// What clHostRegister and Renderer.init do for the renderer tests:
// bind the client's frame and world,
// and register the three.js model uploader. Before the Renderer port,
// client.ts bound r_scene and model_upload.ts registered its hooks at
// import; tests now call TR_BindClient after their bootstrap imports.

const { clFrame, clWorld } = await import(
  "../../src/client/frame.ts"
);
const { glModelUploader, modelUploadBind } = await import(
  "../../src/render/frontend/model_upload.ts"
);
const { modRegisterUploader } = await import(
  "../../src/sim/model/load.ts"
);
const { modSetLoadClientAssets } = await import(
  "../../src/sim/model/known.ts"
);

const { viewRecordFill } = await import(
  "../../src/render/frontend/view_record.ts"
);
const { threeTables } = await import("../../src/render/scene_tables.ts");

const { playerSkinsBind } = await import(
  "../../src/render/frontend/player_skin.ts"
);
const { skyBind } = await import("../../src/render/frontend/sky.ts");
const { threeResources } = await import("../../src/render/model_upload.ts");

// what createRenderer binds (render/frontend/renderer.ts), for a test that
// runs the front-end's modules without it
modelUploadBind(threeResources);
playerSkinsBind(threeResources);
skyBind(threeResources);

/**
 * Fills the view record from clFrame, as renderView does before a view: for
 * a test that sets the client's clock, gamma or view fields and then calls a
 * draw directly.
 */
export function TR_FillView() {
  viewRecordFill(threeTables.view, clFrame, clWorld);
  TR_FillCoronas();
  rGammaBeginView(threeTables.view);
}

/**
 * The lightmaps' step of a frame: what viewPassesDraw fills before the draw,
 * then the draw's uploads and uniforms.
 */
export function TR_BlendLightmaps() {
  rFillStains(clWorld.worldmodel);
  lightmapViewFill(
    threeTables.view,
    clWorld.worldmodel,
    frontState.rFrameCount,
  );
  rBlendLightmaps();
}

/** Fills the coronas and the view's blend from clFrame, as a view does. */
export function TR_FillCoronas() {
  coronasFill(
    threeTables.coronas,
    threeTables.view,
    clFrame,
    frontState.rFrameCount,
    rOrigin,
  );
}

/** Fills the coronas and puts them in `scene`. */
export function TR_RenderDlights(scene: Parameters<typeof rRenderDlights>[1]) {
  TR_FillCoronas();
  rRenderDlights(threeTables.coronas, scene);
}

/** Registers glModelUploader, as clHostRegister does. */
export function TR_BindClient() {
  modRegisterUploader(glModelUploader);
}

/**
 * Loads models as the dedicated server does (no uploader, no client
 * assets) while `fn` runs, then puts the client back. Replaces setting
 * cls.state = ca_dedicated, which r_scene.isDedicated read.
 */
export function TR_AsDedicated<T>(fn: () => T): T {
  modRegisterUploader(null);
  modSetLoadClientAssets(false);
  try {
    return fn();
  } finally {
    modSetLoadClientAssets(true);
    modRegisterUploader(glModelUploader);
  }
}

export { clFrame, clWorld };

const { lightmapViewFill, rFillStains } = await import(
  "../../src/render/frontend/lightmap.ts"
);
const { rBlendLightmaps } = await import("../../src/render/lightmap.ts");
const { buildLightmaps, newMap } = await import(
  "../../src/render/frontend/new_map.ts"
);
const { coronasFill } = await import("../../src/render/frontend/coronas.ts");
const { rRenderDlights } = await import("../../src/render/dynamic_light.ts");
const { rGammaBeginView } = await import("../../src/render/gamma.ts");
const { frontState } = await import("../../src/render/frontend/state.ts");
const { rOrigin, vpn, vright, vup } = await import(
  "../../src/render/frontend/refdef.ts"
);
const { threeScene } = await import("../../src/render/three_scene.ts");
const { rStepParticles, pscriptStepParticles } = await import(
  "../../src/fx/particles.ts"
);
const { rDrawParticles } = await import(
  "../../src/render/particles/points.ts"
);
const { rShowScriptParticles } = await import(
  "../../src/render/particles/script_draw.ts"
);

/**
 * What a frame's first screen view does for the legacy particles: fx's step
 * from the bound frame (view_passes.ts viewPassesDraw calls it), then the draw.
 */
export function TR_DrawParticles() {
  const cl = clFrame;
  const pools = threeScene.tables.particles;
  rStepParticles(cl.time, cl.oldtime, cl.sv_gravity, pools);
  rDrawParticles(pools);
}

/** The same for the scripted particles, into `scene`. */
export function TR_DrawScriptParticles(
  scene: Parameters<typeof rShowScriptParticles>[0] | null,
  skyFrame = -1,
  skyOrigin: Float32Array | null = null,
) {
  const cl = clFrame;
  if (scene === null) return;
  pscriptStepParticles(
    clWorld.worldmodel,
    cl.time,
    frontState.rFrameCount,
    rOrigin,
    skyFrame,
    skyOrigin,
  );
  const { view } = threeScene.tables;
  view.eye.set(rOrigin);
  view.forward.set(vpn);
  view.right.set(vright);
  view.up.set(vup);
  rShowScriptParticles(scene);
}

/** The renderer's new map for the bound client (RenderSession.newMap). */
export function TR_NewMap() {
  newMap(threeScene, frontState, clWorld, clFrame);
}

/** A new map's lightmaps and world alone, for the bound client. */
export function TR_BuildLightmaps() {
  buildLightmaps(threeScene, frontState, clWorld, clFrame);
}
