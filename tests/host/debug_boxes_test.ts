// src/host/debug_boxes.ts: the server's boxes, packed by a Worker and read back
// on the page. apps/web/tests/server_worker_test.ts sends real ones.

import { assert, assertEquals, assertStrictEquals } from "@std/assert";
import { DebugBoxes, debugBoxesPack } from "../../src/host/debug_boxes.ts";
import type {
  DebugEdict,
  DebugServerView,
} from "../../src/platform/ports/view_port.ts";
import { MAX_ENT_LEAFS } from "../../src/vm/edict_mem.ts";

function edict(n: number): DebugEdict {
  const leafnums = new Int32Array(MAX_ENT_LEAFS);
  leafnums[0] = n + 7;
  return {
    free: n === 2,
    numLeafs: 1,
    leafnums,
    v: {
      origin: new Float32Array([n, n + 1, n + 2]),
      mins: new Float32Array([-n, -n, -n]),
      maxs: new Float32Array([n, n, n]),
      view_ofs: new Float32Array([0, 0, 22]),
      health: 10 * n,
      modelindex: n + 3,
    },
  };
}

/** A server of `count` edicts whose player is edict 1; eyes records fatPVS. */
function server(count: number, eyes: number[][]): DebugServerView {
  const edicts = Array.from({ length: count }, (_, n) => edict(n));
  return {
    active: () => true,
    numEdicts: () => count,
    edict: (n) => edicts[n]!,
    player: () => edicts[1]!,
    model: () => null,
    fatPVS: (org) => {
      eyes.push([...org]);
      return new Uint8Array([1, 2, 3, 4, 5]);
    },
  };
}

Deno.test("debugBoxesPack and DebugBoxes: the server view, in one buffer", () => {
  const eyes: number[][] = [];
  const from = server(3, eyes);
  let running = true;
  const view = new DebugBoxes(() => running, () => null);
  assertStrictEquals(view.active(), false, "before any boxes");

  const first = debugBoxesPack(from, 1, null);
  view.take(first);
  assertStrictEquals(view.active(), true);
  assertStrictEquals(view.numEdicts(), 3);
  assertStrictEquals(view.player(), view.edict(1), "the renderer skips it");
  for (let n = 0; n < 3; n++) {
    const got = view.edict(n);
    const sent = from.edict(n);
    assertStrictEquals(got.free, sent.free);
    assertStrictEquals(got.numLeafs, sent.numLeafs);
    assertEquals(got.leafnums, sent.leafnums);
    assertEquals(got.v.origin, sent.v.origin);
    assertEquals(got.v.mins, sent.v.mins);
    assertEquals(got.v.maxs, sent.v.maxs);
    assertStrictEquals(got.v.health, sent.v.health);
    assertStrictEquals(got.v.modelindex, sent.v.modelindex);
  }
  assertStrictEquals(view.fatPVS(new Float32Array(3)).length, 0);
  assertEquals(eyes, [], "mode 1 needs no PVS");

  // mode 2: the PVS of the player's eye; a buffer too small for it is left
  const second = debugBoxesPack(from, 2, first);
  assert(second !== first, "the buffer can't hold the PVS too");
  assertEquals(eyes, [[1, 2, 25]], "the eye");
  view.take(second);
  assertEquals([...view.fatPVS(new Float32Array(3))], [1, 2, 3, 4, 5]);
  assertStrictEquals(debugBoxesPack(from, 2, second), second, "used again");

  running = false;
  assertStrictEquals(view.active(), false, "the server has stopped");
  running = true;
  view.clear();
  assertStrictEquals(view.active(), false, "a map that is going");
  assertStrictEquals(view.player(), null);
});
