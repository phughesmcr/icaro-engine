// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";
import { frontState } from "../../src/render/frontend/state.ts";
// Mirror surfaces (port review C-5). These cover the maths, the cvar gate and
// the chain bookkeeping only; the render pass needs a GPU. The mirror texture
// (window02_1) is in start and e1m5 (shareware) and e4m3 (registered).

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_mirrorchain = await import("../../src/render/mirror_chain.ts");
const { isMirrorTexture } = await import(
  "../../src/render/frontend/world_materials.ts"
);
const { gl_texsort } = await import("../../src/render/frontend/refdef.ts");
const { r_mirroralpha } = await import("../../src/render/shared/cvars.ts");
const gl_rmirror = await import("../../src/render/mirror.ts");
const { rSceneSizeWorld, threeTables } = await import(
  "../../src/render/scene_tables.ts"
);
const { mirrorGate, worldFill } = await import(
  "../../src/render/frontend/world_fill.ts"
);
const { frustum } = await import("../../src/render/frontend/view_frustum.ts");
const { clFrame, TR_BindClient } = await import("../support/render_bind.ts");
TR_BindClient();

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

// column-major 4x4 times [x,y,z,w]
function mul(m, v) {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * v[3],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * v[3],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * v[3],
    m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * v[3],
  ];
}

function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Array(16).fill(0);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = 2 * far * near / (near - far);
  return m;
}

// the same with a 0..1 depth range, as three builds for WebGPU
function perspectiveZeroToOne(fovY, aspect, near, far) {
  const m = perspective(fovY, aspect, near, far);
  m[10] = far / (near - far);
  m[14] = far * near / (near - far);
  return m;
}

// camera world matrix like rSetupGL builds: x = right, y = up, z = -forward
function cameraWorld(pos, fwd, up) {
  const r = [
    fwd[1] * up[2] - fwd[2] * up[1],
    fwd[2] * up[0] - fwd[0] * up[2],
    fwd[0] * up[1] - fwd[1] * up[0],
  ];
  return [...r, 0, ...up, 0, -fwd[0], -fwd[1], -fwd[2], 0, ...pos, 1];
}

Deno.test("R_MirrorGate only opens below r_mirroralpha 1 and never under XR", () => {
  assertEqual(mirrorGate(1, false), false, "default alpha 1");
  assertEqual(mirrorGate(1.5, false), false, "alpha above 1");
  assertEqual(
    mirrorGate(0.999, false),
    true,
    "alpha just under 1",
  );
  assertEqual(mirrorGate(0, false), true, "alpha 0");
  assertEqual(mirrorGate(0.5, true), false, "XR active");
});

Deno.test("R_ReflectPoint and R_ReflectVector reflect through the plane", () => {
  const n = norm([1, 2, 2]);
  const dist = 7;
  const p = [3, -4, 10];
  const q = gl_rmirror.rReflectPoint([0, 0, 0], p, n, dist);

  // the midpoint lies on the plane
  const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
  assertNear(
    n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2],
    dist,
    1e-5,
    "midpoint on plane",
  );

  // the segment is along the normal
  const seg = norm([q[0] - p[0], q[1] - p[1], q[2] - p[2]]);
  assertNear(
    Math.abs(seg[0] * n[0] + seg[1] * n[1] + seg[2] * n[2]),
    1,
    1e-5,
    "segment along normal",
  );

  // reflecting twice is the identity
  const back = gl_rmirror.rReflectPoint([0, 0, 0], q, n, dist);
  for (let i = 0; i < 3; i++) assertNear(back[i], p[i], 1e-5, "involution");

  // a point on the plane stays put
  const on = gl_rmirror.rReflectPoint(
    [0, 0, 0],
    [n[0] * dist, n[1] * dist, n[2] * dist],
    n,
    dist,
  );
  for (let i = 0; i < 3; i++) {
    assertNear(on[i], n[i] * dist, 1e-5, "on-plane point fixed");
  }

  // vectors: the normal flips, in-plane vectors stay
  const flipped = gl_rmirror.rReflectVector([0, 0, 0], n, n);
  for (let i = 0; i < 3; i++) {
    assertNear(flipped[i], -n[i], 1e-5, "normal flips");
  }
  const inPlane = norm([2, -1, 0]); // 1*2 + 2*-1 + 0 = 0, perpendicular to n
  const same = gl_rmirror.rReflectVector([0, 0, 0], inPlane, n);
  for (let i = 0; i < 3; i++) {
    assertNear(same[i], inPlane[i], 1e-5, "in-plane vector fixed");
  }
});

