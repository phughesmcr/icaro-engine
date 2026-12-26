// The view a client program draws with (view.ts): the refdef its
// properties make, and project and unproject, after Quakespasm-Spiked's
// PF_cl_computerefdef, PF_cl_project and PF_cl_unproject.

import { assert, assertEqual } from "../../support/assert.ts";
import {
  csqcView,
  csqcViewComputeRefdef,
  csqcViewGet,
  csqcViewGetDarkplaces,
  csqcViewmodelsRestore,
  csqcViewmodelsToWorld,
  csqcViewProject,
  csqcViewResetDarkplaces,
  csqcViewScale,
  csqcViewSet,
  csqcViewSetDarkplaces,
  csqcViewUnproject,
  VF_CL_VIEWANGLES_Y,
  VF_DRAWCROSSHAIR,
  VF_MIN_Y,
  VF_ORIGIN,
  VF_ORIGIN_Z,
  VF_SIZE,
} from "../../../src/client/csqc/view.ts";
import { fogGetState, fogUpdate } from "../../../src/render/frontend/fog.ts";
import { rRefdef } from "../../../src/render/frontend/refdef.ts";
import { cl, clVisedicts } from "../../../src/client/session.ts";
import { clState } from "../../../src/client/client_state.ts";
import { EFLAGS_VIEWMODEL } from "../../../src/sim/limits.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
await import("../../support/client_calls.ts");

/** csqcView's fields, with plain arrays for its vectors */
type ViewProps = Partial<
  Omit<typeof csqcView, "origin" | "angles"> & {
    origin: number[];
    angles: number[];
  }
>;

/** fn with the program's view set; the rest as clearscene leaves it */
function withView<T>(
  { origin = [0, 0, 0], angles = [0, 0, 0], ...props }: ViewProps,
  fn: () => T,
): T {
  const saved = { ...csqcView };
  const savedOrigin = new Float32Array(csqcView.origin);
  const savedAngles = new Float32Array(csqcView.angles);
  Object.assign(csqcView, {
    minX: 0,
    minY: 0,
    sizeX: 640,
    sizeY: 360,
    fovX: 0,
    fovY: 0,
    afov: 90,
  }, props);
  csqcView.origin.set(origin);
  csqcView.angles.set(angles);
  try {
    return fn();
  } finally {
    Object.assign(csqcView, saved);
    csqcView.origin.set(savedOrigin);
    csqcView.angles.set(savedAngles);
  }
}

function near(a: number, b: number, eps: number, what: string) {
  assert(Math.abs(a - b) <= eps, `${what}: ${a} is not ${b}`);
}

Deno.test("csqc view: the refdef takes its rectangle in pixels and a Hor+ fov", () => {
  withView({ minX: 10, minY: 20, sizeX: 320, sizeY: 180 }, () => {
    csqcViewComputeRefdef();
    const s = csqcViewScale();
    assertEqual(rRefdef.vrectScale, 1);
    assertEqual(rRefdef.vrect.x, Math.trunc(10 * s));
    assertEqual(rRefdef.vrect.y, Math.trunc(20 * s));
    assertEqual(rRefdef.vrect.width, Math.trunc(320 * s));
    assertEqual(rRefdef.vrect.height, Math.trunc(180 * s));
    // 16:9 at an afov of 90 (at 4:3): tan(fovy/2) = 3/4, tan(fovx/2) = 4/3
    near(rRefdef.fovY, 2 * Math.atan(0.75) * 180 / Math.PI, 0.05, "fov y");
    near(
      rRefdef.fovX,
      2 * Math.atan(0.75 * rRefdef.vrect.width / rRefdef.vrect.height) *
        180 / Math.PI,
      0.05,
      "fov x",
    );
  });
});

Deno.test("csqc view: VF_FOV is used as given, a view taller than wide takes afov for its height", () => {
  withView({ fovX: 100, fovY: 60 }, () => {
    csqcViewComputeRefdef();
    assertEqual(rRefdef.fovX, 100);
    assertEqual(rRefdef.fovY, 60);
  });
  withView({ sizeX: 100, sizeY: 200, afov: 80 }, () => {
    csqcViewComputeRefdef();
    assertEqual(rRefdef.fovY, 80, "the height's fov");
    assert(rRefdef.fovX < 80, "and the narrower width's: " + rRefdef.fovX);
  });
});

