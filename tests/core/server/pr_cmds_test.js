// pr_cmds.ts: QuakeC builtins (aim, leaf contents, localsound, setmodel, infokey, precache
// from lazy paks).
import {
  assert,
  assertEqual,
  assertNear,
  assertThrows,
} from "../../support/assert.js";
import { CONTENTS_EMPTY } from "../../../src/core/model/bspfile.ts";
import { mod_alias, mod_brush } from "../../../src/core/model/mod_types.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_Set,
} from "../../../src/core/console/cvar.ts";
import {
  PF_LeafIndexForPoint,
  pr_extbuiltins,
  PR_InitBuiltins,
} from "../../../src/core/server/pr_cmds.ts";
import {
  ev_string,
  OFS_PARM0,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
  OP_ADD_F,
  OP_DONE,
} from "../../../src/core/progs/pr_comp.ts";
import {
  ED_LoadFromFile,
  PR_AllocEdicts,
  PR_LoadProgs,
} from "../../../src/core/progs/pr_edict.ts";
import { EDICT_TO_PROG } from "../../../src/core/progs/progs.ts";
import {
  PR_GetString,
  PR_SetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/core/progs/progs.ts";
import { SOLID_BBOX, SOLID_BSP } from "../../../src/core/common/engine_defs.ts";
import {
  MOVETYPE_PUSH,
  ss_active,
  sv,
  svs,
  teamplay,
} from "../../../src/core/server/server.ts";
import { sv_aim } from "../../../src/core/server/sv_main.ts";
import {
  SV_ClearWorld,
  SV_FindTouchedLeafs,
  SV_FindTouchedLeafs_flat,
  SV_LeafTree,
  SV_LinkEdict,
} from "../../../src/core/server/world.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import { Mod_ForName, Mod_PointInLeaf } from "../../../src/core/model/model.ts";
import {
  ICARO_BASELINE_BITS,
  PROTOCOL_ICARO,
  svc_spawnstatic2,
} from "../../../src/core/common/protocol_defs.ts";
import { ProgsWriter } from "../../support/synthetic_progs.js";
import { msg_state } from "../../../src/core/common/msg_state.ts";
import { com_args_state } from "../../../src/core/common/com_args_state.ts";
import { Room_Build, Room_Parse } from "../../../base/gen/room.js";
import { sizebuf_t, SZ_Alloc } from "../../../src/core/common/common.ts";
import { MAX_LIGHTSTYLES } from "../../../src/games/quake/quakedef.ts";
import { PF_Format5_1f } from "../../../src/core/progs/pr_print.ts";
import "../../../src/core/server/sv_phys.ts";
import "../../../src/core/host/host.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const common = await import("../../../src/core/common/common.ts");
const net = await import("../../../src/core/net/net.ts");
const { OFS_PARM1 } = await import("../../../src/core/progs/pr_comp.ts");
const progs = await import("../../../src/core/progs/progs.ts");
const server = await import("../../../src/core/server/server.ts");
const { cl } = await import("../../../src/core/client/client.ts");
const { svc_localsound } = await import(
  "../../../src/games/shared/protocol.ts"
);
const { CL_ParseServerMessage } = await import(
  "../../../src/core/client/cl_parse.ts"
);
const consolejs = await import("../../../src/core/console/console.ts");
const {
  COM_AddPakSequence,
  COM_FindFile,
  COM_SetLazyPakSize,
} = await import("../../../src/core/pak/pak.ts");
const { COM_LAZY_PAK_SIZE } = await import(
  "../../../src/core/pak/pak_readers.ts"
);
const { ss_loading } = await import("../../../src/core/server/server.ts");

function configureTarget(ent, origin, team) {
  ent.v.origin.set(origin);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.solid = SOLID_BBOX;
  ent.v.takedamage = 2;
  ent.v.team = team;
}

Deno.test("PF_aim filters teammates with the engine teamplay cvar", () => {
  const oldBuiltins = qcvm.pr_builtins;
  const oldNumBuiltins = qcvm.pr_numbuiltins;
  const oldGlobalStruct = qcvm.pr_global_struct;
  const oldGlobalsFloat = qcvm.pr_globals_float;
  const oldGlobalsInt = qcvm.pr_globals_int;
  const oldProgsSV = server_context.sv;
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;
  const oldTeamplayString = teamplay.string;
  const oldTeamplayValue = teamplay.value;
  const oldAimString = sv_aim.string;
  const oldAimValue = sv_aim.value;

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const qcGlobals = {
    v_forward: new Float32Array([1, 0, 0]),
    teamplay: 0,
  };
  const emptyHull = {
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clip_mins: new Float32Array(3),
  };
  const worldmodel = {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  };

  try {
    sv.edicts = PR_AllocEdicts(4, 105);
    sv.num_edicts = 4;
    sv.max_edicts = 4;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    server_context.sv = sv;

    const world = sv.edicts[0];
    const shooter = sv.edicts[1];
    const teammate = sv.edicts[2];
    const enemy = sv.edicts[3];
    world.v.solid = SOLID_BSP;
    world.v.movetype = MOVETYPE_PUSH;
    world.v.modelindex = 1;
    shooter.v.team = 1;
    configureTarget(teammate, [128, 0, 0], 1);
    configureTarget(enemy, [128, 16, 64], 2);

    SV_ClearWorld();
    SV_LinkEdict(teammate, false);
    SV_LinkEdict(enemy, false);

    qcvm.pr_global_struct = qcGlobals;
    qcvm.pr_globals_float = globalsFloat;
    qcvm.pr_globals_int = globalsInt;
    globalsInt[OFS_PARM0] = 1;
    PR_InitBuiltins();
    sv_aim.string = "0.9";
    sv_aim.value = 0.9;

    teamplay.string = "1";
    teamplay.value = 1;
    qcGlobals.teamplay = 0;
    qcvm.pr_builtins[44]();
    assertNear(globalsFloat[OFS_RETURN], 0.89442719, 0.000001, "team aim X");
    assertNear(globalsFloat[OFS_RETURN + 1], 0, 0.000001, "team aim Y");
    assertNear(globalsFloat[OFS_RETURN + 2], 0.4472136, 0.000001, "team aim Z");

    teamplay.string = "0";
    teamplay.value = 0;
    qcGlobals.teamplay = 1;
    globalsFloat.fill(0, OFS_RETURN, OFS_RETURN + 3);
    globalsInt[OFS_PARM0] = 1;
    qcvm.pr_builtins[44]();
    assertNear(globalsFloat[OFS_RETURN], 1, 0.000001, "free aim X");
    assertNear(globalsFloat[OFS_RETURN + 1], 0, 0.000001, "free aim Y");
    assertNear(globalsFloat[OFS_RETURN + 2], 0, 0.000001, "free aim Z");
  } finally {
    qcvm.pr_builtins = oldBuiltins;
    qcvm.pr_numbuiltins = oldNumBuiltins;
    qcvm.pr_global_struct = oldGlobalStruct;
    qcvm.pr_globals_float = oldGlobalsFloat;
    qcvm.pr_globals_int = oldGlobalsInt;
    server_context.sv = oldProgsSV;
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    SV_ClearWorld();
    teamplay.string = oldTeamplayString;
    teamplay.value = oldTeamplayValue;
    sv_aim.string = oldAimString;
    sv_aim.value = oldAimValue;
  }
});

// A random BSP of the shape Mod_PointInLeaf walks: node objects with a plane
// and two children, leaf objects with negative contents and a _leafIndex.
// About a third of the planes are axial ( type 0-2 ), the rest general with
// every signbits value; leaf 0 is solid, as in a real map, and so are a few more.
// A seeded generator in [0, 1), so a failure names the seed that reproduces it
function seeded_random(seed) {
  let state = seed;
  return () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
}

function make_model(seed, depth) {
  const rnd = seeded_random(seed);
  let leafs = 0;

  function make_plane() {
    const dist = (rnd() - 0.5) * 1000;
    if (rnd() < 0.33) {
      const type = Math.floor(rnd() * 3);
      const normal = new Float32Array(3);
      normal[type] = 1;
      return { normal, dist, type, signbits: 0 };
    }

    const normal = new Float32Array([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5]);
    let signbits = 0;
    for (let i = 0; i < 3; i++) {
      if (normal[i] < 0) signbits |= 1 << i;
    }
    return { normal, dist, type: 3, signbits };
  }

  function build(d) {
    if (d === 0 || (d < depth - 1 && rnd() < 0.15)) {
      const index = leafs++;
      return {
        contents: index === 0 || rnd() < 0.1 ? -2 : -1,
        _leafIndex: index,
      };
    }

    return {
      contents: 0,
      plane: make_plane(),
      children: [build(d - 1), build(d - 1)],
    };
  }

  const root = build(depth);
  return { nodes: [root], numleafs: leafs };
}

Deno.test("PF_LeafIndexForPoint picks the leaf Mod_PointInLeaf picks", () => {
  for (let seed = 1; seed <= 6; seed++) {
    const model = make_model(seed, 10);
    const random = seeded_random(seed + 1000);
    const p = new Float32Array(3);
    for (let i = 0; i < 4000; i++) {
      p[0] = (random() - 0.5) * 2000;
      p[1] = (random() - 0.5) * 2000;
      p[2] = (random() - 0.5) * 2000;
      const want = Mod_PointInLeaf(p, model)._leafIndex;
      const got = PF_LeafIndexForPoint(p, model, i & 7);
      if (got !== want) {
        throw new Error(`seed ${seed}: leaf ${got}, want ${want}`);
      }
    }
  }
});

Deno.test("PF_LeafIndexForPoint remembers a point per entity, not across entities or models", () => {
  const a = make_model(11, 8);
  const b = make_model(12, 8);
  const p = new Float32Array([10, 20, 30]);
  const q = new Float32Array([-400, 300, -50]);

  for (let round = 0; round < 3; round++) {
    for (const model of [a, b]) {
      for (const ent of [1, 2, 300]) {
        for (const point of [p, q, p]) {
          const want = Mod_PointInLeaf(point, model)._leafIndex;
          const got = PF_LeafIndexForPoint(point, model, ent);
          if (got !== want) {
            throw new Error(
              `round ${round} ent ${ent}: leaf ${got}, want ${want}`,
            );
          }
        }
      }
    }
  }
});

// SV_LinkEdict's flat walk collects the same leaves, in the same order, as the
// object-tree SV_FindTouchedLeafs, including the cap of 16 leaves per entity.
Deno.test("SV_FindTouchedLeafs_flat matches the object-tree walk", () => {
  const make_ent = () => ({
    num_leafs: 0,
    leafnums: new Int32Array(16),
    v: { absmin: new Float32Array(3), absmax: new Float32Array(3) },
  });

  for (let seed = 21; seed <= 26; seed++) {
    const model = make_model(seed, 9);
    const random = seeded_random(seed + 1000);
    const tree = SV_LeafTree(model);
    let capped = 0;
    for (let i = 0; i < 3000; i++) {
      const a = make_ent();
      const b = make_ent();
      const size = i % 3 === 0 ? 3000 : 1 + random() * 300; // some boxes touch many leaves
      for (let k = 0; k < 3; k++) {
        const lo = (random() - 0.5) * 2000;
        a.v.absmin[k] = b.v.absmin[k] = lo;
        a.v.absmax[k] = b.v.absmax[k] = lo + size;
      }

      SV_FindTouchedLeafs(a, model.nodes[0]);
      SV_FindTouchedLeafs_flat(b, tree, 0, b.v.absmin, b.v.absmax);
      if (a.num_leafs === 16) capped++;
      if (
        a.num_leafs !== b.num_leafs ||
        a.leafnums.some((v, j) => v !== b.leafnums[j])
      ) {
        throw new Error(
          `seed ${seed} box ${i}: ${Array.from(b.leafnums)} vs ${
            Array.from(a.leafnums)
          }`,
        );
      }
    }

    if (capped === 0) {
      throw new Error(`seed ${seed}: no box reached the 16 leaf cap`);
    }
  }
});

// localsound (Ironwail, 2021 re-release builtin #80 and ex_localsound): the
// server sends svc_localsound to one client, which plays the sound locally.
const printed = [];

common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
    ),
  () => {},
);

