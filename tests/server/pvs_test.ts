// pvs.ts: the fat PVS and the skyroom.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import { sv } from "../../src/server/state.ts";
import {
  svAddSkyRoomToPVS,
  svFatPVS,
  svParseSkyRoom,
} from "../../src/server/pvs.ts";
import { CONTENTS_EMPTY } from "../../src/sim/model/bspfile.ts";
import { withSavedServer } from "../support/sv_client_fixtures.ts";
await import("../support/server_calls.ts");

Deno.test("SV_FatPVS is sized from the world model, not a fixed MAX_MAP_LEAFS", () => {
  withSavedServer(() => {
    const leaf = {
      contents: CONTENTS_EMPTY,
      compressedVis: null,
      compressedVisOffset: 0,
    };
    for (const numleafs of [8192, 20000]) {
      sv.worldmodel = { numleafs, leafs: [{}], nodes: [leaf] };
      const pvs = svFatPVS(new Float32Array(3));
      const fatbytes = (numleafs + 31) >> 3;
      // The bits come from modLeafPVS, whose buffer known.ts still
      // sizes from MAX_MAP_LEAFS, so only check fatpvs' own size here.
      assert(
        pvs.length >= fatbytes,
        `${numleafs} leafs: fatpvs has ${pvs.length} bytes, needs ${fatbytes}`,
      );
      assert(
        pvs[0] === 0xff,
        `${numleafs} leafs: no-vis leaf should see everything`,
      );
    }
  });
});

// Quakespasm-Spiked SV_SetupSkyRoom, SV_WriteEntitiesToClient
Deno.test("the worldspawn skyroom's PVS is added to the viewer's", () => {
  assert(svParseSkyRoom('{\n"classname" "worldspawn"\n}') === null, "none");
  const room = svParseSkyRoom('{\n"_skyroom" "100 0 0 0.5 10 0 0 1"\n}');
  assert(room !== null && room[0] === 100 && room[3] === 0.5, "x and paralax");

  withSavedServer(() => {
    const leaf = (bits) => ({
      contents: CONTENTS_EMPTY,
      compressedVis: new Uint8Array([bits]),
      compressedVisOffset: 0,
    });
    // x > 50 is the room, which sees leaf 2; the viewer's side sees leaf 1
    const node = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 50 },
      children: [leaf(2), leaf(1)],
    };
    sv.worldmodel = { numleafs: 8, leafs: [{}], nodes: [node] };
    const org = new Float32Array(3);

    sv.skyroomPos = null;
    let pvs = svFatPVS(org);
    svAddSkyRoomToPVS(org);
    assert(pvs[0] === 1, `no skyroom: ${pvs[0]}`);

    sv.skyroomPos = room;
    pvs = svFatPVS(org);
    svAddSkyRoomToPVS(org);
    assert(pvs[0] === 3, `with the skyroom: ${pvs[0]}`);
    assert(org[0] === 0, "the view origin is left alone");
    sv.skyroomPos = null;
  });
});
