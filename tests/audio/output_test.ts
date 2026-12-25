// output.ts: interrupted sounds and static sound combining.

import type { Sfx } from "../../src/audio/channels.ts";
import type {
  AudioDevice,
  AudioVoice,
  PcmClip,
} from "../../src/platform/ports/audio_device.ts";
import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { webAudioOutput } from "../../src/platform/browser/audio/web_audio_device.ts";
import {
  addFakePack,
  type FakeAudioContext,
  makeWav,
  withSound,
  withWorkletSound,
} from "../support/fake_audio.ts";
import { addStoredPak } from "../support/stored_pak.ts";
import { stubGlobal } from "../support/stub_global.ts";

const snd_dma = await import("../../src/audio/output.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const cvar = await import("../../src/console/cvar.ts");
const console_ = await import("../../src/console/console.ts");
const sound = await import("../../src/audio/channels.ts");
const { sSoundLoading } = await import("../../src/audio/sample_cache.ts");
const { NUM_AMBIENTS } = await import("../../src/sim/model/bspfile.ts");
const { cl } = await import("../../src/client/session.ts");
cmd.cbufInit();
cmd.cmdInit();
console_.conInit();

// Web-only: sUnlockAudio must resume an iOS 'interrupted' AudioContext.
class FakeContext {
  static last: FakeContext | null = null;

  state: AudioContextState = "running";
  resumes = 0;
  readonly listeners: (() => void)[] = [];
  readonly sampleRate = 44100;
  readonly destination = {};

  constructor() {
    FakeContext.last = this;
  }

  createGain() {
    return { gain: { value: 1 }, connect() {} };
  }

  addEventListener(type: string, fn: () => void) {
    if (type === "statechange") this.listeners.push(fn);
  }

  resume() {
    this.resumes++;
    return Promise.resolve();
  }

  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }

  close() {
    this.state = "closed";
    return Promise.resolve();
  }

  setState(state: AudioContextState) {
    this.state = state;
    for (const fn of this.listeners) fn();
  }
}

/** Runs fn with sound started on a FakeContext, null if none was opened */
async function withContext(
  fn: (ctx: FakeContext | null) => void | Promise<void>,
): Promise<void> {
  using _window = stubGlobal("window", {
    AudioContext: FakeContext,
    devicePixelRatio: 1,
  });
  cmd.cbufInit();
  cmd.cmdInit();
  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    await fn(FakeContext.last);
  } finally {
    snd_dma.sShutdown();
  }
}

Deno.test("-nosound stops S_Init before it opens an audio context", async () => {
  const com_args = await import("../../src/console/args.ts");
  FakeContext.last = null;
  com_args.comInitArgv(["icaro", "-nosound"]);
  try {
    await withContext((ctx) => {
      assertEqual(ctx, null, "no AudioContext");
    });
  } finally {
    com_args.comInitArgv(["icaro"]);
  }
});

Deno.test("S_UnlockAudio resumes an interrupted or suspended context", async () => {
  await withContext((ctx) => {
    assertExists(ctx);
    for (const state of ["interrupted", "suspended"] as const) {
      ctx.state = state;
      ctx.resumes = 0;
      snd_dma.sUnlockAudio();
      assertEqual(ctx.resumes, 1, `resume count in ${state}`);
    }

    ctx.state = "running";
    ctx.resumes = 0;
    snd_dma.sUnlockAudio();
    assertEqual(ctx.resumes, 0, "no resume while running");
  });
});

Deno.test("S_UnlockAudio does not resume a closed or blocked context", async () => {
  await withContext((ctx) => {
    assertExists(ctx);
    ctx.state = "closed";
    snd_dma.sUnlockAudio();
    assertEqual(ctx.resumes, 0, "no resume when closed");

    snd_dma.sBlockSound();
    try {
      ctx.state = "interrupted";
      snd_dma.sUnlockAudio();
      assertEqual(ctx.resumes, 0, "no resume while blocked");
    } finally {
      snd_dma.sUnblockSound();
    }
  });
});

