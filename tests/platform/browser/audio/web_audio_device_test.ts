// web_audio_device.ts: the AudioDevice on Web Audio, driven directly through
// the port with a fake context.

import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../../support/assert.ts";
import { FakeAudioContext, FakeGain } from "../../../support/fake_audio.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import type { AudioDevice } from "../../../../src/platform/ports/audio_device.ts";
import {
  webAudioNodes,
  webAudioOutput,
} from "../../../../src/platform/browser/audio/web_audio_device.ts";

function withDevice(
  fn: (device: AudioDevice, ctx: FakeAudioContext) => void,
): void {
  const ctx = new FakeAudioContext();
  using _window = stubGlobal("window", {
    AudioContext: function () {
      return ctx;
    },
  });
  const device = webAudioOutput.open(4, 0.5);
  assertExists(device, "opened");
  try {
    fn(device, ctx);
  } finally {
    device.dispose();
  }
}

/** The open device's master gain, a node of the fake context */
function masterGain(): FakeGain {
  const node = webAudioNodes()?.masterGain;
  assertInstanceOf(node, FakeGain);
  return node;
}

const clip = { samples: new Float32Array(100), rate: 11025, loopStart: -1 };

Deno.test("a voice plays a clip at its gains and is ended when the clip runs out", () => {
  withDevice((device, ctx) => {
    assertEqual(device.voices.length, 4, "a voice each");
    assertEqual(webAudioNodes()?.context, ctx, "the nodes are shared");
    const voice = device.voices[2];
    assert(voice.ended, "nothing plays yet");
    voice.setGain(0.25, 0.75);
    voice.play(clip, 10);
    assert(!voice.ended, "playing");
    assertEqual(ctx.playing.length, 1, "one source");
    const { left, right } = ctx.playing[0].ears;
    assertEqual(left, 0.25, "left ear");
    assertEqual(right, 0.75, "right ear");

    ctx.sources[0].end();
    assert(voice.ended, "ran out");

    // a second play shares the clip's buffer; a stopped source's late ended
    // event leaves the new one alone
    voice.play(clip, 0);
    voice.stop();
    voice.play(clip, 0);
    ctx.sources[1].end();
    assert(!voice.ended, "the third still plays");
    assertEqual(ctx.sources[1].buffer, ctx.sources[2].buffer, "one buffer");
  });
  assertEqual(webAudioNodes(), null, "disposed");
});

Deno.test("a voice starts nothing until the context runs, and a release drops the buffer", () => {
  withDevice((device, ctx) => {
    ctx.state = "suspended";
    assert(!device.running, "not running");
    device.voices[0].play(clip, 0);
    assert(device.voices[0].ended, "no start while suspended");
    ctx.state = "running";
    device.voices[0].play(clip, 0);
    const first = ctx.sources[ctx.sources.length - 1].buffer;
    device.release(clip);
    device.voices[1].play(clip, 0);
    assert(
      ctx.sources[ctx.sources.length - 1].buffer !== first,
      "made again after release",
    );
  });
});

Deno.test("setMasterGain ramps the master gain node from now", () => {
  withDevice((device, ctx) => {
    const param = webAudioNodes()?.masterGain.gain;
    assertExists(param);
    assertEqual(param.value, 0.5, "opened at its gain");
    const ramps: [value: number, start: number, constant: number][] = [];
    const set = param.setTargetAtTime;
    param.setTargetAtTime = function (value, start, constant) {
      ramps.push([value, start, constant]);
      return set.call(this, value, start, constant);
    };
    ctx.currentTime = 2;
    device.setMasterGain(0.25);
    assertEqual(ramps.length, 1, "one ramp");
    assertEqual(ramps[0][0], 0.25, "to the new gain");
    assertEqual(ramps[0][1], 2, "starting now");
    assert(ramps[0][2] > 0 && ramps[0][2] < 0.1, "over a short time");
    assertEqual(param.value, 0.25, "reached");
  });
});

Deno.test("the output decodes only where OfflineAudioContext exists", () => {
  {
    using _none = stubGlobal("OfflineAudioContext", undefined);
    assertEqual(webAudioOutput.decodes, false, "none: old Safari");
  }
  {
    using _there = stubGlobal("OfflineAudioContext", class {});
    assertEqual(webAudioOutput.decodes, true, "there");
  }
});

Deno.test("decode reads every channel at the asked rate", async () => {
  const made: number[] = [];
  using _offline = stubGlobal(
    "OfflineAudioContext",
    class {
      constructor(_channels: number, _length: number, rate: number) {
        made.push(rate);
      }
      decodeAudioData(buffer: ArrayBuffer) {
        assertEqual(buffer.byteLength, 3, "a copy of the file");
        return Promise.resolve({
          numberOfChannels: 2,
          getChannelData: (c: number) => new Float32Array([c, c]),
        });
      }
    },
  );
  const file = new Uint8Array([1, 2, 3]);
  const out = await webAudioOutput.decode(file, 11025);
  assertEqual(made.join(), "11025", "an offline context at the rate");
  assertEqual(out.length, 2, "both channels");
  assertEqual(out[1][0], 1, "in order");
  assertEqual(file.byteLength, 3, "the file is not detached");
});

Deno.test("gains are written only when they change while the context runs", () => {
  withDevice((device, ctx) => {
    const master = masterGain().gain;
    const voice = device.voices[0];
    voice.setGain(0.5, 0.5);
    voice.play(clip, 0);
    const [left, right] = ctx.sources[0].outputs.map(([node]) => node.gain);
    const writes = () => [master.writes, left.writes, right.writes];

    device.setMasterGain(0.5);
    voice.setGain(0.5, 0.5);
    assertEqual(writes().join(), "0,0,0", "unchanged");

    // iOS has 'interrupted' besides 'suspended'
    for (const state of ["suspended", "interrupted"] as const) {
      ctx.state = state;
      device.setMasterGain(0.25);
      voice.setGain(0.25, 0.5);
      assertEqual(writes().join(), "0,0,0", `nothing while ${state}`);
      assertEqual(
        "gain" in device && device.gain,
        0.25,
        "the device's gain is current",
      );
    }

    ctx.state = "running";
    device.setMasterGain(0.25);
    voice.setGain(0.25, 0.5);
    assertEqual(writes().join(), "1,1,0", "what changed, after resuming");
    assertEqual([master.value, left.value].join(), "0.25,0.25", "latest");

    // a restarted voice's new nodes start at its current gains
    voice.stop();
    voice.setGain(0.75, 0.75);
    voice.play(clip, 0);
    voice.setGain(0.25, 0.5);
    const ears = ctx.sources[1].ears;
    assertEqual([ears.left, ears.right].join(), "0.25,0.5", "written again");
  });
});
