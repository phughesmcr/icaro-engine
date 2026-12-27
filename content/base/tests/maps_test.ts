// The base's maps (docs/wiki/base-content.md): `start` and `next` are in
// the pak, load as the engine's BSP29 loader reads them, and play: the player
// spawns inside the room, stands on the floor under physics, can't leave it
// through a wall with any of the three hulls, and `next` has no exit. The server is the stub game's (tests/game-api/stub_game_test.ts: a
// dedicated server with no src/games/ module), with a progs.dat built here in
// memory that has the spawn functions the maps use: worldspawn, the
// info_player_* classes (empty, so their entities stay) and trigger_changelevel
// (solid trigger, setmodel, touch), whose touch function counts. The pak is
// built in memory and mounted, so no data folder is needed.

import {
  assert,
  assertEqual,
  assertExists,
  assertThrows,
} from "../../../tests/support/assert.ts";
import { assertBrush } from "../../../tests/support/model_parts.ts";
import { required } from "../../../tests/support/required.ts";
import { fileURLToPath } from "node:url";
import {
  comAddPack,
  comEnsureFile,
  comLoadPackFile,
} from "../../../src/fs/game_files.ts";
import { comInitArgv } from "../../../src/console/args.ts";
import { locInit } from "../../../src/console/loc.ts";
import { cbufInit, cmdInit } from "../../../src/console/cmd.ts";
import { hostInitCommands } from "../../../src/host/commands/register.ts";
import { campaign, horde, sv_cheats } from "../../../src/sim/rules_cvars.ts";
import { cvarRegisterVariable } from "../../../src/console/cvar.ts";
import { serverState } from "../../../tests/support/server_state.ts";
import { memoryInit } from "../../../src/console/flush_command.ts";
import { prInit } from "../../../src/vm/progs_init.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import {
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../../src/server/builtins/server_builtins.ts";
import { svInit } from "../../../src/server/server_init.ts";
import { svSpawnServer } from "../../../src/server/spawn.ts";
import { svPhysics } from "../../../src/server/physics.ts";
import { svHullPointContents } from "../../../src/sim/world_hull.ts";
import {
  svLinkEdict,
  svPointContents,
  svTestEntityPosition,
} from "../../../src/sim/world.ts";
import { SOLID_SLIDEBOX, SOLID_TRIGGER } from "../../../src/sim/limits.ts";
import { Client, sv, svs, svUser } from "../../../src/server/state.ts";
import {
  FL_ONGROUND,
  MOVETYPE_FLY,
  MOVETYPE_WALK,
} from "../../../src/sim/edict_constants.ts";
import { ENTVARS_COUNT, entVarsFields } from "../../../src/vm/entvars.ts";
import {
  GLOBALVARS_COUNT,
  globalVarsFields,
} from "../../../src/vm/progdefs.ts";
import type { Edict } from "../../../src/vm/edict_mem.ts";
import type { GameModule } from "../../../src/game-api/game_module.ts";
import type { ModelUploader } from "../../../src/platform/ports/view_port.ts";
import { svWriteQuakeClientdata } from "../../../src/server/client_data.ts";
import { QUAKE_CLIENTDATA_FIELDS } from "../../../src/net/protocol/snapshot_state.ts";
import {
  ev_entity,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
  ev_void,
  MAX_PARMS,
  OFS_PARM0,
  OFS_PARM1,
  OP_ADD_F,
  OP_ADDRESS,
  OP_CALL1,
  OP_CALL2,
  OP_DONE,
  OP_LOAD_S,
  OP_STORE_ENT,
  OP_STORE_S,
  OP_STOREP_F,
  OP_STOREP_FNC,
  PROG_VERSION,
} from "../../../src/vm/opcodes.ts";
import {
  modClearAll,
  modForName,
  modInit,
  modRegisterUploader,
  rInitTextures,
} from "../../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../../src/sim/model/known.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import * as bspfile from "../../../src/sim/model/bspfile.ts";
import { SURF_PLANEBACK } from "../../../src/sim/model/types_brush.ts";
import { surfaceVertex } from "../../../src/sim/model/types.ts";
import { Base_Build } from "../gen/build.ts";
import {
  BASE_COMPILED_MAP,
  BASE_MAP_NAMES,
  BASE_ROOM_NAMES,
  Map_Describe,
} from "../gen/map.ts";
import {
  Room_Build,
  ROOM_HULLS,
  Room_Parse,
  ROOM_TILE,
  type RoomDescription,
  type RoomHull,
} from "../gen/room.ts";
import { Source_Get } from "../gen/lump.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { MAPTEX_FLOOR, MAPTEX_WALL } from "../gen/maptex.ts";
import { handPack } from "../../../tests/support/hand_pack.ts";
await import("../../../tests/support/model_bind.ts");
await import("../../../tests/support/server_calls.ts");

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

