// Sprite model (.spr) loading: SPR_SINGLE, SPR_GROUP, dedicated mode, and
// header/frame/group bounds validation.

import {
  assertEqual,
  assertExists,
  assertNear,
  assertThrows,
} from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import {
  groupFrame,
  singleFrame,
  spriteOf,
  texelsOf,
} from "../../support/model_parts.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type {
  MSprite,
  SPR_GROUP,
  SPR_SINGLE,
} from "../../../src/sim/model/types_sprite.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const types_mod = {
  ...await import("../../../src/sim/model/types.ts"),
  ...await import("../../../src/sim/model/types_alias.ts"),
  ...await import("../../../src/sim/model/types_sprite.ts"),
};
const state_mod = await import("../../../src/sim/model/model_state.ts");
const sprite_mod = await import("../../../src/sim/model/sprite.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { TR_AsDedicated, TR_BindClient } = await import(
  "../../support/render_bind.ts"
);
const { rTexture } = await import(
  "../../../src/render/texture_handles.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();

interface SpritePicture {
  origin: number[];
  width: number;
  height: number;
  pixels?: Uint8Array;
}

type SpriteFrame =
  | SpritePicture & { type: typeof SPR_SINGLE }
  | {
    type: typeof SPR_GROUP;
    intervals: number[];
    frames: SpritePicture[];
  };

interface SpriteFixture {
  version?: number;
  type?: number;
  boundingradius?: number;
  maxwidth?: number;
  maxheight?: number;
  beamlength?: number;
  synctype?: number;
  frames?: SpriteFrame[];
  numframesOverride?: number | null;
}

/** Builds a Quake .spr binary buffer from a descriptor. */
function buildSpr({
  version = types_mod.SPRITE_VERSION,
  type = types_mod.SPR_VP_PARALLEL,
  boundingradius = 12.5,
  maxwidth = 16,
  maxheight = 12,
  beamlength = 0.5,
  synctype = types_mod.ST_SYNC,
  frames = [],
  numframesOverride = null,
}: SpriteFixture = {}): Uint8Array<ArrayBuffer> {
  const texelBytes = version === types_mod.SPRITE32_VERSION ? 4 : 1;
  let totalSize = 36;
  for (const f of frames) {
    totalSize += 4; // frametype
    if (f.type === types_mod.SPR_SINGLE) {
      totalSize += 16 + f.width * f.height * texelBytes;
    } else {
      totalSize += 4 + f.intervals.length * 4;
      for (const sf of f.frames) {
        totalSize += 16 + sf.width * sf.height * texelBytes;
      }
    }
  }

  const bytes = new Uint8Array(totalSize);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDSPRITEHEADER, true);
  view.setInt32(4, version, true);
  view.setInt32(8, type, true);
  view.setFloat32(12, boundingradius, true);
  view.setInt32(16, maxwidth, true);
  view.setInt32(20, maxheight, true);
  view.setInt32(
    24,
    numframesOverride !== null ? numframesOverride : frames.length,
    true,
  );
  view.setFloat32(28, beamlength, true);
  view.setInt32(32, synctype, true);

  let pos = 36;
  const writeFrame = (sf: SpritePicture) => {
    view.setInt32(pos, sf.origin[0], true);
    view.setInt32(pos + 4, sf.origin[1], true);
    view.setInt32(pos + 8, sf.width, true);
    view.setInt32(pos + 12, sf.height, true);
    pos += 16;
    const size = sf.width * sf.height * texelBytes;
    if (sf.pixels !== undefined) {
      bytes.set(sf.pixels.subarray(0, size), pos);
    } else {
      bytes.fill(24, pos, pos + size);
    }
    pos += size;
  };

  for (const f of frames) {
    view.setInt32(pos, f.type, true);
    pos += 4;
    if (f.type === types_mod.SPR_SINGLE) {
      writeFrame(f);
    } else {
      view.setInt32(pos, f.frames.length, true);
      pos += 4;
      for (const iv of f.intervals) {
        view.setFloat32(pos, iv, true);
        pos += 4;
      }
      for (const sf of f.frames) {
        writeFrame(sf);
      }
    }
  }

  return bytes;
}

let serial = 0;

function loadSprViaPack(
  bytes: Uint8Array,
): { mod: Model; sprite: MSprite } {
  const name = "progs/__spr_" + (serial++) + ".spr";
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const mod = model_mod.modForName(name, true);
  return { mod, sprite: spriteOf(model_mod.modExtradata(mod)) };
}

