// gl_rlight.ts: lightmaps, light styles and dynamic lights.
import { assertEqual } from "./assert.js";
import { r_state } from "../src/render/r_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const gl_rsurf = await import("../src/render/gl_rsurf.ts");
const glquake = await import("../src/render/glquake.ts");
const gl_rmain = await import("../src/render/gl_rmain.ts");
const gl_rlight = await import("../src/render/gl_rlight.ts");
const view = await import("../src/core/client/view.ts");
const THREE = await import("three");
const { cl, cl_dlights } = await import("../src/core/client/client.ts");
const { r_origin } = await import("../src/core/render.ts");
const { TR_BindClient, cl_frame, cl_world } = await import("./render_bind.js");
const { TL_PlaneData } = await import("./lightmap_sample.js");
TR_BindClient();
const { r_dynamic } = await import("../src/render/glquake.ts");
const { Cvar_RegisterVariable, Cvar_WriteVariables } = await import(
  "../src/core/cvar.ts"
);
const { Cmd_ExecuteString, src_command } = await import("../src/core/cmd.ts");

function assertNear(actual, expected, message, epsilon = 1e-6) {
  if (
    Number.isFinite(actual) === false || Math.abs(actual - expected) > epsilon
  ) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

// A 256x256 surface on the node plane x = planeDist, centred on the x axis, with
// s along y and t along z: the fields R_MarkLights reads.
function nodeSurface(planeDist, fields) {
  return {
    plane: { normal: new Float32Array([1, 0, 0]), dist: planeDist },
    texinfo: {
      vecs: [
        new Float32Array([0, 1, 0, 0]),
        new Float32Array([0, 0, 1, 0]),
      ],
    },
    texturemins: new Int32Array([-128, -128]),
    extents: new Int16Array([256, 256]),
    ...fields,
  };
}

Deno.test("dynamic lights add their proximity blend to the displayed overlay", () => {
  const oldBlend = new Float32Array(cl_frame.v_blend);
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldOrigin = new Float32Array(r_origin);
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    assertEqual(view.v_blend, cl_frame.v_blend, "view blend is the frame's");

    glquake.gl_flashblend.value = 1;
    cl.time = 10;
    r_origin.fill(0);
    cl_frame.v_blend.fill(0);
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    const light = cl_dlights[cl_dlights.length - 1];
    light.die = 11;
    light.radius = 100;
    light.origin.fill(0);

    gl_rlight.R_RenderDlights(cl_frame, scene);

    assertNear(cl_frame.v_blend[0], 1, "inside-light red blend");
    assertNear(cl_frame.v_blend[1], 0.5, "inside-light green blend");
    assertNear(cl_frame.v_blend[2], 0, "inside-light blue blend");
    assertNear(cl_frame.v_blend[3], 0.03, "inside-light alpha blend");
    assertEqual(scene.children.length, 1, "pooled light attached once");
    const pointLight = scene.children[0];

    cl_frame.v_blend.fill(0);
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(scene.children.length, 1, "pooled light not duplicated");
    assertEqual(scene.children[0], pointLight, "pooled light reused");

    cl_frame.v_blend.fill(0);
    light.origin.set([35, 0, 0]);
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertNear(cl_frame.v_blend[3], 0, "radius boundary has no blend");

    light.die = 9;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(scene.children.length, 0, "expired pooled light detached");
  } finally {
    cl_dlights[cl_dlights.length - 1].die = 0;
    cl_dlights[cl_dlights.length - 1].radius = 0;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    cl_frame.v_blend.set(oldBlend);
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    r_origin.set(oldOrigin);
    for (let i = 0; i < cl_dlights.length; i++) {
      cl_dlights[i].die = oldLights[i].die;
      cl_dlights[i].radius = oldLights[i].radius;
      cl_dlights[i].origin.set(oldLights[i].origin);
    }
  }
});