/** Not progdefs.ts's PROGHEADER_CRC, as the stub game's */
const CRC = 0x5eb0;

const stubGame: GameModule = {
  manifest: {
    name: "stub",
    protocolId: "stub",
    defaultCfg: null,
    progs: { headerCrc: CRC, checkextensionCvar: null },
    commands: [],
    physicsSounds: { landSound: null, splashSound: null },
  },
  progs: {
    headerCrc: CRC,
    initBuiltins: prInitBuiltins,
    initProgsBuiltins: prInitProgsBuiltins,
    checkextensionCvar: null,
  },
  assets: { playerModel: null },
  roomRules: null,
  commands: {},
  clientdataFields: QUAKE_CLIENTDATA_FIELDS,
  writeClientdata: svWriteQuakeClientdata,
};

/** A renderer that keeps nothing: the loader leaves the pixels on the model */
const noUploader: ModelUploader = {
  initCvars() {},
  loadTexture: () => -1,
  loadSpriteRGBA: () => -1,
  disposeTexture() {},
  createFallbackTexture() {},
  loadExternalTexture() {},
  loadExternalSkin() {},
  makeAliasModelDisplayLists() {},
  loadSkelModel() {},
  loadMD5MeshModel: () => null,
  initSky() {},
  novis: () => 0,
  fullbright: () => -1,
  nolerpList: () => "",
  noshadowList: () => "",
};

// The progs' globals, after GlobalVars's last
const G0 = GLOBALVARS_COUNT;
const G_TOUCHES = G0; // float: the touch function adds 1
const G_ONE = G0 + 1; // float 1, also SOLID_TRIGGER
const G_MDL = G0 + 2; // string "progs/player.mdl"
const G_PRECACHE = G0 + 3; // function precache_model
const G_SETMODEL = G0 + 4; // function setmodel
const G_F_SOLID = G0 + 5; // a field offset, for OP_ADDRESS
const G_F_MODEL = G0 + 6;
const G_F_TOUCH = G0 + 7;
const G_TOUCH = G0 + 8; // function: the touch function
const G_PTR = G0 + 9; // OP_ADDRESS's result
const NUM_GLOBALS = G0 + 10;

const SELF = required(globalVarsFields.find((f) => f[0] === "self"), "self")[1];

const ENTRY_POINTS = [
  "main",
  "StartFrame",
  "PlayerPreThink",
  "PlayerPostThink",
  "ClientKill",
  "ClientConnect",
  "PutClientInServer",
  "ClientDisconnect",
  "SetNewParms",
  "SetChangeParms",
];

const DEF_TYPES = {
  float: ev_float,
  vec3: ev_vector,
  string: ev_string,
  func: ev_function,
  int: ev_entity,
};

function fieldOfs(name: (typeof entVarsFields)[number][0]): number {
  return required(entVarsFields.find((f) => f[0] === name), name)[1];
}

type Def = [type: number, ofs: number, name: string];

/**
 * The test's progs.dat (pr_comp.h dprograms_t, version 6), as the stub game
 * test builds its own: the engine's field layout, an empty function for each
 * entry point and info_player_* class, a worldspawn that precaches
 * progs/player.mdl, a trigger_changelevel that sets itself up as a trigger
 * (self.solid = 1; setmodel(self, self.model); self.touch = touch) and a
 * touch that adds 1 to G_TOUCHES.
 */
