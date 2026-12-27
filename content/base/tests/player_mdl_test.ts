// The base's player model (docs/wiki/base-content.md): the generator is
// deterministic, its frames are the QuakeC's, the mesh is wound the way
// Quake's are, the skin has the player's colour ranges, and the engine's
// alias model loader reads it (mesh and skin) as the client does.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { handPack } from "../../../tests/support/hand_pack.ts";
import { aliasOf } from "../../../tests/support/model_parts.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const types_mod = await import("../../../src/sim/model/types.ts");

const model_mod = await import("../../../src/sim/model/load.ts");
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { TR_BindClient } = await import("../../../tests/support/render_bind.ts");
TR_BindClient();
const { Mdl_Parse, Mdl_SignedVolume } = await import(
  "../gen/mdlview.ts"
);
const {
  PLAYER_MDL_FRAMES,
  PLAYER_MDL_NAME,
  PLAYER_SKIN_HEIGHT,
  PLAYER_SKIN_WIDTH,
  PlayerMdl_Build,
} = await import("../gen/player_mdl.ts");
await import("../../../tests/support/model_bind.ts");

Deno.test("base player.mdl: two builds give identical bytes, named as the pak has it", () => {
  const a = PlayerMdl_Build();
  const b = PlayerMdl_Build();
  assertEqual(a.length, b.length, "size");
  assert(a.every((v, i) => v === b[i]), "same bytes");
  assertEqual(PLAYER_MDL_NAME, "progs/player.mdl", "name");
});

Deno.test("base player.mdl: frames, mesh winding and skin ranges", () => {
  const mdl = Mdl_Parse(PlayerMdl_Build());
  // the QuakeC's FRAME_STAND (0) and FRAME_AIR (1), content/base/qc/defs.qc
  assertEqual(PLAYER_MDL_FRAMES.join(), "stand,air", "frame names");
  assertEqual(
    mdl.frames.map((f) => f.name).join(),
    PLAYER_MDL_FRAMES.join(),
    "frames in the file",
  );
  assertEqual(mdl.skinwidth, PLAYER_SKIN_WIDTH, "skin width");
  assertEqual(mdl.skinheight, PLAYER_SKIN_HEIGHT, "skin height");
  assertEqual(mdl.skin.length, PLAYER_SKIN_WIDTH * PLAYER_SKIN_HEIGHT, "skin");

  // Quake's triangles are clockwise seen from outside: negative volume
  for (let f = 0; f < mdl.frames.length; f++) {
    assert(Mdl_SignedVolume(mdl, f) < 0, "frame " + f + " is wound outward");
  }
  for (const tri of mdl.tris) {
    for (const i of tri) assert(i >= 0 && i < mdl.verts.length, "index " + i);
  }
  for (const v of mdl.verts) {
    assert(v.s >= 0 && v.s < PLAYER_SKIN_WIDTH, "s " + v.s);
    assert(v.t >= 0 && v.t < PLAYER_SKIN_HEIGHT, "t " + v.t);
  }

  // the colours the engine translates for the player: the shirt (16-31)
  // and the trousers (96-111), and nothing else of the skin in them
  const count = (lo: number, hi: number) =>
    mdl.skin.filter((p) => p >= lo && p <= hi).length;
  assert(count(16, 31) > 200, "shirt pixels: " + count(16, 31));
  assert(count(96, 111) > 100, "trousers pixels: " + count(96, 111));
});

Deno.test("base player.mdl: the engine's loader reads the mesh and the skin", () => {
  const bytes = PlayerMdl_Build();
  const parsed = Mdl_Parse(bytes);
  comAddPack(handPack({
    files: [{ name: PLAYER_MDL_NAME, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const mod = model_mod.modForName(PLAYER_MDL_NAME, true);
  assertEqual(mod.type, types_mod.mod_alias, "an alias model");
  const hdr = aliasOf(model_mod.modExtradata(mod));
  assertEqual(hdr.numframes, parsed.frames.length, "frames");
  assertEqual(hdr.numverts, parsed.verts.length, "verts");
  assertEqual(hdr.numtris, parsed.tris.length, "tris");
  assertEqual(hdr.skinwidth, PLAYER_SKIN_WIDTH, "skin width");
  assertEqual(hdr.skinheight, PLAYER_SKIN_HEIGHT, "skin height");
  assert(hdr.glTextureNum[0][0] !== undefined, "the skin has a texture");
  // the player's hull is -16..16 on x and y and -24..32 on z: standing, the
  // model fits in it, and the wings spread past it only sideways
  for (let f = 0; f < parsed.frames.length; f++) {
    for (const [x, y, z] of parsed.frames[f].verts) {
      assert(z >= -24 && z <= 32, "frame " + f + " z " + z);
      assert(Math.abs(x) <= 16, "frame " + f + " x " + x);
      if (f === 0) assert(Math.abs(y) <= 16, "stand y " + y);
    }
  }
});
