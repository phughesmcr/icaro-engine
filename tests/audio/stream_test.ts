// The audio a client program queues (stream.ts): the sample types, the
// codes queueaudio returns, the queue's limit and the time left in it.

import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
} from "../support/assert.ts";
import {
  type FakeAudioContext,
  withWorkletSound,
} from "../support/fake_audio.ts";
import {
  QUEUEAUDIO_BADARGS,
  QUEUEAUDIO_BADTYPE,
  QUEUEAUDIO_FULL,
  QUEUEAUDIO_OK,
  sStreamConvert,
  sStreamQueue,
  sStreamQueued,
  sStreamStop,
  STREAM_F32,
  STREAM_MAX_SECONDS,
  STREAM_S16,
  STREAM_S8,
  STREAM_U8,
} from "../../src/audio/stream.ts";

const NAME = "icaro-snd-stream";

function streamNode(ctx: FakeAudioContext) {
  const node = ctx.workletNodes.find(({ name }) => name === NAME);
  assertExists(node, "no stream node");
  return node;
}

Deno.test("samples of each type become stereo floats", () => {
  assertJson(
    [...sStreamConvert(STREAM_U8, Uint8Array.of(0, 128, 255), 3, 1)],
    [-1, -1, 0, 0, 127 / 128, 127 / 128],
  );
  assertJson(
    [...sStreamConvert(STREAM_S8, Uint8Array.of(0x80, 0, 0x7f), 3, 1)],
    [-1, -1, 0, 0, 127 / 128, 127 / 128],
  );
  assertJson(
    [...sStreamConvert(
      STREAM_S16,
      Uint8Array.of(0, 0x80, 0, 0, 0xff, 0x7f),
      3,
      1,
    )],
    [-1, -1, 0, 0, 32767 / 32768, 32767 / 32768],
  );
  // stereo keeps its sides
  assertJson(
    [...sStreamConvert(STREAM_S8, Uint8Array.of(0x40, 0xc0), 1, 2)],
    [0.5, -0.5],
  );
});

Deno.test("float samples are clamped and a NaN is silence", () => {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setFloat32(0, 2, true);
  view.setFloat32(4, -3, true);
  view.setFloat32(8, NaN, true);
  view.setFloat32(12, Infinity, true);
  assertJson([...sStreamConvert(STREAM_F32, bytes, 4, 1)], [
    1,
    1,
    -1,
    -1,
    0,
    0,
    1,
    1,
  ]);
});

Deno.test("queueaudio's codes", async () => {
  const one = new Uint8Array(4);
  // no sound at all: played to no one, so as if it played
  assertEqual(sStreamQueue(8000, 1, STREAM_S16, one, 2), QUEUEAUDIO_OK);

  await withWorkletSound(() => {
    const bad = [
      [0, 1, 1],
      [-5, 1, 1],
      [8000, 0, 1],
      [8000, 3, 1],
      [8000, 1, 0],
      [8000, 1, -2],
    ];
    for (const [hz, channels, frames] of bad) {
      assertEqual(
        sStreamQueue(hz, channels, STREAM_S16, one, frames),
        QUEUEAUDIO_BADARGS,
        `${hz} ${channels} ${frames}`,
      );
    }
    assertEqual(sStreamQueue(8000, 1, 16, one, 2), QUEUEAUDIO_BADTYPE);
    assertEqual(sStreamQueue(8000, 1, 0, one, 2), QUEUEAUDIO_BADTYPE);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, one, 2), QUEUEAUDIO_OK);
  });
});

Deno.test("queued chunks reach the worklet and the queued time follows its reports", async () => {
  await withWorkletSound(async (ctx) => {
    const second = new Uint8Array(8000 * 2);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, second, 8000), QUEUEAUDIO_OK);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, second, 8000), QUEUEAUDIO_OK);
    // the module loads after the first call: the chunks were held for it
    await new Promise((resolve) => setTimeout(resolve, 0));
    const node = streamNode(ctx);
    assertEqual(node.options.numberOfInputs, 0);
    assertEqual(node.messages.length, 2);
    assertEqual(node.messages[0].chunk?.hz, 8000);
    assertEqual(node.messages[0].chunk?.data.length, 16000);
    // it joins the master gain, so volume and the underwater filter apply
    assert(node.outputs.length === 1, "not connected");

    assertEqual(sStreamQueued(), 2);
    // the worklet has played 0.5 s as of 0.5 s on the context's clock
    assertExists(node.port.onmessage);
    node.port.onmessage({ data: { played: 0.5, time: 0.5, playing: true } });
    ctx.currentTime = 0.75;
    assertEqual(sStreamQueued(), 1.25);
    // a report that the queue is dry stops the clock from running it down
    node.port.onmessage({ data: { played: 2, time: 2, playing: false } });
    ctx.currentTime = 9;
    assertEqual(sStreamQueued(), 0);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, second, 8000), QUEUEAUDIO_OK);
    assertEqual(sStreamQueued(), 1);
  });
});

Deno.test("what would take the queue past its limit is dropped", async () => {
  await withWorkletSound(async (ctx) => {
    const frames = 8000 * (STREAM_MAX_SECONDS - 1);
    const big = new Uint8Array(frames * 2);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, big, frames), QUEUEAUDIO_OK);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const two = new Uint8Array(8000 * 4);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, two, 16000), QUEUEAUDIO_FULL);
    assertEqual(streamNode(ctx).messages.length, 1);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, two, 8000), QUEUEAUDIO_OK);
  });
});

Deno.test("stopping clears the worklet's queue and the time", async () => {
  await withWorkletSound(async (ctx) => {
    const second = new Uint8Array(16000);
    sStreamQueue(8000, 1, STREAM_S16, second, 8000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const node = streamNode(ctx);
    sStreamStop();
    assertJson(node.messages.at(-1), { clear: true });
    assertEqual(sStreamQueued(), 0);
    // a new queue makes a new node
    sStreamQueue(8000, 1, STREAM_S16, second, 8000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertEqual(ctx.workletNodes.filter((n) => n.name === NAME).length, 2);
  });
});

Deno.test("without AudioWorklet the audio is dropped and nothing is queued", async () => {
  await withWorkletSound((ctx) => {
    const second = new Uint8Array(16000);
    assertEqual(sStreamQueue(8000, 1, STREAM_S16, second, 8000), QUEUEAUDIO_OK);
    assertEqual(sStreamQueued(), 0);
    assertEqual(ctx.workletNodes.length, 0);
  }, { worklet: false });
});