Deno.test("csqc view: the point ahead projects to the middle of the view, and unproject undoes it", () => {
  withView({ origin: [10, 20, 30], angles: [0, 0, 0] }, () => {
    const out = new Float32Array(3);
    csqcViewProject(110, 20, 30, out);
    const s = csqcViewScale();
    near(out[0], 320, 1 / s, "x is the middle of 640");
    near(out[1], 180, 1 / s, "y is the middle of 360");
    assert(out[2] > -1 && out[2] < 1, "depth in clip space: " + out[2]);

    // to the left (+y in Quake) is the left of the view
    csqcViewProject(110, 120, 30, out);
    assert(out[0] < 320, "left of the middle: " + out[0]);
    // above it is the top
    csqcViewProject(110, 20, 130, out);
    assert(out[1] < 180, "above the middle: " + out[1]);

    // a point behind the view has its depth negated
    csqcViewProject(-90, 20, 30, out);
    assert(out[2] < -1, "behind: " + out[2]);

    const point = [200, -50, 80];
    csqcViewProject(point[0], point[1], point[2], out);
    const back = new Float32Array(3);
    csqcViewUnproject(out[0], out[1], (out[2] + 1) / 2, back);
    for (let i = 0; i < 3; i++) near(back[i], point[i], 0.5, "axis " + i);
  });
});

Deno.test("csqc view: unproject at depth 0 is on the near plane", () => {
  withView({ origin: [0, 0, 0], angles: [0, 90, 0] }, () => {
    const out = new Float32Array(3);
    csqcViewUnproject(320, 180, 0, out);
    // looking along +y, the middle of the view at the near plane, 4 units
    near(out[0], 0, 0.01, "x");
    near(out[1], 4, 0.01, "y");
    near(out[2], 0, 0.01, "z");
  });
});

Deno.test("csqc view: VF_* properties set are read back", () => {
  const savedAim = new Float32Array(cl.viewangles);
  try {
    withView({}, () => {
      const ret = new Float32Array(3);
      const get = (prop: number) => {
        ret.fill(0);
        csqcViewGet(prop, ret);
        return [ret[0], ret[1], ret[2]].join();
      };
      csqcViewSet(VF_MIN_Y, new Float32Array([7, 0, 0]));
      assertEqual(get(VF_MIN_Y), "7,0,0", "a float");
      csqcViewSet(VF_SIZE, new Float32Array([320, 200, 0]));
      assertEqual(get(VF_SIZE), "320,200,0", "a pair");
      csqcViewSet(VF_ORIGIN, new Float32Array([1, 2, 3]));
      csqcViewSet(VF_ORIGIN_Z, new Float32Array([9, 0, 0]));
      assertEqual(get(VF_ORIGIN), "1,2,9", "a vector and one of its parts");
      csqcViewSet(VF_DRAWCROSSHAIR, new Float32Array([1, 0, 0]));
      assertEqual(get(VF_DRAWCROSSHAIR), "1,0,0", "a flag");
      csqcViewSet(VF_CL_VIEWANGLES_Y, new Float32Array([45, 0, 0]));
      assertEqual(cl.viewangles[1], 45, "the player's aim");
      assertEqual(get(VF_CL_VIEWANGLES_Y), "45,0,0");
    });
  } finally {
    cl.viewangles.set(savedAim);
  }
});