Deno.test("dynamic light marks use the renderer frame counter", () => {
  const oldFrame = r_state.r_framecount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));

  try {
    const surface = nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array([0x80, 0x80]),
    });
    const leaf0 = { contents: -1 };
    const leaf1 = { contents: -1 };
    const root = {
      contents: 0,
      plane: {
        normal: new Float32Array([1, 0, 0]),
        dist: 0,
      },
      firstsurface: 0,
      numsurfaces: 1,
      children: [leaf0, leaf1],
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [root], surfaces: [surface] };
    glquake.gl_flashblend.value = 0;
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    cl_dlights[0].die = 11;
    cl_dlights[0].radius = 64;
    cl_dlights[0].origin.fill(0);

    r_state.r_framecount = 41;
    gl_rlight.R_PushDlights(cl_frame, cl_world);

    assertEqual(r_state.r_framecount, 41, "shared pre-frame count");
    assertEqual(r_state.r_dlightframecount, 42, "dynamic-light frame");
    assertEqual(surface.dlightframe, 42, "marked surface frame");
    assertEqual(surface.dlightbits[0], 1, "marked surface bits");
    assertEqual(surface.dlightbits[1], 0, "stale high word cleared");

    assertEqual(++r_state.r_framecount, 42, "advanced renderer frame");
    assertEqual(r_state.r_framecount, 42, "renderer frame binding");
    assertEqual(r_state.r_framecount, 42, "shared frame binding");
    assertEqual(
      surface.dlightframe,
      r_state.r_framecount,
      "mark consumed by the rendered frame",
    );
  } finally {
    r_state.r_framecount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < cl_dlights.length; i++) {
      cl_dlights[i].die = oldLights[i].die;
      cl_dlights[i].radius = oldLights[i].radius;
      cl_dlights[i].origin.set(oldLights[i].origin);
    }
  }
});

Deno.test("inline brush models receive dynamic light marks", () => {
  const oldFrame = r_state.r_framecount;
  const oldBrushPolys = r_state.c_brush_polys;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));

  try {
    const leaf0 = { contents: -1 };
    const leaf1 = { contents: -1 };
    const plane = {
      normal: new Float32Array([1, 0, 0]),
      dist: 0,
    };
    const worldSurface = nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
    });
    const worldRoot = {
      contents: 0,
      plane: plane,
      firstsurface: 0,
      numsurfaces: 1,
      children: [leaf0, leaf1],
    };
    const brushSurface = nodeSurface(0, {
      flags: gl_rmain.SURF_DRAWSKY,
      dlightframe: -7,
      dlightbits: new Uint32Array([0x80, 0]),
    });
    const brushRoot = {
      contents: 0,
      plane: plane,
      firstsurface: 1,
      numsurfaces: 1,
      children: [leaf0, leaf1],
    };
    const brushGroup = {
      children: [],
      parent: { remove() {} },
      position: { set() {} },
      scale: { setScalar() {} },
      quaternion: { identity() {}, setFromEuler() {} },
    };
    const model = {
      mins: new Float32Array([-1, -1, -1]),
      maxs: new Float32Array([1, 1, 1]),
      radius: 2,
      firstmodelsurface: 1,
      nummodelsurfaces: 1,
      nodes: [brushRoot],
      hulls: [{ firstclipnode: 0 }],
      surfaces: [null, brushSurface],
    };
    const entity = {
      origin: new Float32Array(3),
      angles: new Float32Array(3),
      frame: 0,
      scale: 16, // ENTSCALE_DEFAULT
      model: model,
      _brushGroup: brushGroup,
      _brushGroupFrame: 0,
      _brushAnimSurfaces: null,
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [worldRoot], surfaces: [worldSurface] };
    glquake.gl_flashblend.value = 0;
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    cl_dlights[0].die = 11;
    cl_dlights[0].radius = 64;
    cl_dlights[0].origin.fill(0);

    r_state.r_framecount = 41;
    gl_rlight.R_PushDlights(cl_frame, cl_world);
    ++r_state.r_framecount;
    gl_rsurf.R_DrawBrushModel(entity);

    assertEqual(brushSurface.dlightframe, 42, "brush surface frame");
    assertEqual(brushSurface.dlightbits[0], 1, "brush surface bits");
  } finally {
    r_state.r_framecount = oldFrame;
    r_state.c_brush_polys = oldBrushPolys;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < cl_dlights.length; i++) {
      cl_dlights[i].die = oldLights[i].die;
      cl_dlights[i].radius = oldLights[i].radius;
      cl_dlights[i].origin.set(oldLights[i].origin);
    }
  }
});

