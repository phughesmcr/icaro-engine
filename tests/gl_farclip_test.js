import { r_state } from "../src/render/r_state.ts";
// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.ts");

const gl_rmisc = await import("../src/render/gl_rmisc.ts");
const gl_rmain = await import("../src/render/gl_rmain.ts");
const { r_refdef } = await import("../src/core/render.ts");
const { Cvar_FindVar, Cvar_Set } = await import("../src/core/cvar.ts");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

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
