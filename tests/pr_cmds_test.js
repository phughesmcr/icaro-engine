// pr_cmds.ts: QuakeC builtins (aim, leaf contents, localsound, precache
// from lazy paks).
import { assert, assertEqual, assertNear } from "./assert.js";
import { CONTENTS_EMPTY } from "../src/core/bspfile.ts";
import {
  PF_LeafIndexForPoint,
  PR_InitBuiltins,
} from "../src/core/server/pr_cmds.ts";
import { OFS_PARM0, OFS_RETURN } from "../src/core/pr_comp.ts";
import { PR_AllocEdicts } from "../src/core/pr_edict.ts";
import "../src/core/progs.ts";
import {
  MOVETYPE_PUSH,
  SOLID_BBOX,
  SOLID_BSP,
  sv,
  teamplay,
} from "../src/core/server/server.ts";
import { sv_aim } from "../src/core/server/sv_main.ts";
import {
  SV_ClearWorld,
  SV_FindTouchedLeafs,
  SV_FindTouchedLeafs_flat,
  SV_LeafTree,
  SV_LinkEdict,
} from "../src/core/server/world.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { server_context } from "../src/core/server_context.ts";
import { Mod_PointInLeaf } from "../src/core/gl_model.ts";
import { msg_state } from "../src/core/msg_state.ts";
import { com_args_state } from "../src/core/com_args_state.ts";
import { Room_Build, Room_Parse } from "../tools/base/room.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
const net = await import("../src/core/net.ts");
const { OFS_PARM1 } = await import("../src/core/pr_comp.ts");
const progs = await import("../src/core/progs.ts");
const server = await import("../src/core/server/server.ts");
const { cl } = await import("../src/core/client/client.ts");
const { svc_localsound } = await import("../src/games/quake/protocol.ts");
const { CL_ParseServerMessage } = await import(
  "../src/core/client/cl_parse.ts"
);
const consolejs = await import("../src/core/console.ts");
const {
  COM_AddPakSequence,
  COM_FindFile,
  COM_LAZY_PAK_SIZE,
  COM_SetLazyPakSize,
} = await import("../src/core/pak.ts");
const { ss_loading } = await import("../src/core/server/server.ts");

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
function make_model(seed, depth) {
  let state = seed;
  const rnd = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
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
    const p = new Float32Array(3);
    for (let i = 0; i < 4000; i++) {
      p[0] = (Math.random() - 0.5) * 2000;
      p[1] = (Math.random() - 0.5) * 2000;
      p[2] = (Math.random() - 0.5) * 2000;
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
    const tree = SV_LeafTree(model);
    let capped = 0;
    for (let i = 0; i < 3000; i++) {
      const a = make_ent();
      const b = make_ent();
      const size = i % 3 === 0 ? 3000 : 1 + Math.random() * 300; // some boxes touch many leaves
      for (let k = 0; k < 3; k++) {
        const lo = (Math.random() - 0.5) * 2000;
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
      args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args),
    ),
  () => {},
);

// Calls builtin #80 as QuakeC would: localsound( EDICT_NUM( entnum ), sample ).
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
    maxclients: server.svs.maxclients,
    clients: server.svs.clients,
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
    server_context.svs = server.svs;

    server.svs.maxclients = 2;
    server.svs.clients = [new server.client_t(), new server.client_t()];
    for (const client of server.svs.clients) {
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
    const start = server.svs.clients.map((c) => c.message.cursize);
    qcvm.pr_builtins[80]();

    return server.svs.clients.map((c, i) =>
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
    server.svs.maxclients = saved.maxclients;
    server.svs.clients = saved.clients;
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
// from the base's builder (tools/base/room.js), big enough to pass 32k: the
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

// A server that honours Range requests for PAK_URL and has nothing else
function stubFetch(pak) {
  return (url, init) => {
    if (url !== PAK_URL) {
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