function buildProgs() {
  const strings = [0];
  const stringOfs = new Map([["", 0]]);
  const str = (s: string): number => {
    const known = stringOfs.get(s);
    if (known !== undefined) return known;
    const ofs = strings.length;
    stringOfs.set(s, ofs);
    for (let i = 0; i < s.length; i++) strings.push(s.charCodeAt(i));
    strings.push(0);
    return ofs;
  };

  const statements = [
    [OP_DONE, 0, 0, 0],
    // 1: an empty function
    [OP_DONE, 0, 0, 0],
    // 2: worldspawn: precache_model("progs/player.mdl")
    [OP_STORE_S, G_MDL, OFS_PARM0, 0],
    [OP_CALL1, G_PRECACHE, 0, 0],
    [OP_DONE, 0, 0, 0],
    // 5: trigger_changelevel
    [OP_ADDRESS, SELF, G_F_SOLID, G_PTR],
    [OP_STOREP_F, G_ONE, G_PTR, 0],
    [OP_LOAD_S, SELF, G_F_MODEL, OFS_PARM1],
    [OP_STORE_ENT, SELF, OFS_PARM0, 0],
    [OP_CALL2, G_SETMODEL, 0, 0],
    [OP_ADDRESS, SELF, G_F_TOUCH, G_PTR],
    [OP_STOREP_FNC, G_TOUCH, G_PTR, 0],
    [OP_DONE, 0, 0, 0],
    // 13: touch: touches = touches + 1
    [OP_ADD_F, G_TOUCHES, G_ONE, G_TOUCHES],
    [OP_DONE, 0, 0, 0],
  ];
  const EMPTY = 1;
  const WORLDSPAWN = 2;
  const CHANGELEVEL = 5;
  const TOUCH = 13;

  // a negative firstStatement is a builtin's number
  const functions: [firstStatement: number, name: string, numparms: number][] =
    [[0, "", 0], [-20, "precache_model", 1], [-3, "setmodel", 2]];
  const entryFn = new Map<string, number>();
  for (const name of ENTRY_POINTS) {
    entryFn.set(name, functions.length);
    functions.push([EMPTY, name, 0]);
  }
  functions.push([WORLDSPAWN, "worldspawn", 0]);
  functions.push([EMPTY, "info_player_start", 0]);
  functions.push([EMPTY, "info_player_coop", 0]);
  functions.push([EMPTY, "info_player_deathmatch", 0]);
  functions.push([CHANGELEVEL, "trigger_changelevel", 0]);
  const touchFn = functions.length;
  functions.push([TOUCH, "changelevel_touch", 0]);

  const globals = new ArrayBuffer(NUM_GLOBALS * 4);
  const gi = new Int32Array(globals);
  const gf = new Float32Array(globals);
  const globaldefs: Def[] = [[ev_void, 0, ""]];
  for (const [name, ofs, type] of globalVarsFields) {
    globaldefs.push([DEF_TYPES[type], ofs, name]);
    if (type === "func") gi[ofs] = required(entryFn.get(name), name);
  }
  gf[G_ONE] = 1;
  gi[G_MDL] = str("progs/player.mdl");
  gi[G_PRECACHE] = 1;
  gi[G_SETMODEL] = 2;
  gi[G_F_SOLID] = fieldOfs("solid");
  gi[G_F_MODEL] = fieldOfs("model");
  gi[G_F_TOUCH] = fieldOfs("touch");
  gi[G_TOUCH] = touchFn;

  const fielddefs: Def[] = [[ev_void, 0, ""]];
  for (const [name, ofs, , type] of entVarsFields) {
    fielddefs.push([DEF_TYPES[type], ofs, name]);
  }

  for (const f of functions) str(f[1]);
  for (const d of globaldefs) str(d[2]);
  for (const d of fielddefs) str(d[2]);
  str("base_maps_test.qc");

  const HEADER = 60;
  const ofsStatements = HEADER;
  const ofsGlobaldefs = ofsStatements + statements.length * 8;
  const ofsFielddefs = ofsGlobaldefs + globaldefs.length * 8;
  const ofsFunctions = ofsFielddefs + fielddefs.length * 8;
  const ofsStrings = ofsFunctions + functions.length * (28 + MAX_PARMS);
  const ofsGlobals = (ofsStrings + strings.length + 3) & ~3;
  const size = ofsGlobals + NUM_GLOBALS * 4;

  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  const bytes = new Uint8Array(buf);
  [
    PROG_VERSION,
    CRC,
    ofsStatements,
    statements.length,
    ofsGlobaldefs,
    globaldefs.length,
    ofsFielddefs,
    fielddefs.length,
    ofsFunctions,
    functions.length,
    ofsStrings,
    strings.length,
    ofsGlobals,
    NUM_GLOBALS,
    ENTVARS_COUNT,
  ].forEach((v, i) => dv.setInt32(i * 4, v, true));

  let o = ofsStatements;
  for (const [op, a, b, c] of statements) {
    dv.setUint16(o, op, true);
    dv.setInt16(o + 2, a, true);
    dv.setInt16(o + 4, b, true);
    dv.setInt16(o + 6, c, true);
    o += 8;
  }
  for (const defs of [globaldefs, fielddefs]) {
    for (const [type, ofs, name] of defs) {
      dv.setUint16(o, type, true);
      dv.setUint16(o + 2, ofs, true);
      dv.setInt32(o + 4, str(name), true);
      o += 8;
    }
  }
  for (const [first, name, numparms] of functions) {
    dv.setInt32(o, first, true);
    dv.setInt32(o + 4, NUM_GLOBALS, true); // parmStart
    dv.setInt32(o + 8, 0, true); // locals
    dv.setInt32(o + 12, 0, true); // profile
    dv.setInt32(o + 16, str(name), true);
    dv.setInt32(o + 20, str("base_maps_test.qc"), true);
    dv.setInt32(o + 24, numparms, true);
    for (let i = 0; i < numparms; i++) bytes[o + 28 + i] = 1; // one word each
    o += 28 + MAX_PARMS;
  }
  bytes.set(strings, ofsStrings);
  bytes.set(new Uint8Array(globals), ofsGlobals);
  return bytes;
}

