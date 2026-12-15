// The view record (Scene.tables.view): what the front-end copies from the
// client's frame before each view, at map load and at the end of a frame.

import { assertEquals, assertNotStrictEquals } from "@std/assert";
import {
  viewRecordClock,
  viewRecordFill,
  viewRecordFog,
  viewRecordRefdef,
  viewRecordSignon,
  viewShowsWorld,
} from "../../../src/render/frontend/view_record.ts";
import { r_drawworld } from "../../../src/render/frontend/refdef.ts";
import { newViewRecord } from "../../../src/render/shared/tables.ts";
import type { RenderFrame } from "../../../src/platform/ports/render_port.ts";

function refdef(fields: Record<string, unknown> = {}) {
  return {
    vrect: { x: 0, y: 0, width: 320, height: 200 },
    vrectScale: 1,
    vieworg: new Float32Array(3),
    viewangles: new Float32Array(3),
    fovX: 90,
    fovY: 73.74,
    ...fields,
  };
}

function frame(fields: Record<string, unknown>): RenderFrame {
  return {
    refdef: refdef(),
    drawworld: true,
    viewsdrawn: 0,
    viewtarget: null,
    signon: false,
    vrbaseangles: new Float32Array(3),
    vrbaseorigin: new Float32Array(3),
    vrbaseknown: false,
    v_gamma: 1,
    v_contrast: 1,
    forceunderwater: false,
    time: 0,
    realtime: 0,
    fog: { density: 0, color: new Float32Array([0, 0, 0, 1]), skyfog: 0 },
    ...fields,
  } as unknown as RenderFrame;
}

Deno.test("a new view record draws the world to the screen, unfogged", () => {
  const view = newViewRecord();
  assertEquals(Array.from(view.vrect), [0, 0, 0, 0]);
  assertEquals(view.vrectScale, 1);
  assertEquals([view.fovX, view.fovY], [0, 0]);
  assertEquals(view.drawworld, true);
  assertEquals(view.viewsdrawn, 0);
  assertEquals(view.viewtarget, -1, "the screen");
  assertEquals(view.signon, false);
  assertEquals(view.vrbaseknown, false);
  assertEquals([view.gamma, view.contrast], [1, 1]);
  assertEquals(view.forceunderwater, false);
  assertEquals([view.time, view.waterTime], [0, 0]);
  assertEquals(view.fogDensity, 0);
  assertEquals(Array.from(view.fogColor), [0, 0, 0, 1]);
  assertEquals(view.skyfog, 0);
});

Deno.test("the fill copies the client's view fields, clock and fog", () => {
  const view = newViewRecord();
  const fogColor = new Float32Array([0.25, 0.5, 0.75, 1]);
  const angles = new Float32Array([10, 20, 30]);
  const origin = new Float32Array([1, 2, 3]);
  const vieworg = new Float32Array([100, -200, 24]);
  const viewangles = new Float32Array([-5, 270, 2]);
  viewRecordFill(
    view,
    frame({
      refdef: refdef({
        vrect: { x: 8, y: 4, width: 304, height: 152 },
        vrectScale: 2.5,
        vieworg,
        viewangles,
        fovX: 110,
        fovY: 90,
      }),
      drawworld: false,
      viewsdrawn: 2,
      viewtarget: { id: 7 },
      signon: true,
      vrbaseangles: angles,
      vrbaseorigin: origin,
      vrbaseknown: true,
      v_gamma: 0.8,
      v_contrast: 1.4,
      forceunderwater: true,
      time: 12.5,
      realtime: 40.25,
      fog: { density: 0.05, color: fogColor, skyfog: 0.5 },
    }),
    null,
  );
  assertEquals(Array.from(view.vrect), [8, 4, 304, 152]);
  assertEquals(view.vrectScale, 2.5);
  assertEquals(Array.from(view.origin), [100, -200, 24]);
  assertEquals(Array.from(view.angles), [-5, 270, 2]);
  assertEquals([view.fovX, view.fovY], [110, 90], "the refdef's, unwobbled");
  assertEquals(view.drawworld, false);
  assertEquals(view.viewsdrawn, 2);
  assertEquals(view.viewtarget, 7, "the target page's id");
  assertEquals(view.signon, true);
  assertEquals(Array.from(view.vrbaseangles), [10, 20, 30]);
  assertEquals(Array.from(view.vrbaseorigin), [1, 2, 3]);
  assertEquals(view.vrbaseknown, true);
  assertEquals(view.gamma, 0.8);
  assertEquals(view.contrast, 1.4);
  assertEquals(view.forceunderwater, true);
  assertEquals(view.time, 12.5);
  assertEquals(view.waterTime, 40.25, "the host's realtime");
  assertEquals(view.fogDensity, 0.05);
  assertEquals(Array.from(view.fogColor), [0.25, 0.5, 0.75, 1]);
  assertEquals(view.skyfog, 0.5);

  // copies: the client's arrays can change after the fill
  assertNotStrictEquals(view.vrbaseangles, angles);
  assertNotStrictEquals(view.origin, vieworg);
  viewangles[1] = 0;
  assertEquals(view.angles[1], 270);
  assertNotStrictEquals(view.fogColor, fogColor);
  angles[0] = 99;
  fogColor[0] = 1;
  assertEquals(view.vrbaseangles[0], 10);
  assertEquals(view.fogColor[0], 0.25);

  // the screen again
  viewRecordFill(view, frame({}), null);
  assertEquals(view.viewtarget, -1, "no target: the screen");
});

