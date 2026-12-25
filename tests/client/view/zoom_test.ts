// Zoom (Ironwail gl_screen.c SCR_UpdateZoom: +zoom, -zoom, togglezoom,
// zoom_fov, zoom_speed) and freelook (Ironwail cl_input.c, in_sdl.c
// IN_MouseMove, view.c V_DriftPitch).

import { assertEqual, assertNear } from "../../support/assert.ts";
import { withInputDom } from "../../support/fake_input_dom.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { fingers } from "../../support/touch_input.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const { hostState } = await import("../../../src/host/host_state.ts");
const { hostTiming } = await import("../../../src/sim/frame_clock.ts");
const { keyState } = await import("../../../src/console/keys/key_state.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cvar = await import("../../../src/console/cvar.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
await import("../../../src/host/startup.ts");
const cl_main = await import("../../../src/client/connection.ts");
const cl_input = await import("../../../src/client/input.ts");
const { scrCalcRefdef, scrUpdateZoom } = await import(
  "../../../src/ui/screen/view_size.ts"
);
const { scrInit, scrUpdateScreen } = await import(
  "../../../src/ui/screen/screen.ts"
);
const view = await import("../../../src/client/view/view.ts");
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");
const { rRefdef } = await import("../../../src/render/frontend/refdef.ts");
const input = await import("../../../src/platform/browser/web_input.ts");
const touch = await import("../../../src/platform/browser/touch/touch.ts");
const { PITCH, YAW } = await import("../../../src/sim/limits.ts");
const console_ = await import("../../../src/console/console.ts");
const { wireInput } = await import("../../../src/wire/client.ts");
wireInput(null);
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
await import("../../support/client_calls.ts");
vidXRInstall(webxrDriver);

const { cl, cls } = client;

stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts reads it
cmd.cbufInit();
cmd.cmdInit();
cl_main.clInit();
scrInit();

function exec(text: string) {
  cmd.cbufAddText(text + "\n");
  cmd.cbufExecute();
}

// Restores the cvars, zoom, view and look state a test changes
function withState(fn: () => void) {
  const names = [
    "fov",
    "zoom_fov",
    "zoom_speed",
    "freelook",
    "lookspring",
    "lookstrafe",
    "viewsize",
  ];
  const cvars = names.map((n) => [n, cvar.cvarVariableString(n)]);
  const saved = {
    zoom: cl.zoom,
    zoomdir: cl.zoomdir,
    time: cl.time,
    oldtime: cl.oldtime,
    mtime: Array.from(cl.mtime),
    nodrift: cl.nodrift,
    laststop: cl.laststop,
    driftmove: cl.driftmove,
    onground: cl.onground,
    cmd: cl.cmd,
    angles: Array.from(cl.viewangles),
    state: cls.state,
    signon: cls.signon,
    mlook: cl_input.inMlook.state,
    down: Array.from(cl_input.inMlook.down),
    frametime: hostTiming.hostFrametime,
    dest: keyState.keyDest,
  };
  try {
    cl.zoom = 0;
    cl.zoomdir = 0;
    fn();
  } finally {
    for (const [n, v] of cvars) cvar.cvarSet(n, v);
    cl.zoom = saved.zoom;
    cl.zoomdir = saved.zoomdir;
    cl.time = saved.time;
    cl.oldtime = saved.oldtime;
    cl.mtime.set(saved.mtime);
    cl.nodrift = saved.nodrift;
    cl.laststop = saved.laststop;
    cl.driftmove = saved.driftmove;
    cl.onground = saved.onground;
    cl.cmd = saved.cmd;
    cl.viewangles.set(saved.angles);
    cls.state = saved.state;
    cls.signon = saved.signon;
    cl_input.inMlook.state = saved.mlook;
    cl_input.inMlook.down.set(saved.down);
    hostTiming.hostFrametime = saved.frametime;
    keyState.keyDest = saved.dest;
  }
}

// One client frame's worth of zoom, then the refdef
function step(dt: number) {
  cl.oldtime = cl.time;
  cl.time += dt;
  scrUpdateZoom();
  scrCalcRefdef();
}

// The fov cvar value the refdef was built from: scrCalcRefdef keeps
// fovY = CalcFov( fov, 4, 3 )
function baseFov() {
  return 2 * Math.atan(Math.tan(rRefdef.fovY * Math.PI / 360) * 4 / 3) *
    180 / Math.PI;
}

Deno.test("zoom cvars and commands have Ironwail's names and defaults", () => {
  for (
    const [name, value] of [["zoom_fov", "30"], ["zoom_speed", "8"], [
      "freelook",
      "1",
    ]]
  ) {
    const v = cvar.cvarFindVar(name);
    if (v === null) throw new Error(`${name} is not registered`);
    assertEqual(v.string, value, `${name} default`);
    assertEqual(v.archive, true, `${name} archived`);
  }
  for (const name of ["togglezoom", "+zoom", "-zoom"]) {
    assertEqual(cmd.cmdExists(name), true, name);
  }
});

Deno.test("+zoom ramps to zoom_fov at zoom_speed and -zoom returns", () => {
  withState(() => {
    cvar.cvarSet("fov", "90");
    step(0);
    assertNear(baseFov(), 90, 1e-4, "unzoomed");

    exec("+zoom");
    step(1 / 16); // zoom_speed 8: halfway, and smoothstep(0.5) is 0.5
    assertEqual(cl.zoom, 0.5, "halfway");
    assertNear(baseFov(), 60, 1e-4, "halfway fov");
    step(1 / 32);
    // smoothstep(0.75) = 0.84375
    assertNear(baseFov(), 90 - 60 * 0.84375, 1e-4, "eased fov");
    step(1);
    assertEqual(cl.zoom, 1, "stops at 1");
    assertEqual(cl.zoomdir, 0, "ramp over");
    assertNear(baseFov(), 30, 1e-4, "zoom_fov");

    exec("-zoom");
    step(1 / 16);
    assertNear(baseFov(), 60, 1e-4, "on the way back");
    step(1);
    assertEqual(cl.zoom, 0, "stops at 0");
    assertNear(baseFov(), 90, 1e-4, "back to fov");
  });
});

Deno.test("togglezoom reverses, and zoom_speed 0 is instant", () => {
  withState(() => {
    exec("togglezoom");
    step(1 / 16);
    assertEqual(cl.zoom, 0.5, "in");
    exec("togglezoom"); // mid-ramp: back
    step(1 / 32);
    assertEqual(cl.zoom, 0.25, "reversed");
    step(1);
    exec("togglezoom"); // at rest unzoomed: in
    cvar.cvarSet("zoom_speed", "0");
    step(0.001);
    assertEqual(cl.zoom, 1, "instant");
    exec("togglezoom"); // at rest zoomed: out
    step(0.001);
    assertEqual(cl.zoom, 0, "instant out");
  });
});

Deno.test("the zoomed view follows fov and zoom_fov, and zoom_fov is bounded", () => {
  withState(() => {
    cvar.cvarSet("fov", "110");
    exec("+zoom");
    step(1 / 16);
    assertNear(baseFov(), 70, 1e-4, "halfway between 110 and 30");
    cvar.cvarSet("fov", "100");
    step(0);
    assertNear(baseFov(), 65, 1e-4, "fov changed mid-zoom");
    step(1);
    cvar.cvarSet("zoom_fov", "50");
    step(0);
    assertNear(baseFov(), 50, 1e-4, "zoom_fov");
    cvar.cvarSet("zoom_fov", "5");
    step(0);
    assertEqual(cvar.cvarVariableString("zoom_fov"), "10", "lower bound");
    cvar.cvarSet("zoom_fov", "200");
    step(0);
    assertEqual(cvar.cvarVariableString("zoom_fov"), "170", "upper bound");
  });
});

Deno.test("CL_RelinkEntities advances the zoom and CL_ClearState drops it", () => {
  withState(() => {
    exec("+zoom");
    // equal message times: clLerpPoint sets cl.time = cl.mtime[0]
    cl.oldtime = 1;
    cl.mtime[0] = cl.mtime[1] = 1 + 1 / 16;
    cl_main.clRelinkEntities();
    assertEqual(cl.zoom, 0.5, "advanced by cl.time - cl.oldtime");

    cl_main.clClearState();
    assertEqual(cl.zoom, 0, "zoom cleared");
    assertEqual(cl.zoomdir, 0, "zoomdir cleared");
  });
});

// A desktop with a mouse, pointer locked; fn( body ) with the game focused
/** What the tests use of the fake page (fake_input_dom.ts) */
type FakeElement = HTMLElement & {
  fire(type: string, event: object): void;
};
interface FakePage {
  document: {
    pointerLockElement: Element | null;
    fire(type: string, event: object): void;
  };
  body: FakeElement;
}

function withPointerLock(fn: (body: FakeElement) => void) {
  withInputDom(input, ({ document, body }: FakePage) => {
    try {
      keyState.keyDest = keyCodes.key_game;
      document.pointerLockElement = body;
      document.fire("pointerlockchange", {});
      fn(body);
    } finally {
      document.pointerLockElement = null;
    }
  });
  cmd.cbufExecute();
}

// Moves the mouse by 10, 10 and runs inMove from level, facing yaw 90
function moveMouse(body: FakeElement) {
  body.fire("mousemove", { movementX: 10, movementY: 10, preventDefault() {} });
  cl.viewangles[PITCH] = 0;
  cl.viewangles[YAW] = 90;
  const move = { forwardmove: 0, sidemove: 0, upmove: 0 };
  input.inMove(move);
  return {
    pitch: cl.viewangles[PITCH],
    yaw: cl.viewangles[YAW] - 90,
    ...move,
  };
}

// 10 counts * sensitivity 3 * m_yaw / m_pitch 0.022
const TURN = 0.66;

Deno.test("freelook 1 looks with the mouse without +mlook, freelook 0 doesn't", () => {
  withState(() => {
    cl_input.inMlook.state = 0;
    withPointerLock((body) => {
      cvar.cvarSet("freelook", "1");
      let r = moveMouse(body);
      assertNear(r.pitch, TURN, 1e-4, "freelook 1 pitches");
      assertNear(r.yaw, -TURN, 1e-4, "freelook 1 turns");
      assertEqual(r.forwardmove, 0, "freelook 1 doesn't walk");

      cvar.cvarSet("freelook", "0");
      r = moveMouse(body);
      assertEqual(r.pitch, 0, "freelook 0 doesn't pitch");
      assertNear(r.yaw, -TURN, 1e-4, "freelook 0 still turns");
      assertNear(r.forwardmove, -30, 1e-4, "freelook 0 walks (m_forward)");

      exec("+mlook");
      r = moveMouse(body);
      assertNear(r.pitch, TURN, 1e-4, "+mlook pitches with freelook 0");
      exec("-mlook");
      r = moveMouse(body);
      assertEqual(r.pitch, 0, "-mlook stops it");

      // lookstrafe strafes only while looking
      cvar.cvarSet("lookstrafe", "1");
      assertEqual(moveMouse(body).sidemove, 0, "lookstrafe, no look");
      cvar.cvarSet("freelook", "1");
      r = moveMouse(body);
      assertEqual(r.yaw, 0, "lookstrafe with freelook doesn't turn");
      assertNear(r.sidemove, 24, 1e-4, "lookstrafe with freelook (m_side)");
    });
  });
});

Deno.test("+strafe in noclip moves up and down with mouse Y", () => {
  const { noclipAnglehack } = hostState;
  withState(() => {
    cl_input.inMlook.state = 0;
    cvar.cvarSet("freelook", "0");
    withPointerLock((body) => {
      exec("+strafe");
      try {
        hostState.noclipAnglehack = true;
        let r = moveMouse(body);
        assertNear(r.upmove, -30, 1e-4, "noclip climbs and dives");
        assertEqual(r.forwardmove, 0, "noclip doesn't walk");
        hostState.noclipAnglehack = false;
        r = moveMouse(body);
        assertEqual(r.upmove, 0, "walking doesn't climb");
        assertNear(r.forwardmove, -30, 1e-4, "walking walks");
      } finally {
        exec("-strafe");
        hostState.noclipAnglehack = noclipAnglehack;
      }
    });
  });
});

Deno.test("CL_AccumulateCmd turns the view between ticks only with mouse look", () => {
  withState(() => {
    cls.state = client_host.ca_connected;
    cls.signon = client_host.SIGNONS;
    cl_input.inMlook.state = 0;
    cvar.cvarSet("freelook", "1");
    assertEqual(cl_input.clAccumulateCmd(), true, "freelook 1");
    cvar.cvarSet("freelook", "0");
    assertEqual(cl_input.clAccumulateCmd(), false, "freelook 0");
  });
});

Deno.test("mouse sensitivity scales with the zoomed fov (IN_FovScale)", () => {
  withState(() => {
    cvar.cvarSet("fov", "90");
    cvar.cvarSet("freelook", "1");
    withPointerLock((body) => {
      cl.zoom = 1;
      const scale = Math.tan(15 * Math.PI / 180); // tan(30/2) / tan(90/2)
      const r = moveMouse(body);
      assertNear(r.pitch, TURN * scale, 1e-4, "pitch");
      assertNear(r.yaw, -TURN * scale, 1e-4, "yaw");
    });
  });
});

Deno.test("pitch drift stops only when the mouse moves", () => {
  withState(() => {
    cvar.cvarSet("freelook", "1");
    withPointerLock((body) => {
      cl.time = 5;
      cl.nodrift = false;
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(cl.nodrift, false, "a still mouse leaves the drift");
      moveMouse(body);
      assertEqual(cl.nodrift, true, "motion stops it");
    });
  });
});

Deno.test("releasing +mlook springs the view only without freelook", () => {
  withState(() => {
    cvar.cvarSet("lookspring", "1");
    cl.time = 5;
    for (const [freelook, drifting] of [["1", false], ["0", true]] as const) {
      cvar.cvarSet("freelook", freelook);
      cl.nodrift = true;
      cl.laststop = 0;
      exec("+mlook");
      exec("-mlook");
      assertEqual(!cl.nodrift, drifting, "freelook " + freelook);
    }
  });
});

Deno.test("running recentres the view only with lookspring (V_DriftPitch)", () => {
  withState(() => {
    const viewentity = cl.viewentity;
    const vieworg = Float32Array.from(rRefdef.vieworg);
    const refangles = Float32Array.from(rRefdef.viewangles);
    try {
      cl.viewentity = 1;
      for (
        const [lookspring, drifting] of [["0", false], ["1", true]] as const
      ) {
        cvar.cvarSet("lookspring", lookspring);
        cl.onground = true;
        cl.nodrift = true;
        cl.driftmove = 0;
        cl.laststop = 0;
        cl.time = 5;
        cl.cmd = { ...cl.cmd, forwardmove: 400 };
        hostTiming.hostFrametime = 1; // past v_centermove
        view.vCalcRefdef();
        assertEqual(!cl.nodrift, drifting, "lookspring " + lookspring);
      }
    } finally {
      cl.viewentity = viewentity;
      rRefdef.vieworg.set(vieworg);
      rRefdef.viewangles.set(refangles);
    }
  });
});

Deno.test("gamepad look works with freelook 0 and isn't scaled by zoom", () => {
  const pad = {
    index: 0,
    connected: true,
    axes: [0, 0, 0, 1], // right stick fully down
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  };
  const had = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
  Object.defineProperty(navigator, "getGamepads", {
    value: () => [pad],
    configurable: true,
  });
  try {
    withState(() => {
      cvar.cvarSet("freelook", "0");
      cl_input.inMlook.state = 0;
      keyState.keyDest = keyCodes.key_game;
      hostTiming.hostFrametime = 0.1;
      const pitch = () => {
        cl.viewangles[PITCH] = 0;
        input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
        return cl.viewangles[PITCH];
      };
      const unzoomed = pitch();
      if (!(unzoomed > 0)) throw new Error(`stick did not look: ${unzoomed}`);
      cl.zoom = 1;
      assertNear(pitch(), unzoomed, 1e-4, "same speed zoomed");
    });
  } finally {
    if (had) Object.defineProperty(navigator, "getGamepads", had);
    else Reflect.deleteProperty(navigator, "getGamepads");
  }
});

Deno.test("touch drag looks with freelook 0, slower while zoomed", () => {
  withState(() => {
    cvar.cvarSet("fov", "90");
    cvar.cvarSet("freelook", "0");
    cl_input.inMlook.state = 0;
    withPointerLock((body) => {
      touch.touchInit(body);
      touch.touchEnable();
      try {
        const touched = fingers(body);
        let id = 0;
        const drag = () => {
          id++;
          touch.touchGetLookDelta();
          // on the look area, right of the stick's side
          touched.down(id, 400, 100, { timeStamp: 1000 * id + 300 });
          touched.move(id, 420, 100, { timeStamp: 1000 * id + 320 });
          touched.up(id);
          cl.viewangles[YAW] = 90;
          input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
          return cl.viewangles[YAW] - 90;
        };
        const unzoomed = drag();
        if (!(unzoomed < 0)) throw new Error(`drag did not look: ${unzoomed}`);
        cl.zoom = 1;
        assertNear(
          drag(),
          unzoomed * Math.tan(15 * Math.PI / 180),
          1e-4,
          "scaled like the mouse",
        );
      } finally {
        touch.touchDisable();
      }
    });
  });
});

Deno.test("SCR_UpdateScreen picks up a zoom change with no ramp running", () => {
  withState(() => {
    console_.conInit();
    const warn = console.warn;
    console.warn = () => {};
    // The refdef is recalculated before any drawing; the 2D layer after it
    // wants a wad
    const frame = () => {
      try {
        scrUpdateScreen();
      } catch (_e) {
        // only the refdef matters
      }
    };
    try {
      cvar.cvarSet("fov", "90");
      cl.zoom = 1; // held, ramp over
      frame();
      assertNear(baseFov(), 30, 1e-4, "zoomed");
      cvar.cvarSet("zoom_fov", "50");
      frame();
      assertNear(baseFov(), 50, 1e-4, "new zoom_fov");
      cl.zoom = 0; // clClearState
      frame();
      assertNear(baseFov(), 90, 1e-4, "dropped");
    } finally {
      console.warn = warn;
    }
  });
});

Deno.test("fov is saved in config.cfg, as in Ironwail", () => {
  assertEqual(cvar.cvarFindVar("fov")?.archive, true);
});
