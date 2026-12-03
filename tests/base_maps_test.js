// The base's maps (docs/base-content.md, step 5): `start` and `next` are in
// the pak, load as the engine's BSP29 loader reads them, and play: the player
// spawns inside the room, stands on the floor under physics, can't leave it
// through a wall with any of the three hulls, and `start`'s exit trigger
// changes the level. The server is Quake's game module running the base's own
// progs.dat and progs/player.mdl (step 6), mounted from the pak built in
// memory, so no data folder is needed. The player is the QuakeC's
// PutClientInServer. tests/base_play_test.js plays the same maps through the
// whole host.

import { fileURLToPath } from "node:url";
import {
  COM_AddPack,
  COM_EnsureFile,
  COM_LoadPackFile,
} from "../src/core/pak.ts";
import { COM_InitArgv, LOC_Init } from "../src/core/common.ts";
import { Cbuf_Init, Cbuf_IsEmpty, Cmd_Init } from "../src/core/cmd.ts";
import { quakeGame } from "../src/games/quake/game.ts";
import { Host_InitCommands } from "../src/core/host_cmd.ts";
import { campaign, horde, sv_cheats } from "../src/core/host.ts";
import { Cvar_RegisterVariable } from "../src/core/cvar.ts";
import { server_context } from "../src/core/server_context.ts";
import { Memory_Init } from "../src/core/zone.ts";
import { GetEdictFieldValue, PR_Init } from "../src/core/pr_edict.ts";
import { EDICT_TO_PROG, PR_GetString } from "../src/core/progs.ts";
import { SV_Init, SV_SpawnServer } from "../src/core/server/sv_main.ts";
import { SV_Physics } from "../src/core/server/sv_phys.ts";
import {
  SV_HullPointContents,
  SV_LinkEdict,
  SV_PointContents,
  SV_TestEntityPosition,
} from "../src/core/server/world.ts";
import {
  client_t,
  FL_ONGROUND,
  MOVETYPE_FLY,
  MOVETYPE_WALK,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
  sv,
  svs,
} from "../src/core/server/server.ts";
import { PR_ExecuteProgram } from "../src/core/pr_exec.ts";
import {
  Mod_Init,
  Mod_SetLoadClientAssets,
  R_InitTextures,
} from "../src/core/model.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { host_state, host_timing } from "../src/core/host_state.ts";
import * as bspfile from "../src/core/bspfile.ts";
import { SURF_PLANEBACK } from "../src/core/mod_types.ts";
import { Base_Build } from "../tools/base/build.js";
import { BASE_MAP_NAMES, Map_Describe } from "../tools/base/map.js";
import {
  Room_Build,
  ROOM_HULLS,
  Room_Parse,
  ROOM_TILE,
} from "../tools/base/room.js";
import { Base_ReadSources } from "../tools/base/sources.js";
import { MAPTEX_FLOOR, MAPTEX_WALL } from "../tools/base/maptex.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));

