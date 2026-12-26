// A damaged .mdl, .spr or .bsp ends the game with a Host_Error, never the engine:
// every byte of a valid model and map set to the values that make bad counts and
// offsets, and seeded random edits of a map. A load either succeeds or raises a
// HostError, and a failed one stays unloaded (needload) so the next use tries
// again.

import { assertEquals } from "../../support/assert.ts";
import { FZ_Rng } from "../../support/fuzz.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { TR_BindClient } = await import("../../support/render_bind.ts");
TR_BindClient();
const types_mod = {
  ...await import("../../../src/sim/model/types.ts"),
  ...await import("../../../src/sim/model/types_alias.ts"),
  ...await import("../../../src/sim/model/types_sprite.ts"),
};
const { defaultModelCache } = await import("../../../src/sim/model/known.ts");
const { HostError } = await import("../../../src/util/host_error.ts");
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
await import("../../support/model_bind.ts");

/** A one-triangle, two-frame, one-skin .mdl */
function validMdl() {
  const numverts = 3, numframes = 2;
  const bytes = new Uint8Array(
    84 + 4 + 64 + numverts * 12 + 16 + numframes * (4 + 24 + numverts * 4),
  );
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, 1, true);
  view.setInt32(48, 1, true); // numskins
  view.setInt32(52, 8, true);
  view.setInt32(56, 8, true);
  view.setInt32(60, numverts, true);
  view.setInt32(64, 1, true);
  view.setInt32(68, numframes, true);
  view.setFloat32(80, 1, true);
  let pos = 88 + 64;
  for (let i = 0; i < numverts; i++, pos += 12) view.setInt32(pos + 4, i, true);
  view.setInt32(pos, 1, true);
  for (let j = 0; j < 3; j++) view.setInt32(pos + 4 + j * 4, j, true);
  pos += 16;
  for (let f = 0; f < numframes; f++) pos += 4 + 24 + numverts * 4;
  return bytes;
}

/** A sprite with a single frame and a group of two */
function validSpr() {
  const bytes = new Uint8Array(
    36 + (4 + 16 + 4) + (4 + 4 + 2 * 4 + 2 * (16 + 4)),
  );
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDSPRITEHEADER, true);
  view.setInt32(4, types_mod.SPRITE_VERSION, true);
  view.setInt32(16, 2, true);
  view.setInt32(20, 2, true);
  view.setInt32(24, 2, true); // numframes
  let pos = 36;
  view.setInt32(pos, types_mod.SPR_SINGLE, true);
  view.setInt32(pos + 12, 2, true);
  view.setInt32(pos + 16, 2, true);
  pos += 4 + 16 + 4;
  view.setInt32(pos, types_mod.SPR_GROUP, true);
  view.setInt32(pos + 4, 2, true);
  view.setFloat32(pos + 8, 0.1, true);
  view.setFloat32(pos + 12, 0.2, true);
  pos += 16;
  for (let i = 0; i < 2; i++, pos += 20) {
    view.setInt32(pos + 8, 2, true);
    view.setInt32(pos + 12, 2, true);
  }
  return bytes;
}

let serial = 0;
/** the messages that name no file, which a player could not trace */
const unnamed = new Set<string>();

/** Loads the bytes as a model; "ok", or the Host_Error's message */
function tryLoad(bytes: Uint8Array<ArrayBuffer>, ext: string): string {
  const mod = new types_mod.Model();
  mod.name = "fuzz/__" + serial++ + ext;
  mod.needload = true;
  const copy = bytes.slice().buffer;
  const started = performance.now();
  let result = "ok";
  try {
    defaultModelCache.loadModel(mod, true, { loadFile: () => copy });
  } catch (e) {
    if (!(e instanceof HostError)) {
      throw new Error(
        mod.name + ": a damaged file raised " +
          (e instanceof Error ? e.stack : String(e)),
      );
    }
    assertEquals(
      mod.needload,
      true,
      "a failed load leaves the model to be loaded again",
    );
    if (e.message.includes("fuzz/") === false) unnamed.add(e.message);
    result = e.message;
  }
  const took = performance.now() - started;
  if (took > 2000) throw new Error(mod.name + " took " + took + " ms");
  return result;
}

const EDGE = [0, 1, 0x7f, 0x80, 0xff];

