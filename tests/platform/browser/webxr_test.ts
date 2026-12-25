// webxr.ts: entering XR, rendering and the head origin.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertAlmostEquals } from "@std/assert";
import { assert, assertEqual } from "../../support/assert.ts";
import { makeBrushModel } from "../../support/brush_model.ts";
import { withInputDom } from "../../support/fake_input_dom.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { frontState } from "../../../src/render/frontend/state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const webxr = await import("../../../src/platform/browser/webxr.ts");
const vidState = await import("../../../src/platform/vid_state.ts");
const gl_rmain = await import("../../../src/render/scene_passes.ts");
const mod_types = await import("../../../src/sim/model/types_brush.ts");
const bspfile = await import("../../../src/sim/model/bspfile.ts");
const gl_frustum = await import(
  "../../../src/render/frontend/view_frustum.ts"
);
const { threeScene } = await import("../../../src/render/three_scene.ts");
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const render = await import("../../../src/render/frontend/refdef.ts");
const { viewBegin } = await import(
  "../../../src/render/frontend/view_setup.ts"
);
const { viewRecordRefdef } = await import(
  "../../../src/render/frontend/view_record.ts"
);
const THREE = await import("three");
const { angleVectors } = await import("../../../src/sim/mathlib.ts");
const glquake = await import("../../../src/render/definitions.ts");
const { TR_BindClient, TR_NewMap } = await import(
  "../../support/render_bind.ts"
);
TR_BindClient();
const { cl } = await import("../../../src/client/session.ts");
await import("../../../src/host/startup.ts");
const cvarModule = await import("../../../src/console/cvar.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const input = await import("../../../src/platform/browser/web_input.ts");
const { inClearAllStates } = await import(
  "../../../src/platform/browser/input/keyboard.ts"
);
const { wireInput } = await import("../../../src/wire/client.ts");
wireInput(null);
const { inWebPort } = await import(
  "../../../src/platform/ports/in_web_port.ts"
);
// The drivers this file loads, as a root's compose installs them
const { inputDriverDefaults, inputDriverInstall } = await import(
  "../../../src/platform/ports/input_port.ts"
);
const { inWebDriver } = await import(
  "../../../src/platform/browser/web_input.ts"
);
const { touchDriver } = await import(
  "../../../src/platform/browser/touch/touch.ts"
);
inputDriverInstall({ ...inputDriverDefaults, ...inWebDriver, ...touchDriver });
const { vidDriverInstall } = await import("../../../src/platform/vid_state.ts");
const { videoDriver } = await import("../../../src/platform/browser/video.ts");
vidDriverInstall(videoDriver);
const { vidXRInstall } = await import("../../../src/platform/vid_state.ts");
const { webxrDriver } = await import("../../../src/platform/browser/webxr.ts");
vidXRInstall(webxrDriver);

// Entering WebXR: the on-page ENTER VR button is shown alongside Quest
// Browser's offerSession prompt, and a session from one path is not
// clobbered by a late session from the other.
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeGroup {
  constructor() {
    this.position = { set() {} };
    this.scale = { setScalar() {} };
  }

  add() {}

  remove() {}
}

function fakeRenderer() {
  const listeners = {};
  const xr = {
    enabled: false,
    sessions: [],
    setReferenceSpaceType() {},
    getController() {
      return { userData: {}, addEventListener() {} };
    },
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    setSession(session) {
      xr.sessions.push(session);
      xr.setupOutput = output(renderer);
      listeners.sessionstart();
      return Promise.resolve();
    },
    endSession() {
      listeners.sessionend();
    },
  };
  const renderer = { xr };
  return renderer;
}

// How the renderer writes to the canvas, or to the headset in a session
function output(renderer) {
  return `${renderer.outputColorSpace} depth:${renderer.depth}`;
}

function fakeSession() {
  const session = {
    ended: false,
    requestReferenceSpace: () => Promise.resolve({}),
    end: () => {
      session.ended = true;
      return Promise.resolve();
    },
  };
  return session;
}

function fakeDocument() {
  const appended = [];
  return {
    appended: appended,
    createElement() {
      return {
        style: {},
        addEventListener(type, fn) {
          if (type === "click") this.click = fn;
        },
      };
    },
    body: {
      appendChild(el) {
        appended.push(el);
      },
    },
  };
}

Deno.test("webxr: ENTER VR button alongside offerSession, first session wins", async () => {
  const renderer = fakeRenderer();
  const doc = fakeDocument();
  const offers = []; // { resolve, reject } per offerSession call
  const requested = [];
  const requestArgs = [];
  let supported = false;

  const xr = {
    isSessionSupported: () => Promise.resolve(supported),
    offerSession() {
      return new Promise((resolve, reject) => offers.push({ resolve, reject }));
    },
    requestSession: (mode) => {
      requestArgs.push(mode);
      const s = fakeSession();
      requested.push(s);
      return Promise.resolve(s);
    },
  };

  const hadXR = Object.getOwnPropertyDescriptor(navigator, "xr");
  const hadDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const oldLog = console.log;

  Object.defineProperty(navigator, "xr", { value: xr, configurable: true });
  Object.defineProperty(globalThis, "document", {
    value: doc,
    configurable: true,
    writable: true,
  });
  console.log = () => {};
  webxr.xrSetTestOverrides({
    renderer: renderer,
    THREE: { Group: FakeGroup },
  });

  try {
    // The button is created once per module, so the unsupported case is first
    webxr.xrInit(null);
    await flush();
    assert(doc.appended.length === 0, "no button without support");

    // On WebGPU there is no VR to offer, only why
    const warnings = [];
    const oldWarn = console.warn;
    console.warn = (message) => warnings.push(message);
    supported = true;
    offers.length = 0;
    renderer.backend = { isWebGPUBackend: true };
    try {
      webxr.xrInit(null);
      await flush();
    } finally {
      console.warn = oldWarn;
      delete renderer.backend;
    }
    assert(doc.appended.length === 0, "no button on WebGPU");
    assert(offers.length === 0, "no offerSession on WebGPU");
    assert(
      warnings.length === 1 && warnings[0].includes("WebGL2"),
      `says VR needs WebGL2, got ${warnings}`,
    );

    webxr.xrInit(null);
    await flush();

    assert(
      offers.length === 1,
      `offerSession called once, got ${offers.length}`,
    );
    assert(
      doc.appended.length === 1,
      "the ENTER VR button is shown when offerSession exists",
    );
    const button = doc.appended[0];
    assert(button.textContent === "ENTER VR", "button label");

    // Click the button: requestSession starts the session
    button.click();
    await flush();
    assert(requested.length === 1, "click calls requestSession");
    assert(
      renderer.xr.sessions.length === 1 &&
        renderer.xr.sessions[0] === requested[0],
      "requested session is set",
    );
    assert(webxr.isXRActive() === true, "XR active after the click");
    assert(button.style.display === "none", "button hidden in VR");

    assertEqual(requestArgs[0], "immersive-vr", "session mode");

    // A click while in VR does nothing
    button.click();
    await flush();
    assert(
      requested.length === 1,
      "no requestSession while a session is active",
    );

    // The still-pending offer resolves late: that session is ended, not set
    const late = fakeSession();
    offers[0].resolve(late);
    await flush();
    assert(late.ended === true, "late offered session is ended");
    assert(
      renderer.xr.sessions.length === 1,
      "late offered session is not set",
    );

    // Leaving VR shows the button again and offers again
    renderer.xr.endSession();
    await flush();
    assert(webxr.isXRActive() === false, "XR inactive after sessionend");
    assertEqual(
      renderer.xr.setupOutput,
      "srgb depth:true",
      "what three makes the headset's buffers from",
    );
    assertEqual(output(renderer), "srgb-linear depth:false", "the canvas's");
    assert(button.style.display === "", "button shown again after sessionend");
    assert(offers.length === 2, "offerSession called again after sessionend");
    assert(doc.appended.length === 1, "button is not duplicated");

    // A dismissed offer is offered again after the next sessionend
    offers[1].reject(new Error("dismissed"));
    await flush();
    renderer.xr.endSession();
    await flush();
    assert(
      offers.length === 3,
      `re-offered after dismissal, got ${offers.length}`,
    );

    // Accepting that offer starts VR through the offer path
    const offered = fakeSession();
    offers[2].resolve(offered);
    await flush();
    assert(
      renderer.xr.sessions.length === 2 && renderer.xr.sessions[1] === offered,
      "offered session is set",
    );
    assert(webxr.isXRActive() === true, "XR active through the offer");

    // A session that arrives while another is still starting is ended
    renderer.xr.endSession();
    await flush();
    assert(offers.length === 4, "offered after the offered session ended");
    const realSetSession = renderer.xr.setSession;
    let finishSetSession = null;
    renderer.xr.setSession = (session) =>
      new Promise((resolve) => {
        finishSetSession = () => realSetSession(session).then(resolve);
      });
    button.click();
    await flush();
    assert(
      requested.length === 2 && finishSetSession !== null,
      "second click is starting a session",
    );
    const racing = fakeSession();
    offers[3].resolve(racing);
    await flush();
    assert(
      racing.ended === true,
      "offered session ended while another is starting",
    );
    button.click();
    await flush();
    assert(
      requested.length === 2,
      "no requestSession while a session is starting",
    );
    finishSetSession();
    await flush();
    assert(
      renderer.xr.sessions.length === 3 &&
        renderer.xr.sessions[2] === requested[1],
      "only the first session is set",
    );
    assert(
      webxr.isXRActive() === true,
      "XR active after the starting session finishes",
    );

    // setSession failing ends the session, offers again and allows another try
    renderer.xr.endSession();
    await flush();
    assert(offers.length === 5, "offered after the session ended");
    renderer.xr.setSession = () =>
      Promise.reject(new Error("setSession failed"));
    button.click();
    await flush();
    assert(
      requested.length === 3 && requested[2].ended === true,
      "failed session is ended",
    );
    assert(offers.length === 6, "offered again after the failure");
    assert(webxr.isXRActive() === false, "XR inactive after the failure");
    assertEqual(output(renderer), "srgb-linear depth:false", "the canvas's");
    button.click();
    await flush();
    assert(
      requested.length === 4,
      "a click after the failure requests a session again",
    );
    renderer.xr.setSession = realSetSession;

    // Only one button however many times XR is initialised
    webxr.xrInit(null);
    await flush();
    assert(doc.appended.length === 1, "one button after XR_Init again");
  } finally {
    if (webxr.isXRActive()) renderer.xr.endSession();
    webxr.xrSetTestOverrides();
    console.log = oldLog;
    if (hadXR !== undefined) Object.defineProperty(navigator, "xr", hadXR);
    else delete navigator.xr;
    if (hadDocument !== undefined) {
      Object.defineProperty(globalThis, "document", hadDocument);
    } else delete globalThis.document;
  }
});

// WebXR render path. XR-1: rCullBox culls with the headset's eye frusta,
// not the body's frustum from rRefdef.viewangles. XR-2: rPolyBlend draws
// vBlend in the headset.
const S = vidState.XR_SCALE;

function newPlanes() {
  return [0, 1, 2, 3].map(() => new mod_types.MPlane());
}

// Column-major off-axis projection, as THREE.Matrix4.makePerspective. The
// extents are tangents of the half-angles (left and bottom negative).
function projection(left, right, bottom, top) {
  const n = 0.1, f = 100;
  const l = left * n, r = right * n, b = bottom * n, t = top * n;
  const e = new Array(16).fill(0);
  e[0] = 2 * n / (r - l);
  e[8] = (r + l) / (r - l);
  e[5] = 2 * n / (t - b);
  e[9] = (t + b) / (t - b);
  e[10] = -(f + n) / (f - n);
  e[14] = -2 * f * n / (f - n);
  e[11] = -1;
  return e;
}

// Column-major eye-to-world matrix in meters for a view with Quake angles at
// a Quake origin, built as R_SetupGL builds the rig: columns right, up,
// -forward. side moves the eye along its right vector, in Quake units.
function eyeWorld(angles, origin, side = 0) {
  const f = new Float32Array(3),
    r = new Float32Array(3),
    u = new Float32Array(3);
  angleVectors(angles, f, r, u);
  return [
    r[0],
    r[1],
    r[2],
    0,
    u[0],
    u[1],
    u[2],
    0,
    -f[0],
    -f[1],
    -f[2],
    0,
    (origin[0] + r[0] * side) / S,
    (origin[1] + r[1] * side) / S,
    (origin[2] + r[2] * side) / S,
    1,
  ];
}

function finalize(planes) {
  for (const p of planes) {
    p.type = bspfile.PLANE_ANYZ;
    let bits = 0;
    for (let j = 0; j < 3; j++) if (p.normal[j] < 0) bits |= 1 << j;
    p.signbits = bits;
  }

  return planes;
}

// A 16-unit box centred at origin + dir * dist
function box(origin, dir, dist) {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  const mins = new Float32Array(3), maxs = new Float32Array(3);
  for (let j = 0; j < 3; j++) {
    const c = origin[j] + dir[j] / len * dist;
    mins[j] = c - 8;
    maxs[j] = c + 8;
  }

  return [mins, maxs];
}

// Runs fn with rSetFrustum's inputs set to the body's view, then restores them
function withBodyView(angles, origin, fovX, fovY, fn) {
  const saved = {
    fovX: threeTables.view.fovX,
    fovY: threeTables.view.fovY,
    vieworg: Float32Array.from(threeTables.view.origin),
    angles: Float32Array.from(threeTables.view.angles),
    origin: Float32Array.from(render.rOrigin),
    vpn: Float32Array.from(render.vpn),
    vright: Float32Array.from(render.vright),
    vup: Float32Array.from(render.vup),
  };

  try {
    threeTables.view.fovX = fovX;
    threeTables.view.fovY = fovY;
    threeTables.view.origin.set(origin); // where readHeadPose poses the rig
    threeTables.view.angles.set(angles);
    render.rOrigin.set(origin);
    angleVectors(angles, render.vpn, render.vright, render.vup);
    gl_frustum.rSetFrustum(threeTables.view);
    fn();
  } finally {
    threeTables.view.fovX = saved.fovX;
    threeTables.view.fovY = saved.fovY;
    threeTables.view.origin.set(saved.vieworg);
    threeTables.view.angles.set(saved.angles);
    render.rOrigin.set(saved.origin);
    render.vpn.set(saved.vpn);
    render.vright.set(saved.vright);
    render.vup.set(saved.vup);
  }
}

Deno.test("a symmetric eye frustum matches R_SetFrustum for the same view", () => {
  const angles = [-20, 35, 0];
  const origin = [100, -250, 40];

  // 90° (rSetFrustum's unnormalized branch) and 106.26° x 90°
  for (
    const [fovX, fovY] of [[90, 90], [
      2 * Math.atan(4 / 3) * 180 / Math.PI,
      90,
    ]]
  ) {
    const tx = Math.tan(fovX / 2 * Math.PI / 180),
      ty = Math.tan(fovY / 2 * Math.PI / 180);
    const planes = newPlanes();
    webxr.xrFrustumFromView(
      projection(-tx, tx, -ty, ty),
      eyeWorld(angles, origin),
      planes,
    );

    withBodyView(angles, origin, fovX, fovY, () => {
      for (const q of gl_frustum.frustum) {
        const len = Math.hypot(q.normal[0], q.normal[1], q.normal[2]);
        const match = planes.find((p) =>
          p.normal[0] * q.normal[0] + p.normal[1] * q.normal[1] +
              p.normal[2] * q.normal[2] > len * 0.99999
        );
        assert(
          match !== undefined,
          `fov ${fovX}: no eye plane matches body plane ${q.normal}`,
        );
        assert(
          Math.abs(match.dist - q.dist / len) < 1e-3,
          `fov ${fovX}: dist ${match.dist} vs ${q.dist / len}`,
        );
      }
    });
  }
});

Deno.test("a head turned from the body keeps what it sees and culls what is behind it", () => {
  const origin = [0, 0, 0];
  const views = [finalize(newPlanes())];
  // Body faces +x (yaw 0); the head looks left, +y (yaw 90)
  webxr.xrFrustumFromView(
    projection(-1, 1, -1, 1),
    eyeWorld([0, 90, 0], origin),
    views[0],
  );
  finalize(views[0]);

  const [seenMins, seenMaxs] = box(origin, [0, 1, 0], 300); // where the head looks
  const [behindMins, behindMaxs] = box(origin, [0, -1, 0], 300);
  const [aheadMins, aheadMaxs] = box(origin, [1, 0, 0], 300); // where the body faces

  withBodyView([0, 0, 0], origin, 90, 90, () => {
    // The old behaviour: the body's frustum culls what the head is looking at
    assert(
      gl_frustum.rCullBox(seenMins, seenMaxs) === true,
      "body frustum culls the box the head sees",
    );
  });

  assert(
    gl_frustum.rCullBoxViews(seenMins, seenMaxs, views, 1) === false,
    "eye frustum keeps the box the head sees",
  );
  assert(
    gl_frustum.rCullBoxViews(behindMins, behindMaxs, views, 1) === true,
    "eye frustum culls the box behind the head",
  );
  assert(
    gl_frustum.rCullBoxViews(aheadMins, aheadMaxs, views, 1) === true,
    "eye frustum culls the box the body faces",
  );
});

Deno.test("asymmetric eyes keep a box only one eye sees", () => {
  const origin = [0, 0, 0];
  // Each eye sees further to its own side: tan 1.2 outwards, 0.8 inwards,
  // with the eyes 1 unit either side of the head
  const views = [newPlanes(), newPlanes()];
  webxr.xrFrustumFromView(
    projection(-1.2, 0.8, -1, 1),
    eyeWorld([0, 0, 0], origin, -1),
    views[0],
  );
  webxr.xrFrustumFromView(
    projection(-0.8, 1.2, -1, 1),
    eyeWorld([0, 0, 0], origin, 1),
    views[1],
  );
  finalize(views[0]);
  finalize(views[1]);

  // Forward is +x and left is +y. At tan 1.0 to the left only the left eye sees it.
  const [leftMins, leftMaxs] = box(origin, [1, 1.0, 0], 400);
  assert(
    gl_frustum.rCullBoxViews(leftMins, leftMaxs, [views[1]], 1) === true,
    "right eye alone culls it",
  );
  assert(
    gl_frustum.rCullBoxViews(leftMins, leftMaxs, views, 2) === false,
    "both eyes keep it",
  );

  const [rightMins, rightMaxs] = box(origin, [1, -1.0, 0], 400);
  assert(
    gl_frustum.rCullBoxViews(rightMins, rightMaxs, [views[0]], 1) === true,
    "left eye alone culls it",
  );
  assert(
    gl_frustum.rCullBoxViews(rightMins, rightMaxs, views, 2) === false,
    "both eyes keep the right one",
  );

  // Beyond either eye's outer edge (tan 1.5)
  const [farMins, farMaxs] = box(origin, [1, 1.5, 0], 400);
  assert(
    gl_frustum.rCullBoxViews(farMins, farMaxs, views, 2) === true,
    "outside both eyes is culled",
  );

  // Up and down use rows 1 and 3
  const [upMins, upMaxs] = box(origin, [1, 0, 1.5], 400);
  assert(
    gl_frustum.rCullBoxViews(upMins, upMaxs, views, 2) === true,
    "above both eyes is culled",
  );
  const [fwdMins, fwdMaxs] = box(origin, [1, 0, 0.5], 400);
  assert(
    gl_frustum.rCullBoxViews(fwdMins, fwdMaxs, views, 2) === false,
    "in front is kept",
  );

  // With no views (no pose yet) nothing is culled
  assert(
    gl_frustum.rCullBoxViews(farMins, farMaxs, views, 0) === false,
    "no views culls nothing",
  );
});

// Fake WebXR renderer: xrInit with no scene needs only these
function makeFakeRenderer(cameras) {
  const listeners = {};
  return {
    xr: {
      enabled: false,
      setReferenceSpaceType() {},
      getController() {
        return { userData: {}, addEventListener() {} };
      },
      addEventListener(type, l) {
        (listeners[type] ||= []).push(l);
      },
      getCamera() {
        return { cameras };
      },
    },
    fire(type) {
      for (const l of listeners[type] || []) l({ type });
    },
  };
}

class FakeGroupRender {
  constructor() {
    this.parent = null;
    this.position = { set() {} };
    // Identity until the test poses the rig
    this.matrixWorld = {
      elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    };
  }
  add(o) {
    o.parent = this;
  }
}

Deno.test("R_SetupXRFrustum culls with the posed eyes in XR and with frustum[] outside it", () => {
  // Body at (64, 32, 0) faces +x. readHeadPose poses the rig
  // there; the headset turns 90° left in the rig's space.
  const origin = [64, 32, 0];
  // Head pose in the reference space (Three's axes: -z forward, y up):
  // 90° about +y, so -z (forward) turns to -x (left)
  const headLocal = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1];
  const cameras = [
    {
      matrix: { elements: headLocal },
      projectionMatrix: { elements: projection(-1, 1, -1, 1) },
    },
  ];
  const fake = makeFakeRenderer(cameras);

  webxr.xrSetTestOverrides({ renderer: fake, THREE });

  const [seenMins, seenMaxs] = box(origin, [0, 1, 0], 300); // +y: where the head looks
  const [aheadMins, aheadMaxs] = box(origin, [1, 0, 0], 300); // +x: where the body faces

  try {
    webxr.xrInit(null);

    withBodyView([0, 0, 0], origin, 90, 90, () => {
      // Not in a session: frustum[] (the body) decides
      gl_frustum.viewSetupXRFrusta(threeScene);
      assert(
        gl_frustum.rCullBox(seenMins, seenMaxs) === true,
        "outside XR the body frustum culls +y",
      );
      assert(
        gl_frustum.rCullBox(aheadMins, aheadMaxs) === false,
        "outside XR the body frustum keeps +x",
      );

      fake.fire("sessionstart");
      gl_frustum.viewSetupXRFrusta(threeScene);
      assert(
        gl_frustum.rCullBox(seenMins, seenMaxs) === false,
        "in XR the head keeps +y",
      );
      assert(
        gl_frustum.rCullBox(aheadMins, aheadMaxs) === true,
        "in XR the head culls +x",
      );

      // Before the first pose nothing is culled
      cameras.length = 0;
      gl_frustum.viewSetupXRFrusta(threeScene);
      assert(
        gl_frustum.rCullBox(aheadMins, aheadMaxs) === false,
        "no pose culls nothing",
      );

      fake.fire("sessionend");
      gl_frustum.viewSetupXRFrusta(threeScene);
      assert(
        gl_frustum.rCullBox(seenMins, seenMaxs) === true,
        "after XR the body frustum is back",
      );
    });
  } finally {
    if (webxr.isXRActive()) fake.fire("sessionend");
    gl_frustum.viewSetupXRFrusta(threeScene);
    webxr.xrSetTestOverrides();
  }
});