function assert(cond, message) {
  if (cond !== true) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

// The base pak, in memory, and the descriptions it was built from
const sources = Base_ReadSources(BASE_DIR);
const pakBytes = Base_Build(sources);
const descs = new Map(
  BASE_MAP_NAMES.map((
    n,
  ) => [n.slice("maps/".length, -".bsp".length), Map_Describe(sources, n)]),
);

// server/game_server.js Host_Init_Server with the stub game and no network
const realLog = console.log;
const quiet = globalThis.__ICARO_QUIET_LOGS;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
try {
  COM_InitArgv(["base_maps_test"]);
  server_context.game = quakeGame;
  Memory_Init();
  Cbuf_Init();
  Cmd_Init(quakeGame.defaultCfg);
  Host_InitCommands(quakeGame);
  Mod_SetLoadClientAssets(false);
  svs.maxclients = 1;
  svs.maxclientslimit = 1;
  svs.clients = [new client_t()];
  PR_Init(quakeGame.progs);
  Mod_Init();
  R_InitTextures();
  SV_Init();
  Cvar_RegisterVariable(campaign);
  Cvar_RegisterVariable(horde);
  Cvar_RegisterVariable(sv_cheats);
  LOC_Init();
  COM_AddPack(COM_LoadPackFile("base.pak", pakBytes.buffer.slice(0)));
  host_timing.host_frametime = 0.05;
} finally {
  console.log = realLog;
  globalThis.__ICARO_QUIET_LOGS = quiet;
}

/** Spawns a map; returns { desc, player, start, trigger } */
async function spawn(name) {
  const realLog = console.log;
  console.log = () => {};
  try {
    assertEqual(
      await COM_EnsureFile("maps/" + name + ".bsp"),
      true,
      name + " is in the pak",
    );
    // the previous map's player slot must not be sent a signon
    svs.clients[0].active = false;
    Cbuf_Init(); // the last map's changelevel command, if it was issued
    SV_SpawnServer(name);
  } finally {
    console.log = realLog;
  }
  assertEqual(sv.active, true, "could not spawn " + name);

  let start = null;
  let trigger = null;
  for (let e = 2; e < sv.num_edicts; e++) {
    const ent = sv.edicts[e];
    if (ent.free === true) continue;
    const cls = PR_GetString(ent.v.classname);
    if (cls === "info_player_start") start = ent;
    else if (cls === "trigger_changelevel") trigger = ent;
    else throw new Error("unexpected entity " + cls);
  }
  // The client slot is the player, put in the level by the QuakeC as the
  // server does for a client that has signed on
  svs.clients[0].active = true;
  const player = sv.edicts[1];
  host_state.sv_player = player;
  qcvm.pr_global_struct.time = sv.time;
  qcvm.pr_global_struct.self = EDICT_TO_PROG(player);
  const realLog2 = console.log;
  console.log = () => {};
  try {
    PR_ExecuteProgram(qcvm.pr_global_struct.PutClientInServer);
  } finally {
    console.log = realLog2;
  }
  assertEqual(PR_GetString(player.v.classname), "player", "classname");
  assertEqual(player.v.solid, SOLID_SLIDEBOX, "solid");
  assertEqual(player.v.movetype, MOVETYPE_WALK, "movetype");
  return { desc: descs.get(name), player, start, trigger };
}

/** Puts the player in a hull of this index (0 a point, 1 and 2 as Quake's) */
function sizePlayer(player, hull) {
  const h = hull === 0 ?
    { mins: [0, 0, 0], maxs: [0, 0, 0] } :
    ROOM_HULLS[hull];
  for (let i = 0; i < 3; i++) {
    player.v.mins[i] = h.mins[i];
    player.v.maxs[i] = h.maxs[i];
    player.v.size[i] = h.maxs[i] - h.mins[i];
  }
  return h;
}

function place(player, x, y, z) {
  player.v.origin[0] = x;
  player.v.origin[1] = y;
  player.v.origin[2] = z;
  player.v.velocity[0] = 0;
  player.v.velocity[1] = 0;
  player.v.velocity[2] = 0;
  player.v.flags = (player.v.flags | 0) & ~FL_ONGROUND;
  SV_LinkEdict(player, false);
}

function frames(n) {
  const realLog = console.log;
  console.log = () => {};
  try {
    for (let i = 0; i < n; i++) SV_Physics();
  } finally {
    console.log = realLog;
  }
}

Deno.test("base maps: both are in the pak, and every description builds the same bytes twice", () => {
  assertEqual(BASE_MAP_NAMES.join(), "maps/start.bsp,maps/next.bsp", "names");
  for (const [name, desc] of descs) {
    const a = Room_Build(desc);
    const b = Room_Build(desc);
    assertEqual(a.length, b.length, name + " length");
    assert(a.every((v, i) => v === b[i]), name + " is not deterministic");
    assertEqual(
      new DataView(a.buffer).getInt32(0, true),
      bspfile.BSPVERSION,
      name + " version",
    );
  }
});

Deno.test("base maps: Room_Parse refuses a bad description", () => {
  const good = descs.get("start");
  const bad = (change) => {
    let message = null;
    try {
      Room_Parse("t", { ...structuredClone(good), ...change });
    } catch (e) {
      message = e.message;
    }
    assert(message !== null, "did not throw for " + JSON.stringify(change));
  };
  bad({ size: [500, 512, 256] }); // not a multiple of 16
  bad({ size: [64, 512, 256] }); // too small for hull 2
  bad({ light: [200, 100] });
  bad({ title: 'a "quote"' });
  bad({ start: { origin: [4, 256, 24], angle: 0 } }); // inside the wall
  bad({ start: { origin: [96, 256, 8], angle: 0 } }); // under the floor
  bad({ exit: { map: "Next", mins: [0, 0, 0], maxs: [16, 16, 16] } });
  bad({ exit: { map: "next", mins: [0, 0, 0], maxs: [16, 16, 4096] } });
});

for (const name of ["start", "next"]) {
  Deno.test(`base maps: ${name} loads as the engine reads a BSP29`, async () => {
    const { desc, start, trigger } = await spawn(name);
    const [W, D, H] = desc.size;
    const w = sv.worldmodel;
    assertEqual(w.name, "maps/" + name + ".bsp", "world model");

    // leaf 0 is the solid leaf, leaf 1 is the room; the world model counts
    // the leafs a vis row has bits for (dmodel_t.visleafs), not leaf 0
    assertEqual(w.numleafs, 1, "visleafs");
    assertEqual(w.leafs.length, 2, "leafs");
    assertEqual(w.leafs[0].contents, bspfile.CONTENTS_SOLID, "leaf 0");
    assertEqual(w.leafs[1].contents, bspfile.CONTENTS_EMPTY, "leaf 1");
    assertEqual(w.leafs[1].nummarksurfaces, w.numsurfaces, "marksurfaces");
    assertEqual(w.leafs[1].compressed_vis, null, "no vis");
    assertEqual(w.visdata, null, "no visdata");

    // the faces: each wall is cut into ROOM_TILE tiles
    const tiles = (a, b) => Math.ceil(a / ROOM_TILE) * Math.ceil(b / ROOM_TILE);
    assertEqual(
      w.numsurfaces,
      2 * (tiles(D, H) + tiles(W, H) + tiles(W, D)),
      "faces",
    );
    // the lighting lump is exactly the faces' lightmaps, one after another,
    // each (extents / 16 + 1) squared (CalcSurfaceExtents' numbers)
    let expected = 0;
    for (const s of w.surfaces) {
      assertEqual(s.sampleOffset, expected, "a face's lightofs");
      assert(s.extents[0] <= ROOM_TILE && s.extents[1] <= ROOM_TILE, "extents");
      expected += ((s.extents[0] >> 4) + 1) * ((s.extents[1] >> 4) + 1);
    }
    assertEqual(w.lightdata.length, expected, "lighting lump");
    assert(
      w.lightdata.every((v) => v >= desc.light[0] && v <= desc.light[1]),
      "lightmap range",
    );

    // every face is wound clockwise seen from its front (Quake's order), and
    // the room is on its front: its normal is the plane's, negated for a
    // back-facing plane (SURF_PLANEBACK), and the centre is on that side
    const centre = [W / 2, D / 2, H / 2];
    for (const [i, s] of w.surfaces.entries()) {
      const sign = (s.flags & SURF_PLANEBACK) !== 0 ? -1 : 1;
      const n = s.plane.normal;
      let side = 0;
      for (let k = 0; k < 3; k++) side += centre[k] * n[k];
      assert(
        (side - s.plane.dist) * sign > 0,
        "face " + i + " does not face the room",
      );
      const pts = [];
      for (let k = 0; k < s.numedges; k++) {
        const e = w.surfedges[s.firstedge + k];
        const v = e >= 0 ? w.edges[e].v[0] : w.edges[-e].v[1];
        pts.push(w.vertexes[v].position);
      }
      const area = [0, 0, 0]; // Newell's sum: counter-clockwise is positive
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k];
        const b = pts[(k + 1) % pts.length];
        area[0] += (a[1] - b[1]) * (a[2] + b[2]);
        area[1] += (a[2] - b[2]) * (a[0] + b[0]);
        area[2] += (a[0] - b[0]) * (a[1] + b[1]);
      }
      let dot = 0;
      for (let k = 0; k < 3; k++) dot += area[k] * n[k] * sign;
      assert(dot < 0, "face " + i + " is not wound clockwise from its front");
    }

    // two textures, 64x64, four mip levels each, none a special one
    assertEqual(w.numtextures, 2, "textures");
    for (const [i, texname] of [MAPTEX_FLOOR, MAPTEX_WALL].entries()) {
      const tx = w.textures[i];
      assertEqual(tx.name, texname, "texture " + i);
      assertEqual(tx.width + "x" + tx.height, "64x64", texname);
      assertEqual(tx.pixels.length, 64 * 64 * 85 / 64, texname + " pixels");
      assertEqual(tx.offsets.join(), "40,4136,5160,5416", texname + " mips");
      assert(
        tx.pixels.every((v) => v < 224),
        texname + " has a fullbright index",
      );
    }
    // every face has a real texture, not r_notexture_mip
    for (const s of w.surfaces) {
      assert(
        s.texinfo.texture === w.textures[0] ||
          s.texinfo.texture === w.textures[1],
        "texinfo",
      );
    }

    // the hulls and their bounds, from the loader's own table
    assertEqual(w.hulls[1].clip_mins.join(), "-16,-16,-24", "hull 1 mins");
    assertEqual(w.hulls[2].clip_maxs.join(), "32,32,64", "hull 2 maxs");
    assertEqual(w.numclipnodes, desc.exit === undefined ? 12 : 24, "clipnodes");
    assertEqual(w.numsubmodels, desc.exit === undefined ? 1 : 2, "submodels");

    // the room is empty inside and solid out, in all three hulls
    const mid = [W / 2, D / 2, H / 2];
    assertEqual(SV_PointContents(mid), bspfile.CONTENTS_EMPTY, "inside");
    assertEqual(
      SV_PointContents([-1, mid[1], mid[2]]),
      bspfile.CONTENTS_SOLID,
      "outside",
    );
    for (const h of [1, 2]) {
      const hull = w.hulls[h];
      assertEqual(
        SV_HullPointContents(hull, hull.firstclipnode, mid),
        bspfile.CONTENTS_EMPTY,
        "hull " + h + " inside",
      );
      assertEqual(
        SV_HullPointContents(hull, hull.firstclipnode, [3, mid[1], mid[2]]),
        bspfile.CONTENTS_SOLID,
        "hull " + h + " near a wall",
      );
    }

    // the entities: worldspawn ran, info_player_start is where it was put
    assert(sv.model_precache.includes("progs/player.mdl"), "worldspawn ran");
    assert(start !== null, "no info_player_start");
    assertEqual(
      [...start.v.origin].join(),
      desc.start.origin.join(),
      "start origin",
    );
    assertEqual(start.v.angles[1], desc.start.angle, "start angle");
    assertEqual(
      trigger !== null,
      desc.exit !== undefined,
      "a trigger iff the description has an exit",
    );
    assert(
      w.entities.includes('"message" "' + desc.title + '"'),
      "worldspawn message",
    );
    if (desc.exit !== undefined) {
      assert(w.entities.includes('"map" "' + desc.exit.map + '"'), "exit map");
      assertEqual(trigger.v.solid, SOLID_TRIGGER, "trigger solid");
      assert(trigger.v.touch !== 0, "trigger touch");
      // setmodel took the brush's bounds (the loader spreads them by 1, SV_LinkEdict by 1 more)
      for (let a = 0; a < 3; a++) {
        assertEqual(trigger.v.absmin[a], desc.exit.mins[a] - 2, "absmin " + a);
        assertEqual(trigger.v.absmax[a], desc.exit.maxs[a] + 2, "absmax " + a);
      }
    }
  });

  Deno.test(`base maps: ${name}'s player spawns inside the room and stands on the floor`, async () => {
    const { desc, player, start } = await spawn(name);
    const [W, D, H] = desc.size;
    const hull = sizePlayer(player, 1);

    // where QuakeC's PutClientInServer puts a player: one unit above the spot
    place(player, start.v.origin[0], start.v.origin[1], start.v.origin[2] + 1);
    assertEqual(
      SV_TestEntityPosition(player),
      null,
      "stuck in a wall at the start",
    );
    // it falls from the start, and from higher up, and rests on the floor
    for (const z of [start.v.origin[2] + 1, H - 40]) {
      place(player, W / 2, D / 2, z);
      frames(60);
      assertEqual(
        (player.v.flags | 0) & FL_ONGROUND,
        FL_ONGROUND,
        "on the ground from z " + z,
      );
      const rest = player.v.origin[2];
      assert(
        Math.abs(rest - -hull.mins[2]) < 0.1,
        "rests at z " + rest + ", not " + -hull.mins[2],
      );
      assertEqual(player.v.velocity[2], 0, "stopped");
      assertEqual(SV_TestEntityPosition(player), null, "stuck on the floor");
    }
  });

  Deno.test(`base maps: ${name}'s walls, floor and ceiling stop all three hulls`, async () => {
    const { desc, player } = await spawn(name);
    const size = desc.size;
    const mid = [size[0] / 2, size[1] / 2, size[2] / 2];
    for (const hull of [0, 1, 2]) {
      const h = sizePlayer(player, hull);
      // The hull is where its origin may go: the room, shrunk by the box
      for (let a = 0; a < 3; a++) {
        for (const dir of [-1, 1]) {
          place(player, mid[0], mid[1], mid[2]);
          // fly: no gravity, so each direction is a plain trace
          player.v.movetype = MOVETYPE_FLY;
          player.v.velocity[a] = dir * 1500;
          frames(12);
          const limit = dir < 0 ? -h.mins[a] : size[a] - h.maxs[a];
          const at = player.v.origin[a];
          const what = "hull " + hull + " axis " + a + " dir " + dir +
            " stopped at " + at + ", wanted " + limit;
          assert(
            dir < 0 ?
              at >= limit - 0.001 && at < limit + 0.1 :
              at <= limit + 0.001 && at > limit - 0.1,
            what,
          );
          // the other axes didn't move
          for (const b of [0, 1, 2]) {
            if (b !== a) {
              assertEqual(player.v.origin[b], mid[b], what + ": axis " + b);
            }
          }
        }
      }
      player.v.movetype = MOVETYPE_WALK;
    }
  });
}

