// 6d: the 2021 rerelease's EF_QUADLIGHT, EF_PENTALIGHT and EF_CANDLELIGHT
// (16, 32, 64) and the coloured effect lights. The server sends the
// rerelease's quad and pent as EF_BLUE and EF_RED (Quakespasm-Spiked), masks
// bits 16 and 32 for any other progs (Ironwail), and the client lights 64 blue
// and 128 red.

import { assert } from "../../support/assert.js";
import {
  EF_BLUE,
  EF_DIMLIGHT,
  EF_RED,
} from "../../../src/core/model/mod_types.ts";
import { sizebuf_t } from "../../../src/core/common/common.ts";
import {
  ddef_t,
  DEF_SAVEGLOBAL,
  ev_float,
  ev_string,
} from "../../../src/core/progs/pr_comp.ts";
import {
  PR_AllocEdicts,
  PR_FindSupportedEffects,
} from "../../../src/core/progs/pr_edict.ts";
import { PR_SetStringsData } from "../../../src/core/progs/progs.ts";
import {
  client_t,
  EF_QEX_CANDLELIGHT,
  EF_QEX_PENTALIGHT,
  EF_QEX_QUADLIGHT,
  sv,
  svs,
} from "../../../src/core/server/server.ts";
import { ENTALPHA_ZERO } from "../../../src/games/shared/protocol.ts";
import {
  SV_WriteEntitiesToClient,
  SV_WritePlayersToClient,
} from "../../../src/core/server/sv_main.ts";
import {
  EdictFieldAccessor,
  qcvm,
} from "../../../src/core/progs/progs_state.ts";
import { server_context } from "../../../src/core/host/server_context.ts";

// Bootstrap the client renderer graph in its established safe import order.
await import("../../../src/render/gl_rsurf.ts");
const { CL_AllocDlight, CL_ColorEffectLights, CL_RelinkEntities } =
  await import(
    "../../../src/core/client/cl_main.ts"
  );
const { cl, cls, cl_dlights } = await import(
  "../../../src/core/client/client.ts"
);
const {
  CL_ResetPrediction,
  CL_SetValidSequence,
  CL_SetServerSequence,
  CL_GetEntityFrame,
} = await import("../../../src/core/client/cl_pred.ts");

const QEX_BITS = EF_QEX_QUADLIGHT | EF_QEX_PENTALIGHT | EF_QEX_CANDLELIGHT;

// what another progs loses: 64 is EF_BLUE there
const STRIPPED_BITS = EF_QEX_QUADLIGHT | EF_QEX_PENTALIGHT;

// what the server does with a progs' bits: [ label, translate, mask, sent ]
const WIRE_CASES = [
  [
    "rerelease progs",
    true,
    -1,
    [
      [EF_DIMLIGHT | QEX_BITS, EF_DIMLIGHT | EF_BLUE | EF_RED],
      [EF_QEX_QUADLIGHT, EF_BLUE],
      [EF_QEX_PENTALIGHT, EF_RED],
    ],
  ],
  [
    "other progs",
    false,
    -1 & ~STRIPPED_BITS,
    [
      [EF_DIMLIGHT | QEX_BITS, EF_DIMLIGHT | EF_BLUE],
      [EF_DIMLIGHT | EF_BLUE | EF_RED, EF_DIMLIGHT | EF_BLUE | EF_RED],
      [EF_DIMLIGHT | EF_QEX_PENTALIGHT, EF_DIMLIGHT],
    ],
  ],
  [
    "rerelease progs that asked for DP_EF_RED",
    false,
    -1,
    [[EF_DIMLIGHT | QEX_BITS, EF_DIMLIGHT | QEX_BITS]],
  ],
];

function makeMsg(size) {
  const msg = new sizebuf_t();
  msg.data = new Uint8Array(size);
  msg.maxsize = size;
  return msg;
}