Deno.test("R_MirrorCameraWorld is a proper rotation placed at the reflected eye", () => {
  const n = [0, 1, 0];
  const dist = 100; // mirror plane y = 100
  const f = norm([1, 1, 0]);
  const cam = cameraWorld([10, 40, 20], f, [0, 0, 1]);
  const out = gl_rmirror.rMirrorCameraWorld(new Array(16), cam, n, dist);

  assertNear(out[12], 10, 1e-5, "eye x");
  assertNear(out[13], 160, 1e-5, "eye y reflected");
  assertNear(out[14], 20, 1e-5, "eye z");

  // forward (-z column) is reflected
  assertNear(-out[8], f[0], 1e-5, "forward x");
  assertNear(-out[9], -f[1], 1e-5, "forward y flipped");

  // orthonormal with determinant +1 (right = forward x up)
  const r = [out[0], out[1], out[2]];
  const u = [out[4], out[5], out[6]];
  const b = [out[8], out[9], out[10]];
  assertNear(Math.hypot(...r), 1, 1e-5, "right unit");
  assertNear(r[0] * u[0] + r[1] * u[1] + r[2] * u[2], 0, 1e-5, "right . up");
  const det = r[0] * (u[1] * b[2] - u[2] * b[1]) -
    r[1] * (u[0] * b[2] - u[2] * b[0]) +
    r[2] * (u[0] * b[1] - u[1] * b[0]);
  assertNear(det, 1, 1e-5, "determinant");

  // the real eye's line of sight and the virtual camera's meet at one mirror point
  const t = (dist - 40) / f[1];
  const hitX = 10 + f[0] * t;
  const vf = [-out[8], -out[9], -out[10]];
  const t2 = (dist - out[13]) / vf[1];
  assertNear(
    out[12] + vf[0] * t2,
    hitX,
    1e-5,
    "virtual camera hits the same mirror point",
  );
});

Deno.test("R_ObliqueProjection puts the near plane on the mirror plane", () => {
  const n = norm([1, 1, 0]);
  const dist = 50;
  const eye = [120, 90, 30]; // n . eye = 148.5 > dist: viewer side is positive
  const cam = cameraWorld(eye, norm([-1, -0.7, 0]), [0, 0, 1]); // up must be perpendicular to forward
  const world = gl_rmirror.rMirrorCameraWorld(new Array(16), cam, n, dist);
  const view = gl_rmirror.rRigidInverse(new Array(16), world);
  const proj = perspective(1.5, 4 / 3, 4, 4096);

  const clip = gl_rmirror.rPlaneToCameraSpace([0, 0, 0, 0], n, dist, view);
  gl_rmirror.rObliqueProjection(proj, clip);

  function clipOf(p) {
    return mul(proj, mul(view, [p[0], p[1], p[2], 1]));
  }

  // points on the plane land on the near plane (ndc z = -1)
  const tangent = norm([1, -1, 0]);
  for (const s of [0, 20, -35]) {
    const c = clipOf([
      n[0] * dist + tangent[0] * s,
      n[1] * dist + tangent[1] * s,
      15 + s / 2,
    ]);
    assertNear(c[2] / c[3], -1, 1e-4, "plane point on near plane");
  }

  // a point on the viewer's side is kept, one behind the mirror is clipped
  const kept = clipOf([n[0] * 300, n[1] * 300, 20]);
  if (kept[3] <= 0 || kept[2] / kept[3] <= -1) {
    throw new Error("point on the kept side was clipped");
  }

  const behind = clipOf([n[0] * 10, n[1] * 10, 20]);
  if (behind[3] > 0 && behind[2] / behind[3] > -1) {
    throw new Error("point behind the mirror was not clipped");
  }
});

Deno.test("R_ObliqueProjection with 0..1 depth puts the near plane on the mirror plane", () => {
  const n = norm([1, 1, 0]);
  const dist = 50;
  const eye = [120, 90, 30];
  const cam = cameraWorld(eye, norm([-1, -0.7, 0]), [0, 0, 1]);
  const world = gl_rmirror.rMirrorCameraWorld(new Array(16), cam, n, dist);
  const view = gl_rmirror.rRigidInverse(new Array(16), world);
  const proj = perspectiveZeroToOne(1.5, 4 / 3, 4, 4096);

  const clip = gl_rmirror.rPlaneToCameraSpace([0, 0, 0, 0], n, dist, view);
  gl_rmirror.rObliqueProjection(proj, clip, 0, true);

  function clipOf(p) {
    return mul(proj, mul(view, [p[0], p[1], p[2], 1]));
  }

  // points on the plane land on the near plane (ndc z = 0)
  const tangent = norm([1, -1, 0]);
  for (const s of [0, 20, -35]) {
    const c = clipOf([
      n[0] * dist + tangent[0] * s,
      n[1] * dist + tangent[1] * s,
      15 + s / 2,
    ]);
    assertNear(c[2] / c[3], 0, 1e-4, "plane point on near plane");
  }

  const kept = clipOf([n[0] * 300, n[1] * 300, 20]);
  if (kept[3] <= 0 || kept[2] / kept[3] <= 0 || kept[2] / kept[3] >= 1) {
    throw new Error("point on the kept side was clipped");
  }

  const behind = clipOf([n[0] * 10, n[1] * 10, 20]);
  if (behind[3] > 0 && behind[2] / behind[3] > 0) {
    throw new Error("point behind the mirror was not clipped");
  }
});

