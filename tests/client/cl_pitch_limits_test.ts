// Tests for cl_maxpitch / cl_minpitch (FitzQuake variable pitch clamping):
// keyboard look (clAdjustAngles) and gamepad look (web_input.ts) both clamp
// to them, and the defaults keep id's 80 / -70.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { keyState } from "../../src/console/keys/key_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
const keyCodes = await import("../../src/platform/key_codes.ts");
await import("../../src/host/startup.ts");
const cl_input = await import("../../src/client/input.ts");
const input = await import("../../src/platform/browser/web_input.ts");
const { cl } = await import("../../src/client/session.ts");
const { PITCH } = await import("../../src/games/quake/constants.ts");
const { wireInput } = await import("../../src/wire/client.ts");
wireInput(null);

cmd.cbufInit();
cmd.cmdInit();
cl_input.clInitInput();

function withPitchLimits(max, min, fn) {
  const oldMax = cl_input.cl_maxpitch.string;
  const oldMin = cl_input.cl_minpitch.string;
  const oldPitch = cl.viewangles[PITCH];

  try {
    cvar.cvarSet("cl_maxpitch", max);
    cvar.cvarSet("cl_minpitch", min);
    fn();
  } finally {
    cvar.cvarSet("cl_maxpitch", oldMax);
    cvar.cvarSet("cl_minpitch", oldMin);
    cl.viewangles[PITCH] = oldPitch;
  }
}

Deno.test("cl_maxpitch / cl_minpitch are registered, archived and default to id's 80 / -70", () => {
  assertEqual(
    cvar.cvarFindVar("cl_maxpitch"),
    cl_input.cl_maxpitch,
    "cl_maxpitch registered",
  );
  assertEqual(
    cvar.cvarFindVar("cl_minpitch"),
    cl_input.cl_minpitch,
    "cl_minpitch registered",
  );
  assertEqual(cl_input.cl_maxpitch.value, 80, "cl_maxpitch default");
  assertEqual(cl_input.cl_minpitch.value, -70, "cl_minpitch default");
  assertEqual(cl_input.cl_maxpitch.archive, true, "cl_maxpitch archived");
  assertEqual(cl_input.cl_minpitch.archive, true, "cl_minpitch archived");
});

Deno.test("CL_AdjustAngles clamps pitch to cl_maxpitch / cl_minpitch", () => {
  withPitchLimits("80", "-70", () => {
    cl.viewangles[PITCH] = 85;
    cl_input.clAdjustAngles();
    assertEqual(cl.viewangles[PITCH], 80, "default max");
    cl.viewangles[PITCH] = -75;
    cl_input.clAdjustAngles();
    assertEqual(cl.viewangles[PITCH], -70, "default min");
  });

  withPitchLimits("90", "-90", () => {
    cl.viewangles[PITCH] = 85;
    cl_input.clAdjustAngles();
    assertEqual(cl.viewangles[PITCH], 85, "85 allowed with 90");
    cl.viewangles[PITCH] = -95;
    cl_input.clAdjustAngles();
    assertEqual(cl.viewangles[PITCH], -90, "clamped to -90");
  });
});

Deno.test("gamepad look clamps pitch to cl_maxpitch", () => {
  const pad = {
    index: 0,
    connected: true,
    axes: [0, 0, 0, 1], // right stick fully down
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  };
  const hadGetGamepads = Object.getOwnPropertyDescriptor(
    navigator,
    "getGamepads",
  );
  Object.defineProperty(navigator, "getGamepads", {
    value: () => [pad],
    configurable: true,
  });
  const oldFrametime = hostTiming.hostFrametime;
  const oldDest = keyState.keyDest;

  try {
    keyState.keyDest = keyCodes.key_game;
    hostTiming.hostFrametime = 1;

    withPitchLimits("85", "-70", () => {
      cl.viewangles[PITCH] = 0;
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(cl.viewangles[PITCH], 85, "stick look stops at cl_maxpitch");
    });
  } finally {
    hostTiming.hostFrametime = oldFrametime;
    keyState.keyDest = oldDest;
    if (hadGetGamepads) {
      Object.defineProperty(navigator, "getGamepads", hadGetGamepads);
    } else delete navigator.getGamepads;
  }
});
