// The front-end's part of a brush entity's draw
// (src/render/frontend/brush_entity.ts): culling with its scale and angles,
// the sky faces turned to the eye, and which surfaces are lit and counted.
// The lights' marks are in tests/render/dynamic_light_test.ts.
// deno-lint-ignore-file no-explicit-any

import { assertEquals } from "@std/assert";
import {
  BRUSH_CULLED,
  BRUSH_SHOWN,
  BRUSH_SHOWS_SKY,
  brushEntityFill,
} from "../../../src/render/frontend/brush_entity.ts";
import { r_dynamic, r_litwater } from "../../../src/render/frontend/refdef.ts";
import { frustum } from "../../../src/render/frontend/view_frustum.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import { entScaleEncode } from "../../../src/sim/limits.ts";
import { type Model } from "../../../src/sim/model/types.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
} from "../../../src/sim/model/types_brush.ts";
import {
  makeBrushModel,
  type SurfaceFixture,
} from "../../support/brush_model.ts";

const frame = { time: 10, dlights: [], lightstyles: [] } as any;

const face = (
  flags: number,
  normal: number[],
  dist: number,
  dlightframe = -1,
): SurfaceFixture => ({ flags, dlightframe, plane: { normal, dist } });

const brush = (surfaces?: SurfaceFixture[], mins = [0, 0, 0]): Model =>
  makeBrushModel({
    mins: Float32Array.from(mins),
    maxs: new Float32Array([64, 64, 64]),
    radius: 64,
    surfaces,
  });

function ent(model: Model, scale = 1, angles = [0, 0, 0]): Entity {
  const e = new Entity();
  e.model = model;
  e.scale = entScaleEncode(scale);
  e.angles.set(angles);
  return e;
}

function fill(e: Entity, eye = [0, 0, 0], state = newState()): number {
  return brushEntityFill(e, frame, null, state, Float32Array.from(eye));
}

const newState = () => ({ rFrameCount: 5, cBrushPolys: 0 });

/** Runs fn with a frustum it sets: every plane but the first lets all by. */
function withFrustum(
  fn: (set: (normal: number[], dist: number) => void) => void,
): void {
  const old = frustum.map((p) => ({
    normal: [...p.normal],
    dist: p.dist,
    type: p.type,
    signbits: p.signbits,
  }));
  for (const plane of frustum) {
    plane.normal.set([1, 0, 0]);
    plane.dist = -1e9;
    plane.type = 0; // PLANE_X
    plane.signbits = 0;
  }
  try {
    fn((normal, dist) => {
      frustum[0].normal.set(normal);
      frustum[0].dist = dist;
      frustum[0].type = normal[0] > 0 ? 0 : 3; // PLANE_X or PLANE_ANYX
      frustum[0].signbits = normal[0] > 0 ? 0 : 1;
    });
  } finally {
    old.forEach((p, i) => {
      frustum[i].normal.set(p.normal);
      frustum[i].dist = p.dist;
      frustum[i].type = p.type;
      frustum[i].signbits = p.signbits;
    });
  }
}

Deno.test("a brush entity is culled by its box at its scale, or its radius when turned", () =>
  withFrustum((set) => {
    const seen = (scale: number, yaw = 0, mins = [0, 0, 0]) =>
      fill(ent(brush([], mins), scale, [0, yaw, 0])) !== BRUSH_CULLED;

    // a yawed model is culled by its radius: 64, as its maxs here
    for (const yaw of [0, 90]) {
      set([1, 0, 0], 100); // what reaches past x = 100 is in view
      assertEquals([seen(1, yaw), seen(2, yaw)], [false, true], `yaw ${yaw}`);
      set([1, 0, 0], 40);
      assertEquals(seen(0.5, yaw), false, `yaw ${yaw}: halved`);
    }

    // the other end of the box: what reaches below x is in view
    const mins = [32, 0, 0];
    set([-1, 0, 0], -24);
    assertEquals([seen(1, 0, mins), seen(0.5, 0, mins)], [false, true]);
    set([-1, 0, 0], -40);
    assertEquals(seen(2, 0, mins), false, "mins 64");
    set([-1, 0, 0], 100);
    assertEquals([seen(1, 90), seen(2, 90)], [false, true], "radius");

    set([1, 0, 0], 1000);
    const far = ent(brush([]));
    assertEquals(fill(far), BRUSH_CULLED);
    far.origin[0] = 1000;
    assertEquals(fill(far), BRUSH_SHOWN, "it moves with the entity");
  }));

Deno.test("a culled brush entity counts and lights no surface", () =>
  withFrustum((set) => {
    const surf = face(0, [1, 0, 0], 0, 5);
    const state = newState();
    set([1, 0, 0], 1000);
    fill(ent(brush([surf])), [0, 0, 0], state);
    assertEquals(state.cBrushPolys, 0);
  }));

