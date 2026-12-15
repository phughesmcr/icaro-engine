// The three.js renderer's port (render/renderer.ts): what renderView and
// endFrame write to the view record before the backend reads it.

import { assertEquals } from "@std/assert";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");
const { createThreeRenderer } = await import("../../src/render/renderer.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
const { clFrame } = await import("../../src/client/frame.ts");
const { cl } = await import("../../src/client/session.ts");
const { rState } = await import("../../src/render/render_state.ts");

TR_BindClient();
const { renderer } = createThreeRenderer();

Deno.test("renderView fills the view record for a target's view and a later one", () => {
  const view = threeTables.view;
  const oldWorld = cl.worldmodel;
  const oldEntity = rState.rWorldEntity;
  const oldTarget = clFrame.viewtarget;
  const oldDrawn = clFrame.viewsdrawn;
  const oldGamma = clFrame.v_gamma;
  try {
    cl.worldmodel = null; // the view is refused
    // deno-lint-ignore no-explicit-any
    rState.rWorldEntity = { model: null } as any; // rInit's, before a map
    // deno-lint-ignore no-explicit-any
    clFrame.viewtarget = { id: 5 } as any;
    clFrame.v_gamma = 0.6;
    view.viewtarget = -1;
    renderer.renderView(clFrame);
    assertEquals(view.viewtarget, 5, "the target's page");
    assertEquals(view.gamma, 0.6);

    clFrame.viewtarget = null;
    clFrame.viewsdrawn = 1;
    clFrame.v_gamma = 0.9;
    renderer.renderView(clFrame);
    assertEquals(view.viewtarget, -1, "the screen");
    assertEquals(view.viewsdrawn, 1, "a later view");
    assertEquals(view.gamma, 0.9);
  } finally {
    cl.worldmodel = oldWorld;
    rState.rWorldEntity = oldEntity;
    clFrame.viewtarget = oldTarget;
    clFrame.viewsdrawn = oldDrawn;
    clFrame.v_gamma = oldGamma;
  }
});

Deno.test("endFrame writes signon, on a frame with no view", () => {
  const view = threeTables.view;
  const oldSignon = view.signon;
  try {
    view.signon = !clFrame.signon;
    renderer.endFrame(clFrame);
    assertEquals(view.signon, clFrame.signon);
  } finally {
    view.signon = oldSignon;
  }
});

Deno.test("beginFrame and endFrame reach the scene, once a frame", async () => {
  const { backendScene } = await import("../../src/render/scene.ts");
  const { beginFrame, present } = backendScene;
  const calls: string[] = [];
  try {
    backendScene.beginFrame = (maxfps, timedemo, now) => {
      calls.push(`begin ${maxfps} ${timedemo} ${now}`);
    };
    backendScene.present = () => {
      calls.push(`present, signon ${threeTables.view.signon}`);
    };
    threeTables.view.signon = !clFrame.signon;
    renderer.beginFrame(250, true, 12);
    renderer.endFrame(clFrame);
    assertEquals(calls, [
      "begin 250 true 12",
      `present, signon ${clFrame.signon}`,
    ]);
  } finally {
    backendScene.beginFrame = beginFrame;
    backendScene.present = present;
  }
});

Deno.test("textureModeChanged has the coloured skins rebuilt", async () => {
  const { customSkinHandle, playerSkinsBind } = await import(
    "../../src/render/frontend/player_skin.ts"
  );
  const { threeResources } = await import("../../src/render/model_upload.ts");
  const { rTexture } = await import("../../src/render/texture_handles.ts");
  const { AliasHdr } = await import("../../src/sim/model/types.ts");
  const hdr = new AliasHdr();
  hdr.numskins = 1;
  hdr.skinwidth = 1;
  hdr.skinheight = 1;
  hdr.texels = [new Uint8Array(1)];
  const skin = { image: "", upper: 4, lower: 12 };
  playerSkinsBind(threeResources);
  try {
    const handle = customSkinHandle(skin, hdr, 0);
    const first = rTexture(handle);
    renderer.textureModeChanged();
    assertEquals(customSkinHandle(skin, hdr, 0), handle);
    assertEquals(rTexture(handle) === first, false, "a new texture");
    threeResources.disposeTexture(handle);
  } finally {
    playerSkinsBind(null);
  }
});