Deno.test("Mod_LoadSpriteModel decodes SPR_SINGLE frames, header fields, bounds, and textures", () => {
  const pixels = new Uint8Array(8 * 4).fill(15);
  pixels[0] = 255; // transparent in sprites

  const bytes = buildSpr({
    type: types_mod.SPR_ORIENTED,
    maxwidth: 9,
    maxheight: 7,
    beamlength: 2.25,
    synctype: types_mod.ST_RAND,
    frames: [
      {
        type: types_mod.SPR_SINGLE,
        origin: [-4, 3],
        width: 8,
        height: 4,
        pixels,
      },
    ],
  });

  const { mod, sprite } = loadSprViaPack(bytes);

  assertEqual(mod.type, types_mod.mod_sprite, "mod.type");
  assertEqual(mod.numframes, 1, "mod.numframes");
  assertEqual(mod.synctype, types_mod.ST_RAND, "mod.synctype");
  // C integer truncation toward zero: (-9 / 2) | 0 === -4, (9 / 2) | 0 === 4
  assertEqual(mod.mins[0], -4, "mins[0]");
  assertEqual(mod.mins[1], -4, "mins[1]");
  assertEqual(mod.mins[2], -3, "mins[2]");
  assertEqual(mod.maxs[0], 4, "maxs[0]");
  assertEqual(mod.maxs[1], 4, "maxs[1]");
  assertEqual(mod.maxs[2], 3, "maxs[2]");

  assertEqual(sprite.type, types_mod.SPR_ORIENTED, "sprite.type");
  assertEqual(sprite.maxwidth, 9, "sprite.maxwidth");
  assertEqual(sprite.maxheight, 7, "sprite.maxheight");
  assertNear(sprite.beamlength, 2.25, 1e-6, "sprite.beamlength");
  assertEqual(sprite.numframes, 1, "sprite.numframes");
  assertEqual(sprite.frames.length, 1, "frames.length");

  const desc = sprite.frames[0];
  assertEqual(desc.type, types_mod.SPR_SINGLE, "frame 0 type");
  const frame = singleFrame(sprite, 0);
  assertEqual(frame.width, 8, "frame width");
  assertEqual(frame.height, 4, "frame height");
  assertEqual(frame.left, -4, "frame left");
  assertEqual(frame.right, 4, "frame right");
  assertEqual(frame.up, 3, "frame up");
  assertEqual(frame.down, -1, "frame down");
  assertEqual(frame.glTextureNum >= 0, true, "texture uploaded");
  assertEqual(
    rTexture(frame.glTextureNum)?.name,
    mod.name + "_0",
    "texture name",
  );
  assertEqual(
    texelsOf(rTexture(frame.glTextureNum))[3],
    0,
    "index 255 pixel is transparent",
  );
  assertEqual(
    texelsOf(rTexture(frame.glTextureNum))[7],
    255,
    "non-255 pixel is opaque",
  );
  assertEqual(
    mod._textures.has(frame.glTextureNum),
    true,
    "texture registered on mod._textures",
  );
});

Deno.test("Mod_LoadSpriteModel decodes SPR_GROUP multi-frame intervals and mixed frames", () => {
  const bytes = buildSpr({
    type: types_mod.SPR_VP_PARALLEL_UPRIGHT,
    maxwidth: 8,
    maxheight: 8,
    frames: [
      {
        type: types_mod.SPR_SINGLE,
        origin: [-2, 2],
        width: 4,
        height: 4,
      },
      {
        type: types_mod.SPR_GROUP,
        intervals: [0.1, 0.25, 0.5],
        frames: [
          { origin: [-4, 4], width: 8, height: 8 },
          { origin: [-3, 3], width: 6, height: 6 },
          { origin: [-2, 2], width: 4, height: 4 },
        ],
      },
    ],
  });

  const { mod, sprite } = loadSprViaPack(bytes);

  assertEqual(sprite.numframes, 2, "two top-level frames");
  assertEqual(sprite.frames[0].type, types_mod.SPR_SINGLE, "frame 0 single");
  assertEqual(sprite.frames[1].type, types_mod.SPR_GROUP, "frame 1 group");

  const group = groupFrame(sprite, 1);
  assertEqual(group.numframes, 3, "group numframes");
  assertExists(group.intervals);
  assertNear(group.intervals[0], 0.1, 1e-6, "interval 0");
  assertNear(group.intervals[1], 0.25, 1e-6, "interval 1");
  assertNear(group.intervals[2], 0.5, 1e-6, "interval 2");
  assertEqual(group.frames.length, 3, "group frames length");
  assertEqual(group.frames[0].width, 8, "subframe 0 width");
  assertEqual(group.frames[1].width, 6, "subframe 1 width");
  assertEqual(group.frames[2].width, 4, "subframe 2 width");
  assertEqual(
    rTexture(group.frames[0].glTextureNum)?.name,
    mod.name + "_100",
    "subframe 0 texture name",
  );
  assertEqual(
    rTexture(group.frames[2].glTextureNum)?.name,
    mod.name + "_102",
    "subframe 2 texture name",
  );
});

