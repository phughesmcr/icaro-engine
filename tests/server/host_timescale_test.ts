// host_timescale and the console under it.

import { assertEqual, assertNear } from "../support/assert.ts";
import { _hostFilterTime, _hostNetFrame } from "../../src/host/frame.ts";
import { host_maxfps } from "../../src/sim/rules_cvars.ts";
import { HOST_NETINTERVAL, hostTiming } from "../../src/sim/frame_clock.ts";
import { scrState } from "../../src/ui/screen_state.ts";
import { TC_RestoreState, TC_SetState } from "../support/client_bind.ts";
import { stubGlobal } from "../support/stub_global.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
stubGlobal("window", { devicePixelRatio: 1 }); // for the whole file
const { scrSetUpToDrawConsole } = await import(
  "../../src/ui/screen/console_height.ts"
);
await import("../../src/host/startup.ts");
const { host_timescale } = await import("../../src/host/frame_cvars.ts");
const { cl } = await import("../../src/client/session.ts");
const { Model } = await import("../../src/sim/model/types.ts");
const cmd = await import("../../src/console/cmd.ts");
const con = await import("../../src/console/console.ts");
cmd.cbufInit();
cmd.cmdInit();
con.conInit();

// host_timescale (johnfitz, Ironwail host.c Host_AdvanceTime and _Host_Frame):
// scales the frame time, and in the isolated loop each tick's length
function withCvars(maxfps: number, timescale: number, fn: () => void) {
  const old = [
    host_maxfps.string,
    host_maxfps.value,
    host_timescale.string,
    host_timescale.value,
  ] as const;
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
    _hostFilterTime(1); // back to the single loop
  }
}

Deno.test("host_timescale defaults to 0, and scales the frame time past the clamp", () => {
  assertEqual(host_timescale.string, "0", "default");
  for (
    const [scale, want, message] of [
      [0, 0.02, "0 leaves frame times alone"],
      [0.5, 0.01, "half speed"],
      [10, 0.2, "ten times, past the 0.1 clamp as in Ironwail"],
    ] satisfies [scale: number, want: number, message: string][]
  ) {
    withCvars(72, scale, () => {
      _hostFilterTime(1);
      _hostFilterTime(0.02);
      assertNear(hostTiming.hostFrametime, want, 1e-12, message);
    });
  }
});

Deno.test("host_timescale scales each tick in the isolated loop, not the tick rate", () => {
  withCvars(0, 2, () => {
    _hostFilterTime(1);
    if (hostTiming.hostNetinterval !== HOST_NETINTERVAL) {
      throw new Error("host_maxfps 0 did not isolate");
    }
    _hostNetFrame(); // drain the 1 s frame
    let ticks = 0;
    for (let i = 0; i < 144; i++) {
      _hostFilterTime(1 / 144);
      const before = hostTiming.hostNetaccum;
      _hostNetFrame();
      if (hostTiming.hostNetaccum < before) {
        ticks++;
        assertNear(
          hostTiming.hostNetframetime,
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
// SCR_SetUpToDrawConsole).
// conCheckResize needs the text buffer

Deno.test("the console slides at the same speed at any host_timescale", () => {
  TC_SetState({
    cl: { intermission: 0, paused: 0, worldmodel: null, time: 0 },
    cls: { state: 2, signon: 4, demoplayback: false },
  });

  const savedScale = host_timescale.value;
  const savedFrametime = hostTiming.hostFrametime;
  try {
    // hostFrametime is real time * host_timescale (host.ts _Host_FilterTime)
    for (const timescale of [0, 0.5, 2]) {
      // No world: the console is forced fully down
      cl.worldmodel = null;
      scrSetUpToDrawConsole();
      const full = scrState.scrConCurrent;

      // In game with the console closed it slides up 500 * 0.1 = 50 lines
      // for 0.1 s of real time, whatever the timescale
      cl.worldmodel = new Model();
      host_timescale.value = timescale;
      hostTiming.hostFrametime = 0.1 * (timescale > 0 ? timescale : 1);
      scrSetUpToDrawConsole();
      assertEqual(
        Math.round((full - scrState.scrConCurrent) * 1000) / 1000,
        50,
        "slide at host_timescale " + timescale,
      );
    }
  } finally {
    host_timescale.value = savedScale;
    hostTiming.hostFrametime = savedFrametime;
    TC_RestoreState();
  }
});