Deno.test("the clock, fog and signon parts write only their fields", () => {
  const view = newViewRecord();
  viewRecordFill(view, frame({ viewsdrawn: 1, v_gamma: 2 }), null);
  viewRecordClock(view, frame({ time: 3, realtime: 4 }));
  assertEquals([view.time, view.waterTime], [3, 4]);
  viewRecordFog(view, {
    density: 0.1,
    color: new Float32Array([1, 0, 0, 1]),
    skyfog: 0.25,
  });
  assertEquals(view.fogDensity, 0.1);
  assertEquals(view.fogColor[0], 1);
  assertEquals(view.skyfog, 0.25);
  viewRecordSignon(view, frame({ signon: true }), null);
  assertEquals(view.signon, true);
  assertEquals(view.viewsdrawn, 1, "the view's fields stay");
  assertEquals(view.gamma, 2);
  // timerefresh's turn of the refdef between its draws
  viewRecordRefdef(
    view,
    refdef({ viewangles: new Float32Array([0, 45, 0]) }) as never,
  );
  assertEquals(view.angles[1], 45);
  assertEquals(view.gamma, 2, "and only the refdef's");
});

Deno.test("a CSQC target's page id finds its page again", async () => {
  const { d2dCreateTargetImage, d2dGetTexture, d2dReleaseImage } = await import(
    "../../../src/ui/draw2d.ts"
  );
  const image = d2dCreateTargetImage(64, 32, 1, false); // as csqc/target.ts
  try {
    const view = newViewRecord();
    viewRecordFill(view, frame({ viewtarget: image.tex }), null);
    assertEquals(view.viewtarget, image.tex.id);
    assertEquals(
      d2dGetTexture(view.viewtarget) === image.tex,
      true,
      "the backend's lookup (scene_passes.ts the view pass) gives the page",
    );
    assertEquals(d2dGetTexture(-1), null, "the screen: no page");
  } finally {
    d2dReleaseImage(image);
  }
});

Deno.test("r_drawworld 0 hides the world in single player only", () => {
  assertEquals(viewShowsWorld(1, 1), true);
  assertEquals(viewShowsWorld(0, 1), false);
  // a multiplayer game ignores it, as QuakeSpasm's R_SetupView does
  assertEquals(viewShowsWorld(0, 4), true);
  assertEquals(viewShowsWorld(0, 16), true);

  const view = newViewRecord();
  const old = r_drawworld.value;
  try {
    r_drawworld.value = 0;
    viewRecordFill(view, frame({ maxclients: 1 }), null);
    assertEquals(view.showWorld, false, "the cvar and the game's clients");
    viewRecordFill(view, frame({ maxclients: 2 }), null);
    assertEquals(view.showWorld, true);
  } finally {
    r_drawworld.value = old;
  }
});

Deno.test("the signon part says whether the map has a .lit", () => {
  const view = newViewRecord();
  const unlit = (worldmodel: unknown): boolean => {
    viewRecordSignon(view, frame({}), { worldmodel } as never);
    return view.unlitMap;
  };
  assertEquals(unlit({ litfile: false }), true);
  assertEquals(unlit({ litfile: true }), false);
  assertEquals(unlit(null), false, "no map");
  viewRecordFill(view, frame({}), { worldmodel: { litfile: false } } as never);
  assertEquals(view.unlitMap, true, "each view's fill too");
  viewRecordSignon(view, frame({}), null);
  assertEquals(view.unlitMap, false, "no world bound");
});
