// Tests for cl_maxpitch / cl_minpitch (FitzQuake variable pitch clamping):
// keyboard look (clAdjustAngles) and gamepad look (web_input.ts) both clamp
// to them, and the defaults are 90 / -90 as in QuakeSpasm and Ironwail.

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

function withPitchLimits(max: string, min: string, fn: () => void) {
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

Deno.test("CL_AdjustAngles clamps pitch to cl_maxpitch / cl_minpitch", () => {
  withPitchLimits("80", "-70", () => {
    cl.viewangles[PITCH] = 85;
    cl_input.clAdjustAngles();
    assertEqual(cl.viewangles[PITCH], 80, "max 80");
    cl.viewangles[PITCH] = -75;
    cl_input.clAdjustAngles();
    assertEqual(cl.viewangles[PITCH], -70, "min -70");
  });

  assertEqual(cl_input.cl_maxpitch.defaultString, "90", "default max");
  assertEqual(cl_input.cl_minpitch.defaultString, "-90", "default min");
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
    } else Reflect.deleteProperty(navigator, "getGamepads");
  }
});

Deno.test("straight up and down is safe: 16-bit angles and the move vectors", async () => {
  const { msgWriteAngle16 } = await import("../../src/net/msg_write.ts");
  const { msgReadAngle16, msgBeginReading } = await import(
    "../../src/net/msg_read.ts"
  );
  const { msgState } = await import("../../src/net/msg_read.ts");
  const { SizeBuf } = await import("../../src/net/sizebuf.ts");
  const { angleVectors, vectorNormalize } = await import(
    "../../src/sim/mathlib.ts"
  );
  for (const pitch of [90, -90]) {
    const buf = new SizeBuf({ size: 4 });
    msgWriteAngle16(buf, pitch);
    msgState.netMessage = buf;
    msgBeginReading();
    assertEqual(msgReadAngle16(), pitch, "the wire keeps " + pitch);

    // the flattened walking direction (SV_AirMove) stays a unit vector
    const f = new Float32Array(3);
    angleVectors([pitch, 30, 0], f, new Float32Array(3), new Float32Array(3));
    f[2] = 0;
    vectorNormalize(f);
    assertEqual(
      Math.abs(Math.hypot(f[0], f[1]) - 1) < 1e-6,
      true,
      "forward at pitch " + pitch,
    );
  }
});