function saveLights() {
  return cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
}

function restoreLights(saved) {
  for (let i = 0; i < cl_dlights.length; i++) {
    cl_dlights[i].die = saved[i].die;
    cl_dlights[i].radius = saved[i].radius;
    cl_dlights[i].minlight = saved[i].minlight;
    cl_dlights[i].origin.set(saved[i].origin);
  }
}

Deno.test("light 40 marks only its own surfaces and bit", () => {
  const oldFrame = r_state.r_framecount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    assertEqual(gl_rlight.MAX_DLIGHTS > 40, true, "MAX_DLIGHTS above 40");

    // root (plane x = 0) holds surface A; its front child (plane
    // x = 1000) holds surface B.
    const surfaceA = nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
    });
    const surfaceB = nodeSurface(1000, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
    });
    const leaf = { contents: -1 };
    const front = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 1000 },
      firstsurface: 1,
      numsurfaces: 1,
      children: [leaf, leaf],
    };
    const root = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 0 },
      firstsurface: 0,
      numsurfaces: 1,
      children: [front, leaf],
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [root], surfaces: [surfaceA, surfaceB] };
    glquake.gl_flashblend.value = 0;
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    // Frame 1: light 40 at A, light 3 at B.
    cl_dlights[40].die = 11;
    cl_dlights[40].radius = 64;
    cl_dlights[40].origin.fill(0);
    cl_dlights[3].die = 11;
    cl_dlights[3].radius = 64;
    cl_dlights[3].origin.set([1000, 0, 0]);

    r_state.r_framecount = 10;
    gl_rlight.R_PushDlights(cl_frame, cl_world);

    assertEqual(surfaceA.dlightbits[0], 0, "A: no alias onto light 8");
    assertEqual(surfaceA.dlightbits[1], 1 << 8, "A: light 40 bit");
    assertEqual(surfaceB.dlightbits[0], 1 << 3, "B: light 3 bit");
    assertEqual(surfaceB.dlightbits[1], 0, "B: not lit by light 40");

    // Frame 2: light 3 is gone and light 40 moves to B. B's stale
    // light 3 bit must not survive.
    cl_dlights[3].radius = 0;
    cl_dlights[40].origin.set([1000, 0, 0]);
    r_state.r_framecount = 11;
    gl_rlight.R_PushDlights(cl_frame, cl_world);

    assertEqual(surfaceB.dlightframe, 12, "B marked this frame");
    assertEqual(surfaceB.dlightbits[0], 0, "B: stale light 3 bit cleared");
    assertEqual(surfaceB.dlightbits[1], 1 << 8, "B: light 40 bit");
    assertEqual(surfaceA.dlightframe, 11, "A not marked this frame");
  } finally {
    r_state.r_framecount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// A one-block map, so R_BuildDynamicLightmap has a dlight plane to write.
function buildDynamicBlock() {
  const oldModel = cl.model_precache[1];
  const oldFrame = r_state.r_framecount;
  try {
    cl.model_precache[1] = {
      name: "maps/__dlight.bsp",
      numsurfaces: 1,
      surfaces: [nodeSurface(0, {
        extents: new Int16Array([0, 0]),
        styles: new Uint8Array([255, 255, 255, 255]),
        samples: null,
        polys: null,
        numedges: 0,
        firstedge: 0,
      })],
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    gl_rsurf.GL_BuildLightmaps();
  } finally {
    cl.model_precache[1] = oldModel;
    r_state.r_framecount = oldFrame;
  }
}

// The surface's dynamic light (red), luxel by luxel, built at the block's corner
function dynamicLight(surface) {
  surface.lightmaptexturenum = 0;
  surface.light_s = 0;
  surface.light_t = 0;
  gl_rsurf.R_BuildDynamicLightmap(surface);
  const data = TL_PlaneData(0, 3);
  const smax = (surface.extents[0] >> 4) + 1;
  const tmax = (surface.extents[1] >> 4) + 1;
  const out = [];
  for (let t = 0; t < tmax; t++) {
    for (let s = 0; s < smax; s++) {
      out.push(data[(t * gl_rsurf.BLOCK_WIDTH + s) * 4]);
    }
  }
  return out;
}

Deno.test("lightmap dynamic lighting reads light 40, not light 8", () => {
  const oldFrame = r_state.r_framecount;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    const surface = {
      extents: new Int16Array([0, 0]),
      texturemins: new Int16Array([0, 0]),
      styles: new Uint8Array([255, 255, 255, 255]),
      cached_light: new Int32Array(4),
      cached_dlight: false,
      samples: null,
      plane: { normal: new Float32Array([0, 0, 1]), dist: 0 },
      texinfo: {
        vecs: [
          new Float32Array([1, 0, 0, 0]),
          new Float32Array([0, 1, 0, 0]),
        ],
      },
      dlightframe: 5,
      dlightbits: new Uint32Array(2),
    };
    cl.worldmodel = null;
    buildDynamicBlock();
    for (const light of cl_dlights) {
      light.radius = 0;
      light.minlight = 0;
    }

    r_state.r_framecount = 5;

    // Only light 40's bit is set. A bright light 8 must not be read.
    surface.dlightbits[1] = 1 << 8;
    cl_dlights[8].radius = 200;
    cl_dlights[8].origin.set([0, 0, 16]);
    assertEqual(dynamicLight(surface)[0], 0, "light 8 ignored");

    // Light 40 itself lights the surface.
    cl_dlights[40].radius = 200;
    cl_dlights[40].origin.set([0, 0, 16]);
    assertEqual(dynamicLight(surface)[0] > 0, true, "light 40 adds light");
  } finally {
    r_state.r_framecount = oldFrame;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// QuakeSpasm R_MarkLights (LordHavoc's speedup)
Deno.test("R_PushDlights marks only the node surfaces a light can reach", () => {
  const oldFrame = r_state.r_framecount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    // four 64x64 surfaces on the plane x = 0; the light is 30 in front of it
    // at y = 0, z = 0, radius 50, so it reaches 40 across the plane
    const at = (s, t) =>
      nodeSurface(0, {
        texturemins: new Int32Array([s, t]),
        extents: new Int16Array([64, 64]),
        dlightframe: -1,
        dlightbits: new Uint32Array(2),
      });
    const under = at(-32, -32);
    const near = at(39, -32); // nearest edge 39 away along s
    const far = at(40, -32); // 40 along s: 30^2 + 40^2 is not under 50^2
    const corner = at(32, 32); // 32 along s and t: past 40 diagonally
    const surfaces = [under, near, far, corner];
    const leaf = { contents: -1 };
    const root = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 0 },
      firstsurface: 0,
      numsurfaces: surfaces.length,
      children: [leaf, leaf],
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [root], surfaces: surfaces };
    glquake.gl_flashblend.value = 0;
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }
    cl_dlights[0].die = 11;
    cl_dlights[0].radius = 50;
    cl_dlights[0].origin.set([30, 0, 0]);

    r_state.r_framecount = 20;
    gl_rlight.R_PushDlights(cl_frame, cl_world);

    assertEqual(under.dlightframe, 21, "surface under the light");
    assertEqual(near.dlightframe, 21, "surface inside the radius");
    assertEqual(far.dlightframe, -1, "surface at the radius");
    assertEqual(corner.dlightframe, -1, "surface past the corner distance");
  } finally {
    r_state.r_framecount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("surfaces R_PushDlights skips would not have been lit", () => {
  const oldFrame = r_state.r_framecount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    let seed = 12345;
    const random = (min, max) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return min + (seed / 2147483648) * (max - min);
    };
    cl.time = 10;
    glquake.gl_flashblend.value = 0;
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
      light.minlight = 0;
    }
    const light = cl_dlights[0];
    const leaf = { contents: -1 };
    let marked = 0;
    let skipped = 0;
    cl.worldmodel = null;
    buildDynamicBlock();

    for (let n = 0; n < 2000; n++) {
      const surface = nodeSurface(0, {
        texturemins: new Int32Array([
          16 * Math.floor(random(-20, 20)),
          16 * Math.floor(random(-20, 20)),
        ]),
        extents: new Int16Array([
          16 * Math.floor(random(1, 17)),
          16 * Math.floor(random(1, 17)),
        ]),
        styles: new Uint8Array([255, 255, 255, 255]),
        cached_light: new Int32Array(4),
        cached_dlight: false,
        samples: null,
        dlightframe: -1,
        dlightbits: new Uint32Array(2),
      });
      const root = {
        contents: 0,
        plane: surface.plane,
        firstsurface: 0,
        numsurfaces: 1,
        children: [leaf, leaf],
      };
      light.die = 11;
      light.radius = random(20, 350);
      light.origin.set([
        random(-1, 1) * light.radius,
        random(-500, 500),
        random(-500, 500),
      ]);

      cl.worldmodel = { nodes: [root], surfaces: [surface] };
      r_state.r_framecount = 30;
      gl_rlight.R_PushDlights(cl_frame, cl_world);
      if (surface.dlightframe === 31) {
        marked++;
        continue;
      }
      skipped++;

      // build it as if it had been marked: no luxel changes by more than the
      // one step that R_AddDynamicLights' integer distances allow at the rim
      cl.worldmodel = null;
      surface.dlightframe = 30;
      r_state.r_framecount = 30;
      surface.dlightbits[0] = 1;
      for (const value of dynamicLight(surface)) {
        assertEqual(value <= 1, true, `case ${n}: skipped surface lit`);
      }
    }

    assertEqual(marked > 100, true, "cases that are marked");
    assertEqual(skipped > 100, true, "cases that are skipped");
  } finally {
    r_state.r_framecount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// Runs R_AnimateLight on one style per map (style 0 onwards) and returns their
// d_lightstylevalue entries. cvars: [lerp, flat, dynamic].
function animate(time, maps, [lerp, flat, dynamic] = [1, 0, 1]) {
  const cvars = [
    gl_rlight.r_lerplightstyles,
    gl_rlight.r_flatlightstyles,
    glquake.r_dynamic,
  ];
  const oldCvars = cvars.map((cvar) => cvar.value);
  const oldValues = glquake.d_lightstylevalue.slice();
  try {
    cvars[0].value = lerp;
    cvars[1].value = flat;
    cvars[2].value = dynamic;
    const styles = maps.map((map) => ({ map, length: map.length }));
    for (let i = styles.length; i < 64; i++) {
      styles.push({ map: "", length: 0 });
    }
    gl_rlight.R_AnimateLight({ time }, styles);
    return Array.from(glquake.d_lightstylevalue.subarray(0, maps.length));
  } finally {
    cvars.forEach((cvar, i) => cvar.value = oldCvars[i]);
    glquake.d_lightstylevalue.set(oldValues);
  }
}

function assertValues(actual, expected, message) {
  assertEqual(actual.join(), expected.join(), message);
}

// Letters count from 'a' = 0 in steps of 22. time 0.025 is a quarter of the
// way from the first letter to the second, 0.175 three quarters from the
// second to the third.
Deno.test("r_lerplightstyles 0 steps lightstyles at 10 Hz", () => {
  assertValues(animate(0.025, ["ce", "az"], [0, 0, 1]), [44, 0], "first");
  assertValues(animate(0.175, ["ce", "az"], [0, 0, 1]), [88, 550], "second");
});

Deno.test("r_lerplightstyles 1 interpolates all but abrupt steps", () => {
  // c -> e: 44 + 44 / 4
  assertValues(animate(0.025, ["ce"]), [55], "smooth step up");
  // e -> c, back to the start of the map: 88 - 44 * 3 / 4
  assertValues(animate(0.175, ["ce"]), [55], "wraps to the first letter");
  // a difference of 5 letters interpolates, 6 is held, up or down
  assertValues(
    animate(0.05, ["af", "ag", "fa", "ga"]),
    [55, 0, 55, 132],
    "abrupt threshold",
  );
  // (int) truncates: 22 / 4 = 5.5
  assertValues(animate(0.025, ["ab"]), [5], "truncated");
});

Deno.test("r_lerplightstyles 2 interpolates abrupt steps too", () => {
  assertValues(animate(0.05, ["az", "za"], [2, 0, 1]), [275, 275], "halfway");
});

Deno.test("r_flatlightstyles holds the average or the peak", () => {
  // a + b + e = 5 letters over 3: the average truncates to b
  for (const time of [0.025, 0.175, 0.25]) {
    assertValues(animate(time, ["abe", "az"], [2, 1, 1]), [22, 264], "average");
    assertValues(animate(time, ["abe", "az"], [2, 2, 1]), [88, 550], "peak");
  }
});

Deno.test("r_dynamic 0 holds the average, and r_flatlightstyles 2 wins", () => {
  assertValues(animate(0.025, ["abe"], [1, 0, 0]), [22], "average");
  assertValues(animate(0.025, ["abe"], [1, 2, 0]), [88], "peak");
});

Deno.test("empty lightstyles are 256 and a changed map is read at once", () => {
  assertValues(animate(0.025, [""]), [256], "empty");
  assertValues(animate(0.025, ["m"], [1, 1, 1]), [264], "switched on");
  assertValues(animate(0.025, ["a"], [1, 1, 1]), [0], "switched off");
});

Deno.test("lightstyle cvars have Ironwail's defaults", () => {
  assertEqual(gl_rlight.r_lerplightstyles.string, "1", "lerp default");
  assertEqual(gl_rlight.r_lerplightstyles.archive, true, "lerp archived");
  assertEqual(gl_rlight.r_flatlightstyles.string, "0", "flat default");
  assertEqual(gl_rlight.r_flatlightstyles.archive, undefined, "flat not saved");
});

// Switching gl_flashblend from 1 to 0 must take the PointLights that
// R_RenderDlights added out of the scene; C draws nothing at 0.
function dlightCoronas(scene) {
  return scene.children.filter((child) => child instanceof THREE.Sprite)
    .length;
}

Deno.test("gl_flashblend 0 removes the dlight coronas left by gl_flashblend 1", () => {
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    cl.time = 10;
    for (let i = 0; i < cl_dlights.length; i++) {
      const light = cl_dlights[i];
      light.die = i < 3 ? 11 : 0;
      light.radius = i < 3 ? 200 : 0;
      light.minlight = 0;
      light.origin.set([1000, 1000, 1000]);
    }

    glquake.gl_flashblend.value = 1;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(dlightCoronas(scene), 3, "coronas drawn with gl_flashblend 1");
    assertEqual(
      scene.children.some((c) => c instanceof THREE.PointLight),
      false,
      "no PointLights created",
    );

    glquake.gl_flashblend.value = 0;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(
      dlightCoronas(scene),
      0,
      "coronas removed with gl_flashblend 0",
    );

    glquake.gl_flashblend.value = 1;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(dlightCoronas(scene), 3, "coronas back with gl_flashblend 1");
  } finally {
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    gl_rlight.R_RenderDlights(cl_frame, scene);
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl_dlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
  }
});

// r_dynamic is archived, as in QuakeSpasm. Its own file: it registers the
// cvar, which can happen only once per module instance.
Deno.test("r_dynamic defaults to 1 and keeps a saved 0", () => {
  assertEqual(r_dynamic.string, "1", "default string");

  const store = new Map([["quake_cvar_r_dynamic", "0"]]);
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
    },
  });

  try {
    Cvar_RegisterVariable(r_dynamic);
    assertEqual(r_dynamic.value, 0, "saved 0 honoured");
    assertEqual(
      Cvar_WriteVariables().includes('r_dynamic "0"\n'),
      true,
      "written to the config",
    );

    // a config line, the console or the menu sets and saves it
    Cmd_ExecuteString("r_dynamic 1", src_command);
    assertEqual(r_dynamic.value, 1, "set by a config line");
    assertEqual(store.get("quake_cvar_r_dynamic"), "1", "saved");
  } finally {
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});