Deno.test("a brush entity shows sky when a sky face is turned to the eye", () =>
  withFrustum(() => {
    // a sky 8 units up, seen from above
    const up = () => [face(0, [1, 0, 0], 0), face(SURF_DRAWSKY, [0, 0, 1], 8)];
    const model = brush(up());
    assertEquals(fill(ent(model), [0, 0, 9]), BRUSH_SHOWS_SKY, "above it");
    assertEquals(fill(ent(model), [0, 0, 7]), BRUSH_SHOWN, "below it");
    assertEquals(fill(ent(model), [0, 0, 8]), BRUSH_SHOWN, "on its plane");

    const down = brush([face(SURF_DRAWSKY | SURF_PLANEBACK, [0, 0, 1], 8)]);
    assertEquals(fill(ent(down), [0, 0, 9]), BRUSH_SHOWN, "its back");
    assertEquals(fill(ent(down), [0, 0, 7]), BRUSH_SHOWS_SKY);
    assertEquals(fill(ent(down), [0, 0, 8]), BRUSH_SHOWN, "on its plane");

    // the plane's distance grows with the entity
    assertEquals(fill(ent(model, 2), [0, 0, 12]), BRUSH_SHOWN, "scaled");
    assertEquals(fill(ent(model, 2), [0, 0, 17]), BRUSH_SHOWS_SKY);

    // and the plane moves with it
    const raised = ent(model);
    raised.origin[2] = 100;
    assertEquals(fill(raised, [0, 0, 50]), BRUSH_SHOWN, "under it");
    assertEquals(fill(raised, [0, 0, 109]), BRUSH_SHOWS_SKY);

    // any of the faces will do, after one turned away
    const two = brush([
      face(SURF_DRAWSKY, [0, 0, 1], 8),
      face(SURF_DRAWSKY, [1, 0, 0], 8),
      face(SURF_DRAWSKY, [0, 1, 0], 8),
    ]);
    assertEquals(fill(ent(two), [9, 0, 0]), BRUSH_SHOWS_SKY);

    assertEquals(fill(ent(brush([up()[0]])), [0, 0, 9]), BRUSH_SHOWN, "none");
    assertEquals(fill(ent(brush()), [0, 0, 9]), BRUSH_SHOWN, "no faces");
  }));

// QuakeSpasm's R_DrawBrushModel: "e->angles[0] = -e->angles[0]; // stupid
// quake bug", so a model is posed as AngleVectors has it.
Deno.test("a turned brush entity's sky turns with it", () =>
  withFrustum(() => {
    const model = (normal: number[]) => brush([face(SURF_DRAWSKY, normal, 8)]);
    const shows = (normal: number[], angles: number[], eye: number[]) =>
      fill(ent(model(normal), 1, angles), eye) === BRUSH_SHOWS_SKY;

    // yaw 90 turns +x to +y and +y to -x
    assertEquals(shows([1, 0, 0], [0, 90, 0], [0, 20, 0]), true);
    assertEquals(shows([1, 0, 0], [0, 90, 0], [20, 0, 0]), false);
    assertEquals(shows([0, 1, 0], [0, 90, 0], [-20, 0, 0]), true);
    assertEquals(shows([0, 1, 0], [0, 90, 0], [20, 0, 0]), false);
    // pitch 90 turns +x down
    assertEquals(shows([1, 0, 0], [90, 0, 0], [0, 0, -20]), true);
    assertEquals(shows([1, 0, 0], [90, 0, 0], [0, 0, 20]), false);
    // roll 90 turns +y up
    assertEquals(shows([0, 1, 0], [0, 0, 90], [0, 0, 20]), true);
    assertEquals(shows([0, 1, 0], [0, 0, 90], [0, 0, -20]), false);
  }));

Deno.test("a brush entity counts every surface and relights its walls and lit liquids", () =>
  withFrustum(() => {
    const oldLitWater = r_litwater.value;
    const oldDynamic = r_dynamic.value;
    const lit: string[] = [];
    const litWorld = { haslitwater: true } as unknown as Model;
    // rUpdateSurfaceLightmap reads the light's frame of the surfaces it's given
    const names: string[] = [];
    const watched = (name: string, flags: number) => {
      names.push(name);
      return face(flags, [1, 0, 0], 0);
    };
    const model = brush([
      watched("outside", 0),
      watched("wall", 0),
      watched("sky", SURF_DRAWSKY),
      watched("water", SURF_DRAWTURB),
      watched("tiled", SURF_DRAWTURB | SURF_DRAWTILED),
      watched("last", 0),
      watched("outside", 0),
    ]);
    const dlightframe = new Proxy(model.surfaces!.dlightframe, {
      get(_, surf) {
        lit.push(names[Number(surf)]);
        return -1;
      },
    });
    Object.assign(model.surfaces!, { dlightframe });
    model.firstmodelsurface = 1;
    model.nummodelsurfaces = 5;
    (model as any).nodes = [{ contents: -1 }];
    (model as any).hulls = [{ firstclipnode: 0 }];
    const state = newState();
    state.cBrushPolys = 10;
    try {
      r_dynamic.value = 1;
      const lights = Array.from({ length: 64 }, () => ({ die: 0, radius: 0 }));
      const relit = (world: Model | null) => {
        lit.length = 0;
        brushEntityFill(
          ent(model),
          { ...frame, dlights: lights },
          world,
          state,
          new Float32Array(3),
        );
        return [...new Set(lit)];
      };
      r_litwater.value = 1;
      assertEquals(relit(null), ["wall", "last"]);
      assertEquals(state.cBrushPolys, 15);
      assertEquals(relit(litWorld), ["wall", "water", "last"]);
      r_litwater.value = 0;
      assertEquals(relit(litWorld), ["wall", "last"], "r_litwater 0");
    } finally {
      r_dynamic.value = oldDynamic;
      r_litwater.value = oldLitWater;
    }
  }));
