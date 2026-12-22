// 6d: the 2021 rerelease's EF_QUADLIGHT, EF_PENTALIGHT and EF_CANDLELIGHT
// (16, 32, 64) and the coloured effect lights. The server sends the
// rerelease's quad and pent as EF_BLUE and EF_RED (Quakespasm-Spiked), masks
// bits 16 and 32 for any other progs (Ironwail), and the client lights 64 blue
// and 128 red.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import { snapshotFields } from "../support/sv_client_fixtures.ts";
import { EF_BLUE, EF_DIMLIGHT, EF_RED } from "../../src/sim/model/types.ts";
import { SizeBuf } from "../../src/net/sizebuf.ts";
import {
  DDef,
  DEF_SAVEGLOBAL,
  ev_float,
  ev_string,
} from "../../src/vm/opcodes.ts";
import {
  prAllocEdicts,
  prFindSupportedEffects,
} from "../../src/vm/progs_init.ts";
import { EdictFieldAccessor, qcvm } from "../../src/vm/progs.ts";
import { prSetStringsData } from "../../src/vm/progs_strings.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import {
  EF_QEX_CANDLELIGHT,
  EF_QEX_PENTALIGHT,
  EF_QEX_QUADLIGHT,
} from "../../src/sim/edict_constants.ts";
import { ENTALPHA_ZERO, PF_EFFECTS } from "../../src/games/shared/protocol.ts";
import {
  svWriteEntitiesToClient,
  svWritePlayersToClient,
} from "../../src/server/entity_send.ts";
import { serverState } from "../support/server_state.ts";
import { EntityState } from "../../src/sim/entity_types.ts";
import "../support/client_calls.ts";

// Bootstrap the client renderer graph in its established safe import order.
await import("../../src/render/world_surfaces.ts");
const { clColorEffectLights, clRelinkEntities } = await import(
  "../../src/client/connection.ts"
);
const { clAllocDlight } = await import(
  "../../src/client/slots.ts"
);
const { cl, cls, clDlights } = await import(
  "../../src/client/session.ts"
);
const {
  clResetPrediction,
  clSetValidSequence,
  clSetServerSequence,
  clGetEntityFrame,
} = await import("../../src/client/predict/prediction.ts");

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
    // 16 and 32 stay the rerelease's quad and pent, so a pent player glows
    // red rather than draws additively; 64 and 128 are the extension's
    [
      [EF_DIMLIGHT | QEX_BITS, EF_DIMLIGHT | EF_BLUE | EF_RED],
      [EF_QEX_PENTALIGHT, EF_RED],
      [EF_QEX_QUADLIGHT | EF_RED, EF_BLUE | EF_RED],
      [EF_DIMLIGHT, EF_DIMLIGHT],
    ],
  ],
];

function makeMsg(size) {
  const msg = new SizeBuf();
  msg.data = new Uint8Array(size);
  msg.maxsize = size;
  return msg;
}

// Fake a progs whose globals are `defs`: [ name, type, value ] each
function withGlobals(defs, fn) {
  const old = {
    defs: qcvm.prGlobaldefs,
    globals: qcvm.prGlobals,
    strings: qcvm.prStringsData,
  };
  try {
    const bytes = [0];
    const globaldefs = [];
    const buffer = new ArrayBuffer((defs.length + 1) * 4);
    const accessor = new EdictFieldAccessor(buffer, 0, defs.length + 1);
    defs.forEach(([name, type, value], i) => {
      const def = new DDef();
      def.type = type;
      def.ofs = i + 1;
      def.sName = bytes.length;
      for (const c of name) bytes.push(c.charCodeAt(0));
      bytes.push(0);
      // the value's float bits even for another type, so only the
      // type check can reject it
      accessor.setFloat(def.ofs, value);
      globaldefs.push(def);
    });

    qcvm.prGlobaldefs = globaldefs;
    qcvm.prGlobals = accessor;
    prSetStringsData(new Uint8Array(bytes));
    return fn();
  } finally {
    qcvm.prGlobaldefs = old.defs;
    qcvm.prGlobals = old.globals;
    prSetStringsData(old.strings);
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
    const mask = withGlobals(defs, prFindSupportedEffects);
    const expected = isqex ? -1 : -1 & ~STRIPPED_BITS;
    assert(mask === expected, `${label}: mask ${mask}, expected ${expected}`);
  }
});