/**
 * A one-triangle, one-frame alias model (modelgen.h), for the progs' precache:
 * the server needs progs/player.mdl for every client slot, and the pak these
 * tests build has none.
 */
function buildPlayerModel() {
  const verts = 3;
  const skin = 8;
  const size = 84 + 4 + skin * skin + verts * 12 + 16 +
    (4 + 4 + 4 + 16 + verts * 4);
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  out.set(new TextEncoder().encode("IDPO"), 0);
  v.setInt32(4, 6, true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + i * 4, 1, true); // scale
    v.setFloat32(20 + i * 4, 0, true); // scale_origin
  }
  v.setFloat32(32, 16, true); // boundingradius
  v.setInt32(48, 1, true); // numskins
  v.setInt32(52, skin, true);
  v.setInt32(56, skin, true);
  v.setInt32(60, verts, true);
  v.setInt32(64, 1, true); // numtris
  v.setInt32(68, 1, true); // numframes
  let o = 84;
  v.setInt32(o, 0, true); // a single skin, not a group
  o += 4 + skin * skin;
  for (let i = 0; i < verts; i++) {
    v.setInt32(o, 0, true); // onseam
    v.setInt32(o + 4, i * 2, true); // s
    v.setInt32(o + 8, i * 2, true); // t
    o += 12;
  }
  v.setInt32(o, 1, true); // facesfront
  for (let i = 0; i < 3; i++) v.setInt32(o + 4 + i * 4, i, true);
  o += 16;
  v.setInt32(o, 0, true); // a single frame, not a group
  for (let i = 0; i < verts; i++) out[o + 4 + 4 + 4 + 16 + i * 4] = i * 8; // x
  return out;
}

// The base pak, in memory, and the descriptions it was built from
const sources = Base_ReadSources(BASE_DIR);
const pakBytes = Base_Build(sources);
const descs = new Map(
  BASE_ROOM_NAMES.map((
    n,
  ) => [n.slice("maps/".length, -".bsp".length), Map_Describe(sources, n)]),
);

