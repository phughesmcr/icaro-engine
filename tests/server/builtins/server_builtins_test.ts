// server_builtins.ts: QuakeC builtins (aim, leaf contents, localsound, setmodel, infokey, precache
// from lazy paks).

import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
  assertThrows,
} from "../../support/assert.ts";
import {
  type LeafFixture,
  makeBrushModel,
  type NodeFixture,
} from "../../support/brush_model.ts";
import { CONTENTS_EMPTY } from "../../../src/sim/model/bspfile.ts";
import { sv_gameplayfix_setmodelrealbox } from "../../../src/sim/phys_cvars.ts";
import {
  mod_alias,
  mod_brush,
  mod_sprite,
  Model,
} from "../../../src/sim/model/types.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSet,
  cvarSetCallback,
} from "../../../src/console/cvar.ts";
import {
  pfLeafIndexForPoint,
  prExtbuiltins,
  prInitBuiltins,
} from "../../../src/server/builtins/server_builtins.ts";
import {
  DFunction,
  ev_string,
  OFS_PARM0,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
  OP_ADD_F,
  OP_DONE,
} from "../../../src/vm/opcodes.ts";
import { edLoadFromFile } from "../../../src/vm/edict_text.ts";
import { prAllocEdicts, prLoadProgs } from "../../../src/vm/progs_init.ts";
import {
  type Edict,
  prEdictNum,
  prEdictToProg,
} from "../../../src/vm/edict_mem.ts";
import {
  prGetString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/vm/progs_strings.ts";
import { type Builtin, progsDeps, qcvm } from "../../../src/vm/progs.ts";
import { MAX_SOUNDS, SOLID_BBOX, SOLID_BSP } from "../../../src/sim/limits.ts";
import { sv, svs } from "../../../src/server/state.ts";
import {
  svServerinfoInit,
  svUpdateServerinfo,
} from "../../../src/server/serverinfo.ts";
import { teamplay } from "../../../src/sim/rules_cvars.ts";
import {
  FL_FLY,
  FL_ONGROUND,
  MOVETYPE_PUSH,
  ss_active,
} from "../../../src/sim/edict_constants.ts";

import { svClearWorld, svLinkEdict } from "../../../src/sim/world.ts";
import { svFindTouchedLeafs } from "../../../src/sim/world_link.ts";
import { newServer, serverState } from "../../support/server_state.ts";
import { makeClient } from "../../support/sv_client_fixtures.ts";
import { zeroedGlobals } from "../../support/vm_words.ts";
import { NetSocket } from "../../../src/net/socket.ts";
import { modForName, modPointInLeaf } from "../../../src/sim/model/load.ts";
import { svc_icaro_static } from "../../../src/net/protocol/protocol_defs.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import { msgState } from "../../../src/net/msg_read.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import { Room_Build, Room_Parse } from "../../../content/base/gen/room.ts";
import { SizeBuf, szAlloc } from "../../../src/net/sizebuf.ts";
import { MAX_SV_LIGHTSTYLES } from "../../../src/sim/limits.ts";
import "../../../src/server/physics.ts";
import "../../../src/host/startup.ts";
import { sv_aim } from "../../../src/sim/server_cvars.ts";
import { makeHull } from "../../support/hull.ts";
import { writeIqm } from "../../support/iqm_writer.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const print = await import("../../../src/console/print.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const msgIo = await import("../../../src/net/msg_write.ts");
const net_framing = await import("../../../src/net/framing.ts");
const { OFS_PARM1 } = await import("../../../src/vm/opcodes.ts");
const progs = await import("../../../src/vm/progs.ts");
const pr_strings = await import("../../../src/vm/progs_strings.ts");
const server = await import("../../../src/server/state.ts");
const rules = await import("../../../src/sim/rules_cvars.ts");
const { cl } = await import("../../../src/client/session.ts");
const { svc_localsound } = await import(
  "../../../src/games/shared/protocol.ts"
);
const { clParseServerMessage } = await import(
  "../../../src/client/net/parse/message.ts"
);
const sprintf_ns = await import("../../../src/console/sprintf.ts");
const {
  comAddPakSequence,
  comEnsureFile,
  comFindFile,
  comSetLazyPakSize,
} = await import("../../../src/fs/game_files.ts");
const { comRunFetched } = await import("../../../src/fs/late_files.ts");
const { COM_LAZY_PAK_SIZE } = await import(
  "../../../src/fs/readers.ts"
);
const { ss_loading } = await import("../../../src/sim/edict_constants.ts");
await import("../../support/model_bind.ts");
await import("../../support/server_calls.ts");

/** The server's builtin of this name, whatever its number */
function extBuiltin(name: string): Builtin {
  const row = prExtbuiltins.find((r) => r[0] === name);
  assertExists(row, name);
  return row[1];
}

function configureTarget(ent: Edict, origin: number[], team: number) {
  ent.v.origin.set(origin);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.solid = SOLID_BBOX;
  ent.v.takedamage = 2;
  ent.v.team = team;
}

Deno.test("PF_aim filters teammates with the engine teamplay cvar", () => {
  const oldBuiltins = qcvm.prBuiltins;
  const oldNumBuiltins = qcvm.prNumbuiltins;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  const oldGlobalsFloat = qcvm.prGlobalsFloat;
  const oldGlobalsInt = qcvm.prGlobalsInt;
  const oldProgsSV = serverState.sv;
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;
  const oldTeamplayString = teamplay.string;
  const oldTeamplayValue = teamplay.value;
  const oldAimString = sv_aim.string;
  const oldAimValue = sv_aim.value;

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const qcGlobals = zeroedGlobals();
  qcGlobals.v_forward.set([1, 0, 0]);
  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  try {
    sv.edicts = prAllocEdicts(4, 105);
    sv.numEdicts = 4;
    sv.maxEdicts = 4;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    serverState.sv = sv;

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

    svClearWorld(sv.world);
    svLinkEdict(sv.world, teammate, false);
    svLinkEdict(sv.world, enemy, false);

    qcvm.prGlobalStruct = qcGlobals;
    qcvm.prGlobalsFloat = globalsFloat;
    qcvm.prGlobalsInt = globalsInt;
    globalsInt[OFS_PARM0] = 1;
    prInitBuiltins();
    sv_aim.string = "0.9";
    sv_aim.value = 0.9;

    teamplay.string = "1";
    teamplay.value = 1;
    qcGlobals.teamplay = 0;
    qcvm.prBuiltins[44]();
    assertNear(globalsFloat[OFS_RETURN], 0.89442719, 0.000001, "team aim X");
    assertNear(globalsFloat[OFS_RETURN + 1], 0, 0.000001, "team aim Y");
    assertNear(globalsFloat[OFS_RETURN + 2], 0.4472136, 0.000001, "team aim Z");

    teamplay.string = "0";
    teamplay.value = 0;
    qcGlobals.teamplay = 1;
    globalsFloat.fill(0, OFS_RETURN, OFS_RETURN + 3);
    globalsInt[OFS_PARM0] = 1;
    qcvm.prBuiltins[44]();
    assertNear(globalsFloat[OFS_RETURN], 1, 0.000001, "free aim X");
    assertNear(globalsFloat[OFS_RETURN + 1], 0, 0.000001, "free aim Y");
    assertNear(globalsFloat[OFS_RETURN + 2], 0, 0.000001, "free aim Z");
  } finally {
    qcvm.prBuiltins = oldBuiltins;
    qcvm.prNumbuiltins = oldNumBuiltins;
    qcvm.prGlobalStruct = oldGlobalStruct;
    qcvm.prGlobalsFloat = oldGlobalsFloat;
    qcvm.prGlobalsInt = oldGlobalsInt;
    serverState.sv = oldProgsSV;
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    svClearWorld(sv.world);
    teamplay.string = oldTeamplayString;
    teamplay.value = oldTeamplayValue;
    sv_aim.string = oldAimString;
    sv_aim.value = oldAimValue;
  }
});

// A random BSP, as the tables and as the objects they are made from. About a third of the planes are axial ( type 0-2 ), the rest general with
// every signbits value; leaf 0 is solid, as in a real map, and so are a few more.
// A seeded generator in [0, 1), so a failure names the seed that reproduces it
function seeded_random(seed: number) {
  let state = seed;
  return () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
}

function make_model(seed: number, depth: number) {
  const rnd = seeded_random(seed);
  const leafs: LeafFixture[] = [];

  function make_plane() {
    const dist = (rnd() - 0.5) * 1000;
    if (rnd() < 0.33) {
      const type = Math.floor(rnd() * 3);
      const normal = new Float32Array(3);
      normal[type] = 1;
      return { normal, dist, type };
    }

    const normal = new Float32Array([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5]);
    return { normal, dist, type: 3 };
  }

  function build(d: number): NodeFixture | LeafFixture {
    if (d === 0 || (d < depth - 1 && rnd() < 0.15)) {
      const leaf = { contents: leafs.length === 0 || rnd() < 0.1 ? -2 : -1 };
      leafs.push(leaf);
      return leaf;
    }

    return { plane: make_plane(), children: [build(d - 1), build(d - 1)] };
  }

  const root = build(depth);
  return { root, leafs, model: makeBrushModel({ root, leafs }) };
}

Deno.test("PF_LeafIndexForPoint picks the leaf Mod_PointInLeaf picks", () => {
  for (let seed = 1; seed <= 6; seed++) {
    const { model } = make_model(seed, 10);
    const random = seeded_random(seed + 1000);
    const p = new Float32Array(3);
    for (let i = 0; i < 4000; i++) {
      p[0] = (random() - 0.5) * 2000;
      p[1] = (random() - 0.5) * 2000;
      p[2] = (random() - 0.5) * 2000;
      const want = modPointInLeaf(p, model);
      const got = pfLeafIndexForPoint(p, model, i & 7);
      if (got !== want) {
        throw new Error(`seed ${seed}: leaf ${got}, want ${want}`);
      }
    }
  }
});

Deno.test("PF_LeafIndexForPoint remembers a point per entity, not across entities or models", () => {
  const { model: a } = make_model(11, 8);
  const { model: b } = make_model(12, 8);
  const p = new Float32Array([10, 20, 30]);
  const q = new Float32Array([-400, 300, -50]);

  for (let round = 0; round < 3; round++) {
    for (const model of [a, b]) {
      for (const ent of [1, 2, 300]) {
        for (const point of [p, q, p]) {
          const want = modPointInLeaf(point, model);
          const got = pfLeafIndexForPoint(point, model, ent);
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

// The leaves id's walk collects, in its order, with its cap of 16 an entity,
// over the fixture's objects.
Deno.test("SV_FindTouchedLeafs collects the leaves the C's walk does", () => {
  const reference = (
    node: NodeFixture | LeafFixture,
    leafs: LeafFixture[],
    mins: Float32Array,
    maxs: Float32Array,
    out: number[],
  ) => {
    if ("contents" in node) {
      if (node.contents !== -2 && out.length < 16) {
        out.push(leafs.indexOf(node) - 1);
      }
      return;
    }
    const { normal, dist = 0 } = node.plane;
    let near = 0, far = 0;
    for (let i = 0; i < 3; i++) {
      far += normal[i] * (normal[i] < 0 ? mins[i] : maxs[i]);
      near += normal[i] * (normal[i] < 0 ? maxs[i] : mins[i]);
    }
    const front = far >= Math.fround(dist), back = near < Math.fround(dist);
    if (front) reference(node.children[0], leafs, mins, maxs, out);
    if (back) reference(node.children[1], leafs, mins, maxs, out);
  };

  for (let seed = 21; seed <= 26; seed++) {
    const { root, leafs, model } = make_model(seed, 9);
    const random = seeded_random(seed + 1000);
    const ent = prAllocEdicts(1, 105)[0];
    assertExists(model.nodes);
    assertExists(model.leafs);
    const mins = new Float32Array(3), maxs = new Float32Array(3);
    let capped = 0;
    for (let i = 0; i < 3000; i++) {
      const size = i % 3 === 0 ? 3000 : 1 + random() * 300; // some boxes touch many leaves
      for (let k = 0; k < 3; k++) {
        mins[k] = (random() - 0.5) * 2000;
        maxs[k] = mins[k] + size;
      }

      const want: number[] = [];
      reference(root, leafs, mins, maxs, want);
      ent.numLeafs = 0;
      svFindTouchedLeafs(ent, model.nodes, model.leafs, 0, mins, maxs);
      if (ent.numLeafs === 16) capped++;
      const got = Array.from(ent.leafnums.subarray(0, ent.numLeafs));
      if (got.join() !== want.join()) {
        throw new Error(`seed ${seed} box ${i}: ${got} vs ${want}`);
      }
    }

    if (capped === 0) {
      throw new Error(`seed ${seed}: no box reached the 16 leaf cap`);
    }
  }
});

// localsound (Ironwail, 2021 re-release builtin #80 and ex_localsound): the
// server sends svc_localsound to one client, which plays the sound locally.
const printed: string[] = [];

print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

// The builtin a progs's "= #0" ex_localsound binds to (the 2021 re-release
// has no number for it; #80 is infokey, as Quakespasm-Spiked)
const exLocalsound = extBuiltin("ex_localsound");

// Calls ex_localsound as QuakeC would: localsound( EDICT_NUM( entnum ), sample ).
// Returns the bytes written to each client's message, joined.
function localsound(
  entnum: number,
  sample: string,
  left: number | null = null,
) {
  const saved = {
    builtins: qcvm.prBuiltins,
    numbuiltins: qcvm.prNumbuiltins,
    float: qcvm.prGlobalsFloat,
    int: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    progs_sv: serverState.sv,
    progs_svs: serverState.svs,
    maxclients: svs.maxclients,
    clients: svs.clients,
    precache: server.sv.soundPrecache,
  };

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    pr_strings.prSetStringsData(new TextEncoder().encode("\0" + sample + "\0"));
    prInitBuiltins();

    serverState.sv = newServer({
      edicts: prAllocEdicts(4, 105),
      numEdicts: 4,
      maxEdicts: 4,
    });
    serverState.svs = svs;

    svs.maxclients = 2;
    svs.clients = [new server.Client(), new server.Client()];
    for (const client of svs.clients) {
      sizebuf.szAlloc(client.message, 16);
      if (left !== null) {
        client.message.cursize = client.message.maxsize - left;
      }
    }

    server.sv.soundPrecache = new Array(256).fill(null);
    server.sv.soundPrecache[1] = "misc/talk.wav";
    server.sv.soundPrecache[2] = "items/r_item1.wav";

    qcvm.prGlobalsInt[OFS_PARM0] = entnum;
    qcvm.prGlobalsInt[OFS_PARM1] = 1;
    printed.length = 0;
    const start = svs.clients.map((c) => c.message.cursize);
    exLocalsound();

    return svs.clients.map((c, i) =>
      Array.from(c.message.data.subarray(start[i], c.message.cursize)).join(",")
    ).join(" | ");
  } finally {
    qcvm.prBuiltins = saved.builtins;
    qcvm.prNumbuiltins = saved.numbuiltins;
    qcvm.prGlobalsFloat = saved.float;
    qcvm.prGlobalsInt = saved.int;
    pr_strings.prSetStringsData(saved.strings);
    serverState.sv = saved.progs_sv;
    serverState.svs = saved.progs_svs;
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    server.sv.soundPrecache = saved.precache;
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
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommon = msgState.netMessage;
  const savedPrecache = cl.soundPrecache[2];
  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;

    // a precached sound: sLocalSound returns at once, as sound isn't started
    cl.soundPrecache[2] = { name: "items/r_item1.wav", cache: null };
    sizebuf.szClear(net_framing.netMessage);
    msgIo.msgWriteByte(net_framing.netMessage, svc_localsound);
    msgIo.msgWriteByte(net_framing.netMessage, 0);
    msgIo.msgWriteByte(net_framing.netMessage, 2);
    msgIo.msgWriteByte(net_framing.netMessage, svc_localsound);
    msgIo.msgWriteByte(net_framing.netMessage, 0);
    msgIo.msgWriteByte(net_framing.netMessage, 3);
    printed.length = 0;
    clParseServerMessage();
    assertEqual(msgState.msgReadCount, 6, "read both messages");
    assertEqual(printed.join(""), "", "the missing sound prints nothing");
  } finally {
    cl.soundPrecache[2] = savedPrecache;
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = savedCommon;
  }
});

// QuakeC's precache_model loads a brush model synchronously, so a lazily
// opened pak must have fetched it at load (game_files.ts comPakEntryIsDeferred):
// Arcane Dimensions' maps/ad_brk/rock25.bsp on ad_tears. The model is a room
// from the base's builder (content/base/gen/room.ts), big enough to pass 32k: the
// base's own maps are smaller.
const PF_PRECACHE_MODEL = 20;

const PAK_URL = "http://pak.test/precache/pak0.pak";

const SUB_MODEL = "maps/lazy_brk/rock.bsp";

const WORLD = "maps/lazyworld.bsp";

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePak(entries: [name: string, body: Uint8Array][]) {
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
function stubFetch(
  pak: Uint8Array<ArrayBuffer>,
  pakUrl = PAK_URL,
): typeof fetch {
  return (url, init) => {
    if (url !== pakUrl) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    const range = new Headers(init?.headers).get("range") ?? "";
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    assertExists(m);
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
function precacheModel(name: string) {
  const old = {
    builtins: qcvm.prBuiltins,
    numbuiltins: qcvm.prNumbuiltins,
    globalsFloat: qcvm.prGlobalsFloat,
    globalsInt: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    sv: serverState.sv,
    state: sv.state,
    precache: sv.modelPrecache,
    models: sv.models,
  };
  try {
    const globals = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(globals);
    qcvm.prGlobalsInt = new Int32Array(globals);
    pr_strings.prSetStringsData(new TextEncoder().encode("\0" + name + "\0"));
    prInitBuiltins();
    serverState.sv = sv;
    sv.state = ss_loading;
    sv.modelPrecache = [""];
    sv.models = [null];
    qcvm.prGlobalsInt[OFS_PARM0] = 1;
    qcvm.prBuiltins[PF_PRECACHE_MODEL]();
    return sv.models[1];
  } finally {
    qcvm.prBuiltins = old.builtins;
    qcvm.prNumbuiltins = old.numbuiltins;
    qcvm.prGlobalsFloat = old.globalsFloat;
    qcvm.prGlobalsInt = old.globalsInt;
    pr_strings.prSetStringsData(old.strings);
    serverState.sv = old.sv;
    sv.state = old.state;
    sv.modelPrecache = old.precache;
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
  const wasModified = comArgsState.comModified;
  const realFetch = globalThis.fetch;
  comSetLazyPakSize(0);
  globalThis.fetch = stubFetch(pak);
  try {
    assert(await comAddPakSequence(PAK_URL) === 1, "pak added");
    assert(comFindFile(WORLD) === null, "the world map stays unfetched");

    const mod = precacheModel(SUB_MODEL);
    assertExists(mod);
    assert(mod.name === SUB_MODEL, "model loaded");
    assert(mod.numsurfaces > 0, "brush model has surfaces");
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    comArgsState.comModified = wasModified; // test paks are not the original pak0
  }
});

// Quakespasm-Spiked pr_edict.c ED_LoadFromFile and pr_cmds.c
// PR_spawnfunc_misc_model; FTEQW pr_cmds.c PR_FallbackSpawn_Func_Detail
Deno.test("ED_LoadFromFile prefers spawnfunc_ functions and spawns detail entities the progs lacks", async () => {
  const ROOM = "maps/fallback/room.bsp";
  const IQM = "progs/prop.iqm";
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
  const adds = (name: string, n: number) => {
    const v = p.float(n);
    p.function(name, {}, () => [[OP_ADD_F, total, v, total], [OP_DONE]]);
  };
  adds("worldspawn", 0);
  adds("spawnfunc_info_a", 1);
  adds("info_b", 100);
  adds("spawnfunc_info_b", 10);

  const saved = {
    crc: progs.prProfile.headerCrc,
    functions: qcvm.prFunctions,
    code: qcvm.prCode,
    sv: serverState.sv,
    svs: serverState.svs,
    svFields: Object.assign({}, sv),
    maxclients: svs.maxclients,
  };
  const wasModified = comArgsState.comModified;
  const realFetch = globalThis.fetch;
  comSetLazyPakSize(0);
  globalThis.fetch = stubFetch(makePak([[ROOM, room], [IQM, writeIqm()]]), url);
  try {
    assert(await comAddPakSequence(url) === 1, "pak added");
    progs.prProfile.headerCrc = 5927;
    prLoadProgs(p.build({ crc: 5927 }));

    serverState.sv = sv;
    serverState.svs = svs;
    svs.maxclients = 1;
    sv.edicts = prAllocEdicts(16, 128, 16);
    sv.numEdicts = 2;
    sv.maxEdicts = 16;
    sv.time = 1;
    sv.state = ss_loading;
    sv.nomonsters = false;
    sv.worldmodel = modForName(ROOM, true);
    sv.modelPrecache = [""];
    sv.models = [null];
    const signon = new sizebuf.SizeBuf();
    sizebuf.szAlloc(signon, 4000);
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    svClearWorld(sv.world);
    printed.length = 0;

    edLoadFromFile(`
      { "classname" "worldspawn" }
      { "classname" "info_a" }
      { "classname" "info_b" }
      { "classname" "misc_model" "model" "progs/nothere.mdl" }
      { "classname" "misc_model" "model" "progs/format.md3" }
      { "classname" "misc_model" "model" "${ROOM}" }
      { "classname" "func_detail" "model" "${ROOM}" }
      { "classname" "misc_model" "model" "${IQM}" }
    `);

    assertEqual(qcvm.prGlobalsFloat[total], 11, "spawn functions run");
    assertEqual(
      sv.modelPrecache.join(),
      "," + ROOM + "," + IQM,
      "precached once",
    );
    assertEqual(signon.data[0], svc_icaro_static, "misc_model is static");

    const left = sv.edicts.slice(2, sv.numEdicts).filter((e) => !e.free);
    const detail = left.filter((e) =>
      pr_strings.prGetString(e.v.classname) === "func_detail"
    );
    assertEqual(detail.length, 1, "func_detail stays");
    assertEqual(detail[0].v.solid, SOLID_BSP, "solid");
    assertEqual(detail[0].v.movetype, MOVETYPE_PUSH, "movetype");
    assertEqual(detail[0].v.modelindex, 1, "modelindex");
    const props = left.filter((e) =>
      pr_strings.prGetString(e.v.classname) === "misc_model"
    );
    assertEqual(
      props.length,
      0,
      "misc_models freed (a static one is sent, not kept)",
    );
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    comArgsState.comModified = wasModified;
    progs.prProfile.headerCrc = saved.crc;
    qcvm.prFunctions = saved.functions;
    qcvm.prCode = saved.code;
    Object.assign(sv, saved.svFields);
    serverState.sv = saved.sv;
    serverState.svs = saved.svs;
    svs.maxclients = saved.maxclients;
  }
});

const PF_SOUND = 8;

const PF_TRACELINE = 16;

const PF_FTOS = 26;

const PF_VTOS = 27;

const PF_LIGHTSTYLE = 35;

const PF_SETMODEL = 3;
const PF_SETSIZE = 4;

const PF_INFOKEY = 80;

// numberless: called directly, not through a slot
const pfInfokeyf = extBuiltin("infokeyf");

// Install fresh globals and builtins for one test; returns a restore function.
function setupGlobals(qcGlobals = zeroedGlobals()) {
  const oldBuiltins = qcvm.prBuiltins;
  const oldNumBuiltins = qcvm.prNumbuiltins;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  const oldGlobalsFloat = qcvm.prGlobalsFloat;
  const oldGlobalsInt = qcvm.prGlobalsInt;
  const oldStrings = qcvm.prStringsData;
  const oldTempOfs = qcvm.prStringTempOfs;
  const oldProgsSV = serverState.sv;

  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalStruct = qcGlobals;
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prInitBuiltins();

  return () => {
    qcvm.prBuiltins = oldBuiltins;
    qcvm.prNumbuiltins = oldNumBuiltins;
    qcvm.prGlobalStruct = oldGlobalStruct;
    qcvm.prGlobalsFloat = oldGlobalsFloat;
    qcvm.prGlobalsInt = oldGlobalsInt;
    prSetStringsData(oldStrings);
    qcvm.prStringTempOfs = oldTempOfs;
    serverState.sv = oldProgsSV;
  };
}

Deno.test("PF_lightstyle takes styles up to 255 and ignores the rest", () => {
  const restore = setupGlobals();
  const oldState = sv.state;
  const oldLightstyles = sv.lightstyles;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;

  try {
    const message = new SizeBuf();
    szAlloc(message, 64);
    serverState.sv = sv;
    sv.state = ss_active;
    sv.lightstyles = new Array(MAX_SV_LIGHTSTYLES).fill(null);
    svs.clients = [makeClient({ active: true, spawned: true, message })];
    svs.maxclients = 1;
    prSetStringsData(new TextEncoder().encode("\0mmnmmommommnonmmonqnmmo\0"));

    for (const style of [-1, MAX_SV_LIGHTSTYLES, 1000]) {
      qcvm.prGlobalsFloat[OFS_PARM0] = style;
      qcvm.prGlobalsInt[OFS_PARM1] = 1;
      qcvm.prBuiltins[PF_LIGHTSTYLE]();
      assertEqual(message.cursize, 0, "no svc_lightstyle for style " + style);
    }

    assertEqual(
      sv.lightstyles.length,
      MAX_SV_LIGHTSTYLES,
      "sv.lightstyles not grown",
    );
    assertEqual(
      sv.lightstyles.every((v) => v === null),
      true,
      "sv.lightstyles untouched",
    );

    qcvm.prGlobalsFloat[OFS_PARM0] = MAX_SV_LIGHTSTYLES - 1;
    qcvm.prBuiltins[PF_LIGHTSTYLE]();
    assertEqual(
      sv.lightstyles[MAX_SV_LIGHTSTYLES - 1],
      "mmnmmommommnonmmonqnmmo",
      "last style set",
    );
    assertEqual(message.cursize > 0, true, "last style sent");
    assertEqual(MAX_SV_LIGHTSTYLES, 256, "svc_lightstyle's whole byte");
  } finally {
    sv.state = oldState;
    sv.lightstyles = oldLightstyles;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    restore();
  }
});

Deno.test("PF_traceline zeroes NaN start and end vectors", () => {
  const qcGlobals = zeroedGlobals();
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;

  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  try {
    sv.edicts = prAllocEdicts(2, 105);
    sv.numEdicts = 2;
    sv.maxEdicts = 2;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    serverState.sv = sv;
    sv.edicts[0].v.solid = SOLID_BSP;
    sv.edicts[0].v.movetype = MOVETYPE_PUSH;
    sv.edicts[0].v.modelindex = 1;
    svClearWorld(sv.world);

    const gf = qcvm.prGlobalsFloat;

    // NaN start: traced from the origin instead
    gf.set([NaN, 0, 0], OFS_PARM0);
    gf.set([100, 20, 30], OFS_PARM1);
    gf[OFS_PARM2] = 0;
    qcvm.prGlobalsInt[OFS_PARM3] = 1;
    qcvm.prBuiltins[PF_TRACELINE]();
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
    qcvm.prBuiltins[PF_TRACELINE]();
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
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    svClearWorld(sv.world);
    restore();
  }
});

Deno.test("ftos and vtos results survive later temp strings until the ring wraps", () => {
  const restore = setupGlobals();

  try {
    prSetStringsData(
      new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH),
    );
    qcvm.prStringTempOfs = 1;

    // bprint( ftos( a ), ftos( b ) ): both strings must still be intact
    qcvm.prGlobalsFloat[OFS_PARM0] = 12;
    qcvm.prBuiltins[PF_FTOS]();
    const a = qcvm.prGlobalsInt[OFS_RETURN];
    qcvm.prGlobalsFloat[OFS_PARM0] = 3.5;
    qcvm.prBuiltins[PF_FTOS]();
    const b = qcvm.prGlobalsInt[OFS_RETURN];
    qcvm.prGlobalsFloat.set([1, -2, 3.5], OFS_PARM0);
    qcvm.prBuiltins[PF_VTOS]();
    const c = qcvm.prGlobalsInt[OFS_RETURN];

    assertEqual(prGetString(a), "12", "first ftos");
    assertEqual(prGetString(b), "3.5", "second ftos");
    assertEqual(prGetString(c), "'1.000000 -2.000000 3.500000'", "vtos");

    // STRINGTEMP_BUFFERS calls later the first buffer is reused
    for (let i = 0; i < STRINGTEMP_BUFFERS - 3; i++) {
      qcvm.prBuiltins[PF_FTOS]();
    }
    qcvm.prGlobalsFloat[OFS_PARM0] = 7;
    qcvm.prBuiltins[PF_FTOS]();
    assertEqual(
      qcvm.prGlobalsInt[OFS_RETURN],
      a,
      "ring wrapped to the first buffer",
    );
    assertEqual(prGetString(a), "7", "wrapped buffer rewritten");
    assertEqual(prGetString(b), "3.5", "next buffer still intact");

    const offsets = new Set();
    for (let i = 0; i < STRINGTEMP_BUFFERS; i++) {
      qcvm.prBuiltins[PF_FTOS]();
      const ofs = qcvm.prGlobalsInt[OFS_RETURN];
      assertEqual(
        ofs >= 1 && ofs + STRINGTEMP_LENGTH <= qcvm.prStringsData.length,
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
  const restore = setupGlobals();
  const errors: string[] = [];
  const oldHostError = progsDeps.hostError;
  progsDeps.hostError = (message) => {
    errors.push(message);
    throw new Error("Host_Error: " + message);
  };

  try {
    serverState.sv = newServer({
      numEdicts: 1,
      maxEdicts: 1,
      edicts: prAllocEdicts(1, 105),
    });
    prSetStringsData(new TextEncoder().encode("\0misc/null.wav\0"));
    const cases = [
      [0, -1, 1, "SV_StartSound: volume = -255"],
      [0, 1, 5, "SV_StartSound: attenuation = 5.000000"],
      [256, 1, 1, "SV_StartSound: channel = 256"],
    ] satisfies [
      channel: number,
      volume: number,
      attenuation: number,
      expected: string,
    ][];

    for (const [channel, volume, attenuation, expected] of cases) {
      qcvm.prGlobalsInt[OFS_PARM0] = 0;
      qcvm.prGlobalsFloat[OFS_PARM1] = channel;
      qcvm.prGlobalsInt[OFS_PARM2] = 1;
      qcvm.prGlobalsFloat[OFS_PARM3] = volume;
      qcvm.prGlobalsFloat[OFS_PARM4] = attenuation;

      let threw = false;
      try {
        qcvm.prBuiltins[PF_SOUND]();
      } catch {
        threw = true;
      }

      assertEqual(threw, true, expected + " threw");
      assertEqual(errors.at(-1), expected, "message");
    }
  } finally {
    progsDeps.hostError = oldHostError;
    restore();
  }
});

Deno.test("find() with an empty string matches an empty field", () => {
  const oldSV = serverState.sv;
  const oldStrings = qcvm.prStringsData;
  const oldGlobals = qcvm.prGlobalsInt;
  const field = 100;
  const edicts = prAllocEdicts(4, 105);

  try {
    prInitBuiltins();
    serverState.sv = newServer({ numEdicts: 4, maxEdicts: 4, edicts });
    prSetStringsData(new TextEncoder().encode("\0targ\0"));
    qcvm.prGlobalsInt = new Int32Array(32);
    edicts[1]._fieldAccessor.setInt32(field, 1); // "targ"
    edicts[2]._fieldAccessor.setInt32(field, 0); // ""

    qcvm.prGlobalsInt[OFS_PARM0] = 0; // world
    qcvm.prGlobalsInt[OFS_PARM1] = field;
    qcvm.prGlobalsInt[OFS_PARM2] = 0; // ""
    qcvm.prBuiltins[18](); // pfFind
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 2, "empty search");

    qcvm.prGlobalsInt[OFS_PARM2] = 1; // "targ"
    qcvm.prBuiltins[18]();
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 1, "named search");
  } finally {
    serverState.sv = oldSV;
    prSetStringsData(oldStrings);
    qcvm.prGlobalsInt = oldGlobals;
  }
});

Deno.test("find() starts after a valid edict, and skips free ones", () => {
  const restore = setupGlobals();
  const oldSV = serverState.sv;
  const oldHostError = progsDeps.hostError;
  const field = 100;
  const edicts = prAllocEdicts(6, 105);
  progsDeps.hostError = (message) => {
    throw new Error("Host_Error: " + message);
  };

  try {
    serverState.sv = newServer({ numEdicts: 5, maxEdicts: 6, edicts });
    prSetStringsData(new TextEncoder().encode("\0targ\0targ\0"));
    const find = (start: number, fld: number, match: number) => {
      qcvm.prGlobalsInt[OFS_PARM0] = start;
      qcvm.prGlobalsInt[OFS_PARM1] = fld;
      qcvm.prGlobalsInt[OFS_PARM2] = match;
      qcvm.prBuiltins[18]();
      return qcvm.prGlobalsInt[OFS_RETURN];
    };
    edicts[0]._intView[field] = 1;
    edicts[2]._intView[field] = 1;
    edicts[3]._intView[field] = 6; // "targ" again, at another offset
    edicts[4]._intView[field] = 1;
    edicts[5]._intView[field] = 1; // past sv.numEdicts
    edicts[2].free = true;
    assertEqual(find(0, field, 1), 3, "a free edict is skipped");
    assertEqual(find(3, field, 1), 4, "after the start");
    assertEqual(find(4, field, 1), 0, "the world for none");
    // a field past the edicts' own reads as "", not as the next edict's
    edicts[2]._intView[0] = 1;
    edicts[2].free = false;
    assertEqual(find(0, 105, 1), 0, "no field, no string");
    assertEqual(find(0, 105, 0), 1, 'no field, ""');
    assertThrows(() => find(5, field, 1), /prNumForEdict: bad pointer/);
    assertThrows(() => find(-1, field, 1), /bad edict number -1/);
  } finally {
    progsDeps.hostError = oldHostError;
    serverState.sv = oldSV;
    restore();
  }
});

// setmodel( e, m ) on each kind of model; returns e's mins, maxs and size
function setmodel(name: string, models: Record<string, Model>) {
  const restore = setupGlobals();
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldModels = sv.models;
  const oldPrecache = sv.modelPrecache;
  const oldWorldmodel = sv.worldmodel;

  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: mod_brush,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  try {
    sv.edicts = prAllocEdicts(2, 105);
    sv.numEdicts = 2;
    sv.maxEdicts = 2;
    sv.modelPrecache = ["", "maps/test.bsp", ...Object.keys(models), null];
    sv.models = [null, worldmodel, ...Object.values(models)];
    sv.worldmodel = worldmodel;
    serverState.sv = sv;
    svClearWorld(sv.world);
    prSetStringsData(new TextEncoder().encode("\0" + name + "\0"));

    qcvm.prGlobalsInt[OFS_PARM0] = 1;
    qcvm.prGlobalsInt[OFS_PARM1] = 1;
    qcvm.prBuiltins[PF_SETMODEL]();
    const v = sv.edicts[1].v;
    return [v.mins, v.maxs, v.size].map((a) => Array.from(a).join())
      .join(" / ");
  } finally {
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.modelPrecache = oldPrecache;
    sv.worldmodel = oldWorldmodel;
    svClearWorld(sv.world);
    restore();
  }
}

// Quakespasm-Spiked's PF_sv_setmodel: "johnfitz -- correct physics cullboxes
// for bmodels" gives a brush model its clip box; an alias model keeps id's
// +/-16 unless sv_gameplayfix_setmodelrealbox is 1. The client QuakeC's
// setmodel calls the same modSetmodelBox.
Deno.test("setmodel gives an alias model +/-16 (its bounds under sv_gameplayfix_setmodelrealbox), a brush model its clip box and a sprite its size", () => {
  const models = {
    "progs/thing.mdl": Object.assign(new Model(), {
      type: mod_alias,
      mins: new Float32Array([-10, -4, -24]),
      maxs: new Float32Array([0, 13, 24]),
    }),
    "sprites/s.spr": Object.assign(new Model(), {
      type: mod_sprite,
      mins: new Float32Array([-4, -4, -3]),
      maxs: new Float32Array([4, 4, 3]),
    }),
    "*1": Object.assign(new Model(), {
      type: mod_brush,
      mins: new Float32Array([-64, -64, 0]),
      maxs: new Float32Array([64, 64, 8]),
      clipmins: new Float32Array([-72, -64, 0]),
      clipmaxs: new Float32Array([64, 80, 8]),
    }),
  };
  assertEqual(sv_gameplayfix_setmodelrealbox.value, 0, "default 0");
  assertEqual(
    setmodel("progs/thing.mdl", models),
    "-16,-16,-16 / 16,16,16 / 32,32,32",
    "alias model: id's box",
  );
  assertEqual(
    setmodel("sprites/s.spr", models),
    "-4,-4,-3 / 4,4,3 / 8,8,6",
    "sprite: its size",
  );
  assertEqual(
    setmodel("*1", models),
    "-72,-64,0 / 64,80,8 / 136,144,8",
    "brush model: its clip box",
  );
  sv_gameplayfix_setmodelrealbox.value = 1;
  try {
    assertEqual(
      setmodel("progs/thing.mdl", models),
      "-10,-4,-24 / 0,13,24 / 10,17,48",
      "alias model, setmodelrealbox 1: its bounds",
    );
    assertEqual(
      setmodel("*1", models),
      "-72,-64,0 / 64,80,8 / 136,144,8",
      "brush model unchanged",
    );
  } finally {
    sv_gameplayfix_setmodelrealbox.value = 0;
  }
});

// infokey( EDICT_NUM( entnum ), key ), or infokeyf, with three client slots;
// returns the string (null for the null string) or the float
function infokey(entnum: number, key: string, asFloat = false) {
  const restore = setupGlobals();
  const saved = {
    progs_svs: serverState.svs,
    maxclients: svs.maxclients,
    clients: svs.clients,
  };

  try {
    const temp = STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH;
    const keyBytes = new TextEncoder().encode(key + "\0");
    const strings = new Uint8Array(1 + temp + keyBytes.length);
    strings.set(keyBytes, 1 + temp);
    prSetStringsData(strings);
    qcvm.prStringTempOfs = 1;

    serverState.sv = newServer({
      edicts: prAllocEdicts(5, 105),
      numEdicts: 5,
      maxEdicts: 5,
    });
    serverState.svs = svs;
    svs.maxclients = 3;
    svs.clients = [0, 1, 2].map(() => new server.Client());
    const player = svs.clients[0];
    player.active = true;
    player.name = "Ranger";
    player.colors = (4 << 4) | 13;
    player.netconnection = Object.assign(new NetSocket(), {
      address: "198.51.100.7:26000",
    });
    player.pingTimes.fill(0.05);
    svs.clients[1].active = true; // no netconnection
    // client 3 is not active

    qcvm.prGlobalsInt[OFS_PARM0] = entnum;
    qcvm.prGlobalsInt[OFS_PARM1] = 1 + temp;
    qcvm.prGlobalsInt[OFS_RETURN] = 12345;
    if (asFloat) {
      pfInfokeyf();
      return qcvm.prGlobalsFloat[OFS_RETURN];
    }
    qcvm.prBuiltins[PF_INFOKEY]();
    const ofs = qcvm.prGlobalsInt[OFS_RETURN];
    return ofs === 0 ? null : prGetString(ofs);
  } finally {
    serverState.svs = saved.progs_svs;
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

  assertEqual(
    String(infokey(0, "*version")).startsWith("Icaro "),
    true,
    "*version",
  );
  assertEqual(infokey(0, "nokey"), null, "no serverinfo key");

  for (const cvar of [rules.deathmatch, sv_aim]) {
    if (cvarFindVar(cvar.name) === null) cvarRegisterVariable(cvar);
  }
  const old = rules.deathmatch.string;
  const oldInfo = svs.serverinfo;
  try {
    svServerinfoInit(); // svHostInit's: the cvars' values, and their changes
    assertEqual(infokey(0, "sv_aim"), null, "a cvar that isn't serverinfo");
    cvarSet("deathmatch", "2");
    assertEqual(infokey(0, "deathmatch"), "2", "serverinfo cvar");
    assertEqual(infokey(0, "deathmatch", true), 2, "infokeyf of a cvar");
    cvarSet("deathmatch", "");
    assertEqual(infokey(0, "deathmatch"), null, "an empty value is no key");
    svUpdateServerinfo("dq", "1"); // serverinfo dq 1
    assertEqual(infokey(0, "dq"), "1", "a key serverinfo set");
    assertEqual(infokey(0, "dq", true), 1, "infokeyf of a key");
  } finally {
    cvarSet("deathmatch", old);
    cvarSetCallback(rules.deathmatch, null);
    svs.serverinfo = oldInfo;
  }
});

// Quakespasm-Spiked's (and FTEQW's) numbers, not Ironwail's finaleFinished
// and localsound, which the 2021 re-release's progs bind by name
// (qc_extension_builtins_test.ts)
Deno.test("builtin #80 is infokey and #79 is unassigned", () => {
  const restore = setupGlobals();
  try {
    const row = prExtbuiltins.find((r) => r[0] === "infokey");
    assertExists(row);
    assertEqual(row[2], 80, "infokey's number");
    assertEqual(qcvm.prBuiltins[80], row[1], "#80 is infokey");
    assertEqual(qcvm.prBuiltins[79], qcvm.prBuiltins[0], "#79 is PF_Fixme");
  } finally {
    restore();
  }
});

Deno.test("a builtin that reads an edict global with no edict throws PR_BadEdictError", () => {
  const qcGlobals = zeroedGlobals();
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldWorldmodel = sv.worldmodel;
  const oldTime = sv.time;
  const oldLastCheck = sv.lastcheck;
  const oldLastCheckTime = sv.lastchecktime;
  const oldMaxclients = svs.maxclients;
  const oldXFunction = qcvm.prXfunction;

  // one leaf, which sees everything: checkclient gets as far as self's view

  try {
    sv.edicts = prAllocEdicts(2, 105);
    sv.numEdicts = 2;
    sv.maxEdicts = 2;
    sv.edicts[1].v.health = 100;
    sv.worldmodel = makeBrushModel({ root: { contents: CONTENTS_EMPTY } });
    sv.time = 1;
    sv.lastcheck = 1;
    sv.lastchecktime = 0;
    svs.maxclients = 1;
    serverState.sv = sv;
    qcvm.prXfunction = new DFunction();
    prSetStringsData(new Uint8Array(1));
    qcvm.prGlobalsFloat[OFS_PARM0] = 1; // MSG_ONE, for WriteByte

    const builtins = [
      ["error", 10, "self"],
      ["objerror", 11, "self"],
      ["checkclient", 17, "self"],
      ["walkmove", 32, "self"],
      ["droptofloor", 34, "self"],
      ["changeyaw", 49, "self"],
      ["WriteByte", 52, "msg_entity"],
      ["movetogoal", 67, "self"],
    ] satisfies [
      name: string,
      builtin: number,
      global: "self" | "msg_entity",
    ][];
    // -1, and past sv.maxEdicts: a number below it reads a zeroed edict
    for (const num of [-1, 2]) {
      for (const [name, builtin, global] of builtins) {
        qcGlobals[global] = num;
        assertThrows(
          () => qcvm.prBuiltins[builtin](),
          new RegExp("^bad edict number " + num + "$"),
          name + " " + num,
        );
      }
    }
  } finally {
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.worldmodel = oldWorldmodel;
    sv.time = oldTime;
    sv.lastcheck = oldLastCheck;
    sv.lastchecktime = oldLastCheckTime;
    svs.maxclients = oldMaxclients;
    qcvm.prXfunction = oldXFunction;
    restore();
  }
});

// FTEQW's ED_CanFree: freeing the world dropped all world collision
Deno.test("remove refuses the world and client edicts", () => {
  const restore = setupGlobals();
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldMaxclients = svs.maxclients;
  try {
    sv.edicts = prAllocEdicts(4, 105);
    sv.numEdicts = 4;
    sv.maxEdicts = 4;
    svs.maxclients = 2;
    serverState.sv = sv;
    for (const ed of sv.edicts) {
      ed.v.solid = SOLID_BSP;
    }
    for (let n = 0; n < 4; n++) {
      qcvm.prGlobalsInt[OFS_PARM0] = n;
      qcvm.prBuiltins[15](); // remove
    }
    assertEqual(sv.edicts[0].free, false, "world kept");
    assertEqual(sv.edicts[0].v.solid, SOLID_BSP, "world solid kept");
    assertEqual(sv.edicts[1].free, false, "client 1 kept");
    assertEqual(sv.edicts[2].free, false, "client 2 kept");
    assertEqual(sv.edicts[3].free, true, "other entity freed");
  } finally {
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    svs.maxclients = oldMaxclients;
    restore();
  }
});

Deno.test("walkmove and movetogoal with an enemy or goalentity that names no edict throw PR_BadEdictError", () => {
  const qcGlobals = Object.assign(zeroedGlobals(), { self: 1 });
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  try {
    sv.edicts = prAllocEdicts(2, 105);
    sv.numEdicts = 2;
    sv.maxEdicts = 2;
    serverState.sv = sv;
    const ent = sv.edicts[1];
    for (const num of [-1, 2]) {
      // a flying monster's walkmove reads its enemy
      ent.v.flags = FL_FLY;
      ent.v.enemy = num;
      ent.v.goalentity = 0;
      assertThrows(
        () => qcvm.prBuiltins[32](), // walkmove
        new RegExp("^bad edict number " + num + "$"),
        "walkmove enemy " + num,
      );

      ent.v.flags = FL_ONGROUND;
      ent.v.enemy = 0;
      ent.v.goalentity = num;
      assertThrows(
        () => qcvm.prBuiltins[67](), // movetogoal
        new RegExp("^bad edict number " + num + "$"),
        "movetogoal goalentity " + num,
      );
    }
  } finally {
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    restore();
  }
});

Deno.test("te_particlerain sends the box, velocity, count and colour", () => {
  const row = prExtbuiltins.find((r) => r[2] === 409);
  assertExists(row);
  const rain = row[1];
  const saved = {
    float: qcvm.prGlobalsFloat,
    sv: serverState.sv,
  };
  try {
    const globals = new Float32Array(64);
    qcvm.prGlobalsFloat = globals;
    const datagram = new sizebuf.SizeBuf();
    sizebuf.szAlloc(datagram, 256);
    serverState.sv = newServer({ datagram });

    // parms are three globals apart, from 4
    globals.set([-64, -32, 100], 4);
    globals.set([64, 32, 200], 7);
    globals.set([0, 0, -600], 10);
    globals[13] = 70000; // clamped to 65535
    globals[16] = 15;
    rain();

    const expected = new sizebuf.SizeBuf();
    sizebuf.szAlloc(expected, 256);
    msgIo.msgWriteByte(expected, 23); // svc_temp_entity
    msgIo.msgWriteByte(expected, 55); // TEDP_PARTICLERAIN
    for (const c of [-64, -32, 100, 64, 32, 200, 0, 0, -600]) {
      msgIo.msgWriteCoord(expected, c);
    }
    msgIo.msgWriteShort(expected, 65535);
    msgIo.msgWriteByte(expected, 15);
    assertEqual(
      datagram.data.subarray(0, datagram.cursize).join(","),
      expected.data.subarray(0, expected.cursize).join(","),
      "message",
    );

    sizebuf.szClear(datagram);
    globals[13] = 0;
    rain();
    assertEqual(datagram.cursize, 0, "a count below 1 sends nothing");
  } finally {
    qcvm.prGlobalsFloat = saved.float;
    serverState.sv = saved.sv;
  }
});

Deno.test("tracetoss follows the toss path and leaves a fraction of 0", () => {
  const qcGlobals = zeroedGlobals();
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;

  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  try {
    sv.edicts = prAllocEdicts(2, 105);
    sv.numEdicts = 2;
    sv.maxEdicts = 2;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    serverState.sv = sv;
    sv.edicts[0].v.solid = SOLID_BSP;
    sv.edicts[0].v.movetype = MOVETYPE_PUSH;
    sv.edicts[0].v.modelindex = 1;
    svClearWorld(sv.world);
    sv.edicts[1].v.velocity.set([100, 0, 0]);

    qcvm.prGlobalsInt[OFS_PARM0] = prEdictToProg(sv.edicts[1]);
    qcvm.prGlobalsInt[OFS_PARM1] = 0;
    qcvm.prBuiltins[64]();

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
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    svClearWorld(sv.world);
    restore();
  }
});

Deno.test("a precache after loading accepts a name already precached, and adds a new one for the clients", () => {
  const saved = {
    builtins: qcvm.prBuiltins,
    numbuiltins: qcvm.prNumbuiltins,
    float: qcvm.prGlobalsFloat,
    int: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    state: server.sv.state,
    precache: server.sv.soundPrecache,
    late: server.sv.latePrecache,
    anytime: qcvm.precacheAnyTime,
  };

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    pr_strings.prSetStringsData(
      new TextEncoder().encode("\0misc/talk.wav\0misc/new.wav\0"),
    );
    prInitBuiltins();
    const precache = qcvm.prBuiltins[19];
    server.sv.state = ss_active;
    server.sv.soundPrecache = new Array(256).fill(null);
    server.sv.soundPrecache[0] = "";
    server.sv.soundPrecache[1] = "misc/talk.wav";
    server.sv.latePrecache = [];
    qcvm.precacheAnyTime = true;

    qcvm.prGlobalsInt[OFS_PARM0] = 1;
    precache();
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 1, "returns the name");
    assertEqual(server.sv.latePrecache.length, 0, "nothing new to tell");
    qcvm.prGlobalsInt[OFS_PARM0] = 15;
    precache();
    assertEqual(server.sv.soundPrecache[2], "misc/new.wav", "added");
    assertEqual(
      JSON.stringify(server.sv.latePrecache),
      JSON.stringify([{ code: 0x8000 | 2, name: "misc/new.wav" }]),
      "a sound, number 2, for the clients",
    );
    precache();
    assertEqual(server.sv.latePrecache.length, 1, "told once");

    // a full list during play refuses the name; it ends the map as it loads
    server.sv.soundPrecache = new Array(MAX_SOUNDS).fill("x");
    qcvm.prGlobalsInt[OFS_PARM0] = 15;
    server.sv.soundPrecache[1] = "other.wav";
    server.sv.soundPrecache[2] = "other.wav";
    precache();
    assertEqual(server.sv.latePrecache.length, 1, "nothing told");
    server.sv.state = ss_loading;
    assertThrows(precache, /Program error/, "overflow as it loads");
  } finally {
    qcvm.prBuiltins = saved.builtins;
    qcvm.prNumbuiltins = saved.numbuiltins;
    qcvm.prGlobalsFloat = saved.float;
    qcvm.prGlobalsInt = saved.int;
    pr_strings.prSetStringsData(saved.strings);
    server.sv.state = saved.state;
    server.sv.soundPrecache = saved.precache;
    server.sv.latePrecache = saved.late;
    qcvm.precacheAnyTime = saved.anytime;
  }
});

// A model a lazily opened pak has yet to fetch, precached during play: the
// frame neither waits for it nor ends the map, and the model is there once it
// is fetched
Deno.test("precache_model during play doesn't wait for a file its pak has yet to fetch", async () => {
  const LATE = "maps/late_rock.bsp";
  const brush = Room_Build(Room_Parse("rock", {
    title: "rock",
    size: [1536, 1536, 256],
    light: [64, 176],
    start: { origin: [96, 96, 24], angle: 0 },
  }));
  assert(
    brush.length > 32 * 1024,
    "over 32k, so the pak leaves it: " + brush.length,
  );
  const pak = makePak([[LATE, brush]]);
  const wasModified = comArgsState.comModified;
  const realFetch = globalThis.fetch;
  const old = {
    builtins: qcvm.prBuiltins,
    numbuiltins: qcvm.prNumbuiltins,
    globalsFloat: qcvm.prGlobalsFloat,
    globalsInt: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    sv: serverState.sv,
    state: sv.state,
    precache: sv.modelPrecache,
    models: sv.models,
    late: sv.latePrecache,
    anytime: qcvm.precacheAnyTime,
    numEdicts: sv.numEdicts,
    edicts: sv.edicts,
    maxEdicts: sv.maxEdicts,
  };
  comSetLazyPakSize(0);
  globalThis.fetch = stubFetch(pak);
  try {
    assert(await comAddPakSequence(PAK_URL) === 1, "pak added");
    assert(comFindFile(LATE) === null, "unfetched");
    const globals = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(globals);
    qcvm.prGlobalsInt = new Int32Array(globals);
    pr_strings.prSetStringsData(
      new TextEncoder().encode("\0" + LATE + "\0other.mdl\0"),
    );
    prInitBuiltins();
    serverState.sv = sv;
    sv.state = ss_active;
    sv.modelPrecache = ["", "maps/world.bsp"];
    sv.models = [null, null];
    sv.latePrecache = [];
    qcvm.precacheAnyTime = true;
    qcvm.prGlobalsInt[OFS_PARM0] = 1;
    qcvm.prBuiltins[PF_PRECACHE_MODEL]();
    // 1 had setmodel only; 2 had setmodel then a point setsize; 3 was freed;
    // 4 had setmodel to a name that isn't numbered, during play
    sv.edicts = prAllocEdicts(5, 105);
    sv.numEdicts = 5;
    sv.maxEdicts = 5;
    const setmodel = (n: number, str: number) => {
      prEdictNum(n).free = false;
      qcvm.prGlobalsInt[OFS_PARM0] = n;
      qcvm.prGlobalsInt[OFS_PARM1] = str;
      qcvm.prBuiltins[PF_SETMODEL]();
    };
    for (const n of [1, 2, 3]) setmodel(n, 1);
    qcvm.prGlobalsInt.fill(0, OFS_PARM1, OFS_PARM1 + 9); // a point box
    qcvm.prGlobalsInt[OFS_PARM0] = 2;
    qcvm.prBuiltins[PF_SETSIZE]();
    prEdictNum(3).free = true;
    setmodel(4, 1);
    setmodel(4, 12);
    assertEqual(
      prEdictNum(4).v.modelindex,
      0,
      "refused name: model 0, no error",
    );

    assertEqual(sv.modelPrecache[2], LATE, "numbered");
    assertEqual(sv.models[2], null, "not loaded yet, and no error");
    assertEqual(
      JSON.stringify(sv.latePrecache),
      JSON.stringify([{ code: 2, name: LATE }]),
      "the clients are told at once",
    );
    await comEnsureFile(LATE);
    await new Promise((resolve) => setTimeout(resolve, 0));
    comRunFetched(); // the next frame
    assert(sv.models[2] !== null && sv.models[2].numsurfaces > 0, "loaded");
    assert(prEdictNum(1).v.size[0] > 0, "setmodel-only entity gets the box");
    assertEqual(prEdictNum(2).v.size[0], 0, "a setsize entity is left alone");
    assertEqual(prEdictNum(3).v.size[0], 0, "a freed entity is left alone");
    assertEqual(prEdictNum(4).v.size[0], 0, "a later setmodel drops the mark");
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    comArgsState.comModified = wasModified;
    qcvm.prBuiltins = old.builtins;
    qcvm.prNumbuiltins = old.numbuiltins;
    qcvm.prGlobalsFloat = old.globalsFloat;
    qcvm.prGlobalsInt = old.globalsInt;
    pr_strings.prSetStringsData(old.strings);
    serverState.sv = old.sv;
    sv.state = old.state;
    sv.modelPrecache = old.precache;
    sv.models = old.models;
    sv.latePrecache = old.late;
    sv.numEdicts = old.numEdicts;
    sv.edicts = old.edicts;
    sv.maxEdicts = old.maxEdicts;
    qcvm.precacheAnyTime = old.anytime;
  }
});

Deno.test("tracebox, findchain and copyentity work on the server's edicts", () => {
  const qcGlobals = zeroedGlobals();
  const restore = setupGlobals(qcGlobals);
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;
  const oldArgc = qcvm.prArgc;

  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  try {
    sv.edicts = prAllocEdicts(4, 105);
    sv.numEdicts = 3;
    sv.maxEdicts = 4;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    serverState.sv = sv;
    const [world, box, other] = sv.edicts;
    world.v.solid = SOLID_BSP;
    world.v.movetype = MOVETYPE_PUSH;
    world.v.modelindex = 1;
    svClearWorld(sv.world);
    box.v.solid = SOLID_BBOX;
    box.v.origin.set([50, 30, 0]);
    box.v.mins.set([-8, -8, -8]);
    box.v.maxs.set([8, 8, 8]);
    svLinkEdict(sv.world, box, false);

    const gf = qcvm.prGlobalsFloat;
    const gi = qcvm.prGlobalsInt;

    // a line misses the box, which a wide trace hits
    gf.set([0, 0, 0], OFS_PARM0);
    gf.set([-32, -32, -32], OFS_PARM1);
    gf.set([32, 32, 32], OFS_PARM0 + 6);
    gf.set([100, 0, 0], OFS_PARM0 + 9);
    gf[OFS_PARM0 + 12] = 0;
    gi[OFS_PARM0 + 15] = prEdictToProg(other); // world would skip box, its own
    qcvm.prBuiltins[90]();
    assert(qcGlobals.trace_fraction < 1, "hit");
    assertEqual(qcGlobals.trace_ent, prEdictToProg(box), "trace_ent");

    // findchainfloat through .chain, the last found at the head
    const field = 100;
    box._floatView[field] = 7;
    other._floatView[field] = 7;
    qcvm.prArgc = 2;
    gi[OFS_PARM0] = field;
    gf[OFS_PARM1] = 7;
    qcvm.prBuiltins[403]();
    assertEqual(gi[OFS_RETURN], prEdictToProg(other), "head");
    assertEqual(other.v.chain, prEdictToProg(box), "next");
    assertEqual(box.v.chain, prEdictToProg(world), "end");

    // copyentity copies the fields and links the copy
    qcvm.prArgc = 2;
    gi[OFS_PARM0] = prEdictToProg(box);
    gi[OFS_PARM1] = prEdictToProg(other);
    qcvm.prBuiltins[400]();
    assertEqual(Array.from(other.v.origin).join(), "50,30,0", "origin");
    assertEqual(Array.from(other.v.absmin).join(), "41,21,-9", "linked");
  } finally {
    qcvm.prArgc = oldArgc;
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    svClearWorld(sv.world);
    restore();
  }
});