Deno.test("Mod_LoadSpriteModel loads metadata cleanly on dedicated servers without an uploader", () => {
  const bytes = buildSpr({
    type: types_mod.SPR_FACING_UPRIGHT,
    maxwidth: 12,
    maxheight: 10,
    frames: [
      {
        type: types_mod.SPR_GROUP,
        intervals: [0.2, 0.4],
        frames: [
          { origin: [-6, 5], width: 12, height: 10 },
          { origin: [-4, 4], width: 8, height: 8 },
        ],
      },
    ],
  });

  const { mod, sprite } = TR_AsDedicated(() => loadSprViaPack(bytes));

  assertEqual(mod.type, types_mod.mod_sprite, "mod.type");
  assertEqual(mod.numframes, 1, "mod.numframes");
  assertEqual(mod.mins[0], -6, "mins[0]");
  assertEqual(mod.maxs[2], 5, "maxs[2]");
  assertEqual(sprite.type, types_mod.SPR_FACING_UPRIGHT, "sprite.type");
  assertEqual(sprite.frames[0].type, types_mod.SPR_GROUP, "group frame");
  const group = groupFrame(sprite, 0);
  assertEqual(group.frames[0].glTextureNum, -1, "no texture in dedicated");
  assertEqual(group.frames[1].glTextureNum, -1, "no texture in dedicated");
  assertEqual(mod._textures.size, 0, "no GPU textures tracked");
});

Deno.test("Mod_LoadSpriteModel works when called directly and restores model_state.loadmodel", () => {
  const bytes = buildSpr({
    frames: [{
      type: types_mod.SPR_SINGLE,
      origin: [-2, 2],
      width: 4,
      height: 4,
    }],
  });
  const mod = new types_mod.Model();
  mod.name = "progs/direct_sprite.spr";

  const sentinel = new types_mod.Model();
  sentinel.name = "sentinel";
  const prev = state_mod.modelState.loadmodel;
  state_mod.modelState.loadmodel = sentinel;
  try {
    sprite_mod.modLoadSpriteModel(mod, bytes.buffer);
    assertEqual(
      state_mod.modelState.loadmodel,
      sentinel,
      "loadmodel restored after direct load",
    );
    assertEqual(mod.type, types_mod.mod_sprite, "mod.type set");
    const frame = singleFrame(spriteOf(mod.cache.data), 0);
    assertEqual(
      rTexture(frame.glTextureNum)?.name,
      "progs/direct_sprite.spr_0",
      "frame name uses passed mod.name",
    );
    assertEqual(
      mod._textures.has(frame.glTextureNum),
      true,
      "texture attached to mod._textures",
    );
  } finally {
    state_mod.modelState.loadmodel = prev;
  }
});

Deno.test("Mod_LoadSpriteModel loads a 32-bit sprite's RGBA frames, as Quakespasm-Spiked", () => {
  // two 2x1 frames: a red texel beside a transparent one, then two green
  const bytes = buildSpr({
    version: types_mod.SPRITE32_VERSION,
    frames: [
      {
        type: types_mod.SPR_SINGLE,
        origin: [-1, 0],
        width: 2,
        height: 1,
        pixels: new Uint8Array([255, 0, 0, 128, 0, 0, 0, 0]),
      },
      {
        type: types_mod.SPR_SINGLE,
        origin: [-1, 0],
        width: 2,
        height: 1,
        pixels: new Uint8Array([0, 255, 0, 255, 0, 255, 0, 255]),
      },
    ],
  });
  const { sprite } = loadSprViaPack(bytes);

  const red = texelsOf(rTexture(singleFrame(sprite, 0).glTextureNum));
  assertEqual([...red.slice(0, 4)].join(), "255,0,0,128", "alpha is kept");
  assertEqual(red[7], 0, "transparent texel");
  assertEqual(red[4], 255, "transparent texel takes its neighbour's colour");
  const green = texelsOf(rTexture(singleFrame(sprite, 1).glTextureNum));
  assertEqual(green[1], 255, "the second frame starts after 4 bytes a texel");
});

