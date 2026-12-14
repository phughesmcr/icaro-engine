// pointfile (r_part.c R_ReadPointFile_f) and focus-loss sound blocking
// (snd_win.c S_BlockSound / S_UnblockSound, gl_vidnt.c AppActivate).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { webAudioOutput } from "../../src/platform/browser/audio/web_audio_device.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const r_part = await import("../../src/fx/particles.ts");
import { soundState } from "../../src/audio/output.ts";
const snd_dma = await import("../../src/audio/output.ts");
const cmd = await import("../../src/console/cmd.ts");

Deno.test("R_ParsePointFile reads triples until one fails, like the fscanf loop", () => {
  const coords = r_part.rParsePointFile(
    "1 2 3\n-4.5 5e1 6\n7 8 oops\n9 10 11\n",
  );
  assertEqual(coords.length, 6, "two points");
  assertEqual(coords[3], -4.5, "negative");
  assertEqual(coords[4], 50, "exponent");

  assertEqual(r_part.rParsePointFile("").length, 0, "empty file");
  assertEqual(
    r_part.rParsePointFile("1 2 3\n4 5").length,
    3,
    "partial triple dropped",
  );
});

Deno.test("R_LoadPointFile stops at the particle limit and counts like C", () => {
  r_part.partInitParticles();
  try {
    assertEqual(r_part.rLoadPointFile([0, 0, 0, 1, 1, 1]), 2, "two points");

    // 16384 particles (MAX_PARTICLES), two used: C bumps c before
    // finding the pool empty.
    const many = new Array(3 * 16500).fill(0);
    assertEqual(r_part.rLoadPointFile(many), 16383, "pool exhausted");
  } finally {
    r_part.rClearParticles();
  }
});

Deno.test("S_BlockSound suspends on the first block and resumes on the last unblock", () => {
  const hadWindow = "window" in globalThis;
  const oldWindow = globalThis.window;
  const calls = [];
  class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.sampleRate = 44100;
      this.destination = {};
    }

    createGain() {
      return { gain: { value: 1 }, connect() {} };
    }
    suspend() {
      calls.push("suspend");
      if (!FakeAudioContext.lazy) this.state = "suspended";
      return Promise.resolve();
    }
    resume() {
      calls.push("resume");
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  globalThis.window = { AudioContext: FakeAudioContext };
  cmd.cmdInit();

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();

    snd_dma.sBlockSound();
    snd_dma.sBlockSound();
    assertEqual(soundState.sndBlocked, 2, "counted");
    assertEqual(calls.join(","), "suspend", "suspended once");

    snd_dma.sUnlockAudio();
    assertEqual(calls.join(","), "suspend", "a key press does not unblock");

    snd_dma.sUnblockSound();
    assertEqual(calls.join(","), "suspend", "still blocked once");
    snd_dma.sUnblockSound();
    assertEqual(soundState.sndBlocked, 0, "unblocked");
    assertEqual(calls.join(","), "suspend,resume", "resumed");

    // a context created while blocked starts suspended
    snd_dma.sShutdown();
    snd_dma.sBlockSound();
    calls.length = 0;
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    assertEqual(calls.join(","), "suspend", "new context suspended");
    snd_dma.sUnblockSound();
    assertEqual(calls.join(","), "suspend,resume", "new context resumed");

    // suspend() settles later than it returns: a quick hide/show, while
    // the state still reads 'running', must still resume
    snd_dma.sShutdown();
    FakeAudioContext.lazy = true;
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    calls.length = 0;
    snd_dma.sBlockSound();
    snd_dma.sUnblockSound();
    assertEqual(
      calls.join(","),
      "suspend,resume",
      "resumed while suspend was pending",
    );
  } finally {
    FakeAudioContext.lazy = false;

    snd_dma.sShutdown();
    soundState.sndBlocked = 0;
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
});