Deno.test("readHeadPose poses the rig by the body's yaw and roll, or by a program's base", () => {
  const view = threeTables.view;
  const fake = makeFakeRenderer([]);
  webxr.xrSetTestOverrides({ renderer: fake, THREE });
  const pose = (angles, origin, message) => {
    threeScene.readHeadPose(new Float32Array(32));
    const rig = webxr.getXRRig();
    const forward = new Float32Array(3), up = new Float32Array(3);
    angleVectors(angles, forward, new Float32Array(3), up);
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(rig.quaternion);
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(rig.quaternion);
    const at = rig.position.toArray();
    for (let j = 0; j < 3; j++) {
      assertAlmostEquals(f.getComponent(j), forward[j], 1e-6, message);
      assertAlmostEquals(u.getComponent(j), up[j], 1e-6, message);
      assertAlmostEquals(at[j], origin[j] / vidState.XR_SCALE, 1e-6, message);
    }
  };
  try {
    webxr.xrInit(null);
    fake.fire("sessionstart");
    withBodyView([25, 40, 10], [64, 32, 8], 90, 90, () => {
      pose([0, 40, 10], [64, 32, 8], "no pitch from the body");
      view.vrbaseknown = true;
      view.vrbaseangles.set([15, -60, 5]);
      view.vrbaseorigin.set([-32, 16, 4]);
      pose([15, -60, 5], [-32, 16, 4], "VF_VRBASEORIENTATION");
    });
  } finally {
    view.vrbaseknown = false;
    view.vrbaseangles.fill(0);
    view.vrbaseorigin.fill(0);
    if (webxr.isXRActive()) fake.fire("sessionend");
    webxr.xrSetTestOverrides();
  }
});