Deno.test("PR_FindSupportedEffects keeps bit 32 only for a progs that defines EF_ADDITIVE as 32", () => {
  const additive = ["EF_ADDITIVE", ev_float, 32];
  const kept = -1 & ~STRIPPED_BITS | 32;
  assert(withGlobals([additive], prFindSupportedEffects) === kept, "defined");
  // a progs that doesn't define EF_ADDITIVE loses bit 32 (Arcane Dimensions
  // does define it, so it keeps the bit)
  assert(
    withGlobals([], prFindSupportedEffects) === (-1 & ~STRIPPED_BITS),
    "undefined",
  );
  assert(
    withGlobals([["EF_ADDITIVE", ev_float, 64]], prFindSupportedEffects) ===
      (-1 & ~STRIPPED_BITS),
    "another value",
  );
  // the rerelease's progs define EF_PENTLIGHT as 32 and keep it as theirs
  const qex = [["EF_QUADLIGHT", ev_float, 16], [
    "EF_PENTLIGHT",
    ev_float,
    32,
  ], additive];
  assert(withGlobals(qex, prFindSupportedEffects) === -1, "rerelease");
});

// Save and restore what the server tests change
function withServer(mask, translate, fn) {
  const saved = Object.assign({}, sv);
  const old = {
    progsSV: serverState.sv,
    clients: svs.clients,
    maxclients: svs.maxclients,
    mask: qcvm.prEffectsMask,
    broken: qcvm.brokenEffects,
    strings: qcvm.prStringsData,
  };
  try {
    qcvm.prEffectsMask = mask;
    qcvm.brokenEffects = translate;
    // v.model = 0 must name a model: give offset 0 a one-letter string
    prSetStringsData(new Uint8Array([0x61, 0]));
    return fn();
  } finally {
    Object.assign(sv, saved);
    serverState.sv = old.progsSV;
    svs.clients = old.clients;
    svs.maxclients = old.maxclients;
    qcvm.prEffectsMask = old.mask;
    qcvm.brokenEffects = old.broken;
    prSetStringsData(old.strings);
  }
}

