// Zoom (Ironwail gl_screen.c SCR_UpdateZoom: +zoom, -zoom, togglezoom,
// zoom_fov, zoom_speed) and freelook (Ironwail cl_input.c, in_sdl.c
// IN_MouseMove, view.c V_DriftPitch).

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.ts");

const { host_timing } = await import("../src/core/host_state.ts");
const { key_state } = await import("../src/core/key_state.ts");
const cmd = await import("../src/core/cmd.ts");
const cvar = await import("../src/core/cvar.ts");
const keys = await import("../src/core/keys.ts");
await import("../src/core/host.ts");
const cl_main = await import("../src/core/client/cl_main.ts");
const cl_input = await import("../src/core/client/cl_input.ts");
const scr = await import("../src/core/client/gl_screen.ts");
const view = await import("../src/core/client/view.ts");
const client = await import("../src/core/client/client.ts");
const { r_refdef } = await import("../src/core/render.ts");
const input = await import("../src/platform/browser/in_web.ts");
const touch = await import("../src/platform/browser/touch.ts");
const { PITCH, YAW } = await import("../src/core/engine_defs.ts");
const console_ = await import("../src/core/console.ts");

const { cl, cls } = client;

globalThis.window = { devicePixelRatio: 1 }; // gl_draw.ts reads it
cmd.Cbuf_Init();
cmd.Cmd_Init();
cl_main.CL_Init();
scr.SCR_Init();
// before any test runs a +mlook
const initialMlook = cl_input.in_mlook.state;

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertNear(actual, expected, message, epsilon = 1e-4) {
  if (!(Math.abs(actual - expected) <= epsilon)) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function exec(text) {
  cmd.Cbuf_AddText(text + "\n");
  cmd.Cbuf_Execute();
}

// Restores the cvars, zoom, view and look state a test changes
function withState(fn) {
  const names = [
    "fov",
    "zoom_fov",
    "zoom_speed",
    "freelook",
    "lookspring",
    "lookstrafe",
    "viewsize",
  ];
  const cvars = names.map((n) => [n, cvar.Cvar_VariableString(n)]);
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
    mlook: cl_input.in_mlook.state,
    down: Array.from(cl_input.in_mlook.down),
    frametime: host_timing.host_frametime,
    dest: key_state.key_dest,
  };
  try {
    cl.zoom = 0;
    cl.zoomdir = 0;
    fn();
  } finally {
    for (const [n, v] of cvars) cvar.Cvar_Set(n, v);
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
    cl_input.in_mlook.state = saved.mlook;
    cl_input.in_mlook.down.set(saved.down);
    host_timing.host_frametime = saved.frametime;
    key_state.key_dest = saved.dest;
  }
}

// One client frame's worth of zoom, then the refdef
function step(dt) {
  cl.oldtime = cl.time;
  cl.time += dt;
  scr.SCR_UpdateZoom();
  scr.SCR_CalcRefdef();
}

// The fov cvar value the refdef was built from: SCR_CalcRefdef keeps
// fov_y = CalcFov( fov, 4, 3 )
function baseFov() {
  return 2 * Math.atan(Math.tan(r_refdef.fov_y * Math.PI / 360) * 4 / 3) *
    180 / Math.PI;
}

Deno.test("zoom cvars and commands have Ironwail's names and defaults", () => {
  for (
    const [name, value] of [["zoom_fov", "30"], ["zoom_speed", "8"], [
      "freelook",
      "1",
    ]]
  ) {
    const v = cvar.Cvar_FindVar(name);
    if (v === null) throw new Error(`${name} is not registered`);
    assertEqual(v.string, value, `${name} default`);
    assertEqual(v.archive, true, `${name} archived`);
  }
  for (const name of ["togglezoom", "+zoom", "-zoom"]) {
    assertEqual(cmd.Cmd_Exists(name), true, name);
  }
});