// The builtin a progs's "= #0" ex_localsound binds to (the 2021 re-release
// has no number for it; #80 is infokey, as Quakespasm-Spiked)
const exLocalsound =
  pr_extbuiltins.find((row) => row[0] === "ex_localsound")[1];

// Calls ex_localsound as QuakeC would: localsound( EDICT_NUM( entnum ), sample ).
// Returns the bytes written to each client's message, joined.
function localsound(entnum, sample, left = null) {
  const saved = {
    builtins: qcvm.pr_builtins,
    numbuiltins: qcvm.pr_numbuiltins,
    float: qcvm.pr_globals_float,
    int: qcvm.pr_globals_int,
    strings: qcvm.pr_strings_data,
    progs_sv: server_context.sv,
    progs_svs: server_context.svs,
    maxclients: svs.maxclients,
    clients: svs.clients,
    precache: server.sv.sound_precache,
  };

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(buffer);
    qcvm.pr_globals_int = new Int32Array(buffer);
    progs.PR_SetStringsData(new TextEncoder().encode("\0" + sample + "\0"));
    PR_InitBuiltins();

    const edicts = [];
    for (let i = 0; i < 4; i++) {
      edicts.push({ index: i });
    }
    server_context.sv = { edicts, num_edicts: 4 };
    server_context.svs = svs;

    svs.maxclients = 2;
    svs.clients = [new server.client_t(), new server.client_t()];
    for (const client of svs.clients) {
      common.SZ_Alloc(client.message, 16);
      if (left !== null) {
        client.message.cursize = client.message.maxsize - left;
      }
    }

    server.sv.sound_precache = new Array(256).fill(null);
    server.sv.sound_precache[1] = "misc/talk.wav";
    server.sv.sound_precache[2] = "items/r_item1.wav";

    qcvm.pr_globals_int[OFS_PARM0] = entnum;
    qcvm.pr_globals_int[OFS_PARM1] = 1;
    printed.length = 0;
    const start = svs.clients.map((c) => c.message.cursize);
    exLocalsound();

    return svs.clients.map((c, i) =>
      Array.from(c.message.data.subarray(start[i], c.message.cursize)).join(",")
    ).join(" | ");
  } finally {
    qcvm.pr_builtins = saved.builtins;
    qcvm.pr_numbuiltins = saved.numbuiltins;
    qcvm.pr_globals_float = saved.float;
    qcvm.pr_globals_int = saved.int;
    progs.PR_SetStringsData(saved.strings);
    server_context.sv = saved.progs_sv;
    server_context.svs = saved.progs_svs;
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    server.sv.sound_precache = saved.precache;
  }
}

