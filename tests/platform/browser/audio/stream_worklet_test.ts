// The queue behind queueaudio (stream_worklet.ts): resampling, seams
// between chunks and gaps.

import { assert, assertEqual, assertJson } from "../../../support/assert.ts";
import {
  sMixStream,
  sNewStreamState,
  type StreamChunk,
  type StreamState,
} from "../../../../src/platform/browser/audio/stream_worklet.ts";

/** A chunk of stereo frames, the left side the given values, the right negated */
function chunk(values: number[], hz: number): StreamChunk {
  const data = new Float32Array(values.length * 2);
  values.forEach((v, i) => {
    data[i * 2] = v;
    data[i * 2 + 1] = -v;
  });
  return { data, hz };
}

function mix(state: StreamState, count: number, rate = 48000) {
  const left = new Float32Array(count).fill(9);
  const right = new Float32Array(count).fill(9);
  const more = sMixStream(state, left, right, count, rate);
  return { left: [...left], right: [...right], more };
}

Deno.test("a chunk at the context's rate plays as it is, then silence", () => {
  const state = sNewStreamState();
  state.chunks.push(chunk([0.25, 0.5, 0.75], 48000));
  const out = mix(state, 5);
  assertJson(out.left, [0.25, 0.5, 0.75, 0, 0]);
  assertJson(out.right, [-0.25, -0.5, -0.75, 0, 0]);
  assertEqual(out.more, false);
  assertEqual(state.chunks.length, 0);
});

Deno.test("a chunk at half the rate is interpolated and held at its end", () => {
  const state = sNewStreamState();
  state.chunks.push(chunk([0, 1], 24000));
  const out = mix(state, 5);
  assertJson(out.left, [0, 0.5, 1, 1, 0]);
});

Deno.test("chunks of one rate join without a seam", () => {
  const state = sNewStreamState();
  state.chunks.push(chunk([0, 1], 24000), chunk([2, 3], 24000));
  const out = mix(state, 8);
  // 0 .5 1 1.5 | 2 2.5 3 3 (the last held), then nothing
  assertJson(out.left, [0, 0.5, 1, 1.5, 2, 2.5, 3, 3]);
  assertEqual(out.more, false);
});

Deno.test("a chunk of another rate starts afresh", () => {
  const state = sNewStreamState();
  state.chunks.push(chunk([1, 1], 48000), chunk([0, 4], 24000));
  const out = mix(state, 5);
  // no interpolation from 1 into the next chunk's 0
  assertJson(out.left, [1, 1, 0, 2, 4]);
});

Deno.test("an empty queue is silence and what comes after a gap starts at its top", () => {
  const state = sNewStreamState();
  state.chunks.push(chunk([1], 48000));
  mix(state, 3);
  state.chunks.push(chunk([0.5, 0.5], 48000));
  assertJson(mix(state, 3).left, [0.5, 0.5, 0]);
});

Deno.test("the played time counts the output's seconds", () => {
  const state = sNewStreamState();
  // a second of 8 kHz frames: half a second of output uses half of them
  state.chunks.push(chunk(new Array(8000).fill(0.5), 8000));
  const out = Math.round(48000 * 0.5);
  mix(state, out);
  assert(Math.abs(state.played - 0.5) < 1e-6, String(state.played));
  assertEqual(state.chunks.length, 1);
});
