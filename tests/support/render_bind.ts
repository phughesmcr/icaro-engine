// What clHostRegister and Renderer.init do for the renderer tests
// (docs/design/engine-interfaces.md 2.1, 2.2): bind the client's frame and world,
// and register the three.js model uploader. Before the Renderer port,
// client.ts bound r_scene and model_upload.ts registered its hooks at
// import; tests now call TR_BindClient after their bootstrap imports.
// @ts-nocheck: converted from JavaScript, not typed yet

const { rBindScene } = await import("../../src/platform/ports/scene_bind.ts");
const { clFrame, clWorld } = await import(
  "../../src/client/frame.ts"
);
const { glModelUploader } = await import(
  "../../src/render/model_upload.ts"
);
const { modRegisterUploader } = await import(
  "../../src/sim/model/load.ts"
);
const { modSetLoadClientAssets } = await import(
  "../../src/sim/model/known.ts"
);

/** Binds clFrame and clWorld and registers glModelUploader. */
export function TR_BindClient() {
  rBindScene(clFrame, clWorld);
  modRegisterUploader(glModelUploader);
}

/**
 * Loads models as the dedicated server does (no uploader, no client
 * assets) while `fn` runs, then puts the client back. Replaces setting
 * cls.state = ca_dedicated, which r_scene.isDedicated read.
 */
export function TR_AsDedicated(fn) {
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