Deno.test("+zoom ramps to zoom_fov at zoom_speed and -zoom returns", () => {
  withState(() => {
    cvar.Cvar_Set("fov", "90");
    step(0);
    assertNear(baseFov(), 90, "unzoomed");

    exec("+zoom");
    step(1 / 16); // zoom_speed 8: halfway, and smoothstep(0.5) is 0.5
    assertEqual(cl.zoom, 0.5, "halfway");
    assertNear(baseFov(), 60, "halfway fov");
    step(1 / 32);
    // smoothstep(0.75) = 0.84375
    assertNear(baseFov(), 90 - 60 * 0.84375, "eased fov");
    step(1);
    assertEqual(cl.zoom, 1, "stops at 1");
    assertEqual(cl.zoomdir, 0, "ramp over");
    assertNear(baseFov(), 30, "zoom_fov");

    exec("-zoom");
    step(1 / 16);
    assertNear(baseFov(), 60, "on the way back");
    step(1);
    assertEqual(cl.zoom, 0, "stops at 0");
    assertNear(baseFov(), 90, "back to fov");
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
    cvar.Cvar_Set("zoom_speed", "0");
    step(0.001);
    assertEqual(cl.zoom, 1, "instant");
    exec("togglezoom"); // at rest zoomed: out
    step(0.001);
    assertEqual(cl.zoom, 0, "instant out");
  });
});

Deno.test("the zoomed view follows fov and zoom_fov, and zoom_fov is bounded", () => {
  withState(() => {
    cvar.Cvar_Set("fov", "110");
    exec("+zoom");
    step(1 / 16);
    assertNear(baseFov(), 70, "halfway between 110 and 30");
    cvar.Cvar_Set("fov", "100");
    step(0);
    assertNear(baseFov(), 65, "fov changed mid-zoom");
    step(1);
    cvar.Cvar_Set("zoom_fov", "50");
    step(0);
    assertNear(baseFov(), 50, "zoom_fov");
    cvar.Cvar_Set("zoom_fov", "5");
    step(0);
    assertEqual(cvar.Cvar_VariableString("zoom_fov"), "10", "lower bound");
    cvar.Cvar_Set("zoom_fov", "200");
    step(0);
    assertEqual(cvar.Cvar_VariableString("zoom_fov"), "170", "upper bound");
  });
});

Deno.test("CL_RelinkEntities advances the zoom and CL_ClearState drops it", () => {
  withState(() => {
    exec("+zoom");
    // equal message times: CL_LerpPoint sets cl.time = cl.mtime[0]
    cl.oldtime = 1;
    cl.mtime[0] = cl.mtime[1] = 1 + 1 / 16;
    cl_main.CL_RelinkEntities();
    assertEqual(cl.zoom, 0.5, "advanced by cl.time - cl.oldtime");

    cl_main.CL_ClearState();
    assertEqual(cl.zoom, 0, "zoom cleared");
    assertEqual(cl.zoomdir, 0, "zoomdir cleared");
  });
});

function makeElement(tag) {
  const listeners = new Map();
  return {
    tagName: tag,
    id: "",
    style: {},
    children: [],
    textContent: "",
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains: () => false,
    },
    setAttribute() {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type);
      if (list && list.includes(listener)) {
        list.splice(list.indexOf(listener), 1);
      }
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 640, height: 480 };
    },
    fire(type, event) {
      for (const l of (listeners.get(type) || []).slice()) l(event);
    },
  };
}

// A desktop with a mouse, pointer locked; fn( body ) with the game focused
function withPointerLock(fn) {
  const saved = {};
  for (const name of ["document", "window", "matchMedia"]) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }
  const doc = makeElement("DOCUMENT");
  const body = makeElement("BODY");
  doc.body = body;
  doc.visibilityState = "visible";
  doc.fullscreenElement = null;
  doc.pointerLockElement = null;
  doc.createElement = (tag) => makeElement(tag.toUpperCase());
  const win = makeElement("WINDOW");
  win.innerWidth = 640;
  win.innerHeight = 480;
  for (
    const [name, value] of [["document", doc], ["window", win], [
      "matchMedia",
      (q) => ({ matches: q === "(any-pointer: fine)" }),
    ]]
  ) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  try {
    input.IN_Init(body);
    key_state.key_dest = keys.key_game;
    doc.pointerLockElement = body;
    doc.fire("pointerlockchange", {});
    fn(body);
  } finally {
    doc.pointerLockElement = null;
    input.IN_Shutdown();
    cmd.Cbuf_Execute();
    for (const name in saved) {
      if (saved[name] === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, saved[name]);
    }
  }
}