Deno.test("SV_WriteEntitiesToClient translates the rerelease's effect bits, or masks them", () => {
  for (const [label, translate, mask, cases] of WIRE_CASES) {
    for (const [qc, wire] of cases) {
      withServer(mask, translate, () => {
        const edicts = prAllocEdicts(8, 105);
        serverState.sv = { maxEdicts: 8, numEdicts: 8, edicts };
        sv.numEdicts = 4;
        sv.modelPrecache = ["", "maps/x.bsp", "progs/a.mdl"];
        svs.maxclients = 1;

        // 2 is visible with lights; 3 is invisible with only the candle bit
        for (const e of [2, 3]) {
          edicts[e].v.modelindex = 2;
          edicts[e].v.model = 0;
          edicts[e].numLeafs = 1;
          edicts[e].leafnums[0] = 0;
        }

        edicts[2].v.effects = qc;
        edicts[3].v.effects = EF_QEX_CANDLELIGHT;
        edicts[3].alpha = ENTALPHA_ZERO;

        const client = new Client();
        svWriteEntitiesToClient(
          client,
          edicts[1],
          new Uint8Array([1]),
          makeMsg(1024),
        );
        const pack = client.frames[0].entities;
        const sent = [];
        for (let i = 0; i < pack.numEntities; i++) {
          sent.push(pack.number[i]);
        }

        assert(
          pack.number[0] === 2 && pack.effects[0] === wire,
          `${label}, ${qc}: effects ${pack.effects[0]}, not ${wire}`,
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
  // (PF_EFFECTS): a full update, where the default has none.
  const write = (effects) => {
    const edicts = prAllocEdicts(4, 105);
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 2;
    svs.clients = [];
    for (let i = 0; i < 2; i++) {
      edicts[i + 1].v.modelindex = 1;
      edicts[i + 1].v.health = 100;
      edicts[i + 1].numLeafs = 1;
      edicts[i + 1].leafnums[0] = 0;
      svs.clients.push({
        ...snapshotFields(),
        csqc: {},
        pmove: {},
        teleport: {},
        active: true,
        spawned: true,
        edict: edicts[i + 1],
        localtime: 0,
        hold: {},
        move: {
          last: {
            forwardmove: 0,
            sidemove: 0,
            upmove: 0,
            angles: [0, 0, 0],
          },
        },
      });
    }

    edicts[2].v.effects = effects;
    const msg = makeMsg(1024);
    svWritePlayersToClient(
      svs.clients[0],
      edicts[1],
      new Uint8Array([1]),
      msg,
    );
    return msg;
  };

  for (const [label, translate, mask, cases] of WIRE_CASES) {
    withServer(mask, translate, () => {
      const none = write(0);
      for (const [qc, wire] of cases) {
        const msg = write(qc);
        // the same message with PF_EFFECTS set and its long in bit order
        // (revision 21: other fields may follow it)
        let flags = 0;
        while (msg.data[flags] === none.data[flags]) flags++;
        assert(
          msg.data[flags] === (none.data[flags] | (PF_EFFECTS >> 8)),
          `${label}, ${qc}: PF_EFFECTS set`,
        );
        let at = flags + 1;
        while (at < none.cursize && msg.data[at] === none.data[at]) at++;
        assert(
          msg.cursize === none.cursize + 4 && msg.data[at] === wire &&
            msg.data[at + 1] === 0 && msg.data[at + 2] === 0 &&
            msg.data[at + 3] === 0 &&
            msg.data.subarray(at + 4, msg.cursize).every((b, i) =>
              b === none.data[at + i]
            ),
          `${label}, ${qc}: byte ${msg.data[at]}, not ${wire}`,
        );
      }
    });
  }
});

Deno.test("PR_FindSupportedEffects keeps every bit for a progs that is the rerelease's by name", () => {
  const old = qcvm.qexProgs;
  try {
    qcvm.qexProgs = true;
    assert(withGlobals([], prFindSupportedEffects) === -1, "mask");
  } finally {
    qcvm.qexProgs = old;
  }
});

Deno.test("CL_ColorEffectLights lights 64 blue, 128 red, and both as one light", () => {
  const oldTime = cl.time;
  const saved = clDlights.map((dl) => ({ key: dl.key, die: dl.die }));
  try {
    cl.time = 10;
    for (const dl of clDlights) {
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
      if (effects & EF_DIMLIGHT) clAllocDlight(key).die = cl.time + 0.001;
      clColorEffectLights(effects, key, origin);
      const lights = clDlights.filter((l) => l.key === key && l.die >= cl.time);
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
      clDlights[i].key = d.key;
      clDlights[i].die = d.die;
      clDlights[i].color.fill(1);
    });
  }
});

Deno.test("CL_ColorEffectLights gives bits 16 and 32 Ironwail's quad and pent colours", () => {
  const oldTime = cl.time;
  const saved = clDlights.map((dl) => ({ key: dl.key, die: dl.die }));
  try {
    cl.time = 10;
    for (const dl of clDlights) {
      dl.key = 0;
      dl.die = 0;
    }

    const origin = new Float32Array([1, 2, 3]);
    clColorEffectLights(EF_QEX_QUADLIGHT, 5, origin);
    clColorEffectLights(EF_QEX_PENTALIGHT, 6, origin);

    const lights = clDlights.filter((dl) => dl.die >= cl.time);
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
    const reused = clAllocDlight(5);
    assert(
      reused.color.every((c) => c === 1),
      `reused slot keeps color ${reused.color}`,
    );
  } finally {
    cl.time = oldTime;
    saved.forEach((s, i) => {
      clDlights[i].key = s.key;
      clDlights[i].die = s.die;
      clDlights[i].color.fill(1);
    });
  }
});

Deno.test("CL_LinkPacketEntities keeps the quad glow over a muzzle flash", () => {
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    model: cl.modelPrecache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
  const saved = clDlights.map((dl) => ({ key: dl.key, die: dl.die }));

  try {
    clResetPrediction();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.numEntities = 3;
    cl.modelPrecache[1] = { name: "progs/soldier.mdl", flags: 0, synctype: 0 };
    cl.mtime[1] = 0.9;
    cl.mtime[0] = 1.0;
    cl.time = 1.0;
    for (const dl of clDlights) {
      dl.key = 0;
      dl.die = 0;
    }

    // a quad monster that fires: Ironwail lets the quad light win the slot
    clSetServerSequence(1);
    clSetValidSequence(1);
    const pak = clGetEntityFrame(1).packetEntities;
    pak.numEntities = 1;
    const s = new EntityState();
    s.number = 2;
    s.modelindex = 1;
    s.effects = 0x0002 | EF_QEX_QUADLIGHT; // EF_MUZZLEFLASH
    pak.store(0, s);
    clRelinkEntities();

    const lights = clDlights.filter((dl) => dl.key === 2 && dl.die >= cl.time);
    assert(
      lights.length === 1,
      `expected 1 dlight for entity 2, got ${lights.length}`,
    );
    assert(
      lights[0].color[2] === 1 && lights[0].color[0] === 0.25,
      `color ${lights[0].color}`,
    );
  } finally {
    clResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.modelPrecache[1] = old.model;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
    saved.forEach((d, i) => {
      clDlights[i].key = d.key;
      clDlights[i].die = d.die;
      clDlights[i].color.fill(1);
    });
  }
});