Deno.test("localsound writes svc_localsound to that client only", () => {
  assertEqual(
    localsound(2, "items/r_item1.wav"),
    ` | ${svc_localsound},0,2`,
    "client 2",
  );
  assertEqual(
    localsound(1, "misc/talk.wav"),
    `${svc_localsound},0,1 | `,
    "client 1",
  );
  assertEqual(printed.length, 0, "nothing printed");
});

Deno.test("localsound to a non-client or an unprecached sound sends nothing", () => {
  assertEqual(localsound(0, "misc/talk.wav"), " | ", "world");
  assertEqual(
    printed.join(""),
    "tried to localsound to a non-client\n",
    "world message",
  );
  assertEqual(localsound(3, "misc/talk.wav"), " | ", "past maxclients");
  assertEqual(
    printed.join(""),
    "tried to localsound to a non-client\n",
    "past maxclients message",
  );
  assertEqual(localsound(1, "misc/none.wav"), " | ", "not precached");
  assertEqual(
    printed.join(""),
    "SV_LocalSound: misc/none.wav not precached\n",
    "not precached message",
  );
});

Deno.test("localsound is dropped when the client message is nearly full", () => {
  // Ironwail's check: cursize > maxsize - 4
  assertEqual(
    localsound(1, "misc/talk.wav", 4),
    `${svc_localsound},0,1 | `,
    "sent with 4 bytes left",
  );
  assertEqual(
    localsound(1, "misc/talk.wav", 3),
    " | ",
    "dropped with 3 bytes left",
  );
});

Deno.test("the client parses svc_localsound and goes on to the next message", () => {
  const saved = {
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
  };
  const savedCommon = msg_state.net_message;
  const savedPrecache = cl.sound_precache[2];
  try {
    msg_state.net_message = net.net_message;
    net.net_message.data = new Uint8Array(64);
    net.net_message.maxsize = 64;

    // a precached sound: S_LocalSound returns at once, as sound isn't started
    cl.sound_precache[2] = { name: "items/r_item1.wav" };
    common.SZ_Clear(net.net_message);
    common.MSG_WriteByte(net.net_message, svc_localsound);
    common.MSG_WriteByte(net.net_message, 0);
    common.MSG_WriteByte(net.net_message, 2);
    common.MSG_WriteByte(net.net_message, svc_localsound);
    common.MSG_WriteByte(net.net_message, 0);
    common.MSG_WriteByte(net.net_message, 3);
    printed.length = 0;
    CL_ParseServerMessage();
    assertEqual(msg_state.msg_readcount, 6, "read both messages");
    assertEqual(
      printed.join(""),
      "CL_ParseLocalSound: sound_num 3 not precached\n",
      "second sound missing",
    );
  } finally {
    cl.sound_precache[2] = savedPrecache;
    net.net_message.data = saved.data;
    net.net_message.maxsize = saved.maxsize;
    net.net_message.cursize = saved.cursize;
    msg_state.net_message = savedCommon;
  }
});

// QuakeC's precache_model loads a brush model synchronously, so a lazily
// opened pak must have fetched it at load (pak.ts COM_PakEntryIsDeferred):
// Arcane Dimensions' maps/ad_brk/rock25.bsp on ad_tears. The model is a room
// from the base's builder (base/gen/room.js), big enough to pass 32k: the
// base's own maps are smaller.
const PF_PRECACHE_MODEL = 20;

const PAK_URL = "http://pak.test/precache/pak0.pak";

const SUB_MODEL = "maps/lazy_brk/rock.bsp";