/**
 * A leaf in front of x = 0 whose node holds three faces of the mirror texture,
 * the second on another plane, and a wall; a solid leaf behind.
 */
function mirrorWorld() {
  const minmaxs = [-512, -512, -512, 512, 512, 512];
  const facing = { normal: [1, 0, 0], dist: 0, type: 0 };
  const plane = { normal: [0, 1, 0], dist: 10 };
  const glass = { name: "window02_1", animTotal: 0 };
  const wall = { name: "wall", animTotal: 0 };
  const face = (texture, p) => ({
    flags: 0,
    plane: p,
    styles: [255],
    dlightframe: -1,
    cachedDlight: false,
    lightmaptexturenum: -1,
    texinfo: { texture },
  });
  const surfaces = [
    face(glass, plane),
    face(glass, { normal: [0, 1, 0], dist: 20 }),
    face(wall, plane),
    face(glass, plane),
  ];
  const leaf = {
    contents: -1,
    minmaxs,
    firstmarksurface: surfaces,
    nummarksurfaces: surfaces.length,
  };
  const solid = { contents: -2, minmaxs };
  const node = {
    contents: 0,
    minmaxs,
    plane: facing,
    children: [leaf, solid],
    firstsurface: 0,
    numsurfaces: surfaces.length,
  };
  leaf.parent = node;
  return {
    nodes: [node],
    numleafs: 1,
    leafs: [solid, leaf],
    surfaces,
    numsurfaces: surfaces.length,
    firstmodelsurface: 0,
    nummodelsurfaces: surfaces.length,
    textures: [wall, glass],
    numtextures: 2,
  };
}

/** Runs worldFill on mirrorWorld from x = 64, its mirror's items made. */
function withWorld(alpha, texsort, fn) {
  const oldTables = threeTables.world;
  const oldState = { ...frontState };
  const oldAlpha = r_mirroralpha.value;
  const oldTexsort = gl_texsort.value;
  const oldOrigin = Float32Array.from(threeTables.view.origin);
  const oldDrawworld = threeTables.view.drawworld;

  const worldmodel = mirrorWorld();
  rSceneSizeWorld(worldmodel.numsurfaces);
  frontState.rWorldEntity = { model: null, frame: 0 };
  frontState.mirrortexturenum = 1;
  frontState.cBrushPolys = 0;
  frontState.rViewLeaf = null; // marks every leaf
  frontState.rOldViewLeaf = {};
  threeTables.view.mirrorPlane.fill(0);
  threeTables.view.origin.set([64, 0, 0]);
  threeTables.view.drawworld = true;
  for (const plane of frustum) {
    plane.normal.set([1, 0, 0]); // everything in front of x = -1000
    plane.dist = -1000;
    plane.signbits = 0;
  }
  r_mirroralpha.value = alpha;
  gl_texsort.value = texsort;
  for (const i of [0, 1, 3]) {
    gl_mirrorchain.worldMirrors.set(i, {
      geom: { dispose() {} },
      instanceId: i,
    });
  }

  try {
    worldFill({ tables: threeTables }, frontState, clFrame, { worldmodel });
    fn(threeTables.world);
  } finally {
    gl_mirrorchain.rClearMirrors();
    threeTables.world = oldTables;
    Object.assign(frontState, oldState);
    threeTables.view.mirrorPlane.fill(0);
    threeTables.view.origin.set(oldOrigin);
    threeTables.view.drawworld = oldDrawworld;
    r_mirroralpha.value = oldAlpha;
    gl_texsort.value = oldTexsort;
  }
}

