// The model loaders skip drawing data when there is no model uploader and
// client assets are off (the Deno game server): alias display lists, texels, RGBA
// textures and warp polygons.
// A dedicated load must still give everything the server reads; a client
// load must still give the drawing data.

import {
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import {
  aliasOf,
  assertBrush,
  type BrushModel,
  texelsOf,
} from "../../support/model_parts.ts";
import type { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import type { Model } from "../../../src/sim/model/types.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const types_mod = await import("../../../src/sim/model/types_alias.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const { TR_AsDedicated, TR_BindClient } = await import(
  "../../support/render_bind.ts"
);
TR_BindClient();
const { comAddPack, comEnsureFile, comFindFile } = await import(
  "../../../src/fs/game_files.ts"
);
const { GD_MAPS } = await import("../../../src/platform/deno/game_data.ts");
const { TD_Mount } = await import("../../support/test_data.ts");
const { rTexture } = await import(
  "../../../src/render/texture_handles.ts"
);
await import("../../support/model_bind.ts");

// A two-frame, one-triangle MDL with a single 8x8 skin. Scale (2, 1, 0.5)
// and scaleOrigin (-10, 4, -24); frame 1's vertices reach further than
// frame 0's, so the bounds must cover every pose.
const FRAME_VERTS = [
  [[0, 3, 10], [5, 0, 20], [2, 1, 30]],
  [[1, 9, 12], [4, 2, 96], [3, 4, 16]],
];

function buildMdl() {
  const numverts = 3;
  const numframes = FRAME_VERTS.length;
  const size = 84 + 4 + 64 + numverts * 12 + 16 +
    numframes * (4 + 24 + numverts * 4);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  const scale = [2, 1, 0.5], origin = [-10, 4, -24];
  for (let i = 0; i < 3; i++) {
    view.setFloat32(8 + i * 4, scale[i], true);
    view.setFloat32(20 + i * 4, origin[i], true);
  }
  view.setInt32(48, 1, true);
  view.setInt32(52, 8, true);
  view.setInt32(56, 8, true);
  view.setInt32(60, numverts, true);
  view.setInt32(64, 1, true);
  view.setInt32(68, numframes, true);
  view.setInt32(76, 8, true); // flags
  view.setInt32(72, 1, true); // synctype
  view.setFloat32(80, 1, true);

  let pos = 84 + 4;
  bytes.fill(15, pos, pos + 64);
  pos += 64;
  for (let i = 0; i < numverts; i++, pos += 12) {
    view.setInt32(pos + 4, i * 2, true);
    view.setInt32(pos + 8, i, true);
  }

  view.setInt32(pos, 1, true);
  for (let j = 0; j < 3; j++) view.setInt32(pos + 4 + j * 4, j, true);
  pos += 16;
  for (let f = 0; f < numframes; f++) {
    view.setInt32(pos, types_mod.ALIAS_SINGLE, true);
    pos += 4;
    bytes.set(new TextEncoder().encode("stand" + (f + 1)), pos + 8);
    pos += 24;
    for (const v of FRAME_VERTS[f]) {
      bytes.set(v, pos);
      pos += 4;
    }
  }
  return bytes;
}

let serial = 0;

function loadAlias(dedicated: boolean): { mod: Model; hdr: AliasHdr } {
  const load = () => {
    const bytes = buildMdl();
    const name = "progs/__ded_" + (serial++) + ".mdl";
    comAddPack(handPack({
      files: [{ name: name, filepos: 0, filelen: bytes.length }],
      data: bytes.buffer,
    }));
    const mod = model_mod.modForName(name, true);
    return { mod, hdr: aliasOf(model_mod.modExtradata(mod)) };
  };
  return dedicated ? TR_AsDedicated(load) : load();
}

Deno.test("an alias model loads what the server reads in both modes, and drawing data only for a client", () => {
  const ded = loadAlias(true);
  const cl = loadAlias(false);

  for (const { mod, hdr } of [ded, cl]) {
    assertEqual(mod.numframes, 2, "numframes");
    assertEqual(mod.synctype, 1, "synctype");
    assertEqual((mod.flags & 8) !== 0, true, "flags");
    // QuakeSpasm and Ironwail's Mod_CalcAliasBounds, over both frames
    // (v * scale + scale_origin), not id's +/-16
    assertEqual(
      Array.from(mod.mins).join(),
      [0 * 2 - 10, 0 * 1 + 4, 10 * 0.5 - 24].join(),
      "mins",
    );
    assertEqual(
      Array.from(mod.maxs).join(),
      [5 * 2 - 10, 9 * 1 + 4, 96 * 0.5 - 24].join(),
      "maxs",
    );
    assertEqual(hdr.numskins, 1, "numskins");
    assertEqual(hdr.numverts, 3, "numverts");
    assertEqual(hdr.numtris, 1, "numtris");
    assertEqual(hdr.numposes, 2, "numposes");
    assertEqual(hdr.frames[0].name, "stand1", "frame name");
  }

  assertEqual(ded.hdr.posedata, null, "dedicated: no posedata");
  assertEqual(ded.hdr.commands, null, "dedicated: no commands");
  assertEqual(ded.hdr.texels[0], 0, "dedicated: no texels");
  // no uploader, so no texture object
  assertEqual(ded.hdr.glTextureNum[0][0], -1, "dedicated: no skin texture");

  assertEqual(cl.hdr.posedata?.length, 2, "client: posedata");
  assertExists(cl.hdr.commands);
  assertEqual(cl.hdr.commands.length > 0, true, "client: commands");
  const texels = cl.hdr.texels[0];
  assertInstanceOf(texels, Uint8Array);
  assertEqual(texels.length, 64, "client: texels");
  assertEqual(
    texelsOf(rTexture(cl.hdr.glTextureNum[0][0])).length,
    8 * 8 * 4,
    "client: RGBA pixels",
  );
});

// A real map with water: the data's level map (GD_MAPS.level)
Deno.test("a brush model keeps its hulls in both modes, and what only a renderer reads for a client", async () => {
  await TD_Mount();
  const name = "maps/" + GD_MAPS.level + ".bsp";
  if (await comEnsureFile(name) !== true) throw new Error(name + " missing");
  const found = comFindFile(name);
  assertExists(found?.data);
  const bytes = found.data.slice();
  const results: { mod: BrushModel }[] = [];
  for (const dedicated of [true, false]) {
    const load = () => {
      const name = "maps/__ded_" + (serial++) + ".bsp";
      comAddPack(handPack({
        files: [{ name: name, filepos: 0, filelen: bytes.length }],
        data: bytes.buffer,
      }));
      const mod = model_mod.modForName(name, true);
      assertBrush(mod);
      results.push({ mod });
    };
    if (dedicated) TR_AsDedicated(load);
    else load();
  }

  const [ded, cl] = results;
  assertEqual(ded.mod.numsurfaces > 0, true, "has surfaces");
  assertEqual(ded.mod.numsurfaces, cl.mod.numsurfaces, "numsurfaces");
  assertEqual(
    ded.mod.hulls[1].lastclipnode,
    cl.mod.hulls[1].lastclipnode,
    "hull 1 clipnodes",
  );
  assertEqual(ded.mod.numleafs, cl.mod.numleafs, "numleafs");
  assertEqual(ded.mod.maxs[0], cl.mod.maxs[0], "maxs");
  // Ironwail's clip box, which setmodel gives a brush model, starts as its
  // bounds
  for (const { mod } of results) {
    assertEqual(mod.clipmins.join(), mod.mins.join(), "clipmins");
    assertEqual(mod.clipmaxs.join(), mod.maxs.join(), "clipmaxs");
    assertEqual(mod.maxs[0] > mod.mins[0], true, "a box, not zero");
  }
  // a server's QuakeC can ask for a surface's texture name, never its pixels
  const names = (mod: Model) => mod.textures?.map((t) => t?.name).join();
  const pixels = (mod: Model) =>
    mod.textures?.some((t) => t !== null && t.pixels !== null) === true;
  assertEqual(names(ded.mod), names(cl.mod), "texture names");
  assertEqual(!pixels(ded.mod), true, "dedicated: no texture pixels");
  assertEqual(!pixels(cl.mod), false, "client: texture pixels");
  const drawn = ({ mod: { surfaces, nodes, leafs } }: { mod: BrushModel }) =>
    [surfaces.extents, nodes.minmaxs, leafs.visframe].map((a) => a.length);
  assertEqual(drawn(ded).join(), "0,0,0", "dedicated: no draw-only fields");
  const { numsurfaces, numnodes, leafs } = cl.mod;
  assertEqual(
    drawn(cl).join(),
    [numsurfaces * 2, numnodes * 6, leafs.length].join(),
    "client: draw-only fields",
  );
});