Deno.test("DarkPlaces' VF_* 201 to 211 set the fog and are read back", () => {
  const fog = fogGetState();
  const saved = [fog.density, fog.red, fog.green, fog.blue];
  try {
    csqcViewResetDarkplaces();
    const v = new Float32Array([0.5, 0.25, 0.125]);
    const ret = new Float32Array(3);
    assert(csqcViewSetDarkplaces(202, v), "density");
    assert(csqcViewSetDarkplaces(203, v), "colour");
    csqcViewGetDarkplaces(202, ret);
    assertEqual(ret[0], 0.5);
    csqcViewGetDarkplaces(203, ret);
    assertEqual([ret[0], ret[1], ret[2]].join(), "0.5,0.25,0.125");
    assert(csqcViewSetDarkplaces(205, new Float32Array([1])), "green");
    csqcViewGetDarkplaces(203, ret);
    assertEqual(ret[1], 1);
    // what the engine does not draw is kept for getproperty
    csqcViewGetDarkplaces(208, ret);
    assertEqual(ret[0], 0, "start's default");
    csqcViewSetDarkplaces(208, new Float32Array([64]));
    csqcViewGetDarkplaces(208, ret);
    assertEqual(ret[0], 64);
    csqcViewGetDarkplaces(207, ret);
    assertEqual(ret[0], 1, "alpha's default");
    // a number DarkPlaces' header gives no meaning is not answered
    assert(!csqcViewSetDarkplaces(212, v));
    assert(!csqcViewGetDarkplaces(1, ret));
  } finally {
    fogUpdate(saved[0], saved[1], saved[2], saved[3], 0);
    csqcViewResetDarkplaces();
  }
});

Deno.test("csqc view: every view model entity is placed by the view and put back, however many", () => {
  const guns = Array.from({ length: 70 }, (_, i) => {
    const e = new Entity();
    e.eflags = EFLAGS_VIEWMODEL;
    e.origin.set([i, 2, -3]);
    e.angles.set([0, i, 0]);
    return e;
  });
  const n = clState.clNumvisedicts;
  const list = clVisedicts.slice(0, guns.length);
  const org = new Float32Array(rRefdef.vieworg);
  const ang = new Float32Array(rRefdef.viewangles);
  try {
    guns.forEach((e, i) => clVisedicts[i] = e);
    clState.clNumvisedicts = guns.length;
    rRefdef.vieworg.set([100, 200, 300]);
    rRefdef.viewangles.fill(0);
    const moved = csqcViewmodelsToWorld();
    assertEqual(moved, guns.length, "all of them");
    guns.forEach((e, i) => {
      assertEqual(e.origin.join(), `${100 + i},202,297`, "placed " + i);
    });
    csqcViewmodelsRestore(moved);
    guns.forEach((e, i) => {
      assertEqual(e.origin.join(), `${i},2,-3`, "origin back " + i);
      assertEqual(e.angles.join(), `0,${i},0`, "angles back " + i);
    });
  } finally {
    clState.clNumvisedicts = n;
    list.forEach((e, i) => clVisedicts[i] = e);
    rRefdef.vieworg.set(org);
    rRefdef.viewangles.set(ang);
  }
});

Deno.test("csqc view: a view model entity's origin and angles are relative to the view, for one scene", () => {
  const view = new Entity();
  view.eflags = EFLAGS_VIEWMODEL;
  view.origin.set([8, 2, -3]); // forward, left, up
  view.angles.set([10, 0, 0]);
  const world = new Entity();
  world.origin.set([1, 2, 3]);
  const saved = {
    n: clState.clNumvisedicts,
    list: clVisedicts.slice(0, 4),
    org: new Float32Array(rRefdef.vieworg),
    ang: new Float32Array(rRefdef.viewangles),
  };
  try {
    clVisedicts[0] = world;
    clVisedicts[1] = view;
    clVisedicts[2] = view; // added twice, as a power-up's shell is
    clState.clNumvisedicts = 3;
    rRefdef.vieworg.set([100, 200, 300]);
    rRefdef.viewangles.set([0, 90, 0]); // looking along +y: left is -x
    const moved = csqcViewmodelsToWorld();
    assertEqual(moved, 1, "once");
    near(view.origin[0], 100 - 2, 1e-4, "left of the view");
    near(view.origin[1], 200 + 8, 1e-4, "ahead");
    near(view.origin[2], 300 - 3, 1e-4, "below");
    near(view.angles[0], 10, 1e-4, "pitch");
    near(view.angles[1], 90, 1e-4, "yaw");
    assertEqual(world.origin.join(), "1,2,3", "a world entity stays");
    csqcViewmodelsRestore(moved);
    assertEqual(view.origin.join(), "8,2,-3");
    assertEqual(view.angles.join(), "10,0,0");
  } finally {
    clState.clNumvisedicts = saved.n;
    for (let i = 0; i < saved.list.length; i++) clVisedicts[i] = saved.list[i];
    rRefdef.vieworg.set(saved.org);
    rRefdef.viewangles.set(saved.ang);
  }
});