// Fake THREE for the HUD scene (records what was created; no GPU or WebGL
// context under Deno)
function makeHUDThree() {
  const meshes = [];
  class Group extends FakeGroupRender {
    constructor() {
      super();
      this.children = [];
      this.scale = { setScalar() {} };
    }
    add(o) {
      if (o.parent != null) o.parent.remove(o);
      this.children.push(o);
      o.parent = this;
    }
    remove(o) {
      this.children.splice(this.children.indexOf(o), 1);
      o.parent = null;
    }
  }
  class Scene extends Group {}
  class Matrix4 {
    makeScale(x, y, z) {
      this.scaled = [x, y, z];
      return this;
    }
    setPosition(x, y, z) {
      this.moved = [x, y, z];
      return this;
    }
  }
  class Mesh {
    constructor(_geometry, material) {
      this.material = material;
      this.visible = true;
      this.parent = null;
      meshes.push(this);
    }
  }
  class MeshBasicMaterial {
    constructor(params) {
      Object.assign(this, params);
      this.map = null;
      this.color = {
        setRGB(r, g, b, space) {
          this.rgb = [r, g, b, space];
        },
      };
    }
  }
  class PlaneGeometry {}
  return {
    THREE: {
      Group,
      Scene,
      Matrix4,
      Mesh,
      MeshBasicMaterial,
      PlaneGeometry,
      SRGBColorSpace: "srgb",
    },
    meshes,
  };
}