// Moves the mouse by 10, 10 and runs IN_Move from level, facing yaw 90
function moveMouse(body) {
  body.fire("mousemove", { movementX: 10, movementY: 10, preventDefault() {} });
  cl.viewangles[PITCH] = 0;
  cl.viewangles[YAW] = 90;
  const move = { forwardmove: 0, sidemove: 0, upmove: 0 };
  input.IN_Move(move);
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
    cl_input.in_mlook.state = 0;
    withPointerLock((body) => {
      cvar.Cvar_Set("freelook", "1");
      let r = moveMouse(body);
      assertNear(r.pitch, TURN, "freelook 1 pitches");
      assertNear(r.yaw, -TURN, "freelook 1 turns");
      assertEqual(r.forwardmove, 0, "freelook 1 doesn't walk");

      cvar.Cvar_Set("freelook", "0");
      r = moveMouse(body);
      assertEqual(r.pitch, 0, "freelook 0 doesn't pitch");
      assertNear(r.yaw, -TURN, "freelook 0 still turns");
      assertNear(r.forwardmove, -30, "freelook 0 walks (m_forward)");

      exec("+mlook");
      r = moveMouse(body);
      assertNear(r.pitch, TURN, "+mlook pitches with freelook 0");
      exec("-mlook");
      r = moveMouse(body);
      assertEqual(r.pitch, 0, "-mlook stops it");

      // lookstrafe strafes only while looking
      cvar.Cvar_Set("lookstrafe", "1");
      assertEqual(moveMouse(body).sidemove, 0, "lookstrafe, no look");
      cvar.Cvar_Set("freelook", "1");
      r = moveMouse(body);
      assertEqual(r.yaw, 0, "lookstrafe with freelook doesn't turn");
      assertNear(r.sidemove, 24, "lookstrafe with freelook (m_side)");
    });
  });
});

Deno.test("CL_InitInput leaves +mlook up: freelook alone looks", () => {
  assertEqual(initialMlook & 1, 0, "in_mlook");
});

Deno.test("CL_AccumulateCmd turns the view between ticks only with mouse look", () => {
  withState(() => {
    cls.state = client.ca_connected;
    cls.signon = client.SIGNONS;
    cl_input.in_mlook.state = 0;
    cvar.Cvar_Set("freelook", "1");
    assertEqual(cl_input.CL_AccumulateCmd(), true, "freelook 1");
    cvar.Cvar_Set("freelook", "0");
    assertEqual(cl_input.CL_AccumulateCmd(), false, "freelook 0");
  });
});

Deno.test("mouse sensitivity scales with the zoomed fov (IN_FovScale)", () => {
  withState(() => {
    cvar.Cvar_Set("fov", "90");
    cvar.Cvar_Set("freelook", "1");
    withPointerLock((body) => {
      cl.zoom = 1;
      const scale = Math.tan(15 * Math.PI / 180); // tan(30/2) / tan(90/2)
      const r = moveMouse(body);
      assertNear(r.pitch, TURN * scale, "pitch");
      assertNear(r.yaw, -TURN * scale, "yaw");
    });
  });
});