const WORLD = "maps/lazyworld.bsp";

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePak(entries) {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

// A server that honours Range requests for pakUrl and has nothing else
function stubFetch(pak, pakUrl = PAK_URL) {
  return (url, init) => {
    if (url !== pakUrl) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), pak.length - 1);
    return Promise.resolve(
      new Response(pak.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${pak.length}` },
      }),
    );
  };
}

// Calls the precache_model builtin on name, as a spawn function does
function precacheModel(name) {
  const old = {
    builtins: qcvm.pr_builtins,
    numbuiltins: qcvm.pr_numbuiltins,
    globalsFloat: qcvm.pr_globals_float,
    globalsInt: qcvm.pr_globals_int,
    strings: qcvm.pr_strings_data,
    sv: server_context.sv,
    state: sv.state,
    precache: sv.model_precache,
    models: sv.models,
  };
  try {
    const globals = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(globals);
    qcvm.pr_globals_int = new Int32Array(globals);
    progs.PR_SetStringsData(new TextEncoder().encode("\0" + name + "\0"));
    PR_InitBuiltins();
    server_context.sv = sv;
    sv.state = ss_loading;
    sv.model_precache = [""];
    sv.models = [null];
    qcvm.pr_globals_int[OFS_PARM0] = 1;
    qcvm.pr_builtins[PF_PRECACHE_MODEL]();
    return sv.models[1];
  } finally {
    qcvm.pr_builtins = old.builtins;
    qcvm.pr_numbuiltins = old.numbuiltins;
    qcvm.pr_globals_float = old.globalsFloat;
    qcvm.pr_globals_int = old.globalsInt;
    progs.PR_SetStringsData(old.strings);
    server_context.sv = old.sv;
    sv.state = old.state;
    sv.model_precache = old.precache;
    sv.models = old.models;
  }
}

Deno.test("precache_model loads a brush model over 32k in a subdirectory of maps/ from a pak read with Range requests", async () => {
  // a brush model over the 32k limit
  const brush = Room_Build(Room_Parse("rock", {
    title: "rock",
    size: [1536, 1536, 256],
    light: [64, 176],
    start: { origin: [96, 96, 24], angle: 0 },
  }));
  assert(brush.length > 32 * 1024, "brush model over 32k: " + brush.length);

  const pak = makePak([
    [SUB_MODEL, brush],
    [WORLD, new Uint8Array(40000)],
  ]);
  const wasModified = com_args_state.com_modified;
  const realFetch = globalThis.fetch;
  COM_SetLazyPakSize(0);
  globalThis.fetch = stubFetch(pak);
  try {
    assert(await COM_AddPakSequence(PAK_URL) === 1, "pak added");
    assert(COM_FindFile(WORLD) === null, "the world map stays unfetched");

    const mod = precacheModel(SUB_MODEL);
    assert(mod !== null && mod.name === SUB_MODEL, "model loaded");
    assert(mod.numsurfaces > 0, "brush model has surfaces");
  } finally {
    COM_SetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    com_args_state.com_modified = wasModified; // test paks are not the original pak0
  }
});

// Quakespasm-Spiked pr_edict.c ED_LoadFromFile and pr_cmds.c
// PR_spawnfunc_misc_model; FTEQW pr_cmds.c PR_FallbackSpawn_Func_Detail
Deno.test("ED_LoadFromFile prefers spawnfunc_ functions and spawns detail entities the progs lacks", async () => {
  const ROOM = "maps/fallback/room.bsp";
  const url = "http://pak.test/fallback/pak0.pak";
  const room = Room_Build(Room_Parse("room", {
    title: "room",
    size: [256, 256, 128],
    light: [64, 176],
    start: { origin: [96, 96, 24], angle: 0 },
  }));

  // each spawn function adds its own number to a global
  const p = new ProgsWriter();
  p.field("classname", ev_string, 28);
  p.field("model", ev_string, 29);
  const total = p.float(0);
  const adds = (name, n) => {
    const v = p.float(n);
    p.function(name, {}, () => [[OP_ADD_F, total, v, total], [OP_DONE]]);
  };
  adds("worldspawn", 0);
  adds("spawnfunc_info_a", 1);
  adds("info_b", 100);
  adds("spawnfunc_info_b", 10);

  const saved = {
    crc: progs.pr_profile.headerCrc,
    functions: qcvm.pr_functions,
    statements: qcvm.pr_statements,
    sv: server_context.sv,
    svs: server_context.svs,
    svFields: Object.assign({}, sv),
    maxclients: svs.maxclients,
  };
  const wasModified = com_args_state.com_modified;
  const realFetch = globalThis.fetch;
  COM_SetLazyPakSize(0);
  globalThis.fetch = stubFetch(makePak([[ROOM, room]]), url);
  try {
    assert(await COM_AddPakSequence(url) === 1, "pak added");
    progs.pr_profile.headerCrc = 5927;
    PR_LoadProgs(p.build({ crc: 5927 }));

    server_context.sv = sv;
    server_context.svs = svs;
    svs.maxclients = 1;
    sv.edicts = PR_AllocEdicts(16, 128);
    sv.num_edicts = 2;
    sv.max_edicts = 16;
    sv.time = 1;
    sv.state = ss_loading;
    sv.nomonsters = false;
    sv.protocol = PROTOCOL_ICARO;
    sv.worldmodel = Mod_ForName(ROOM, true);
    sv.model_precache = [""];
    sv.models = [null];
    const signon = new common.sizebuf_t();
    common.SZ_Alloc(signon, 4000);
    sv.signon = signon;
    sv.signon_buffers = [signon];
    sv.num_signon_buffers = 1;
    SV_ClearWorld();
    printed.length = 0;

    ED_LoadFromFile(`
      { "classname" "worldspawn" }
      { "classname" "info_a" }
      { "classname" "info_b" }
      { "classname" "misc_model" "model" "progs/nothere.mdl" }
      { "classname" "misc_model" "model" "progs/format.md3" }
      { "classname" "misc_model" "model" "${ROOM}" }
      { "classname" "func_detail" "model" "${ROOM}" }
    `);

    assertEqual(qcvm.pr_globals_float[total], 11, "spawn functions run");
    assertEqual(sv.model_precache.join(), "," + ROOM, "precached once");
    assertEqual(signon.data[0], svc_spawnstatic2, "misc_model is static");
    assertEqual(signon.data[1], ICARO_BASELINE_BITS, "wide indexes");

    const left = sv.edicts.slice(2, sv.num_edicts).filter((e) => !e.free);
    const detail = left.filter((e) =>
      progs.PR_GetString(e.v.classname) === "func_detail"
    );
    assertEqual(detail.length, 1, "func_detail stays");
    assertEqual(detail[0].v.solid, SOLID_BSP, "solid");
    assertEqual(detail[0].v.movetype, MOVETYPE_PUSH, "movetype");
    assertEqual(detail[0].v.modelindex, 1, "modelindex");
    assert(
      !left.some((e) => progs.PR_GetString(e.v.classname) === "misc_model"),
      "misc_models freed",
    );
  } finally {
    COM_SetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    com_args_state.com_modified = wasModified;
    progs.pr_profile.headerCrc = saved.crc;
    qcvm.pr_functions = saved.functions;
    progs.PR_SetStatements(saved.statements);
    Object.assign(sv, saved.svFields);
    server_context.sv = saved.sv;
    server_context.svs = saved.svs;
    svs.maxclients = saved.maxclients;
  }
});

const PF_SOUND = 8;

const PF_TRACELINE = 16;

const PF_FTOS = 26;

const PF_VTOS = 27;

const PF_LIGHTSTYLE = 35;

const PF_SETMODEL = 3;

const PF_INFOKEY = 80;

// numberless: called directly, not through a slot
const PF_infokeyf = pr_extbuiltins.find((row) => row[0] === "infokeyf")[1];

// Install fresh globals and builtins for one test; returns a restore function.
function setupGlobals(qcGlobals) {
  const oldBuiltins = qcvm.pr_builtins;
  const oldNumBuiltins = qcvm.pr_numbuiltins;
  const oldGlobalStruct = qcvm.pr_global_struct;
  const oldGlobalsFloat = qcvm.pr_globals_float;
  const oldGlobalsInt = qcvm.pr_globals_int;
  const oldStrings = qcvm.pr_strings_data;
  const oldTempOfs = qcvm.pr_string_temp_ofs;
  const oldProgsSV = server_context.sv;

  const buffer = new ArrayBuffer(64 * 4);
  qcvm.pr_global_struct = qcGlobals;
  qcvm.pr_globals_float = new Float32Array(buffer);
  qcvm.pr_globals_int = new Int32Array(buffer);
  PR_InitBuiltins();

  return () => {
    qcvm.pr_builtins = oldBuiltins;
    qcvm.pr_numbuiltins = oldNumBuiltins;
    qcvm.pr_global_struct = oldGlobalStruct;
    qcvm.pr_globals_float = oldGlobalsFloat;
    qcvm.pr_globals_int = oldGlobalsInt;
    PR_SetStringsData(oldStrings);
    qcvm.pr_string_temp_ofs = oldTempOfs;
    server_context.sv = oldProgsSV;
  };
}

Deno.test("PF_lightstyle ignores out-of-range styles", () => {
  const restore = setupGlobals({});
  const oldState = sv.state;
  const oldLightstyles = sv.lightstyles;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;

  try {
    const message = new sizebuf_t();
    SZ_Alloc(message, 64);
    server_context.sv = sv;
    sv.state = ss_active;
    sv.lightstyles = new Array(MAX_LIGHTSTYLES).fill(null);
    svs.clients = [{ active: true, spawned: true, message }];
    svs.maxclients = 1;
    PR_SetStringsData(new TextEncoder().encode("\0mmnmmommommnonmmonqnmmo\0"));

    for (const style of [-1, MAX_LIGHTSTYLES, 1000]) {
      qcvm.pr_globals_float[OFS_PARM0] = style;
      qcvm.pr_globals_int[OFS_PARM1] = 1;
      qcvm.pr_builtins[PF_LIGHTSTYLE]();
      assertEqual(message.cursize, 0, "no svc_lightstyle for style " + style);
    }

    assertEqual(
      sv.lightstyles.length,
      MAX_LIGHTSTYLES,
      "sv.lightstyles not grown",
    );
    assertEqual(
      sv.lightstyles.every((v) => v === null),
      true,
      "sv.lightstyles untouched",
    );

    qcvm.pr_globals_float[OFS_PARM0] = MAX_LIGHTSTYLES - 1;
    qcvm.pr_builtins[PF_LIGHTSTYLE]();
    assertEqual(
      sv.lightstyles[MAX_LIGHTSTYLES - 1],
      "mmnmmommommnonmmonqnmmo",
      "last style set",
    );
    assertEqual(message.cursize > 0, true, "last style sent");
  } finally {
    sv.state = oldState;
    sv.lightstyles = oldLightstyles;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    restore();
  }
});

Deno.test("PF_traceline zeroes NaN start and end vectors", () => {
  const qcGlobals = {
    trace_endpos: new Float32Array(3),
    trace_plane_normal: new Float32Array(3),
  };
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;

  const emptyHull = {
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clip_mins: new Float32Array(3),
  };
  const worldmodel = {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  };

  try {
    sv.edicts = PR_AllocEdicts(2, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 2;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    server_context.sv = sv;
    sv.edicts[0].v.solid = SOLID_BSP;
    sv.edicts[0].v.movetype = MOVETYPE_PUSH;
    sv.edicts[0].v.modelindex = 1;
    SV_ClearWorld();

    const gf = qcvm.pr_globals_float;

    // NaN start: traced from the origin instead
    gf.set([NaN, 0, 0], OFS_PARM0);
    gf.set([100, 20, 30], OFS_PARM1);
    gf[OFS_PARM2] = 0;
    qcvm.pr_globals_int[OFS_PARM3] = 1;
    qcvm.pr_builtins[PF_TRACELINE]();
    assertEqual(
      Array.from(gf.subarray(OFS_PARM0, OFS_PARM0 + 3)).join(","),
      "0,0,0",
      "v1 zeroed in place",
    );
    assertEqual(qcGlobals.trace_fraction, 1, "fraction");
    assertEqual(
      Array.from(qcGlobals.trace_endpos).join(","),
      "100,20,30",
      "endpos",
    );

    // NaN end: traced to the origin instead
    gf.set([10, 20, 30], OFS_PARM0);
    gf.set([1, NaN, 3], OFS_PARM1);
    qcvm.pr_builtins[PF_TRACELINE]();
    assertEqual(
      Array.from(gf.subarray(OFS_PARM1, OFS_PARM1 + 3)).join(","),
      "0,0,0",
      "v2 zeroed in place",
    );
    assertEqual(
      Array.from(qcGlobals.trace_endpos).join(","),
      "0,0,0",
      "endpos at origin",
    );
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    SV_ClearWorld();
    restore();
  }
});

Deno.test("ftos and vtos results survive later temp strings until the ring wraps", () => {
  const restore = setupGlobals({});

  try {
    PR_SetStringsData(
      new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH),
    );
    qcvm.pr_string_temp_ofs = 1;

    // bprint( ftos( a ), ftos( b ) ): both strings must still be intact
    qcvm.pr_globals_float[OFS_PARM0] = 12;
    qcvm.pr_builtins[PF_FTOS]();
    const a = qcvm.pr_globals_int[OFS_RETURN];
    qcvm.pr_globals_float[OFS_PARM0] = 3.5;
    qcvm.pr_builtins[PF_FTOS]();
    const b = qcvm.pr_globals_int[OFS_RETURN];
    qcvm.pr_globals_float.set([1, -2, 3.5], OFS_PARM0);
    qcvm.pr_builtins[PF_VTOS]();
    const c = qcvm.pr_globals_int[OFS_RETURN];

    assertEqual(PR_GetString(a), "12", "first ftos");
    assertEqual(PR_GetString(b), "3.5", "second ftos");
    assertEqual(PR_GetString(c), "'1.000000 -2.000000 3.500000'", "vtos");

    // STRINGTEMP_BUFFERS calls later the first buffer is reused
    for (let i = 0; i < STRINGTEMP_BUFFERS - 3; i++) {
      qcvm.pr_builtins[PF_FTOS]();
    }
    qcvm.pr_globals_float[OFS_PARM0] = 7;
    qcvm.pr_builtins[PF_FTOS]();
    assertEqual(
      qcvm.pr_globals_int[OFS_RETURN],
      a,
      "ring wrapped to the first buffer",
    );
    assertEqual(PR_GetString(a), "7", "wrapped buffer rewritten");
    assertEqual(PR_GetString(b), "3.5", "next buffer still intact");

    const offsets = new Set();
    for (let i = 0; i < STRINGTEMP_BUFFERS; i++) {
      qcvm.pr_builtins[PF_FTOS]();
      const ofs = qcvm.pr_globals_int[OFS_RETURN];
      assertEqual(
        ofs >= 1 && ofs + STRINGTEMP_LENGTH <= qcvm.pr_strings_data.length,
        true,
        "buffer in range",
      );
      offsets.add(ofs);
    }

    assertEqual(
      offsets.size,
      STRINGTEMP_BUFFERS,
      "every buffer used once per lap",
    );
  } finally {
    restore();
  }
});

Deno.test("PF_sound raises Host_Error for a bad volume, attenuation or channel", () => {
  const restore = setupGlobals({});
  const errors = [];
  const oldHostError = server_context.Host_Error;
  server_context.Host_Error = (message) => {
    errors.push(message);
    throw new Error("Host_Error: " + message);
  };

  try {
    server_context.sv = {
      num_edicts: 1,
      max_edicts: 1,
      edicts: PR_AllocEdicts(1, 105),
    };
    PR_SetStringsData(new TextEncoder().encode("\0misc/null.wav\0"));
    const cases = [
      [0, -1, 1, "SV_StartSound: volume = -255"],
      [0, 1, 5, "SV_StartSound: attenuation = 5.000000"],
      [256, 1, 1, "SV_StartSound: channel = 256"],
    ];

    for (const [channel, volume, attenuation, expected] of cases) {
      qcvm.pr_globals_int[OFS_PARM0] = 0;
      qcvm.pr_globals_float[OFS_PARM1] = channel;
      qcvm.pr_globals_int[OFS_PARM2] = 1;
      qcvm.pr_globals_float[OFS_PARM3] = volume;
      qcvm.pr_globals_float[OFS_PARM4] = attenuation;

      let threw = false;
      try {
        qcvm.pr_builtins[PF_SOUND]();
      } catch {
        threw = true;
      }

      assertEqual(threw, true, expected + " threw");
      assertEqual(errors.at(-1), expected, "message");
    }
  } finally {
    server_context.Host_Error = oldHostError;
    restore();
  }
});

Deno.test("find() with an empty string matches an empty field", () => {
  const oldSV = server_context.sv;
  const oldStrings = qcvm.pr_strings_data;
  const oldGlobals = qcvm.pr_globals_int;
  const field = 100;
  const edicts = PR_AllocEdicts(4, 105);

  try {
    PR_InitBuiltins();
    server_context.sv = { time: 0, num_edicts: 4, max_edicts: 4, edicts };
    PR_SetStringsData(new TextEncoder().encode("\0targ\0"));
    qcvm.pr_globals_int = new Int32Array(32);
    edicts[1]._fieldAccessor.setInt32(field, 1); // "targ"
    edicts[2]._fieldAccessor.setInt32(field, 0); // ""

    qcvm.pr_globals_int[OFS_PARM0] = 0; // world
    qcvm.pr_globals_int[OFS_PARM1] = field;
    qcvm.pr_globals_int[OFS_PARM2] = 0; // ""
    qcvm.pr_builtins[18](); // PF_Find
    assertEqual(qcvm.pr_globals_int[OFS_RETURN], 2, "empty search");

    qcvm.pr_globals_int[OFS_PARM2] = 1; // "targ"
    qcvm.pr_builtins[18]();
    assertEqual(qcvm.pr_globals_int[OFS_RETURN], 1, "named search");
  } finally {
    server_context.sv = oldSV;
    PR_SetStringsData(oldStrings);
    qcvm.pr_globals_int = oldGlobals;
  }
});

// setmodel( e, m ) on each kind of model; returns e's mins, maxs and size
function setmodel(name, models) {
  const restore = setupGlobals({});
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldModels = sv.models;
  const oldPrecache = sv.model_precache;
  const oldWorldmodel = sv.worldmodel;

  const emptyHull = {
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clip_mins: new Float32Array(3),
  };
  const worldmodel = {
    type: mod_brush,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  };

  try {
    sv.edicts = PR_AllocEdicts(2, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 2;
    sv.model_precache = ["", "maps/test.bsp", ...Object.keys(models), null];
    sv.models = [null, worldmodel, ...Object.values(models)];
    sv.worldmodel = worldmodel;
    server_context.sv = sv;
    SV_ClearWorld();
    PR_SetStringsData(new TextEncoder().encode("\0" + name + "\0"));

    qcvm.pr_globals_int[OFS_PARM0] = 1;
    qcvm.pr_globals_int[OFS_PARM1] = 1;
    qcvm.pr_builtins[PF_SETMODEL]();
    const v = sv.edicts[1].v;
    return [v.mins, v.maxs, v.size].map((a) => Array.from(a).join())
      .join(" / ");
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.model_precache = oldPrecache;
    sv.worldmodel = oldWorldmodel;
    SV_ClearWorld();
    restore();
  }
}

// QuakeSpasm and Ironwail's PF_setmodel ("johnfitz -- correct physics
// cullboxes for bmodels"). id copies mins and maxs for every type, and gave
// alias models +/-16.
Deno.test("setmodel gives an alias model its bounds and a brush model its clip box", () => {
  const models = {
    "progs/thing.mdl": {
      type: mod_alias,
      mins: new Float32Array([-10, -4, -24]),
      maxs: new Float32Array([0, 13, 24]),
    },
    "*1": {
      type: mod_brush,
      mins: new Float32Array([-64, -64, 0]),
      maxs: new Float32Array([64, 64, 8]),
      clipmins: new Float32Array([-72, -64, 0]),
      clipmaxs: new Float32Array([64, 80, 8]),
    },
  };
  assertEqual(
    setmodel("progs/thing.mdl", models),
    "-10,-4,-24 / 0,13,24 / 10,17,48",
    "alias model: its bounds",
  );
  assertEqual(
    setmodel("*1", models),
    "-72,-64,0 / 64,80,8 / 136,144,8",
    "brush model: its clip box",
  );
});

// infokey( EDICT_NUM( entnum ), key ), or infokeyf, with three client slots;
// returns the string (null for the null string) or the float
function infokey(entnum, key, asFloat = false) {
  const restore = setupGlobals({});
  const saved = {
    progs_svs: server_context.svs,
    maxclients: svs.maxclients,
    clients: svs.clients,
  };

  try {
    const temp = STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH;
    const keyBytes = new TextEncoder().encode(key + "\0");
    const strings = new Uint8Array(1 + temp + keyBytes.length);
    strings.set(keyBytes, 1 + temp);
    PR_SetStringsData(strings);
    qcvm.pr_string_temp_ofs = 1;

    const edicts = [];
    for (let i = 0; i < 5; i++) edicts.push({ index: i });
    server_context.sv = { edicts, num_edicts: 5 };
    server_context.svs = svs;
    svs.maxclients = 3;
    svs.clients = [0, 1, 2].map(() => new server.client_t());
    const player = svs.clients[0];
    player.active = true;
    player.name = "Ranger";
    player.colors = (4 << 4) | 13;
    player.netconnection = { address: "198.51.100.7:26000" };
    player.ping_times.fill(0.05);
    svs.clients[1].active = true; // no netconnection
    // client 3 is not active

    qcvm.pr_globals_int[OFS_PARM0] = entnum;
    qcvm.pr_globals_int[OFS_PARM1] = 1 + temp;
    qcvm.pr_globals_int[OFS_RETURN] = 12345;
    if (asFloat) {
      PF_infokeyf();
      return qcvm.pr_globals_float[OFS_RETURN];
    }
    qcvm.pr_builtins[PF_INFOKEY]();
    const ofs = qcvm.pr_globals_int[OFS_RETURN];
    return ofs === 0 ? null : PR_GetString(ofs);
  } finally {
    server_context.svs = saved.progs_svs;
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    restore();
  }
}

// Quakespasm-Spiked's PF_infokey_internal: FTE_QC_INFOKEY's #80
Deno.test("infokey reads a player's keys, and the serverinfo for world", () => {
  assertEqual(infokey(1, "name"), "Ranger", "name");
  assertEqual(infokey(1, "topcolor"), "4", "topcolor");
  assertEqual(infokey(1, "bottomcolor"), "13", "bottomcolor");
  assertEqual(infokey(1, "team"), "t14", "team");
  assertEqual(infokey(1, "ip"), "198.51.100.7:26000", "ip");
  assertEqual(infokey(1, "ping"), "0.050000", "ping (seconds, %f)");
  assertEqual(infokey(1, "protocol"), "", "protocol: not one QSS names");
  assertEqual(infokey(1, "*spectator"), "", "*spectator");
  assertEqual(infokey(1, "csqcactive"), "0", "csqcactive");
  assertEqual(infokey(1, "skin"), null, "no userinfo key");
  assertEqual(infokey(2, "ip"), "", "a client with no connection");
  assertEqual(infokey(3, "name"), null, "an inactive client");
  assertEqual(infokey(4, "name"), null, "not a client");
  assertEqual(infokey(1, "topcolor", true), 4, "infokeyf");
  assertEqual(infokey(1, "name", true), 0, "infokeyf of a word");
  assertEqual(infokey(1, "skin", true), 0, "infokeyf of no key");

  assertEqual(infokey(0, "*version").startsWith("Icaro "), true, "*version");
  assertEqual(infokey(0, "nokey"), null, "no serverinfo key");

  for (const cvar of [server.deathmatch, sv_aim]) {
    if (Cvar_FindVar(cvar.name) === null) Cvar_RegisterVariable(cvar);
  }
  assertEqual(infokey(0, "sv_aim"), null, "a cvar that isn't serverinfo");
  const old = server.deathmatch.string;
  try {
    Cvar_Set("deathmatch", "2");
    assertEqual(infokey(0, "deathmatch"), "2", "serverinfo cvar");
    assertEqual(infokey(0, "deathmatch", true), 2, "infokeyf of a cvar");
    Cvar_Set("deathmatch", "");
    assertEqual(infokey(0, "deathmatch"), null, "an empty value is no key");
  } finally {
    Cvar_Set("deathmatch", old);
  }
});

// Quakespasm-Spiked's (and FTEQW's) numbers, not Ironwail's finaleFinished
// and localsound, which the 2021 re-release's progs bind by name
// (qc_extension_builtins_test.js)
Deno.test("builtin #80 is infokey and #79 is unassigned", () => {
  const restore = setupGlobals({});
  try {
    const row = pr_extbuiltins.find((r) => r[0] === "infokey");
    assertEqual(row[2], 80, "infokey's number");
    assertEqual(qcvm.pr_builtins[80], row[1], "#80 is infokey");
    assertEqual(qcvm.pr_builtins[79], qcvm.pr_builtins[0], "#79 is PF_Fixme");
  } finally {
    restore();
  }
});

Deno.test("id's %5.1f (pr_brokenfloatconvert) pads to five columns", () => {
  assertEqual(PF_Format5_1f(1.5), "  1.5", "%5.1f pads");
  assertEqual(PF_Format5_1f(-12.34), "-12.3", "%5.1f negative");
  assertEqual(PF_Format5_1f(12345.5), "12345.5", "%5.1f wider than field");
});

Deno.test("a builtin that reads an edict global with no edict throws PR_BadEdictError", () => {
  const qcGlobals = { self: 0, msg_entity: 0 };
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldWorldmodel = sv.worldmodel;
  const oldTime = sv.time;
  const oldLastCheck = sv.lastcheck;
  const oldLastCheckTime = sv.lastchecktime;
  const oldMaxclients = svs.maxclients;
  const oldXFunction = qcvm.pr_xfunction;

  // one leaf, which sees everything: checkclient gets as far as self's view
  const leaf = { contents: CONTENTS_EMPTY };

  try {
    sv.edicts = PR_AllocEdicts(2, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 2;
    sv.edicts[1].v.health = 100;
    sv.worldmodel = { nodes: [leaf], leafs: [leaf], numleafs: 1 };
    sv.time = 1;
    sv.lastcheck = 1;
    sv.lastchecktime = 0;
    svs.maxclients = 1;
    server_context.sv = sv;
    qcvm.pr_xfunction = { s_name: 0 };
    PR_SetStringsData(new Uint8Array(1));
    qcvm.pr_globals_float[OFS_PARM0] = 1; // MSG_ONE, for WriteByte

    const builtins = [
      ["error", 10, "self"],
      ["objerror", 11, "self"],
      ["checkclient", 17, "self"],
      ["walkmove", 32, "self"],
      ["droptofloor", 34, "self"],
      ["changeyaw", 49, "self"],
      ["WriteByte", 52, "msg_entity"],
      ["movetogoal", 67, "self"],
    ];
    // -1, and past sv.max_edicts: a number below it reads a zeroed edict
    for (const num of [-1, 2]) {
      for (const [name, builtin, global] of builtins) {
        qcGlobals[global] = num;
        assertThrows(
          () => qcvm.pr_builtins[builtin](),
          new RegExp("^bad edict number " + num + "$"),
          name + " " + num,
        );
      }
    }
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.worldmodel = oldWorldmodel;
    sv.time = oldTime;
    sv.lastcheck = oldLastCheck;
    sv.lastchecktime = oldLastCheckTime;
    svs.maxclients = oldMaxclients;
    qcvm.pr_xfunction = oldXFunction;
    restore();
  }
});

// FTEQW's ED_CanFree: freeing the world dropped all world collision
Deno.test("remove refuses the world and client edicts", () => {
  const restore = setupGlobals({ self: 0 });
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldMaxclients = svs.maxclients;
  try {
    sv.edicts = PR_AllocEdicts(4, 105);
    sv.num_edicts = 4;
    sv.max_edicts = 4;
    svs.maxclients = 2;
    server_context.sv = sv;
    for (const ed of sv.edicts) {
      ed.v.solid = SOLID_BSP;
    }
    for (let n = 0; n < 4; n++) {
      qcvm.pr_globals_int[OFS_PARM0] = n;
      qcvm.pr_builtins[15](); // remove
    }
    assertEqual(sv.edicts[0].free, false, "world kept");
    assertEqual(sv.edicts[0].v.solid, SOLID_BSP, "world solid kept");
    assertEqual(sv.edicts[1].free, false, "client 1 kept");
    assertEqual(sv.edicts[2].free, false, "client 2 kept");
    assertEqual(sv.edicts[3].free, true, "other entity freed");
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    svs.maxclients = oldMaxclients;
    restore();
  }
});

Deno.test("walkmove and movetogoal with an enemy or goalentity that names no edict throw PR_BadEdictError", () => {
  const qcGlobals = { self: 1 };
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  try {
    sv.edicts = PR_AllocEdicts(2, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 2;
    server_context.sv = sv;
    const ent = sv.edicts[1];
    for (const num of [-1, 2]) {
      // a flying monster's walkmove reads its enemy
      ent.v.flags = server.FL_FLY;
      ent.v.enemy = num;
      ent.v.goalentity = 0;
      assertThrows(
        () => qcvm.pr_builtins[32](), // walkmove
        new RegExp("^bad edict number " + num + "$"),
        "walkmove enemy " + num,
      );

      ent.v.flags = server.FL_ONGROUND;
      ent.v.enemy = 0;
      ent.v.goalentity = num;
      assertThrows(
        () => qcvm.pr_builtins[67](), // movetogoal
        new RegExp("^bad edict number " + num + "$"),
        "movetogoal goalentity " + num,
      );
    }
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    restore();
  }
});

Deno.test("te_particlerain sends the box, velocity, count and colour", () => {
  const rain = pr_extbuiltins.find((row) => row[2] === 409)[1];
  const saved = {
    float: qcvm.pr_globals_float,
    sv: server_context.sv,
  };
  try {
    const globals = new Float32Array(64);
    qcvm.pr_globals_float = globals;
    const datagram = new common.sizebuf_t();
    common.SZ_Alloc(datagram, 256);
    server_context.sv = { datagram };

    // parms are three globals apart, from 4
    globals.set([-64, -32, 100], 4);
    globals.set([64, 32, 200], 7);
    globals.set([0, 0, -600], 10);
    globals[13] = 70000; // clamped to 65535
    globals[16] = 15;
    rain();

    const expected = new common.sizebuf_t();
    common.SZ_Alloc(expected, 256);
    common.MSG_WriteByte(expected, 23); // svc_temp_entity
    common.MSG_WriteByte(expected, 55); // TEDP_PARTICLERAIN
    for (const c of [-64, -32, 100, 64, 32, 200, 0, 0, -600]) {
      common.MSG_WriteCoord(expected, c);
    }
    common.MSG_WriteShort(expected, 65535);
    common.MSG_WriteByte(expected, 15);
    assertEqual(
      datagram.data.subarray(0, datagram.cursize).join(","),
      expected.data.subarray(0, expected.cursize).join(","),
      "message",
    );

    common.SZ_Clear(datagram);
    globals[13] = 0;
    rain();
    assertEqual(datagram.cursize, 0, "a count below 1 sends nothing");
  } finally {
    qcvm.pr_globals_float = saved.float;
    server_context.sv = saved.sv;
  }
});

Deno.test("tracetoss follows the toss path and leaves a fraction of 0", () => {
  const qcGlobals = {
    trace_endpos: new Float32Array(3),
    trace_plane_normal: new Float32Array(3),
  };
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;

  const emptyHull = {
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clip_mins: new Float32Array(3),
  };
  const worldmodel = {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  };

  try {
    sv.edicts = PR_AllocEdicts(2, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 2;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    server_context.sv = sv;
    sv.edicts[0].v.solid = SOLID_BSP;
    sv.edicts[0].v.movetype = MOVETYPE_PUSH;
    sv.edicts[0].v.modelindex = 1;
    SV_ClearWorld();
    sv.edicts[1].v.velocity.set([100, 0, 0]);

    qcvm.pr_globals_int[OFS_PARM0] = EDICT_TO_PROG(sv.edicts[1]);
    qcvm.pr_globals_int[OFS_PARM1] = 0;
    qcvm.pr_builtins[64]();

    // 200 moves of a twentieth of a second, falling at up to sv_maxvelocity
    const end = qcGlobals.trace_endpos;
    assertEqual(end[0] > 400 && end[0] < 1000, true, "carried forward " + end);
    assertEqual(end[2] < -10000, true, "fallen " + end);
    assertEqual(qcGlobals.trace_fraction, 0, "fraction");
    assertEqual(
      Array.from(sv.edicts[1].v.origin).join(","),
      "0,0,0",
      "the entity stays",
    );
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    SV_ClearWorld();
    restore();
  }
});

Deno.test("a precache after loading accepts a name already precached", () => {
  const saved = {
    builtins: qcvm.pr_builtins,
    numbuiltins: qcvm.pr_numbuiltins,
    float: qcvm.pr_globals_float,
    int: qcvm.pr_globals_int,
    strings: qcvm.pr_strings_data,
    state: server.sv.state,
    precache: server.sv.sound_precache,
  };

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(buffer);
    qcvm.pr_globals_int = new Int32Array(buffer);
    progs.PR_SetStringsData(
      new TextEncoder().encode("\0misc/talk.wav\0misc/new.wav\0"),
    );
    PR_InitBuiltins();
    const precache = qcvm.pr_builtins[19];
    server.sv.state = ss_active;
    server.sv.sound_precache = new Array(256).fill(null);
    server.sv.sound_precache[1] = "misc/talk.wav";

    qcvm.pr_globals_int[OFS_PARM0] = 1;
    precache();
    assertEqual(qcvm.pr_globals_int[OFS_RETURN], 1, "returns the name");
    qcvm.pr_globals_int[OFS_PARM0] = 15;
    assertThrows(precache, /./, "a new name");
    assertEqual(server.sv.sound_precache[2], null, "not added");
  } finally {
    qcvm.pr_builtins = saved.builtins;
    qcvm.pr_numbuiltins = saved.numbuiltins;
    qcvm.pr_globals_float = saved.float;
    qcvm.pr_globals_int = saved.int;
    progs.PR_SetStringsData(saved.strings);
    server.sv.state = saved.state;
    server.sv.sound_precache = saved.precache;
  }
});