Deno.test("R_PolyBlend draws v_blend in XR, under the HUD, with its C gates", () => {
  const three = makeHUDThree();
  const fake = makeFakeRenderer([]);
  const renders = [];
  fake.render = (scene, camera) =>
    renders.push({ scene, camera, blendVisible: three.meshes[1].visible });
  webxr.xrSetTestOverrides({ renderer: fake, THREE: three.THREE });

  const savedBlend = Float32Array.from(threeTables.view.vBlend);
  const savedPolyblend = glquake.gl_polyblend.value;
  const camera = {};

  try {
    webxr.xrInit(new three.THREE.Group());

    // Outside a session nothing is drawn
    threeTables.view.vBlend.set([1, 0, 0, 0.5]);
    webxr.xrPolyBlend(threeTables.view.vBlend);
    webxr.xrRenderHUD(camera);
    assert(renders.length === 0, "no draw outside a session");

    fake.fire("sessionstart");
    const [hud, blend] = three.meshes;
    const hudScene = hud.parent;
    assert(
      hudScene.children[0] === blend && hudScene.children[1] === hud,
      "blend quad drawn before the HUD quad",
    );
    assert(
      blend.material.depthTest === false &&
        blend.material.transparent === true &&
        blend.material.toneMapped === false,
      "blend material as R_PolyBlend",
    );
    assert(blend.frustumCulled === false, "blend quad never culled");

    // No blend and no HUD upload yet: nothing to draw
    threeTables.view.vBlend[3] = 0;
    gl_rmain.rPolyBlend();
    webxr.xrRenderHUD(camera);
    assert(renders.length === 0, "no draw with v_blend[ 3 ] 0 and no HUD");

    // gl_polyblend 0 draws no blend
    threeTables.view.vBlend.set([1, 0.5, 0.25, 0.5]);
    glquake.gl_polyblend.value = 0;
    gl_rmain.rPolyBlend();
    webxr.xrRenderHUD(camera);
    assert(renders.length === 0, "no draw with gl_polyblend 0");

    // A blend draws even before the HUD's first upload
    glquake.gl_polyblend.value = 1;
    gl_rmain.rPolyBlend();
    assert(blend.visible === true, "blend shown");
    assert(
      blend.material.color.rgb.join() === "1,0.5,0.25,srgb",
      "blend colour, sRGB",
    );
    assert(blend.material.opacity === 0.5, "blend alpha");
    webxr.xrRenderHUD(camera);
    assert(
      renders.length === 1 && renders[0].scene === hudScene &&
        renders[0].camera === camera,
      "HUD scene drawn with the view camera",
    );
    assert(renders[0].blendVisible === true, "blend visible while drawn");
    assert(blend.visible === false, "blend lasts one frame");

    // The next frame without a blend draws nothing
    webxr.xrRenderHUD(camera);
    assert(renders.length === 1, "no draw once the blend is gone");

    // A new session re-adds both quads, blend first, hidden
    fake.fire("sessionend");
    assert(
      blend.parent === null && hud.parent === null,
      "quads removed with the session",
    );
    fake.fire("sessionstart");
    assert(
      hudScene.children[0] === blend && hudScene.children[1] === hud,
      "blend still first",
    );
    assert(blend.visible === false, "blend hidden at session start");
  } finally {
    if (webxr.isXRActive()) fake.fire("sessionend");
    threeTables.view.vBlend.set(savedBlend);
    glquake.gl_polyblend.value = savedPolyblend;
    webxr.xrSetTestOverrides();
  }
});