Deno.test("base maps: walking into start's exit issues a changelevel, the trigger names next, and next has none", async () => {
  const { desc, player, start, trigger } = await spawn("start");
  sizePlayer(player, 1);
  assertEqual(trigger.v.solid, SOLID_TRIGGER, "the exit is a trigger");
  // standing at the start: not touching
  place(player, start.v.origin[0], start.v.origin[1], start.v.origin[2] + 1);
  frames(10);
  assertEqual(svs.changelevel_issued, false, "changelevel at the start");

  // walking east from the start, as a player does, reaches the pad
  player.v.velocity[0] = 320;
  let x = player.v.origin[0];
  for (let i = 0; i < 60 && svs.changelevel_issued === false; i++) {
    frames(1);
    x = player.v.origin[0];
  }
  assert(
    svs.changelevel_issued === true,
    "walking east never reached the exit",
  );
  assert(
    x + 16 >= desc.exit.mins[0] - 1 && x - 16 <= desc.exit.maxs[0] + 1,
    "touched at x " + x,
  );
  // the QuakeC went through the engine's changelevel: it queued the command,
  // for the map the trigger's "map" key names (the description's exit)
  assertEqual(Cbuf_IsEmpty(), false, "a command is queued");
  const map = GetEdictFieldValue(trigger, "map");
  assertEqual(
    PR_GetString(map.accessor.getInt32(map.ofs)),
    desc.exit.map,
    "the trigger's map",
  );

  // the second room has no exit to walk into
  const next = await spawn("next");
  sizePlayer(next.player, 1);
  place(next.player, 192, 192, 25);
  next.player.v.velocity[0] = 320;
  frames(60);
  assertEqual(svs.changelevel_issued, false, "changelevel in next");
});