Deno.test("Mod_LoadSpriteModel warns about another version and loads no frames", () => {
  const { mod, sprite } = loadSprViaPack(buildSpr({
    version: 2,
    frames: [{
      type: types_mod.SPR_SINGLE,
      origin: [0, 0],
      width: 2,
      height: 2,
    }],
  }));
  assertEqual(mod.type, types_mod.mod_sprite, "still a sprite");
  assertEqual(sprite.frames.length, 0, "nothing to draw");
});

Deno.test("Mod_LoadSpriteModel validates header, version, intervals, and buffer bounds", () => {
  const makeMod = (name: string) => {
    const m = new types_mod.Model();
    m.name = name;
    return m;
  };

  assertThrows(
    () =>
      sprite_mod.modLoadSpriteModel(makeMod("short.spr"), new ArrayBuffer(20)),
    /^Host_Error: .*truncated/,
    "header shorter than 36 bytes",
  );

  // As in C, the loader takes any type; the renderer skips one it doesn't know
  const oddType = makeMod("oddtype.spr");
  sprite_mod.modLoadSpriteModel(
    oddType,
    buildSpr({
      type: 99,
      frames: [{
        type: types_mod.SPR_SINGLE,
        origin: [0, 0],
        width: 2,
        height: 2,
      }],
    }).buffer,
  );
  assertEqual(
    spriteOf(oddType.cache.data).type,
    99,
    "unknown sprite type loads",
  );

  assertThrows(
    () =>
      sprite_mod.modLoadSpriteModel(
        makeMod("zeroframes.spr"),
        buildSpr({ numframesOverride: 0 }).buffer,
      ),
    /Invalid # of frames: 0/,
    "zero frames",
  );

  // Truncated before frame type
  assertThrows(
    () =>
      sprite_mod.modLoadSpriteModel(
        makeMod("trunc_ft.spr"),
        buildSpr({ numframesOverride: 1 }).buffer,
      ),
    /^Host_Error: .*truncated/,
    "truncated before frametype",
  );

  // Truncated pixel data inside single frame
  const validSingle = buildSpr({
    frames: [{
      type: types_mod.SPR_SINGLE,
      origin: [0, 0],
      width: 8,
      height: 8,
    }],
  });
  assertThrows(
    () =>
      sprite_mod.modLoadSpriteModel(
        makeMod("trunc_pix.spr"),
        validSingle.buffer.slice(0, validSingle.byteLength - 4),
      ),
    /^Host_Error: .*truncated/,
    "truncated frame pixels",
  );

  // Negative frame dimensions
  const negDim = buildSpr({
    frames: [{
      type: types_mod.SPR_SINGLE,
      origin: [0, 0],
      width: 2,
      height: 2,
    }],
  });
  new DataView(negDim.buffer).setInt32(36 + 4 + 8, -4, true);
  assertThrows(
    () => sprite_mod.modLoadSpriteModel(makeMod("negdim.spr"), negDim.buffer),
    /invalid dimensions/,
    "negative width",
  );

  // Group with interval <= 0
  const badInterval = buildSpr({
    frames: [
      {
        type: types_mod.SPR_GROUP,
        intervals: [0.1, 0.0],
        frames: [
          { origin: [0, 0], width: 2, height: 2 },
          { origin: [0, 0], width: 2, height: 2 },
        ],
      },
    ],
  });
  assertThrows(
    () =>
      sprite_mod.modLoadSpriteModel(makeMod("badiv.spr"), badInterval.buffer),
    /interval<=0/,
    "non-positive group interval",
  );

  // Group with truncated intervals
  const validGroup = buildSpr({
    frames: [
      {
        type: types_mod.SPR_GROUP,
        intervals: [0.1, 0.2],
        frames: [
          { origin: [0, 0], width: 2, height: 2 },
          { origin: [0, 0], width: 2, height: 2 },
        ],
      },
    ],
  });
  assertThrows(
    () =>
      sprite_mod.modLoadSpriteModel(
        makeMod("trunc_grp.spr"),
        validGroup.buffer.slice(0, 36 + 4 + 4 + 4), // stops mid-intervals
      ),
    /^Host_Error: .*truncated/,
    "truncated group intervals",
  );
});