for (
  const [name, alpha, texsort] of [
    ["default r_mirroralpha 1", 1, 1],
    ["gl_texsort 0", 0.5, 0],
  ]
) {
  Deno.test(`${name} never starts a mirror pass`, () => {
    withWorld(alpha, texsort, ({ mirror }) => {
      assertEqual(mirror.count, 0, "no mirror surfaces");
      assertEqual(
        threeTables.view.mirrorPlane.join(),
        "0,0,0,0",
        "no mirror plane",
      );
      assertEqual(gl_mirrorchain.rMirrorItems(mirror).length, 0, "no items");
      assertEqual(frontState.cBrushPolys, 4, "drawn as ordinary surfaces");
    });
  });
}

Deno.test("r_mirroralpha below 1 lists the mirror's surfaces on its plane", () => {
  withWorld(0.5, 1, ({ mirror }) => {
    assertEqual(
      threeTables.view.mirrorPlane.join(),
      "0,1,0,10",
      "plane of the last surface walked",
    );
    assertEqual(
      mirror.index.subarray(0, mirror.count).join(),
      "0,3",
      "those on the plane",
    );
    assertEqual(
      gl_mirrorchain.rMirrorItems(mirror).map((m) => m.instanceId).join(),
      "0,3",
      "their batch instances",
    );
    assertEqual(frontState.cBrushPolys, 1, "the wall alone is drawn as before");
  });
});

Deno.test("mirror texture is recognised by name, independent of mirrortexturenum", () => {
  assertEqual(
    isMirrorTexture({ name: "window02_1" }),
    true,
    "window02_1",
  );
  assertEqual(
    isMirrorTexture({ name: "window02_2" }),
    false,
    "other window",
  );
});