Deno.test("R_BeginView uses the head for r_origin and the view leaf only while presenting", () => {
  const listeners = {};
  const cameras = [];
  const fake = {
    xr: {
      enabled: false,
      setReferenceSpaceType() {},
      getController() {
        return { userData: {}, addEventListener() {} };
      },
      addEventListener(type, l) {
        (listeners[type] ||= []).push(l);
      },
      getCamera() {
        return { cameras };
      },
    },
  };
  const fire = (type) => {
    for (const l of listeners[type] || []) l({ type });
  };

  // One plane at x = 64 + S / 2: the body (x = 64) is behind it in an
  // empty leaf, the head (x = 64 + S) is in front of it in water.
  const WATER = 1, EMPTY = 2; // the leafs' numbers
  const worldmodel = makeBrushModel({
    root: {
      plane: { normal: [1, 0, 0], dist: 64 + S / 2 },
      children: [{ contents: -3 }, { contents: -1 }],
    },
    surfaces: [],
  });

  const savedModel = cl.worldmodel;
  const savedWorldEntity = frontState.rWorldEntity;
  const savedOrg = Float32Array.from(render.rRefdef.vieworg);
  const savedAngles = Float32Array.from(render.rRefdef.viewangles);

  webxr.xrSetTestOverrides({ renderer: fake, THREE });

  // renderer.beginView, then what renderView puts in the view record: the rig
  // is posed at the body, which faces +x
  const begin = () => {
    viewBegin(frontState, render.rRefdef.vieworg, cl);
    viewRecordRefdef(threeTables.view, render.rRefdef);
  };

  try {
    cl.worldmodel = worldmodel;
    TR_NewMap(); // the world entity viewBegin checks
    render.rRefdef.vieworg.set([64, 32, 0]);
    render.rRefdef.viewangles.set([0, 0, 0]);

    // Desktop: the body
    begin();
    assert(
      render.rOrigin[0] === 64 && render.rOrigin[1] === 32 &&
        render.rOrigin[2] === 0,
      "desktop r_origin is vieworg",
    );
    assert(
      frontState.rViewLeaf === EMPTY,
      "desktop view leaf is the body's",
    );

    webxr.xrInit(null);
    // Head one meter ahead of the reference-space origin (-z is forward)
    cameras.push({
      matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1, 1] },
      projectionMatrix: {
        elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -1, 0],
      },
    });

    fire("sessionstart");

    // Presenting but no pose yet: still the body
    begin();
    assert(render.rOrigin[0] === 64, "no pose yet: r_origin is vieworg");
    assert(frontState.rViewLeaf === EMPTY, "no pose yet: body leaf");

    // the rig is posed and the eyes are known
    gl_frustum.viewSetupXRFrusta(threeScene);

    // The next frame uses that head
    begin();
    assert(
      Math.abs(render.rOrigin[0] - (64 + S)) < 1e-3,
      `head x: ${render.rOrigin[0]}`,
    );
    assert(
      Math.abs(render.rOrigin[1] - 32) < 1e-3 &&
        Math.abs(render.rOrigin[2]) < 1e-3,
      "head y and z",
    );
    assert(frontState.rViewLeaf === WATER, "view leaf is the head's");

    // A teleport (view origin jump) drops the stale head for that frame
    render.rRefdef.vieworg.set([64 + 1000, 32, 0]);
    begin();
    assert(
      render.rOrigin[0] === 64 + 1000,
      "after a jump r_origin is vieworg",
    );
    gl_frustum.viewSetupXRFrusta(threeScene);
    begin();
    assert(
      Math.abs(render.rOrigin[0] - (1064 + S)) < 1e-3,
      "re-recorded head is used again",
    );

    // A new map does the same
    TR_NewMap();
    begin();
    assert(render.rOrigin[0] === 1064, "after R_NewMap r_origin is vieworg");
    render.rRefdef.vieworg.set([64, 32, 0]);

    // Session over: the body again, and no stale head next session
    fire("sessionend");
    begin();
    assert(render.rOrigin[0] === 64, "after the session r_origin is vieworg");
    assert(
      frontState.rViewLeaf === EMPTY,
      "after the session the body leaf",
    );
    fire("sessionstart");
    begin();
    assert(
      render.rOrigin[0] === 64,
      "a new session starts without the old head",
    );
  } finally {
    if (webxr.isXRActive()) fire("sessionend");
    cl.worldmodel = savedModel;
    frontState.rWorldEntity = savedWorldEntity;
    render.rRefdef.vieworg.set(savedOrg);
    render.rRefdef.viewangles.set(savedAngles);
    webxr.xrSetTestOverrides();
  }
});