// apps/room-server/game_server.ts Host_Init_Server with the stub game and no network
const realLog = console.log;
const global = globalThis as { __ICARO_QUIET_LOGS?: boolean };
const quiet = global.__ICARO_QUIET_LOGS;
global.__ICARO_QUIET_LOGS = true;
console.log = () => {};
try {
  comInitArgv(["base_maps_test"]);
  serverState.game = stubGame;
  memoryInit();
  cbufInit();
  cmdInit(stubGame.manifest.defaultCfg);
  hostInitCommands(stubGame);
  modSetLoadClientAssets(false);
  svs.maxclients = 1;
  svs.maxclientslimit = 1;
  svs.clients = [new Client()];
  prInit(stubGame.progs);
  modInit();
  rInitTextures();
  svInit(stubGame);
  cvarRegisterVariable(campaign);
  cvarRegisterVariable(horde);
  cvarRegisterVariable(sv_cheats);
  locInit();
  // Mounted last, so its progs.dat is found first; the base has none yet
  const progs = buildProgs();
  const model = buildPlayerModel();
  const both = new Uint8Array(progs.length + model.length);
  both.set(progs, 0);
  both.set(model, progs.length);
  comAddPack(handPack({
    files: [
      { name: "progs.dat", filepos: 0, filelen: progs.length },
      {
        name: "progs/player.mdl",
        filepos: progs.length,
        filelen: model.length,
      },
    ],
    data: both.buffer,
  }));
  comAddPack(comLoadPackFile("base.pak", pakBytes.buffer.slice(0)));
  hostTiming.hostFrametime = 0.05;
} finally {
  console.log = realLog;
  global.__ICARO_QUIET_LOGS = quiet;
}

/** Spawns a map; returns { desc, player, start, trigger } */
async function spawn(name: string) {
  const realLog = console.log;
  console.log = () => {};
  try {
    assertEqual(
      await comEnsureFile("maps/" + name + ".bsp"),
      true,
      name + " is in the pak",
    );
    // the previous map's player slot must not be sent a signon
    svs.clients[0].active = false;
    svSpawnServer(name);
  } finally {
    console.log = realLog;
  }
  assertEqual(sv.active, true, "could not spawn " + name);
  qcvm.prGlobalsFloat[G_TOUCHES] = 0;

  const edicts = required(sv.edicts, "edicts");
  let start: Edict | null = null;
  let trigger: Edict | null = null;
  for (let e = 2; e < sv.numEdicts; e++) {
    const ent = edicts[e];
    if (ent.free === true) continue;
    const cls = prGetString(ent.v.classname);
    if (cls === "info_player_start") start = ent;
    else if (cls === "trigger_changelevel") trigger = ent;
    else if (
      cls !== "info_player_coop" && cls !== "info_player_deathmatch"
    ) throw new Error("unexpected entity " + cls);
  }
  // The client slot is the player: active, a walking slide box
  svs.clients[0].active = true;
  const player = edicts[1];
  svUser.svPlayer = player;
  player.v.solid = SOLID_SLIDEBOX;
  player.v.movetype = MOVETYPE_WALK;
  player.v.flags = 8; // FL_CLIENT
  player.v.takedamage = 0;
  const desc = required(descs.get(name), name);
  return { desc, player, start, trigger };
}

const POINT: RoomHull = { mins: [0, 0, 0], maxs: [0, 0, 0] };

/** Puts the player in a hull of this index (0 a point, 1 and 2 as Quake's) */
function sizePlayer(player: Edict, hull: 0 | 1 | 2): RoomHull {
  const h = hull === 0 ? POINT : ROOM_HULLS[hull];
  for (let i = 0; i < 3; i++) {
    player.v.mins[i] = h.mins[i];
    player.v.maxs[i] = h.maxs[i];
    player.v.size[i] = h.maxs[i] - h.mins[i];
  }
  return h;
}

function place(player: Edict, x: number, y: number, z: number): void {
  player.v.origin[0] = x;
  player.v.origin[1] = y;
  player.v.origin[2] = z;
  player.v.velocity[0] = 0;
  player.v.velocity[1] = 0;
  player.v.velocity[2] = 0;
  player.v.flags = (player.v.flags | 0) & ~FL_ONGROUND;
  svLinkEdict(sv.world, player, false);
}

function frames(n: number): void {
  const realLog = console.log;
  console.log = () => {};
  try {
    for (let i = 0; i < n; i++) svPhysics();
  } finally {
    console.log = realLog;
  }
}