// Golden Rule #4: after the first frame, the pass reuses its scratch objects.
// The shim has no GPU, so the renderer is a stub that only counts calls.
Deno.test("R_MirrorPass and R_MirrorCleanup reuse their objects across frames", async () => {
  const THREE = await import("three");

  const renderer = {
    renders: 0,
    targets: [],
    cameras: [],
    viewports: [],
    target: null,
    getViewport(v) {
      this.viewports.push(v);
      return v.set(0, 0, 320, 200);
    },
    getPixelRatio() {
      return 1;
    },
    getRenderTarget() {
      return this.target;
    },
    setRenderTarget(t) {
      if (t !== null) this.targets.push(t);
      this.target = t;
    },
    clear() {},
    render(_s, cam) {
      this.renders++;
      this.cameras.push(cam);
    },
  };

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(90, 1.6, 4, 4096);
  camera.matrixAutoUpdate = false;
  camera.matrixWorldAutoUpdate = false;
  // eye 64 units in front of the plane x = 0
  camera.matrixWorld.fromArray([
    0,
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    0,
    64,
    0,
    0,
    1,
  ]);

  function makeBatch() {
    const vis = [true, true, true];
    return {
      getVisibleAt(id) {
        return vis[id];
      },
      setVisibleAt(id, v) {
        vis[id] = v;
      },
      vis,
    };
  }

  const batch = makeBatch();
  const geoms = [
    new THREE.BufferGeometry(),
    new THREE.BufferGeometry(),
    new THREE.BufferGeometry(),
  ];
  const texture = new THREE.Texture();
  const items = [
    { geom: geoms[0], texture, batch, instanceId: 0 },
    { geom: geoms[1], texture, batch, instanceId: 1 },
  ];
  const plane = Float32Array.of(1, 0, 0, 0);
  const weapon = new THREE.Object3D();
  const hide = [weapon, null];

  let group = null;
  let meshes = null;
  let material = null;
  let textureMatrix = null;

  for (let frame = 0; frame < 4; frame++) {
    // frame 3 has fewer surfaces than before: the spare mesh is hidden
    const frameItems = frame === 3 ? items.slice(0, 1) : items;
    const drawn = gl_rmirror.rMirrorPass(
      renderer,
      scene,
      camera,
      plane,
      frameItems,
      0.5,
      hide,
    );
    assertEqual(drawn, true, `frame ${frame} drawn`);
    assertEqual(
      weapon.visible,
      true,
      `frame ${frame} weapon shown again after the reflection`,
    );
    assertEqual(
      batch.vis[0],
      false,
      `frame ${frame} real mirror surface hidden in the main view`,
    );

    const g = scene.children.find((c) => c.name === "quake_mirror");
    if (group === null) {
      group = g;
      meshes = g.children.slice();
      material = meshes[0].material;
      textureMatrix = material.userData.uTextureMatrix.value;
    }

    assertEqual(g, group, `frame ${frame} same overlay group`);
    assertEqual(g.children.length, 2, `frame ${frame} no new overlay meshes`);
    assertEqual(g.children[0], meshes[0], `frame ${frame} mesh 0 reused`);
    assertEqual(g.children[1], meshes[1], `frame ${frame} mesh 1 reused`);
    assertEqual(
      g.children[0].material,
      material,
      `frame ${frame} same material`,
    );
    assertEqual(
      material.userData.uTextureMatrix.value,
      textureMatrix,
      `frame ${frame} same texture matrix`,
    );
    assertEqual(meshes[0].geometry, geoms[0], `frame ${frame} mesh 0 geometry`);
    assertEqual(
      meshes[1].visible,
      frame !== 3,
      `frame ${frame} spare mesh visibility`,
    );

    gl_rmirror.rMirrorCleanup();
    assertEqual(
      scene.children.indexOf(group),
      -1,
      `frame ${frame} overlay removed after the frame`,
    );
    assertEqual(
      batch.vis[0],
      true,
      `frame ${frame} mirror surface visibility restored`,
    );
    assertEqual(
      batch.vis[1],
      true,
      `frame ${frame} second surface visibility restored`,
    );
  }

  // more surfaces than any frame before: the pool grows, keeping its meshes
  const moreItems = [items[0], items[1], {
    geom: geoms[2],
    texture,
    batch,
    instanceId: 2,
  }];
  gl_rmirror.rMirrorPass(renderer, scene, camera, plane, moreItems, 0.5, hide);
  assertEqual(group.children.length, 3, "pool grown to three meshes");
  assertEqual(group.children[0], meshes[0], "grown pool keeps mesh 0");
  assertEqual(group.children[1], meshes[1], "grown pool keeps mesh 1");
  assertEqual(group.children[2].geometry, geoms[2], "new mesh geometry");
  assertEqual(batch.vis[2], false, "third surface hidden in the main view");
  gl_rmirror.rMirrorCleanup();
  assertEqual(batch.vis[2], true, "third surface visibility restored");

  // a new map with fewer mirror surfaces: geometries replaced, meshes kept,
  // and no pooled mesh still holds the old map's (disposed) geometries
  const newItems = [{
    geom: new THREE.BufferGeometry(),
    texture,
    batch,
    instanceId: 2,
  }];
  gl_rmirror.rMirrorPass(renderer, scene, camera, plane, newItems, 0.5, hide);
  assertEqual(
    meshes[0].geometry,
    newItems[0].geom,
    "mesh takes the new map geometry",
  );
  for (let i = 1; i < group.children.length; i++) {
    const m = group.children[i];
    assertEqual(m.visible, false, `spare pooled mesh ${i} hidden`);
    assertEqual(
      geoms.includes(m.geometry),
      false,
      `spare pooled mesh ${i} drops the old map geometry`,
    );
  }

  gl_rmirror.rMirrorCleanup();
  for (let i = 0; i < group.children.length; i++) {
    const g = group.children[i].geometry;
    assertEqual(
      geoms.includes(g) || g === newItems[0].geom,
      false,
      `mesh ${i} holds no mirror geometry after cleanup`,
    );
  }

  assertEqual(renderer.renders, 6, "one reflection render per frame");
  for (let i = 1; i < renderer.viewports.length; i++) {
    assertEqual(
      renderer.viewports[i],
      renderer.viewports[0],
      `viewport scratch reused (call ${i})`,
    );
  }
  assertEqual(renderer.targets.length, 6, "one render target bind per frame");
  for (let i = 1; i < renderer.targets.length; i++) {
    assertEqual(
      renderer.targets[i],
      renderer.targets[0],
      `render target reused (frame ${i})`,
    );
  }
  for (let i = 1; i < renderer.cameras.length; i++) {
    assertEqual(
      renderer.cameras[i],
      renderer.cameras[0],
      `virtual camera reused (frame ${i})`,
    );
  }

  // eye on the mirror plane: nothing drawn, nothing to undo
  camera.matrixWorld.elements[12] = 0.2;
  const onPlane = gl_rmirror.rMirrorPass(
    renderer,
    scene,
    camera,
    plane,
    items,
    0.5,
    hide,
  );
  assertEqual(onPlane, false, "eye on the plane draws nothing");
  assertEqual(
    renderer.renders,
    6,
    "no reflection render with the eye on the plane",
  );
  assertEqual(
    scene.children.indexOf(group),
    -1,
    "no overlay with the eye on the plane",
  );
  assertEqual(
    batch.vis[0],
    true,
    "mirror surface left visible with the eye on the plane",
  );
  gl_rmirror.rMirrorCleanup();
  assertEqual(
    batch.vis[0],
    true,
    "cleanup after an early return changes nothing",
  );
  camera.matrixWorld.elements[12] = 64;

  // nothing to undo: a second cleanup is a no-op
  gl_rmirror.rMirrorCleanup();
});