// Sessions: controllers, reference space, the HUD quad and turning.
// Fake THREE objects (under Deno there is no GPU or WebGL context for the
// real renderer, and the tests only need to record what was created)
function makeSessionThree() {
  const created = { textures: [], meshes: [], scenes: [] };
  class Group {
    constructor() {
      this.children = [];
      this.parent = null;
      this.userData = {};
      this.position = {
        x: 0,
        y: 0,
        z: 0,
        set(x, y, z) {
          this.x = x;
          this.y = y;
          this.z = z;
        },
      };
      this.scale = {
        value: 1,
        setScalar(v) {
          this.value = v;
        },
      };
    }
    add(o) {
      this.children.push(o);
      o.parent = this;
    }
    remove(o) {
      this.children.splice(this.children.indexOf(o), 1);
      o.parent = null;
    }
  }
  class Matrix4 {
    makeScale(x, y, z) {
      this.scaled = [x, y, z];
      return this;
    }
    setPosition(x, y, z) {
      this.moved = [x, y, z];
      return this;
    }
    multiplyMatrices() {
      return this;
    }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.visible = true;
      this.parent = null;
      created.meshes.push(this);
    }
  }
  class MeshBasicMaterial {
    constructor(params) {
      Object.assign(this, params);
      this.map = null;
    }
  }
  class Scene extends Group {
    constructor() {
      super();
      created.scenes.push(this);
    }
  }
  class PlaneGeometry {}
  class CanvasTexture {
    constructor(image) {
      this.image = image;
      this.disposed = false;
      created.textures.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }
  return {
    THREE: {
      Group,
      Scene,
      Matrix4,
      Mesh,
      MeshBasicMaterial,
      PlaneGeometry,
      CanvasTexture,
      SRGBColorSpace: "srgb",
      LinearFilter: 1006,
    },
    created,
  };
}

function makeFakeController(name) {
  const listeners = {};
  return {
    name,
    userData: {},
    addEventListener(type, l) {
      (listeners[type] ||= []).push(l);
    },
    dispatch(type, data) {
      for (const l of listeners[type] || []) l({ type, data });
    },
    getWorldPosition(out) {
      out.from = name;
    },
    getWorldQuaternion(out) {
      out.from = name;
    },
  };
}

function makeSessionRenderer() {
  const listeners = {};
  const controllers = [
    makeFakeController("slot0"),
    makeFakeController("slot1"),
  ];
  const fire = (type) => {
    for (const l of listeners[type] || []) l({ type });
  };
  const xr = {
    enabled: false,
    referenceSpaceTypes: [],
    session: null,
    setReferenceSpaceType(t) {
      this.referenceSpaceTypes.push(t);
    },
    getController(i) {
      return controllers[i];
    },
    addEventListener(type, l) {
      (listeners[type] ||= []).push(l);
    },
    getSession() {
      return this.session;
    },
    getCamera() {
      return { matrixWorld: {} };
    },
    setSession(session) {
      this.session = session;
      fire("sessionstart");
      return Promise.resolve();
    },
  };
  const renderer = {
    xr,
    initialized: 0,
    renders: [],
    initTexture() {
      this.initialized++;
    },
    render(scene, camera) {
      this.renders.push({ scene, camera });
    },
  };
  return { renderer, controllers, fire };
}

// Runs fn with fake renderer/THREE (and navigator.xr), then ends any session and restores everything
async function withFakeXR(fn, navigatorXR) {
  const fakeThree = makeSessionThree();
  const fake = makeSessionRenderer();
  const scene = new fakeThree.THREE.Group();
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: navigatorXR ? { xr: navigatorXR } : {},
  });
  webxr.xrSetTestOverrides({
    renderer: fake.renderer,
    THREE: fakeThree.THREE,
  });

  try {
    await fn({ fake, scene, three: fakeThree });
  } finally {
    if (webxr.isXRActive()) fake.fire("sessionend");
    webxr.xrSetTestOverrides();
    if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
    else delete globalThis.navigator;
  }
}

Deno.test("XR handedness decides the aim controller, not the slot order", async () => {
  await withFakeXR(({ fake, scene }) => {
    webxr.xrInit(scene);
    fake.fire("sessionstart");

    const pos = {};
    const quat = {};
    assertEqual(
      webxr.xrGetControllerWorldPose(pos, quat),
      false,
      "no controller connected",
    );

    // Left hand sits in slot 1, right hand in slot 0
    fake.controllers[1].dispatch("connected", { handedness: "left" });
    assertEqual(
      webxr.xrGetControllerWorldPose(pos, quat),
      true,
      "a lone left controller aims",
    );
    assertEqual(pos.from, "slot1", "lone left controller");

    fake.controllers[0].dispatch("connected", { handedness: "right" });
    webxr.xrGetControllerWorldPose(pos, quat);
    assertEqual(pos.from, "slot0", "the right hand wins whatever its slot");
    assertEqual(quat.from, "slot0", "quaternion from the same controller");

    fake.controllers[0].dispatch("disconnected");
    webxr.xrGetControllerWorldPose(pos, quat);
    assertEqual(pos.from, "slot1", "falls back to the remaining controller");

    fake.controllers[1].dispatch("connected", null);
    assertEqual(
      webxr.xrGetControllerWorldPose(pos, quat),
      true,
      "connected without data still aims",
    );
    fake.controllers[1].dispatch("disconnected");
    assertEqual(webxr.xrGetControllerWorldPose(pos, quat), false, "both gone");
  });
});