Deno.test("pitch drift stops only when the mouse moves", () => {
  withState(() => {
    cvar.Cvar_Set("freelook", "1");
    withPointerLock((body) => {
      cl.time = 5;
      cl.nodrift = false;
      input.IN_Move({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(cl.nodrift, false, "a still mouse leaves the drift");
      moveMouse(body);
      assertEqual(cl.nodrift, true, "motion stops it");
    });
  });
});

Deno.test("releasing +mlook springs the view only without freelook", () => {
  withState(() => {
    cvar.Cvar_Set("lookspring", "1");
    cl.time = 5;
    for (const [freelook, drifting] of [["1", false], ["0", true]]) {
      cvar.Cvar_Set("freelook", freelook);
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
    const vieworg = Float32Array.from(r_refdef.vieworg);
    const refangles = Float32Array.from(r_refdef.viewangles);
    try {
      cl.viewentity = 1;
      for (const [lookspring, drifting] of [["0", false], ["1", true]]) {
        cvar.Cvar_Set("lookspring", lookspring);
        cl.onground = true;
        cl.nodrift = true;
        cl.driftmove = 0;
        cl.laststop = 0;
        cl.time = 5;
        cl.cmd = { ...cl.cmd, forwardmove: 400 };
        host_timing.host_frametime = 1; // past v_centermove
        view.V_CalcRefdef();
        assertEqual(!cl.nodrift, drifting, "lookspring " + lookspring);
      }
    } finally {
      cl.viewentity = viewentity;
      r_refdef.vieworg.set(vieworg);
      r_refdef.viewangles.set(refangles);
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
      cvar.Cvar_Set("freelook", "0");
      cl_input.in_mlook.state = 0;
      key_state.key_dest = keys.key_game;
      host_timing.host_frametime = 0.1;
      const pitch = () => {
        cl.viewangles[PITCH] = 0;
        input.IN_Move({ forwardmove: 0, sidemove: 0, upmove: 0 });
        return cl.viewangles[PITCH];
      };
      const unzoomed = pitch();
      if (!(unzoomed > 0)) throw new Error(`stick did not look: ${unzoomed}`);
      cl.zoom = 1;
      assertNear(pitch(), unzoomed, "same speed zoomed");
    });
  } finally {
    if (had) Object.defineProperty(navigator, "getGamepads", had);
    else delete navigator.getGamepads;
  }
});

function find(el, id) {
  if (el.id === id) return el;
  for (const child of el.children) {
    const found = find(child, id);
    if (found !== null) return found;
  }
  return null;
}

Deno.test("touch drag looks with freelook 0, slower while zoomed", () => {
  withState(() => {
    cvar.Cvar_Set("fov", "90");
    cvar.Cvar_Set("freelook", "0");
    cl_input.in_mlook.state = 0;
    withPointerLock((body) => {
      touch.Touch_Init(body);
      touch.Touch_Enable();
      try {
        const look = find(body, "touch-look");
        let id = 0;
        const drag = () => {
          const at = (x) => {
            const t = { identifier: id, clientX: x, clientY: 100 };
            return {
              changedTouches: [t],
              touches: [t],
              targetTouches: [t],
              timeStamp: 1000 * id + x,
              preventDefault() {},
              stopPropagation() {},
            };
          };
          id++;
          touch.Touch_GetLookDelta();
          look.fire("touchstart", at(300));
          look.fire("touchmove", at(320));
          look.fire("touchend", at(320));
          cl.viewangles[YAW] = 90;
          input.IN_Move({ forwardmove: 0, sidemove: 0, upmove: 0 });
          return cl.viewangles[YAW] - 90;
        };
        const unzoomed = drag();
        if (!(unzoomed < 0)) throw new Error(`drag did not look: ${unzoomed}`);
        cl.zoom = 1;
        assertNear(
          drag(),
          unzoomed * Math.tan(15 * Math.PI / 180),
          "scaled like the mouse",
        );
      } finally {
        touch.Touch_Disable();
      }
    });
  });
});

Deno.test("SCR_UpdateScreen picks up a zoom change with no ramp running", () => {
  withState(() => {
    console_.Con_Init();
    const warn = console.warn;
    console.warn = () => {};
    // The refdef is recalculated before any drawing; the 2D layer after it
    // wants a wad
    const frame = () => {
      try {
        scr.SCR_UpdateScreen();
      } catch (_e) {
        // only the refdef matters
      }
    };
    try {
      cvar.Cvar_Set("fov", "90");
      cl.zoom = 1; // held, ramp over
      frame();
      assertNear(baseFov(), 30, "zoomed");
      cvar.Cvar_Set("zoom_fov", "50");
      frame();
      assertNear(baseFov(), 50, "new zoom_fov");
      cl.zoom = 0; // CL_ClearState
      frame();
      assertNear(baseFov(), 90, "dropped");
    } finally {
      console.warn = warn;
    }
  });
});