Deno.test("base maps: the start map was compiled from the committed .map", async () => {
  const hex = async (name: string) => {
    const bytes = new Uint8Array(Source_Get(sources, name));
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
  };
  const want: string[] = [];
  for (const name of ["maps/start.map", ...BASE_COMPILED_MAP]) {
    want.push(await hex(name) + "  " + name.slice("maps/".length));
  }
  assertEqual(
    new TextDecoder().decode(Source_Get(sources, "maps/start.sha256")).trim(),
    want.join("\n"),
    "maps/start.sha256: compile start.map again, see docs/wiki/base-content.md",
  );
});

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
  const good = required(descs.get("next"), "next");
  Room_Parse("t", structuredClone(good));
  const bad = (
    change: Partial<Record<keyof RoomDescription, unknown>>,
    pattern: RegExp,
  ) =>
    assertThrows(
      () => Room_Parse("t", { ...structuredClone(good), ...change }),
      pattern,
      JSON.stringify(change),
    );
  bad({ size: [500, 512, 256] }, /multiples of 16/); // not a multiple of 16
  bad({ size: [64, 512, 256] }, /size must be 128 to 2048/); // too small for hull 2
  bad({ light: [200, 100] }, /light must be/);
  bad({ title: 'a "quote"' }, /title must be/);
  bad({ start: { origin: [4, 256, 24], angle: 0 } }, /start\.origin\[0\]/); // inside the wall
  bad({ start: { origin: [96, 256, 8], angle: 0 } }, /start\.origin\[2\]/); // under the floor
  bad(
    { exit: { map: "Next", mins: [0, 0, 0], maxs: [16, 16, 16] } },
    /exit\.map/,
  );
  bad(
    { exit: { map: "next", mins: [0, 0, 0], maxs: [16, 16, 4096] } },
    /exit must be/,
  );
  bad({ exit: null }, /exit\.map/);
  bad({ exit: { map: 5, mins: [0, 0, 0], maxs: [16, 16, 16] } }, /exit\.map/);
  bad(
    { exit: { map: "next", mins: [-16, 0, 0], maxs: [16, 16, 16] } },
    /exit must be/,
  );
  bad(
    { exit: { map: "next", mins: [16, 0, 0], maxs: [16, 16, 16] } },
    /exit must be/,
  ); // flat
  bad({ spawns: [[4, 256, 24]] }, /spawns\[0\]\[0\]/); // inside the wall
  bad({ spawns: [[160, 256, 24]] }, /spawns\[0\] is too near/); // too near the start
  bad({ spawns: [[256, 64, 24], [320, 64, 24]] }, /spawns\[1\] is too near/); // too near each other
  bad({ spawns: [[432, 256, 24]] }, /spawns\[0\] touches the exit/); // in the exit
});