Deno.test("XR session uses local-floor, falling back to local", async () => {
  for (const floorGranted of [true, false]) {
    let offers = 0;
    const session = {
      requestReferenceSpace(type) {
        if (type === "local-floor" && !floorGranted) {
          return Promise.reject(new Error("unsupported"));
        }
        return Promise.resolve({});
      },
      end() {
        return Promise.resolve();
      },
    };
    let init = null;

    await withFakeXR(async ({ fake, scene }) => {
      webxr.xrInit(scene);
      await flush();
      assertEqual(offers, 1, "session offered");
      assertEqual(init.requiredFeatures.join(), "local", "local is required");
      assertEqual(
        init.optionalFeatures.join(),
        "local-floor",
        "local-floor is optional",
      );

      const types = fake.renderer.xr.referenceSpaceTypes;
      assertEqual(
        types[types.length - 1],
        floorGranted ? "local-floor" : "local",
        "reference space type",
      );
      assertEqual(webxr.isXRActive(), true, "session started");

      const offset = webxr.getXRRig().children[0];
      const expectedY = floorGranted ? -46 / vidState.XR_SCALE : 0;
      assertEqual(
        Math.abs(offset.position.y - expectedY) < 1e-9,
        true,
        "rig lowered to the floor only with local-floor",
      );
      assertEqual(
        scene.scale.value,
        1 / vidState.XR_SCALE,
        "scene scaled to meters",
      );
    }, {
      // Only the first offer is accepted: the re-offer after the closing
      // sessionend must not start a session in the next iteration
      offerSession(_mode, i) {
        offers++;
        init = i;
        return offers === 1 ? Promise.resolve(session) : new Promise(() => {});
      },
    });
  }
});

Deno.test("HUD quad shows the render side's target, swapped when it changes, and is released with the session", async () => {
  let ended = 0;
  let offers = 0;

  await withFakeXR(({ fake, scene, three }) => {
    // What the 2D pass offers while a session presents: its target's texture
    const first = { name: "target 1" };
    const source = { texture: first, width: 640, height: 480 };
    webxr.xrSetTestOverrides({
      renderer: fake.renderer,
      THREE: three.THREE,
      hud: source,
    });
    webxr.xrSetSessionEndCallback(() => {
      ended++;
    });
    webxr.xrInit(scene);
    const hud = () =>
      three.created.meshes.find((c) => c.parent != null && c.material != null);
    const camera = {};

    // Not in a session: nothing happens
    webxr.xrUpdateHUD();
    webxr.xrRenderHUD(camera);
    assertEqual(
      fake.renderer.renders.length,
      0,
      "no HUD render outside a session",
    );

    fake.fire("sessionstart");
    assertEqual(hud() != null, true, "quad added");
    assertEqual(hud().parent, three.created.scenes[0], "quad in its own scene");
    assertEqual(
      scene.children.includes(hud()),
      false,
      "quad not in the world scene",
    );
    assertEqual(hud().visible, false, "hidden until the layer is there");
    webxr.xrRenderHUD(camera);
    assertEqual(
      fake.renderer.renders.length,
      0,
      "nothing to draw before the layer",
    );

    // The 2D pass has drawn nothing yet
    source.width = 0;
    webxr.xrUpdateHUD();
    assertEqual(hud().visible, false, "no layer, no quad");
    source.width = 640;

    webxr.xrUpdateHUD();
    assertEqual(hud().visible, true, "visible with the layer");
    assertEqual(hud().material.map, first, "target on the material");
    assertEqual(
      hud().material.needsUpdate,
      true,
      "the first map recompiles the material",
    );
    assertEqual(
      three.created.textures.length,
      0,
      "the quad makes no texture of its own",
    );

    webxr.xrRenderHUD(camera);
    assertEqual(fake.renderer.renders.length, 1, "HUD rendered");
    assertEqual(
      fake.renderer.renders[0].scene,
      three.created.scenes[0],
      "HUD scene rendered",
    );
    assertEqual(
      fake.renderer.renders[0].camera,
      camera,
      "with the view camera",
    );

    // The same target every frame changes nothing
    hud().material.needsUpdate = false;
    webxr.xrUpdateHUD();
    assertEqual(
      hud().material.needsUpdate,
      false,
      "the same target needs no recompile",
    );

    // A new size brings a new target: the quad follows it
    const second = { name: "target 2" };
    source.texture = second;
    source.width = 1280;
    source.height = 720;
    webxr.xrUpdateHUD();
    assertEqual(hud().material.map, second, "new target shown");

    const quad = hud();
    fake.fire("sessionend");
    assertEqual(hud(), undefined, "quad removed");
    assertEqual(ended, 1, "session end callback called");
    assertEqual(scene.scale.value, 1, "scene scale restored");
    assertEqual(webxr.isXRActive(), false, "inactive");

    quad.material.needsUpdate = false;
    webxr.xrUpdateHUD();
    assertEqual(quad.material.needsUpdate, false, "nothing after the session");

    // A new session finds the target again
    fake.fire("sessionstart");
    assertEqual(hud(), quad, "same quad shown again");
    webxr.xrUpdateHUD();
    assertEqual(
      quad.material.needsUpdate,
      true,
      "a new session sets the map again",
    );
    fake.fire("sessionend");
    webxr.xrSetSessionEndCallback(null);
  }, {
    offerSession() {
      offers++;
      return new Promise(() => {});
    },
  });

  assertEqual(
    offers,
    3,
    "a new session is offered at init and again after each session",
  );
});

Deno.test("XR snap turn needs the stick back near centre; smooth turn follows xr_turnspeed", async () => {
  await withFakeXR(({ fake, scene }) => {
    webxr.xrInit(scene);
    fake.fire("sessionstart");

    withInputDom(input, () => {
      keyState.keyDest = keyCodes.key_game;
      const xr = webxr.xrInput;
      const move = () =>
        input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      const yaw = () => cl.viewangles[1];
      const savedYaw = yaw();
      const savedFrametime = hostTiming.hostFrametime;
      cl.viewangles[1] = 0;

      try {
        cvarModule.cvarSet("xr_snapturn", "45");
        xr.lookX = 0;
        move();
        xr.lookX = 0.8;
        move();
        assertEqual(yaw(), -45, "first push snaps right");
        move();
        assertEqual(yaw(), -45, "held stick does not repeat");
        xr.lookX = 0.5;
        move();
        xr.lookX = 0.8;
        move();
        assertEqual(yaw(), -45, "mid-range stick does not re-arm");
        xr.lookX = 0.2;
        move();
        xr.lookX = -0.8;
        move();
        assertEqual(yaw(), 0, "below 0.3 re-arms; left push snaps back");
        xr.lookX = 0;
        move(); // re-arm, so only the threshold stops the next push
        xr.lookX = 0.7;
        move();
        assertEqual(yaw(), 0, "exactly 0.7 does not trigger");

        // Smooth turn: 280 deg/s by default
        cvarModule.cvarSet("xr_snapturn", "0");
        hostTiming.hostFrametime = 0.01;
        xr.lookX = 1;
        cl.viewangles[1] = 0;
        move();
        assertEqual(
          Math.abs(yaw() + 2.8) < 1e-5,
          true,
          "default turn rate 280 deg/s",
        );

        cvarModule.cvarSet("xr_turnspeed", "100");
        cl.viewangles[1] = 0;
        move();
        assertEqual(Math.abs(yaw() + 1) < 1e-5, true, "xr_turnspeed 100");

        xr.lookX = 0.1;
        cl.viewangles[1] = 0;
        move();
        assertEqual(yaw(), 0, "inside the deadzone");
      } finally {
        cvarModule.cvarSet("xr_snapturn", "0");
        cvarModule.cvarSet("xr_turnspeed", "280");
        hostTiming.hostFrametime = savedFrametime;
        cl.viewangles[1] = savedYaw;
        xr.lookX = 0;
      }
    });
  });
});

