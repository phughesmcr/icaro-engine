// Tests for the console slide under host_timescale (johnfitz, Ironwail
// SCR_SetUpToDrawConsole) and the declared cls.demopaused field.

import { host_timing } from "../src/games/quake/host_state.ts";
await import("../src/render/gl_rsurf.js");
globalThis.window = { devicePixelRatio: 1 }; // gl_draw.js sizes the virtual screen from it

import { scr_state } from "../src/games/quake/scr_state.ts";
const scr = await import("../src/games/quake/gl_screen.js");
const host = await import("../src/games/quake/host.js");
const { client_static_t, cl } = await import("../src/games/quake/client.js");
import { TC_RestoreState, TC_SetState } from "./client_bind.js";
const cmd = await import("../src/core/cmd.js");
const con = await import("../src/core/console.js");

cmd.Cbuf_Init();
cmd.Cmd_Init();
con.Con_Init(); // Con_CheckResize needs the text buffer

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("the console slides at the same speed at any host_timescale", () => {
  TC_SetState({
    cl: { intermission: 0, paused: false, worldmodel: null, time: 0 },
    cls: { state: 2, signon: 4, demoplayback: false },
  });

  const savedScale = host.host_timescale.value;
  const savedFrametime = host_timing.host_frametime;
  try {
    // host_frametime is real time * host_timescale (host.js _Host_FilterTime)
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