for (const name of descs.keys()) {
  Deno.test(`base maps: ${name} loads as the engine reads a BSP29`, async () => {
    const { desc, start, trigger } = await spawn(name);
    const [W, D, H] = desc.size;
    const w = sv.worldmodel;
    assertExists(w, "a world model");
    assertBrush(w);
    const entities = required(w.entities, "entities");
    const vertexes = required(w.vertexes, "vertexes");
    const textures = required(w.textures, "textures");
    assertEqual(w.name, "maps/" + name + ".bsp", "world model");

    // leaf 0 is the solid leaf, leaf 1 is the room; the world model counts
    // the leafs a vis row has bits for (dmodel_t.visleafs), not leaf 0
    assertEqual(w.numleafs, 1, "visleafs");
    assertEqual(w.leafs.length, 2, "leafs");
    assertEqual(w.leafs.contents[0], bspfile.CONTENTS_SOLID, "leaf 0");
    assertEqual(w.leafs.contents[1], bspfile.CONTENTS_EMPTY, "leaf 1");
    assertEqual(w.leafs.nummarksurfaces[1], w.numsurfaces, "marksurfaces");
    assertEqual(w.leafs.visofs[1], -1, "no vis");
    assertEqual(w.visdata, null, "no visdata");

    // the faces: each wall is cut into ROOM_TILE tiles
    const tiles = (a: number, b: number) =>
      Math.ceil(a / ROOM_TILE) * Math.ceil(b / ROOM_TILE);
    assertEqual(
      w.numsurfaces,
      2 * (tiles(D, H) + tiles(W, H) + tiles(W, D)),
      "faces",
    );
    assert(
      required(w.lightdata, "lightdata").every((v) =>
        v >= desc.light[0] && v <= desc.light[1]
      ),
      "lightmap range",
    );

    // every face is wound clockwise seen from its front (Quake's order), and
    // the room is on its front: its normal is the plane's, negated for a
    // back-facing plane (SURF_PLANEBACK), and the centre is on that side
    const centre = [W / 2, D / 2, H / 2];
    const { surfaces, planes } = w;
    for (let i = 0; i < w.numsurfaces; i++) {
      const sign = (surfaces.flags[i] & SURF_PLANEBACK) !== 0 ? -1 : 1;
      const p = surfaces.plane[i];
      const n = planes.normal.subarray(p * 3, p * 3 + 3);
      let side = 0;
      for (let k = 0; k < 3; k++) side += centre[k] * n[k];
      assert(
        (side - planes.dist[p]) * sign > 0,
        "face " + i + " does not face the room",
      );
      const pts: Float32Array[] = [];
      for (let k = 0; k < surfaces.numedges[i]; k++) {
        const v = surfaceVertex(w, i, k);
        pts.push(vertexes.subarray(v, v + 3));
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

    // two textures, 64x64, four mip levels each, none a special one. A server
    // keeps no pixels, so load the map as a client with a renderer does.
    assertEqual(w.numtextures, 2, "textures");
    modClearAll();
    modSetLoadClientAssets(true);
    modRegisterUploader(noUploader);
    const drawn = modForName(w.name, true);
    assertBrush(drawn);
    modRegisterUploader(null);
    modSetLoadClientAssets(false);
    for (const [i, texname] of [MAPTEX_FLOOR, MAPTEX_WALL].entries()) {
      const tx = required(drawn.textures?.[i], texname);
      const pixels = required(tx.pixels, texname + " pixels");
      assertEqual(tx.name, texname, "texture " + i);
      assertEqual(tx.width + "x" + tx.height, "64x64", texname);
      assertEqual(pixels.length, 64 * 64 * 85 / 64, texname + " pixels");
      assertEqual(tx.offsets.join(), "40,4136,5160,5416", texname + " mips");
      assert(
        pixels.every((v) => v < 224),
        texname + " has a fullbright index",
      );
    }
    // the lighting lump is exactly the faces' lightmaps, one after another,
    // each (extents / 16 + 1) squared (CalcSurfaceExtents' numbers)
    let expected = 0;
    const { sampleOffset, extents } = drawn.surfaces;
    for (let i = 0; i < drawn.numsurfaces; i++) {
      const x = extents[i * 2], y = extents[i * 2 + 1];
      assertEqual(sampleOffset[i], expected, "a face's lightofs");
      assert(x <= ROOM_TILE && y <= ROOM_TILE, "extents");
      expected += ((x >> 4) + 1) * ((y >> 4) + 1);
    }
    assertEqual(drawn.lightdata?.length, expected, "lighting lump");

    // every face has a real texture, not r_notexture_mip
    for (const t of surfaces.texinfo) {
      const texture = w.texinfo.texture[t];
      assert(
        texture === textures[0] || texture === textures[1],
        "texinfo",
      );
    }

    // the hulls and their bounds, from the loader's own table
    assertEqual(w.hulls[1].clipMins.join(), "-16,-16,-24", "hull 1 mins");
    assertEqual(w.hulls[2].clipMaxs.join(), "32,32,64", "hull 2 maxs");
    assertEqual(w.numclipnodes, desc.exit === undefined ? 12 : 24, "clipnodes");
    assertEqual(w.numsubmodels, desc.exit === undefined ? 1 : 2, "submodels");

    // the room is empty inside and solid out, in all three hulls
    const mid = [W / 2, D / 2, H / 2];
    assertEqual(
      svPointContents(sv.world, mid),
      bspfile.CONTENTS_EMPTY,
      "inside",
    );
    assertEqual(
      svPointContents(sv.world, [-1, mid[1], mid[2]]),
      bspfile.CONTENTS_SOLID,
      "outside",
    );
    for (const h of [1, 2]) {
      const hull = w.hulls[h];
      assertEqual(
        svHullPointContents(hull, hull.firstclipnode, mid),
        bspfile.CONTENTS_EMPTY,
        "hull " + h + " inside",
      );
      assertEqual(
        svHullPointContents(hull, hull.firstclipnode, [3, mid[1], mid[2]]),
        bspfile.CONTENTS_SOLID,
        "hull " + h + " near a wall",
      );
    }

    // the entities: worldspawn ran, info_player_start is where it was put
    assert(sv.modelPrecache.includes("progs/player.mdl"), "worldspawn ran");
    assertExists(start, "no info_player_start");
    assertEqual(
      [...start.v.origin].join(),
      desc.start.origin.join(),
      "start origin",
    );
    assertEqual(start.v.angles[1], desc.start.angle, "start angle");
    const count = (cls: string) => entities.split('"' + cls + '"').length - 1;
    assertEqual(count("info_player_coop"), 15, "coop spawns");
    assertEqual(count("info_player_deathmatch"), 16, "deathmatch spawns");
    assertEqual(
      trigger !== null,
      desc.exit !== undefined,
      "a trigger iff the description has an exit",
    );
    assert(
      entities.includes('"message" "' + desc.title + '"'),
      "worldspawn message",
    );
    if (desc.exit !== undefined) {
      assert(entities.includes('"map" "' + desc.exit.map + '"'), "exit map");
      assertExists(trigger, "the exit's trigger");
      assertEqual(trigger.v.solid, SOLID_TRIGGER, "trigger solid");
      assert(trigger.v.touch !== 0, "trigger touch");
      // setmodel took the brush's bounds (the loader spreads them by 1, svLinkEdict by 1 more)
      for (let a = 0; a < 3; a++) {
        assertEqual(trigger.v.absmin[a], desc.exit.mins[a] - 2, "absmin " + a);
        assertEqual(trigger.v.absmax[a], desc.exit.maxs[a] + 2, "absmax " + a);
      }
    }
  });

  Deno.test(`base maps: ${name}'s player spawns inside the room and stands on the floor`, async () => {
    const { desc, player, start } = await spawn(name);
    assertExists(start, "no info_player_start");
    const [W, D, H] = desc.size;
    const hull = sizePlayer(player, 1);

    // where QuakeC's PutClientInServer puts a player: one unit above the spot
    place(player, start.v.origin[0], start.v.origin[1], start.v.origin[2] + 1);
    assertEqual(
      svTestEntityPosition(sv.world, player),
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
      assertEqual(
        svTestEntityPosition(sv.world, player),
        null,
        "stuck on the floor",
      );
    }
  });

  Deno.test(`base maps: ${name}'s walls, floor and ceiling stop all three hulls`, async () => {
    const { desc, player } = await spawn(name);
    const size = desc.size;
    const mid = [size[0] / 2, size[1] / 2, size[2] / 2];
    for (const hull of [0, 1, 2] as const) {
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

// play_test.ts walks into the exit with the base's own progs
Deno.test("base maps: the exit brush is a solid box in hulls 0 to 2, grown by the hull", async () => {
  const { desc: { exit } } = await spawn("next");
  assertExists(exit, "an exit");
  const m = required(sv.models[2], "*1"); // the world is 1, *1 is 2 (model 0 is none)
  assertEqual(m.name, "*1", "the exit's model");
  const c = exit.mins.map((v, i) => (v + exit.maxs[i]) / 2);
  for (const h of [0, 1, 2] as const) {
    const hull = m.hulls[h];
    const inside = svHullPointContents(hull, hull.firstclipnode, c);
    assertEqual(inside, bspfile.CONTENTS_SOLID, "hull " + h + " centre");
    // outside the box by 1 unit: empty in hull 0; in hull h it is inside the
    // grown box when within the hull's reach of the face
    const pt = [exit.mins[0] - 1, c[1], c[2]];
    const reach = h === 0 ? 0 : -ROOM_HULLS[h].maxs[0]; // low side grows by maxs
    const got = svHullPointContents(hull, hull.firstclipnode, pt);
    assertEqual(
      got,
      h === 0 ? bspfile.CONTENTS_EMPTY : bspfile.CONTENTS_SOLID,
      "hull " + h + " 1 unit off the box " + reach,
    );
    const far = [exit.mins[0] - 40, c[1], c[2]];
    assertEqual(
      svHullPointContents(hull, hull.firstclipnode, far),
      bspfile.CONTENTS_EMPTY,
      "hull " + h + " far from the box",
    );
  }
  // hull 1 and 2 reach differently: 20 units off the low face is inside the
  // shambler's grown box (reach 32), outside the player's (16)
  const p20 = [exit.mins[0] - 20, c[1], c[2]];
  assertEqual(
    svHullPointContents(m.hulls[1], m.hulls[1].firstclipnode, p20),
    bspfile.CONTENTS_EMPTY,
    "hull 1, 20 off",
  );
  assertEqual(
    svHullPointContents(m.hulls[2], m.hulls[2].firstclipnode, p20),
    bspfile.CONTENTS_SOLID,
    "hull 2, 20 off",
  );
});
