// pvs.ts: the fat PVS and the skyroom.

import { assert } from "../support/assert.ts";
import { sv } from "../../src/server/state.ts";
import {
  svAddPortalsToPVS,
  svAddSkyRoomToPVS,
  svFatPVS,
  svParseSkyRoom,
} from "../../src/server/pvs.ts";
import { CONTENTS_EMPTY } from "../../src/sim/model/bspfile.ts";
import { SOLID_PORTAL } from "../../src/sim/limits.ts";
import { svClearWorld, svLinkEdict } from "../../src/sim/world.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { serverState } from "../support/server_state.ts";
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

    // its camera moves with the viewer, at paralax: x 60, then 40
    // as Quakespasm-Spiked; FTEQW adds only the fixed point
    for (const [x, seen] of [[-80, 3], [-120, 1]]) {
      org[0] = x;
      pvs = svFatPVS(org);
      svAddSkyRoomToPVS(org);
      assert(pvs[0] === seen, `from x ${x}: ${pvs[0]}`);
    }
    sv.skyroomPos = null;
  });
});

// FTEQW SOLID_PORTAL: what a portal in view shows is sent too
Deno.test("a portal in the PVS adds what its partner faces", () => {
  withSavedServer(() => {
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
    sv.worldmodel.mins = new Float32Array([-4096, -4096, -4096]);
    sv.worldmodel.maxs = new Float32Array([4096, 4096, 4096]);
    sv.edicts = prAllocEdicts(4, 105);
    sv.numEdicts = 4;
    sv.maxEdicts = 4;
    serverState.sv = sv;
    svClearWorld(sv.world);
    // the viewer at the origin sees leaf 1, x > 50, which sees leaf 2
    const portal = (ent: Edict, x: number, yaw: number, skin: number) => {
      ent.v.origin.set([x, 0, 0]);
      ent.v.angles.set([0, yaw, 0]);
      ent.v.mins.set([-1, -32, -32]);
      ent.v.maxs.set([1, 32, 32]);
      ent.v.modelindex = 2;
      ent.v.solid = SOLID_PORTAL;
      ent.v.skin = skin;
      svLinkEdict(sv.world, ent, false);
    };
    const org = new Float32Array(3);
    const near = sv.edicts[1], far = sv.edicts[2];
    const pvsWith = () => {
      const pvs = svFatPVS(org);
      svAddPortalsToPVS(pvs);
      return pvs[0];
    };

    assert(pvsWith() === 1, "no portals");
    portal(near, 100, 180, 1);
    assert(pvsWith() === 1, "no partner");
    // svAddToFatPVS takes in leafs within 8 units of the partner's exit
    portal(far, 70, 0, 2);
    assert(pvsWith() === 1, "another pair's key");
    far.v.skin = 1;
    assert(pvsWith() === 3, "its partner faces leaf 1");
    portal(far, 20, 0, 1);
    assert(pvsWith() === 1, "its partner is on the viewer's side");
    portal(far, 70, 0, 0);
    portal(near, 100, 180, 0);
    assert(pvsWith() === 1, "skin 0 pairs nothing");
  });
});
