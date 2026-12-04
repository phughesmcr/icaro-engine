// host_timescale and the console under it.
import { assertEqual, assertNear } from "./assert.js";
import {
  _Host_FilterTime,
  _Host_NetFrame,
  host_maxfps,
  HOST_NETINTERVAL,
  host_timescale,
} from "../src/core/host.ts";
import { host_timing } from "../src/core/host_state.ts";
import { scr_state } from "../src/core/client/scr_state.ts";
import { TC_RestoreState, TC_SetState } from "./client_bind.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
globalThis.window = { devicePixelRatio: 1 };
const scr = await import("../src/core/client/gl_screen.ts");
const host = await import("../src/core/host.ts");
const { client_static_t, cl } = await import("../src/core/client/client.ts");
const cmd = await import("../src/core/cmd.ts");
const con = await import("../src/core/console.ts");
cmd.Cbuf_Init();
cmd.Cmd_Init();
con.Con_Init();

// host_timescale (johnfitz, Ironwail host.c Host_AdvanceTime and _Host_Frame):
// scales the frame time, and in the isolated loop each tick's length
function withCvars(maxfps, timescale, fn) {
  const old = [
    host_maxfps.string,
    host_maxfps.value,
    host_timescale.string,
    host_timescale.value,
  ];
  try {
    host_maxfps.string = String(maxfps);
    host_maxfps.value = maxfps;
    host_timescale.string = String(timescale);
    host_timescale.value = timescale;
    fn();
  } finally {
    [
      host_maxfps.string,
      host_maxfps.value,
      host_timescale.string,
      host_timescale.value,
    ] = old;
    _Host_FilterTime(1); // back to the single loop
  }
}

Deno.test("host_timescale defaults to 0, which leaves frame times alone", () => {
  if (
    host_timescale.name !== "host_timescale" || host_timescale.string !== "0"
  ) {
    throw new Error("cvar name or default");
  }
  withCvars(72, 0, () => {
    _Host_FilterTime(1);
    _Host_FilterTime(0.02);
    assertNear(host_timing.host_frametime, 0.02, 1e-12, "unscaled");
  });
});

Deno.test("host_timescale scales the frame time and skips the clamp", () => {
  withCvars(72, 0.5, () => {
    _Host_FilterTime(1);
    _Host_FilterTime(0.02);
    assertNear(host_timing.host_frametime, 0.01, 1e-12, "half speed");
  });

  withCvars(72, 10, () => {
    _Host_FilterTime(1);
    _Host_FilterTime(0.02);
    assertNear(
      host_timing.host_frametime,
      0.2,
      1e-12,
      "ten times, past the 0.1 clamp as in Ironwail",
    );
  });
});

Deno.test("host_timescale scales each tick in the isolated loop, not the tick rate", () => {
  withCvars(0, 2, () => {
    _Host_FilterTime(1);
    if (host_timing.host_netinterval !== HOST_NETINTERVAL) {
      throw new Error("host_maxfps 0 did not isolate");
    }
    _Host_NetFrame(); // drain the 1 s frame
    let ticks = 0;
    for (let i = 0; i < 144; i++) {
      _Host_FilterTime(1 / 144);
      const before = host_timing.host_netaccum;
      _Host_NetFrame();
      if (host_timing.host_netaccum < before) {
        ticks++;
        assertNear(
          host_timing.host_netframetime,
          HOST_NETINTERVAL * 2,
          1e-9,
          "tick length",
        );
      }
    }

    if (Math.abs(ticks - 72) > 1) {
      throw new Error(`${ticks} ticks in a second at 144 Hz`);
    }
  });
});

// Tests for the console slide under host_timescale (johnfitz, Ironwail
// SCR_SetUpToDrawConsole) and the declared cls.demopaused field.
// Con_CheckResize needs the text buffer

Deno.test("the console slides at the same speed at any host_timescale", () => {
  TC_SetState({
    cl: { intermission: 0, paused: false, worldmodel: null, time: 0 },
    cls: { state: 2, signon: 4, demoplayback: false },
  });

  const savedScale = host.host_timescale.value;
  const savedFrametime = host_timing.host_frametime;
  try {
    // host_frametime is real time * host_timescale (host.ts _Host_FilterTime)
    for (const timescale of [0, 0.5, 2]) {
      // No world: the console is forced fully down
      cl.worldmodel = null;
      scr.SCR_SetUpToDrawConsole();
      const full = scr_state.scr_con_current;

      // In game with the console closed it slides up 300 * 0.1 = 30 lines
      // for 0.1 s of real time, whatever the timescale
      cl.worldmodel = {};
      host.host_timescale.value = timescale;
      host_timing.host_frametime = 0.1 * (timescale > 0 ? timescale : 1);
      scr.SCR_SetUpToDrawConsole();
      assertEqual(
        Math.round((full - scr_state.scr_con_current) * 1000) / 1000,
        30,
        "slide at host_timescale " + timescale,
      );
    }
  } finally {
    host.host_timescale.value = savedScale;
    host_timing.host_frametime = savedFrametime;
    TC_RestoreState();
  }
});

Deno.test("client_static_t declares demopaused", () => {
  const cls = new client_static_t();
  assertEqual(cls.demopaused, false, "demopaused");
});