Deno.test("statechange away from running tries to resume unless blocked", async () => {
  await withContext((ctx) => {
    assertExists(ctx);
    assertEqual(
      ctx.listeners.length,
      1,
      "statechange listener registered once",
    );

    ctx.setState("interrupted");
    assertEqual(ctx.resumes, 1, "resume on interrupted");

    ctx.setState("running");
    assertEqual(ctx.resumes, 1, "no resume on running");

    snd_dma.sBlockSound();
    try {
      const before = ctx.resumes;
      ctx.setState("suspended");
      assertEqual(ctx.resumes, before, "no resume while blocked");
    } finally {
      snd_dma.sUnblockSound();
    }
  });
});

// Tests for S_Update's static sound combining, ported from id's snd_dma.c:
// audible static channels of the same sfx add their volumes into one
// channel "so we don't mix five torches every frame".
addFakePack([
  { name: "sound/combine/torch.wav", data: makeWav(400, { loopstart: 0 }) },
  { name: "sound/combine/hum.wav", data: makeWav(400, { loopstart: 0 }) },
  { name: "sound/combine/shot.wav", data: makeWav(400) },
]);

const zero = new Float32Array(3);

function staticChannel(n: number) {
  return sound.channels[NUM_AMBIENTS + sound.MAX_DYNAMIC_CHANNELS + n];
}

Deno.test("a sound to the listener's right is louder in the right ear", () => {
  const oldView = cl.viewentity;
  cl.viewentity = 1;
  try {
    withSound((ctx) => {
      const hum = snd_dma.sPrecacheSound("combine/hum.wav");
      // entity 2, 100 units along the listener's right (+Y)
      snd_dma.sStartSound(2, 1, hum, new Float32Array([0, 100, 0]), 1, 1);
      snd_dma.sUpdate(
        zero,
        new Float32Array([1, 0, 0]),
        new Float32Array([0, 1, 0]),
        new Float32Array([0, 0, 1]),
      );
      assertEqual(ctx.playing.length, 1, "the sound plays");
      const { left, right } = ctx.playing[0].ears;
      assert(right > left, "the right ear's gain is higher");
    });
  } finally {
    cl.viewentity = oldView;
  }
});

Deno.test("static sounds of one sfx combine into the first channel", () => {
  withSound((ctx) => {
    const torch = snd_dma.sPrecacheSound("combine/torch.wav");
    for (let i = 0; i < 3; i++) {
      snd_dma.sStaticSound(torch, zero, 255, 1);
    }

    snd_dma.sUpdate(zero, zero, zero, zero);

    assertEqual(
      staticChannel(0).leftvol,
      765,
      "first channel has all three volumes",
    );
    assertEqual(staticChannel(0).rightvol, 765, "right too");
    for (let i = 1; i < 3; i++) {
      assertEqual(
        staticChannel(i).leftvol + staticChannel(i).rightvol,
        0,
        `channel ${i} muted`,
      );
    }

    assertEqual(ctx.playing.length, 1, "only the first channel plays");
    const { left, right } = ctx.playing[0].ears;
    assertEqual(left, 1, "summed volume clamped to 255 as the C mixer does");
    assertEqual(right, 1, "each side clamped");
  });
});

