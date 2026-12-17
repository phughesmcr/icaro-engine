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
import { makeBrushModel } from "../support/brush_model.ts";
await import("../support/server_calls.ts");

Deno.test("SV_FatPVS is sized from the world model, not a fixed MAX_MAP_LEAFS", () => {
  withSavedServer(() => {
    for (const numleafs of [8192, 20000]) {
      sv.worldmodel = makeBrushModel({ root: { contents: CONTENTS_EMPTY } });
      sv.worldmodel.numleafs = numleafs;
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
    // x > 50 is the room, which sees leaf 2; the viewer's side sees leaf 1
    sv.worldmodel = makeBrushModel({
      root: {
        plane: { normal: [1, 0, 0], dist: 50 },
        children: [
          { contents: CONTENTS_EMPTY, visofs: 1 },
          { contents: CONTENTS_EMPTY, visofs: 0 },
        ],
      },
      visdata: new Uint8Array([1, 2]),
    });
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