/** Every byte, one at a time, set to each edge value and to its own bits flipped */
export function everyByte(
  valid: Uint8Array<ArrayBuffer>,
  ext: string,
  from = 0,
  to = valid.length,
): number {
  assertEquals(tryLoad(valid, ext), "ok", "the unmodified file loads");
  const bad = valid.slice();
  let failed = 0;
  for (let at = from; at < to; at++) {
    const keep = valid[at];
    for (const v of [...EDGE, keep ^ 0xff, keep ^ 0x80]) {
      bad[at] = v;
      if (tryLoad(bad, ext) !== "ok") failed++;
    }
    bad[at] = keep;
  }
  return failed;
}

/** Seeded random edits: a few bytes, a 32 bit word or a truncation */
export function randomEdits(
  valid: Uint8Array<ArrayBuffer>,
  ext: string,
  seed: number,
  count: number,
): void {
  const rng = FZ_Rng(seed);
  for (let n = 0; n < count; n++) {
    let bad = valid.slice();
    switch (rng.int(3)) {
      case 0:
        for (let i = 1 + rng.int(4); i > 0; i--) {
          bad[rng.int(bad.length)] = rng.byte();
        }
        break;
      case 1: {
        const at = rng.int(bad.length - 3);
        new DataView(bad.buffer).setInt32(
          at,
          rng.pick([-1, 0, 1, 0x7fffffff, -0x80000000, 0x10000, 1 << 24]),
          true,
        );
        break;
      }
      default:
        bad = bad.slice(0, rng.int(bad.length));
    }
    tryLoad(bad, ext);
  }
}

Deno.test("a damaged .mdl is a Host_Error naming the file, whatever the byte", () => {
  const failed = everyByte(validMdl(), ".mdl");
  assertEquals(failed > 20, true, "the header's counts are checked");
});

Deno.test("a damaged .spr is a Host_Error naming the file, whatever the byte", () => {
  const failed = everyByte(validSpr(), ".spr");
  assertEquals(failed > 10, true, "the header's counts are checked");
});

Deno.test("a damaged .bsp is a Host_Error naming the file, whatever the byte of its header", () => {
  const map = writeMap(false, smallMap());
  const failed = everyByte(map, ".bsp", 0, 4 + 15 * 8);
  assertEquals(failed > 10, true, "the lump table is checked");
  randomEdits(map, ".bsp", 1744, 400);
  randomEdits(writeMap(true, smallMap()), ".bsp", 1745, 200);
  randomEdits(writeMap("2psb", smallMap()), ".bsp", 1746, 100);
});

Deno.test("a .bsp with no nodes, clipnodes or leafs is a Host_Error, not a walk that never ends", () => {
  for (const format of [false, true, "2psb"] as const) {
    const valid = writeMap(format, smallMap());
    assertEquals(tryLoad(valid, ".bsp"), "ok", "the map as written");
    for (
      const [lump, what] of [[5, "nodes"], [10, "leafs"]] as const
    ) {
      const bad = valid.slice();
      // the lump table follows the version; each entry is offset and length
      new DataView(bad.buffer).setInt32(4 + lump * 8 + 4, 0, true);
      const result = tryLoad(bad, ".bsp");
      assertEquals(result !== "ok", true, "no " + what + " (" + format + ")");
      assertEquals(result.includes("fuzz/"), true, "names the file: " + result);
    }
    // -noclip leaves no clipnodes: the model loads, and walking its hull is
    // a Host_Error (svHullHooks.badNode)
    const noclip = valid.slice();
    new DataView(noclip.buffer).setInt32(4 + 9 * 8 + 4, 0, true);
    assertEquals(
      tryLoad(noclip, ".bsp"),
      "ok",
      "no clipnodes (" + format + ")",
    );
  }
});

Deno.test("a damaged model that failed loads when the file is mended", () => {
  const valid = validMdl();
  const bad = valid.slice();
  new DataView(bad.buffer).setInt32(68, 0, true); // numframes
  const mod = new types_mod.Model();
  mod.name = "fuzz/__mended.mdl";
  mod.needload = true;
  let file = bad.buffer;
  const loaders = { loadFile: () => file.slice(0) };
  let threw = false;
  try {
    defaultModelCache.loadModel(mod, true, loaders);
  } catch (e) {
    threw = e instanceof HostError;
  }
  assertEquals(threw, true, "Host_Error");
  assertEquals(mod.needload, true, "left to be loaded again");
  file = valid.buffer;
  defaultModelCache.loadModel(mod, true, loaders);
  assertEquals(mod.needload, false, "loaded");
  assertEquals(mod.numframes, 2, "whole");
});

Deno.test("every Host_Error of a damaged model names its file", () => {
  assertEquals([...unnamed], []);
});