/** Waits until none of `sounds` is being read from a stored pak */
async function soundsRead(...sounds: Sfx[]): Promise<void> {
  const end = Date.now() + 5000;
  while (sounds.some(sSoundLoading)) {
    assert(Date.now() < end, "the sounds are read");
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

Deno.test("a static sound placed while its file is read plays once it is here", async () => {
  await addStoredPak([
    ["sound/late/wind.wav", makeWav(400, { loopstart: 0 })],
    ["sound/late/left.wav", makeWav(400, { loopstart: 0 })],
  ]);
  await withWorkletSound(async (ctx) => {
    const wind = snd_dma.sPrecacheSound("late/wind.wav");
    assertExists(wind);
    assertEqual(wind.cache, null, "not read yet");
    snd_dma.sStaticSound(wind, zero, 100, 1);
    snd_dma.sStaticSound(wind, zero, 100, 1);
    snd_dma.sUpdate(zero, zero, zero, zero);
    assertEqual(ctx.playing.length, 0, "nothing to play yet");

    await soundsRead(wind);
    snd_dma.sUpdate(zero, zero, zero, zero);
    assertEqual(ctx.playing.length, 1, "one voice for the two");
    assertEqual(staticChannel(0).leftvol, 200, "with both volumes");

    // the map ends while one is read
    const left = snd_dma.sPrecacheSound("late/left.wav");
    assertExists(left);
    snd_dma.sStaticSound(left, zero, 100, 1);
    snd_dma.sStopAllSounds();
    await soundsRead(left);
    snd_dma.sUpdate(zero, zero, zero, zero);
    assert(left.cache !== null, "it arrived");
    assertEqual(ctx.playing.length, 0, "but not for the next map");
  });
});

Deno.test("a static sound read late that doesn't loop, or can't be used, is dropped", async () => {
  await addStoredPak([
    ["sound/late/shot.wav", makeWav(400)],
    ["sound/late/bad.wav", makeWav(400, { loopstart: 0, rate: 1 })],
  ]);
  await withWorkletSound(async (ctx) => {
    const shot = snd_dma.sPrecacheSound("late/shot.wav");
    const bad = snd_dma.sPrecacheSound("late/bad.wav");
    assertExists(shot);
    assertExists(bad);
    snd_dma.sStaticSound(shot, zero, 100, 1);
    snd_dma.sStaticSound(bad, zero, 100, 1);
    await soundsRead(shot, bad);

    const lines = printed(() => snd_dma.sUpdate(zero, zero, zero, zero));
    assertEqual(lines.join("|"), "Sound late/shot.wav not looped", "says so");
    assertEqual(ctx.playing.length, 0, "neither plays");
    assertEqual(staticChannel(0).sfx, null, "the shot's channel is free");
    assertEqual(staticChannel(1).sfx, null, "the bad file's too");
    assert(!sSoundLoading(bad), "the bad file isn't read again");
  });
});

Deno.test("combining searches back past other sfx, and leaves dynamic channels alone", () => {
  withSound(() => {
    const torch = snd_dma.sPrecacheSound("combine/torch.wav");
    const hum = snd_dma.sPrecacheSound("combine/hum.wav");
    snd_dma.sStaticSound(torch, zero, 100, 1);
    snd_dma.sStaticSound(hum, zero, 100, 1);
    snd_dma.sStaticSound(torch, zero, 100, 1);
    snd_dma.sStaticSound(hum, zero, 100, 1);

    const shot = snd_dma.sPrecacheSound("combine/shot.wav");
    snd_dma.sStartSound(101, 1, shot, zero, 1, 1);
    snd_dma.sStartSound(102, 1, shot, zero, 1, 1);

    snd_dma.sUpdate(zero, zero, zero, zero);

    assertEqual(staticChannel(0).leftvol, 200, "torch: first and third");
    assertEqual(staticChannel(1).leftvol, 200, "hum: second and fourth");
    assertEqual(staticChannel(2).leftvol, 0, "third muted");
    assertEqual(staticChannel(3).leftvol, 0, "fourth muted");

    let dynamic = 0;
    for (
      let i = NUM_AMBIENTS;
      i < NUM_AMBIENTS + sound.MAX_DYNAMIC_CHANNELS;
      i++
    ) {
      const ch = sound.channels[i];
      if (ch.sfx === shot) {
        dynamic++;
        assertEqual(ch.leftvol, 255, "dynamic channel keeps its own volume");
      }
    }

    assertEqual(dynamic, 2, "two dynamic channels of the same sfx");
  });
});

Deno.test("the search matches an earlier channel by sfx alone, even out of range, as in C", () => {
  // statics are entnum -1: keep them off the full-volume view entity path
  const oldView = cl.viewentity;
  cl.viewentity = 1;

  try {
    withSound((ctx) => {
      // attenuation 1 fades out at 64000 units
      const torch = snd_dma.sPrecacheSound("combine/torch.wav");
      const far = new Float32Array([96000, 0, 0]);
      snd_dma.sStaticSound(torch, zero, 255, 1);
      snd_dma.sStaticSound(torch, far, 255, 1);

      // at the second torch the first is out of range, but the second
      // still combines into it: C's search tests sfx, not volume
      snd_dma.sUpdate(far, zero, zero, zero);
      assertEqual(
        staticChannel(0).leftvol,
        255,
        "first channel carries the second torch",
      );
      assertEqual(staticChannel(1).leftvol, 0, "second channel muted");
      assertEqual(ctx.playing.length, 1, "only the first channel plays");

      // halfway, both are audible and add up
      snd_dma.sUpdate(new Float32Array([48000, 0, 0]), zero, zero, zero);
      assertEqual(
        staticChannel(0).leftvol,
        2 * 63,
        "first channel carries both",
      );
      assertEqual(staticChannel(1).leftvol, 0, "second channel still muted");

      // out of range of both: nothing combines and the nodes go silent
      snd_dma.sUpdate(new Float32Array([0, 200000, 0]), zero, zero, zero);
      assertEqual(staticChannel(0).leftvol, 0, "silent");
      assertEqual(ctx.playing.length, 1, "the source is kept");
      assertEqual(ctx.playing[0].ears.left, 0, "and muted");
    });
  } finally {
    cl.viewentity = oldView;
  }
});

// sndPickChannel, through sStartSound: eight dynamic channels, each busy with
// a sound of its own entity
const LONG = 2000; // samples at 11025 Hz
const SHORT = 400;

addFakePack([
  { name: "sound/pick/long.wav", data: makeWav(LONG) },
  { name: "sound/pick/short.wav", data: makeWav(SHORT) },
]);

function play(entnum: number, entchannel: number, name: string): void {
  const sfx = snd_dma.sPrecacheSound("pick/" + name + ".wav");
  snd_dma.sStartSound(entnum, entchannel, sfx, zero, 1, 0);
}

// The dynamic channels, all of which play() can fill
const N = sound.MAX_DYNAMIC_CHANNELS;

// Starts one sound more than the channels hold and returns the indices of the
// sources it stopped
function stoppedByOneMore(ctx: FakeAudioContext): string {
  const before = ctx.sources.map((source) => source.playing);
  const count = ctx.sources.length;
  play(2, 1, "long");
  assertEqual(ctx.sources.length, count + 1, "the new sound plays");
  return ctx.sources.slice(0, count).flatMap((source, i) =>
    before[i] && !source.playing ? [i] : []
  ).join(" ");
}

function pickTest(name: string, fn: (ctx: FakeAudioContext) => void): void {
  Deno.test(name, () => {
    snd_dma.sSetListener({
      origin: zero,
      forward: zero,
      right: zero,
      up: zero,
      viewentity: 1,
      worldmodel: null,
      frametime: 0,
      forceunderwater: false,
    });
    try {
      withSound((ctx) => {
        snd_dma.sUpdate(zero, zero, zero, zero); // paintedtime from this clock
        fn(ctx);
      });
    } finally {
      snd_dma.sSetListener(null);
    }
  });
}

pickTest("a new sound replaces the one nearest its end", (ctx) => {
  for (let i = 0; i < N; i++) play(100 + i, 1, i === 5 ? "short" : "long");
  assertEqual(stoppedByOneMore(ctx), "5", "the short one");
});

pickTest("the time left counts from the audio clock", (ctx) => {
  for (let i = 0; i < N - 1; i++) {
    play(100 + i, 1, "long");
    ctx.currentTime += 10 / 11025;
    snd_dma.sUpdate(zero, zero, zero, zero);
  }
  ctx.currentTime = (LONG - 100) / 11025;
  snd_dma.sUpdate(zero, zero, zero, zero);
  play(100 + N - 1, 1, "short");
  assertEqual(stoppedByOneMore(ctx), "0", "the first long one");
});

pickTest("a looping sound's end moves on with each repeat", (ctx) => {
  addFakePack([{
    name: "sound/pick/loop.wav",
    data: makeWav(SHORT, { loopstart: 0 }),
  }]);
  play(100, 1, "loop");
  ctx.currentTime = (3 * SHORT - 10) / 11025; // 10 samples before a repeat
  snd_dma.sUpdate(zero, zero, zero, zero);
  ctx.currentTime = (3 * SHORT + 10) / 11025; // 10 after it
  snd_dma.sUpdate(zero, zero, zero, zero);
  play(101, 1, "short");
  for (let i = 2; i < N; i++) play(100 + i, 1, "long");
  assertEqual(
    stoppedByOneMore(ctx),
    "0",
    "ends 10 samples before the short one",
  );
});

pickTest("a finished sound's channel is free", (ctx) => {
  for (let i = 0; i < N; i++) play(100 + i, 1, "long");
  ctx.sources[N - 1].end();
  assertEqual(stoppedByOneMore(ctx), "", "nothing stopped");
});

pickTest("a sound that could not start leaves its channel free", (ctx) => {
  ctx.state = "suspended";
  play(1, 1, "long"); // the player's, so protected if it were playing
  ctx.state = "running";
  for (let i = 0; i < N - 1; i++) play(100 + i, 1, "long");
  assertEqual(stoppedByOneMore(ctx), "", "nothing stopped");
});

pickTest("other entities don't replace the player's sounds", (ctx) => {
  play(1, 1, "short"); // would go first
  for (let i = 1; i < N - 1; i++) play(100 + i, 1, "long");
  play(100 + N - 1, 1, "short");
  assertEqual(stoppedByOneMore(ctx), String(N - 1), "the next nearest its end");

  // unless every channel has one
  snd_dma.sStopAllSounds();
  for (let i = 0; i < N; i++) play(1, 0, "long");
  const count = ctx.sources.length;
  play(2, 1, "long");
  assertEqual(ctx.sources.length, count, "then the new sound is dropped");
});

pickTest(
  "an entity's sound replaces its last one on the same channel",
  (ctx) => {
    play(7, 3, "long");
    play(7, 4, "long");
    play(7, 3, "short");
    const playing = () => ctx.sources.map((s) => s.playing ? 1 : 0).join("");
    assertEqual(playing(), "011", "channel 3 replaced");
    play(7, 0, "long");
    play(7, 0, "long");
    assertEqual(playing(), "01111", "channel 0 never replaces");
    play(7, -1, "long");
    assertEqual(
      ctx.playing.length,
      4,
      "-1 replaces one of the entity's sounds, whatever its channel",
    );
  },
);

Deno.test("S_StopSound and S_StopAllSounds stop what is playing", () => {
  withSound((ctx) => {
    play(7, 3, "long");
    play(8, 3, "long");
    snd_dma.sStopSound(7, 3);
    assertEqual(ctx.sources[0].playing, false, "entity 7 stopped");
    assertEqual(ctx.sources[1].playing, true, "entity 8 not");
    snd_dma.sStopAllSounds();
    assertEqual(ctx.playing.length, 0, "all stopped");
  });
});

pickTest("a stopped sound's ended event leaves its successor alone", (ctx) => {
  play(7, 3, "long");
  play(7, 3, "long");
  ctx.sources[0].end(); // browsers report the end after stop() too
  snd_dma.sStopSound(7, 3);
  assertEqual(ctx.playing.length, 0, "the second can still be stopped");
});

// The lines fn prints to the console
function printed(fn: () => void): string[] {
  let text = "";
  console_.conSetAgentHook((txt) => text += txt);
  try {
    fn();
  } finally {
    console_.conSetAgentHook(null);
  }
  return text.trimEnd().split("\n");
}

function command(text: string): string[] {
  return printed(() => cmd.cmdExecuteString(text, cmd_state.srcCommand));
}

Deno.test("soundinfo and soundlist print the format and the loaded sounds", () => {
  addFakePack([
    { name: "sound/list/z.wav", data: makeWav(100, { bits: 16 }) },
    { name: "sound/list/a.wav", data: makeWav(50, { loopstart: 0 }) },
  ]);
  assertEqual(command("soundinfo")[0], "sound system not started", "before");
  withSound(() => {
    assertEqual(command("soundinfo")[0], "16 bit, stereo, 11025 Hz", "started");
    for (const name of ["z", "missing", "a", "z"]) {
      snd_dma.sPrecacheSound("list/" + name + ".wav");
    }
    assertEqual(
      command("soundlist").join("|"),
      "list/z.wav : 200 ( )|list/a.wav : 50 (L)|Total resident: 250",
      "in the order they were first named",
    );
  });
  withSound(() => {
    assertEqual(command("soundlist").join(), "Total resident: 0", "cleared");
  });
});

Deno.test("sound names are limited to 2048, and to 63 characters", () => {
  withSound(() => {
    cvar.cvarSet("precache", "0");
    try {
      let last: Sfx | null = null;
      // sInit has named the two ambients
      for (let i = 2; i < 2048; i++) last = snd_dma.sPrecacheSound("n" + i);
      assert(last !== null, "the 2048th");
      const full = printed(() =>
        assertEqual(snd_dma.sPrecacheSound("one more"), null, "the 2049th")
      );
      assertEqual(full[0], "S_FindName: out of sfx_t", "says so");
      assertEqual(snd_dma.sPrecacheSound("n2047"), last, "known names work");
      const long = printed(() =>
        assertEqual(snd_dma.sPrecacheSound("x".repeat(64)), null, "too long")
      );
      assertEqual(long[0], "Sound name too long: " + "x".repeat(64), "says so");
    } finally {
      cvar.cvarSet("precache", "1");
    }
  });
});

Deno.test("S_Init registers play2 and _snd_mixahead, as configs and QC use them", async () => {
  await withContext(() => {
    assert(cmd.cmdExists("play2"), "play2");
    assertEqual(cvar.cvarVariableString("_snd_mixahead"), "0.1", "default");
  });
});

// The mixer against the port alone (audio_device.ts): a device that records
// what it is told, with no Web Audio behind it.
interface FakeVoice extends AudioVoice {
  ended: boolean;
  gains: [left: number, right: number] | null;
  clip: PcmClip | null;
  offset: number;
}

interface FakeDevice extends AudioDevice {
  running: boolean;
  readonly voices: FakeVoice[];
  /** what the device was told, in order */
  readonly calls: [name: string, value?: number][];
}

function fakeDevice(): FakeDevice {
  const calls: FakeDevice["calls"] = [];
  const voices = Array.from(
    { length: sound.MAX_CHANNELS },
    (_, i): FakeVoice => ({
      ended: true,
      gains: null,
      clip: null,
      offset: -1,
      play(clip, offset) {
        this.ended = false;
        this.clip = clip;
        this.offset = offset;
        calls.push(["play", i]);
      },
      stop() {
        this.ended = true;
        calls.push(["stop", i]);
      },
      setGain(left, right) {
        this.gains = [left, right];
      },
    }),
  );
  return {
    running: true,
    time: 0,
    sampleRate: 48000,
    voices,
    calls,
    setMasterGain: (gain) => calls.push(["gain", gain]),
    setUnderwater: (intensity) => calls.push(["underwater", intensity]),
    unlock: () => calls.push(["unlock"]),
    block: () => calls.push(["block"]),
    unblock: () => calls.push(["unblock"]),
    release: () => {},
    readLevels: (out) => out.fill(0),
    stream: { open: () => false, queued: () => 0, queue() {}, stop() {} },
    reverb: { select() {}, clear() {} },
    dispose: () => calls.push(["dispose"]),
  };
}

function withDevice(fn: (device: FakeDevice) => void): void {
  const device = fakeDevice();
  cmd.cbufInit();
  cmd.cmdInit();
  snd_dma.sSetOutput({
    open: (count, gain) => {
      assertEqual(count, sound.MAX_CHANNELS, "a voice per channel");
      device.calls.push(["open", gain]);
      return device;
    },
    decodes: false,
    decode: () => Promise.reject(new Error("no codecs")),
  });
  try {
    snd_dma.sInit();
    fn(device);
  } finally {
    snd_dma.sStopAllSounds();
    snd_dma.sShutdown();
    snd_dma.sSetOutput(null);
  }
}

Deno.test("the mixer plays a channel through its own voice of the device", () => {
  withDevice((device) => {
    assertEqual(snd_dma.sOutputDevice(), device, "opened by S_Init");
    const shot = snd_dma.sPrecacheSound("combine/shot.wav");
    snd_dma.sStartSound(0, 1, shot, zero, 1, 0);
    const i = sound.channels.findIndex((ch) => ch.sfx === shot);
    const voice = device.voices[i];
    assertEqual(voice.ended, false, "the channel's voice plays");
    assertEqual(voice.gains?.join(), "1,1", "full volume, both ears");
    assertEqual(voice.offset, 0, "from the start");
    assertExists(voice.clip);
    assertEqual(voice.clip.rate, sound.SND_SPEED, "at the cache rate");
    assertEqual(voice.clip.loopStart, -1, "no loop");
    assertEqual(voice.clip.samples.length, 400, "the cached samples");

    // the clip ran out: the next update frees the channel, as the C mixer
    voice.ended = true;
    snd_dma.sUpdate(zero, zero, zero, zero);
    assertEqual(sound.channels[i].sfx, null, "freed");
    assertEqual(sound.channels[i].voice, null, "no voice");
  });
  assert(snd_dma.sOutputDevice() === null, "S_Shutdown disposed it");
});

Deno.test("a device that isn't running starts nothing, and the volume follows the cvar", () => {
  withDevice((device) => {
    device.running = false;
    const shot = snd_dma.sPrecacheSound("combine/shot.wav");
    snd_dma.sStartSound(0, 1, shot, zero, 1, 0);
    assert(!device.calls.some(([c]) => c === "play"), "no play");

    const volume = cvar.cvarFindVar("volume");
    assertExists(volume);
    const saved = volume.string;
    try {
      cvar.cvarSet("volume", "0.25");
      snd_dma.sUpdate(zero, zero, zero, zero);
      assertEqual(device.calls.at(-1)?.join(), "gain,0.25", "master gain");
    } finally {
      cvar.cvarSet("volume", saved);
    }
  });
});

Deno.test("with no sound output S_Init opens nothing and the sound calls do nothing", () => {
  snd_dma.sSetOutput(null);
  cmd.cbufInit();
  cmd.cmdInit();
  const lines = printed(() => snd_dma.sInit());
  try {
    assert(lines.includes("No sound output"), lines.join("|"));
    assertEqual(snd_dma.sOutputDevice(), null, "no device");
    const shot = snd_dma.sPrecacheSound("combine/shot.wav");
    snd_dma.sStartSound(0, 1, shot, zero, 1, 0);
    snd_dma.sUpdate(zero, zero, zero, zero);
    assert(sound.channels.every((ch) => ch.voice === null), "nothing plays");
  } finally {
    snd_dma.sShutdown();
  }
});
