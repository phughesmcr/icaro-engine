// What CL_Host_Register and Renderer.init do for the renderer tests
// (docs/design/engine-interfaces.md 2.1, 2.2): bind the client's frame and world,
// and register the three.js model uploader. Before the Renderer port,
// client.ts bound r_scene and gl_model_upload.ts registered its hooks at
// import; tests now call TR_BindClient after their bootstrap imports.

const { R_BindScene } = await import("../../src/core/draw/r_bind.ts");
const { cl_frame, cl_world } = await import(
  "../../src/core/client/cl_frame.ts"
);
const { GL_ModelUploader } = await import(
  "../../src/render/gl_model_upload.ts"
);
const { Mod_RegisterUploader } = await import(
  "../../src/core/model/model.ts"
);
const { Mod_SetLoadClientAssets } = await import(
  "../../src/core/model/mod_shared.ts"
);

/** Binds cl_frame and cl_world and registers GL_ModelUploader. */
export function TR_BindClient() {
  R_BindScene(cl_frame, cl_world);
  Mod_RegisterUploader(GL_ModelUploader);
}

/**
 * Loads models as the dedicated server does (no uploader, no client
 * assets) while `fn` runs, then puts the client back. Replaces setting
 * cls.state = ca_dedicated, which r_scene.isDedicated read.
 */
export function TR_AsDedicated(fn) {
  Mod_RegisterUploader(null);
  Mod_SetLoadClientAssets(false);
  try {
    return fn();
  } finally {
    Mod_SetLoadClientAssets(true);
    Mod_RegisterUploader(GL_ModelUploader);
  }
}

export { cl_frame, cl_world };