// Fake a progs whose globals are `defs`: [ name, type, value ] each
function withGlobals(defs, fn) {
  const old = {
    defs: qcvm.pr_globaldefs,
    globals: qcvm.pr_globals,
    strings: qcvm.pr_strings_data,
  };
  try {
    const bytes = [0];
    const globaldefs = [];
    const buffer = new ArrayBuffer((defs.length + 1) * 4);
    const accessor = new EdictFieldAccessor(buffer, 0, defs.length + 1);
    defs.forEach(([name, type, value], i) => {
      const def = new ddef_t();
      def.type = type;
      def.ofs = i + 1;
      def.s_name = bytes.length;
      for (const c of name) bytes.push(c.charCodeAt(0));
      bytes.push(0);
      // the value's float bits even for another type, so only the
      // type check can reject it
      accessor.setFloat(def.ofs, value);
      globaldefs.push(def);
    });

    qcvm.pr_globaldefs = globaldefs;
    qcvm.pr_globals = accessor;
    PR_SetStringsData(new Uint8Array(bytes));
    return fn();
  } finally {
    qcvm.pr_globaldefs = old.defs;
    qcvm.pr_globals = old.globals;
    PR_SetStringsData(old.strings);
  }
}

Deno.test("PR_FindSupportedEffects enables the 2021 light bits only for a progs that defines them", () => {
  const quad = ["EF_QUADLIGHT", ev_float, 16];
  const penta = ["EF_PENTALIGHT", ev_float, 32];
  const cases = [
    [
      "rerelease defs.qc",
      [quad, penta, ["EF_CANDLELIGHT", ev_float, 64]],
      true,
    ],
    [
      "saved globals",
      [["EF_QUADLIGHT", ev_float | DEF_SAVEGLOBAL, 16], penta],
      true,
    ],
    ["EF_PENTLIGHT spelling", [quad, ["EF_PENTLIGHT", ev_float, 32]], true],
    ["no globals", [], false],
    ["quad only", [quad], false],
    ["penta only", [penta], false],
    ["wrong value", [["EF_QUADLIGHT", ev_float, 32], penta], false],
    ["wrong type", [["EF_QUADLIGHT", ev_string, 16], penta], false],
  ];

  for (const [label, defs, isqex] of cases) {
    const mask = withGlobals(defs, PR_FindSupportedEffects);
    const expected = isqex ? -1 : -1 & ~STRIPPED_BITS;
    assert(mask === expected, `${label}: mask ${mask}, expected ${expected}`);
  }
});

// Save and restore what the server tests change
function withServer(mask, translate, fn) {
  const saved = Object.assign({}, sv);
  const old = {
    progsSV: server_context.sv,
    clients: svs.clients,
    maxclients: svs.maxclients,
    mask: qcvm.pr_effects_mask,
    broken: qcvm.brokenEffects,
    strings: qcvm.pr_strings_data,
  };
  try {
    qcvm.pr_effects_mask = mask;
    qcvm.brokenEffects = translate;
    // v.model = 0 must name a model: give offset 0 a one-letter string
    PR_SetStringsData(new Uint8Array([0x61, 0]));
    return fn();
  } finally {
    Object.assign(sv, saved);
    server_context.sv = old.progsSV;
    svs.clients = old.clients;
    svs.maxclients = old.maxclients;
    qcvm.pr_effects_mask = old.mask;
    qcvm.brokenEffects = old.broken;
    PR_SetStringsData(old.strings);
  }
}

Deno.test("SV_WriteEntitiesToClient translates the rerelease's effect bits, or masks them", () => {
  for (const [label, translate, mask, cases] of WIRE_CASES) {
    for (const [qc, wire] of cases) {
      withServer(mask, translate, () => {
        const edicts = PR_AllocEdicts(8, 105);
        server_context.sv = { max_edicts: 8, num_edicts: 8, edicts };
        sv.num_edicts = 4;
        sv.model_precache = ["", "maps/x.bsp", "progs/a.mdl"];
        svs.maxclients = 1;

        // 2 is visible with lights; 3 is invisible with only the candle bit
        for (const e of [2, 3]) {
          edicts[e].v.modelindex = 2;
          edicts[e].v.model = 0;
          edicts[e].num_leafs = 1;
          edicts[e].leafnums[0] = 0;
        }

        edicts[2].v.effects = qc;
        edicts[3].v.effects = EF_QEX_CANDLELIGHT;
        edicts[3].alpha = ENTALPHA_ZERO;

        const client = new client_t();
        SV_WriteEntitiesToClient(
          client,
          edicts[1],
          new Uint8Array([1]),
          makeMsg(1024),
        );
        const pack = client.frames[0].entities;
        const sent = [];
        for (let i = 0; i < pack.num_entities; i++) {
          sent.push(pack.state(i).number);
        }

        assert(
          pack.state(0).number === 2 && pack.state(0).effects === wire,
          `${label}, ${qc}: effects ${pack.state(0).effects}, not ${wire}`,
        );
        assert(
          sent.includes(3) === !translate,
          `${label}: sent ${sent} with an invisible candle entity`,
        );
      });
    }
  }
});