Deno.test("base maps: the exit brush is a solid box in hulls 0 to 2, grown by the hull", async () => {
  const { desc } = await spawn("start");
  const m = sv.models[2]; // the world is 1, *1 is 2 (model 0 is none)
  assertEqual(m.name, "*1", "the exit's model");
  const c = desc.exit.mins.map((v, i) => (v + desc.exit.maxs[i]) / 2);
  for (const h of [0, 1, 2]) {
    const hull = m.hulls[h];
    const inside = SV_HullPointContents(hull, hull.firstclipnode, c);
    assertEqual(inside, bspfile.CONTENTS_SOLID, "hull " + h + " centre");
    // outside the box by 1 unit: empty in hull 0; in hull h it is inside the
    // grown box when within the hull's reach of the face
    const pt = [desc.exit.mins[0] - 1, c[1], c[2]];
    const reach = h === 0 ? 0 : -ROOM_HULLS[h].maxs[0]; // low side grows by maxs
    const got = SV_HullPointContents(hull, hull.firstclipnode, pt);
    assertEqual(
      got,
      h === 0 ? bspfile.CONTENTS_EMPTY : bspfile.CONTENTS_SOLID,
      "hull " + h + " 1 unit off the box " + reach,
    );
    const far = [desc.exit.mins[0] - 40, c[1], c[2]];
    assertEqual(
      SV_HullPointContents(hull, hull.firstclipnode, far),
      bspfile.CONTENTS_EMPTY,
      "hull " + h + " far from the box",
    );
  }
  // hull 1 and 2 reach differently: 20 units off the low face is inside the
  // shambler's grown box (reach 32), outside the player's (16)
  const p20 = [desc.exit.mins[0] - 20, c[1], c[2]];
  assertEqual(
    SV_HullPointContents(m.hulls[1], m.hulls[1].firstclipnode, p20),
    bspfile.CONTENTS_EMPTY,
    "hull 1, 20 off",
  );
  assertEqual(
    SV_HullPointContents(m.hulls[2], m.hulls[2].firstclipnode, p20),
    bspfile.CONTENTS_SOLID,
    "hull 2, 20 off",
  );
});