Deno.test("an XR button held as the states are cleared is let go, then does nothing until it is pressed again", async () => {
  await withFakeXR(({ fake, scene }) => {
    webxr.xrInit(scene);
    fake.fire("sessionstart");
    const controller = (handedness) => ({
      handedness,
      gamepad: {
        axes: [0, 0, 0, 0],
        buttons: Array.from(
          { length: 6 },
          () => ({ pressed: false, value: 0 }),
        ),
      },
    });
    const left = controller("left");
    const right = controller("right");
    fake.renderer.xr.session = { inputSources: [left, right] };
    const hold = ({ gamepad }, index, isDown) =>
      gamepad.buttons[index] = { pressed: isDown, value: isDown ? 1 : 0 };

    withInputDom(input, () => {
      const { keyEvent, cbufAddText } = inWebPort;
      const savedYaw = cl.viewangles[1];
      const sent = [];
      const frame = () => {
        sent.length = 0;
        input.inCommands();
        return sent.join(" ");
      };
      const { K_ENTER, K_ESCAPE, K_MOUSE1, K_SPACE, K_UPARROW } = keyCodes;
      const { key_game, key_menu } = keyCodes;
      // what each sends as it goes down, and what lets go of it ("" for a
      // command that has no release)
      const cases = [
        ["right trigger", key_game, right, 0, "+" + K_MOUSE1, "-" + K_MOUSE1],
        ["left trigger", key_game, left, 0, "+" + K_SPACE, "-" + K_SPACE],
        ["A", key_game, right, 4, "+" + K_SPACE, "-" + K_SPACE],
        ["B", key_game, right, 5, "impulse 10\n", ""],
        ["X", key_game, left, 4, "impulse 12\n", ""],
        ["Y", key_game, left, 5, "+" + K_ESCAPE, "-" + K_ESCAPE],
        ["left grip", key_game, left, 1, "+use\n", "-use\n"],
        ["right grip", key_game, right, 1, "+use\n", "-use\n"],
        ["A in a menu", key_menu, right, 4, "+" + K_ENTER, "-" + K_ENTER],
      ];
      try {
        inWebPort.keyEvent = (key, down) => sent.push((down ? "+" : "-") + key);
        inWebPort.cbufAddText = (text) => sent.push(text);
        for (const [name, dest, source, index, down, up] of cases) {
          keyState.keyDest = dest;
          hold(source, index, true);
          assertEqual(frame(), down, name + ": pressed");

          sent.length = 0;
          inClearAllStates();
          if (up !== "") {
            assertEqual(sent.includes(up), true, name + ": let go");
          }
          assertEqual(frame(), "", name + ": still held");
          inClearAllStates();
          assertEqual(frame(), "", name + ": after a second clear");
          hold(source, index, false);
          assertEqual(frame(), "", name + ": released");

          hold(source, index, true);
          assertEqual(frame(), down, name + ": the next press");
          hold(source, index, false);
          assertEqual(frame(), up, name + ": its release");
        }

        // a stick pushed in a menu, then a snap turn in game
        keyState.keyDest = key_menu;
        left.gamepad.axes[3] = -1;
        assertEqual(frame(), "+" + K_UPARROW, "stick up");
        inClearAllStates();
        assertEqual(frame(), "", "stick still up");
        left.gamepad.axes[3] = 0;
        assertEqual(frame(), "", "stick let go");

        keyState.keyDest = key_game;
        cvarModule.cvarSet("xr_snapturn", "45");
        cl.viewangles[1] = 0;
        right.gamepad.axes[2] = 1;
        const turn = () => {
          input.inCommands();
          input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
          return cl.viewangles[1];
        };
        assertEqual(turn(), -45, "snaps");
        inClearAllStates();
        assertEqual(turn(), -45, "a held stick doesn't snap again");
      } finally {
        inWebPort.keyEvent = keyEvent;
        inWebPort.cbufAddText = cbufAddText;
        cvarModule.cvarSet("xr_snapturn", "0");
        cl.viewangles[1] = savedYaw;
        keyState.keyDest = key_game;
      }
    });
  });
});

Deno.test("webxr: a live session ends, and the replaced renderer's manager is set up", async () => {
  const old = fakeRenderer();
  const session = fakeSession();
  session.end = () => {
    session.ended = true;
    old.xr.endSession();
    return Promise.resolve();
  };
  old.xr.getSession = () => session;

  const next = fakeRenderer();
  const slots = [];
  next.xr.getController = (i) => {
    slots.push(i);
    return { userData: {}, addEventListener() {} };
  };

  const oldLog = console.log;
  console.log = () => {};
  try {
    webxr.xrSetTestOverrides({
      renderer: old,
      THREE: { Group: FakeGroup },
    });
    webxr.xrInit(null);
    assertEqual(webxr.xrEndSession(), null, "no session to end");

    await old.xr.setSession(session);
    await webxr.xrEndSession();
    assert(session.ended, "the session is ended");
    assert(webxr.isXRActive() === false, "XR state is reset");

    webxr.xrSetTestOverrides({
      renderer: next,
      THREE: { Group: FakeGroup },
    });
    webxr.xrRendererReplaced();
    assert(next.xr.enabled === true, "XR enabled on the new renderer");
    assertEqual(slots.join(), "0,1", "its controllers");
    await next.xr.setSession(fakeSession());
    assert(webxr.isXRActive() === true, "its sessions are heard");
    next.xr.endSession();
  } finally {
    console.log = oldLog;
    webxr.xrSetTestOverrides();
  }
});