Deno.test("SV_WritePlayersToClient translates the rerelease's effect bits, or masks them", () => {
  // The other player's effects byte is written only when a bit survives
  // (PF_EFFECTS), and ends the message here (no skin or weaponframe).
  const write = (effects) => {
    const edicts = PR_AllocEdicts(4, 105);
    sv.model_precache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 2;
    svs.clients = [];
    for (let i = 0; i < 2; i++) {
      edicts[i + 1].v.modelindex = 1;
      edicts[i + 1].v.health = 100;
      edicts[i + 1].num_leafs = 1;
      edicts[i + 1].leafnums[0] = 0;
      svs.clients.push({
        active: true,
        spawned: true,
        edict: edicts[i + 1],
        localtime: 0,
        lastcmd: {
          forwardmove: 0,
          sidemove: 0,
          upmove: 0,
          angles: [0, 0, 0],
        },
      });
    }

    edicts[2].v.effects = effects;
    const msg = makeMsg(1024);
    SV_WritePlayersToClient(
      svs.clients[0],
      edicts[1],
      new Uint8Array([1]),
      msg,
    );
    return msg;
  };

  for (const [label, translate, mask, cases] of WIRE_CASES) {
    withServer(mask, translate, () => {
      const none = write(0).cursize;
      for (const [qc, wire] of cases) {
        const msg = write(qc);
        assert(
          msg.cursize === none + 1 && msg.data[msg.cursize - 1] === wire,
          `${label}, ${qc}: byte ${msg.data[msg.cursize - 1]}, not ${wire}`,
        );
      }
    });
  }
});

Deno.test("PR_FindSupportedEffects keeps every bit for a progs that is the rerelease's by name", () => {
  const old = qcvm.qexProgs;
  try {
    qcvm.qexProgs = true;
    assert(withGlobals([], PR_FindSupportedEffects) === -1, "mask");
  } finally {
    qcvm.qexProgs = old;
  }
});

Deno.test("CL_ColorEffectLights lights 64 blue, 128 red, and both as one light", () => {
  const oldTime = cl.time;
  const saved = cl_dlights.map((dl) => ({ key: dl.key, die: dl.die }));
  try {
    cl.time = 10;
    for (const dl of cl_dlights) {
      dl.key = 0;
      dl.die = 0;
    }

    const origin = new Float32Array([1, 2, 3]);
    const cases = [
      [5, EF_BLUE, [0, 0, 1]],
      [6, EF_RED, [1, 0, 0]],
      [7, EF_BLUE | EF_RED | EF_DIMLIGHT, [1, 0, 1]],
    ];
    for (const [key, effects, color] of cases) {
      // the dim light that EF_DIMLIGHT took first
      if (effects & EF_DIMLIGHT) CL_AllocDlight(key).die = cl.time + 0.001;
      CL_ColorEffectLights(effects, key, origin);
      const lights = cl_dlights.filter((l) =>
        l.key === key && l.die >= cl.time
      );
      assert(lights.length === 1, `key ${key}: ${lights.length} lights`);
      const dl = lights[0];
      assert(
        dl.color.every((c, i) => c === color[i]),
        `key ${key}: color ${dl.color}`,
      );
      assert(
        dl.radius >= 200 && dl.radius < 232 && dl.origin[2] === 3,
        `key ${key}: radius ${dl.radius}, origin ${dl.origin}`,
      );
    }
  } finally {
    cl.time = oldTime;
    saved.forEach((d, i) => {
      cl_dlights[i].key = d.key;
      cl_dlights[i].die = d.die;
      cl_dlights[i].color.fill(1);
    });
  }
});

