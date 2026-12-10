// The model loaders skip drawing data when there is no model uploader and
// client assets are off (the Deno game server): alias display lists, texels, RGBA
// textures and warp polygons.
// A dedicated load must still give everything the server reads; a client
// load must still give the drawing data.

import { assertEqual } from "../../support/assert.js";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const types_mod = await import("../../../src/core/model/mod_types.ts");
const model_mod = await import("../../../src/core/model/model.ts");
const { TR_AsDedicated, TR_BindClient } = await import(
  "../../support/render_bind.js"
);
TR_BindClient();
const { COM_AddPack, COM_EnsureFile, COM_FindFile } = await import(
  "../../../src/core/pak/pak.ts"
);
const { GD_MAPS } = await import("../../../gamedata/game_data.ts");
const { TD_Mount } = await import("../../support/test_data.js");

// A one-frame, one-triangle MDL with a single 8x8 skin
function buildMdl() {
  const numverts = 3;
  const size = 84 + 4 + 64 + numverts * 12 + 16 + 4 + 24 + numverts * 4;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, 1, true);
  view.setInt32(48, 1, true);
  view.setInt32(52, 8, true);
  view.setInt32(56, 8, true);
  view.setInt32(60, numverts, true);
  view.setInt32(64, 1, true);
  view.setInt32(68, 1, true);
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
  view.setInt32(pos, types_mod.ALIAS_SINGLE, true);
  pos += 4;
  bytes.set(new TextEncoder().encode("stand1"), pos + 8);
  return bytes;
}

let serial = 0;

function loadAlias(dedicated) {
  const load = () => {
    const bytes = buildMdl();
    const name = "progs/__ded_" + (serial++) + ".mdl";
    COM_AddPack({
      files: [{ name: name, filepos: 0, filelen: bytes.length }],
      data: bytes.buffer,
    });
    const mod = model_mod.Mod_ForName(name, true);
    return { mod, hdr: model_mod.Mod_Extradata(mod) };
  };
  return dedicated ? TR_AsDedicated(load) : load();
}

Deno.test("an alias model loads what the server reads in both modes, and drawing data only for a client", () => {
  const ded = loadAlias(true);
  const cl = loadAlias(false);

  for (const { mod, hdr } of [ded, cl]) {
    assertEqual(mod.numframes, 1, "numframes");
    assertEqual(mod.synctype, 1, "synctype");
    assertEqual((mod.flags & 8) !== 0, true, "flags");
    assertEqual(mod.mins[0], -16, "mins");
    assertEqual(mod.maxs[2], 16, "maxs");
    assertEqual(hdr.numskins, 1, "numskins");
    assertEqual(hdr.numverts, 3, "numverts");
    assertEqual(hdr.numtris, 1, "numtris");
    assertEqual(hdr.numposes, 1, "numposes");
    assertEqual(hdr.frames[0].name, "stand1", "frame name");
  }

  assertEqual(ded.hdr.posedata, null, "dedicated: no posedata");
  assertEqual(ded.hdr.commands, null, "dedicated: no commands");
  assertEqual(ded.hdr.texels[0], 0, "dedicated: no texels");
  // no uploader, so no texture object (docs/design/engine-interfaces.md 2.2)
  assertEqual(ded.hdr.gl_texturenum[0][0], null, "dedicated: no skin texture");

  assertEqual(cl.hdr.posedata.length, 1, "client: posedata");
  assertEqual(cl.hdr.commands.length > 0, true, "client: commands");
  assertEqual(cl.hdr.texels[0].length, 64, "client: texels");
  assertEqual(
    cl.hdr.gl_texturenum[0][0].image.data.length,
    8 * 8 * 4,
    "client: RGBA pixels",
  );
});

// A real map with water: the data's level map (GD_MAPS.level)
Deno.test("a brush model keeps its hulls and extents in both modes, and warp polygons only for a client", async () => {
  await TD_Mount();
  const name = "maps/" + GD_MAPS.level + ".bsp";
  if (await COM_EnsureFile(name) !== true) throw new Error(name + " missing");
  const found = COM_FindFile(name);
  const bytes = found.data.slice();
  const results = [];
  for (const dedicated of [true, false]) {
    const load = () => {
      const name = "maps/__ded_" + (serial++) + ".bsp";
      COM_AddPack({
        files: [{ name: name, filepos: 0, filelen: bytes.length }],
        data: bytes.buffer,
      });
      const mod = model_mod.Mod_ForName(name, true);
      let polys = 0, extents = 0;
      for (const s of mod.surfaces) {
        if (s.polys != null) polys++;
        extents += s.extents[0] + s.extents[1] + s.texturemins[0];
      }

      results.push({ mod, polys, extents });
    };
    if (dedicated) TR_AsDedicated(load);
    else load();
  }

  const [ded, cl] = results;
  assertEqual(ded.mod.numsurfaces > 0, true, "has surfaces");
  assertEqual(ded.mod.numsurfaces, cl.mod.numsurfaces, "numsurfaces");
  assertEqual(ded.extents, cl.extents, "extents and texturemins");
  assertEqual(
    ded.mod.hulls[1].lastclipnode,
    cl.mod.hulls[1].lastclipnode,
    "hull 1 clipnodes",
  );
  assertEqual(ded.mod.numleafs, cl.mod.numleafs, "numleafs");
  assertEqual(ded.mod.maxs[0], cl.mod.maxs[0], "maxs");
  assertEqual(ded.polys, 0, "dedicated: no warp polygons");
  assertEqual(cl.polys > 0, true, "client: warp polygons");
});