Deno.test("CL_ColorEffectLights gives bits 16 and 32 Ironwail's quad and pent colours", () => {
  const oldTime = cl.time;
  const saved = cl_dlights.map((dl) => ({ key: dl.key, die: dl.die }));
  try {
    cl.time = 10;
    for (const dl of cl_dlights) {
      dl.key = 0;
      dl.die = 0;
    }

    const origin = new Float32Array([1, 2, 3]);
    CL_ColorEffectLights(EF_QEX_QUADLIGHT, 5, origin);
    CL_ColorEffectLights(EF_QEX_PENTALIGHT, 6, origin);

    const lights = cl_dlights.filter((dl) => dl.die >= cl.time);
    assert(lights.length === 2, `expected 2 dlights, got ${lights.length}`);
    for (const [key, color] of [[5, [0.25, 0.25, 1]], [6, [1, 0.25, 0.25]]]) {
      const dl = lights.find((l) => l.key === key);
      assert(dl !== undefined, `no dlight for key ${key}`);
      assert(
        dl.origin[0] === 1 && dl.origin[1] === 2 && dl.origin[2] === 3,
        `key ${key}: origin ${dl.origin}`,
      );
      assert(
        dl.radius >= 200 && dl.radius < 232 && Number.isInteger(dl.radius),
        `key ${key}: radius ${dl.radius}`,
      );
      assert(Math.abs(dl.die - 10.001) < 1e-9, `key ${key}: die ${dl.die}`);
      assert(
        dl.color.every((c, i) => c === color[i]),
        `key ${key}: color ${dl.color}`,
      );
    }

    // a slot reused for another light is white again
    const reused = CL_AllocDlight(5);
    assert(
      reused.color.every((c) => c === 1),
      `reused slot keeps color ${reused.color}`,
    );
  } finally {
    cl.time = oldTime;
    saved.forEach((s, i) => {
      cl_dlights[i].key = s.key;
      cl_dlights[i].die = s.die;
      cl_dlights[i].color.fill(1);
    });
  }
});

Deno.test("CL_LinkPacketEntities keeps the quad glow over a muzzle flash", () => {
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    model: cl.model_precache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
  const saved = cl_dlights.map((dl) => ({ key: dl.key, die: dl.die }));

  try {
    CL_ResetPrediction();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.num_entities = 3;
    cl.model_precache[1] = { name: "progs/soldier.mdl", flags: 0, synctype: 0 };
    cl.mtime[1] = 0.9;
    cl.mtime[0] = 1.0;
    cl.time = 1.0;
    for (const dl of cl_dlights) {
      dl.key = 0;
      dl.die = 0;
    }

    // a quad monster that fires: Ironwail lets the quad light win the slot
    CL_SetServerSequence(1);
    CL_SetValidSequence(1);
    const pak = CL_GetEntityFrame(1).packet_entities;
    pak.num_entities = 1;
    const s = pak.state(0);
    s.number = 2;
    s.modelindex = 1;
    s.effects = 0x0002 | EF_QEX_QUADLIGHT; // EF_MUZZLEFLASH
    CL_RelinkEntities();

    const lights = cl_dlights.filter((dl) => dl.key === 2 && dl.die >= cl.time);
    assert(
      lights.length === 1,
      `expected 1 dlight for entity 2, got ${lights.length}`,
    );
    assert(
      lights[0].color[2] === 1 && lights[0].color[0] === 0.25,
      `color ${lights[0].color}`,
    );
  } finally {
    CL_ResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.num_entities = old.num;
    cl.model_precache[1] = old.model;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
    saved.forEach((d, i) => {
      cl_dlights[i].key = d.key;
      cl_dlights[i].die = d.die;
      cl_dlights[i].color.fill(1);
    });
  }
});
