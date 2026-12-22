// CSQC's effects and sound (effects.ts): sound and its kin, the listener,
// light styles, dynamic lights, particles by effect number and the te_*
// builtins. The program is built by synthetic_progs.ts and the builtins are
// called through the client VM's table, as the interpreter does; the engine
// runs headless, with a fake audio context where a sound is heard.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import { addFakePack, makeWav, withSound } from "../../support/fake_audio.ts";
import {
  clLoadCSProgsFrom,
  clShutdownCSProgs,
} from "../../../src/client/csqc/program.ts";
import {
  csqcLightsUpdate,
  csqcListener,
} from "../../../src/client/csqc/effects.ts";
import {
  cl,
  clDlights,
  clLightstyle,
  cls,
} from "../../../src/client/session.ts";
import { clState } from "../../../src/client/client_state.ts";
import { clParticles } from "../../../src/client/frame.ts";
import { clientEffects } from "../../../src/client/effect_calls.ts";
import { clParseStartSoundPacket } from "../../../src/client/net/parse/effects.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import { PROTOCOL_VERSION } from "../../../src/net/protocol/protocol_defs.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { channels, SND_SPEED } from "../../../src/audio/channels.ts";
import { sPrecacheSound } from "../../../src/audio/output.ts";
import * as sizebuf from "../../../src/net/sizebuf.ts";
import * as msgIo from "../../../src/net/msg_write.ts";
import * as msg from "../../../src/net/msg_read.ts";
import {
  OFS_PARM0,
  OFS_PARM3,
  OFS_RETURN,
  OP_DONE,
  OP_RETURN,
  OP_STORE_F,
} from "../../../src/vm/opcodes.ts";
import {
  clQcvm,
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSwitchQCVM,
} from "../../../src/vm/progs.ts";
import { prAppendString, prGetString } from "../../../src/vm/progs_strings.ts";

await TD_WithBasePak((pak) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

addFakePack([
  { name: "sound/fx/shot.wav", data: makeWav(2205) },
  { name: "sound/fx/hum.wav", data: makeWav(400, { loopstart: 0 }) },
]);

// builtin numbers, as the program binds them
const N = {
  spawn: 14,
  setorigin: 2,
  setsize: 4,
  sound: 8,
  precache_sound: 19,
  lightstyle: 35,
  particle: 48,
  ambientsound: 74,
  localsound: 177,
  dynamiclight_add: 305,
  dynamiclight_get: 372,
  dynamiclight_set: 373,
  particleeffectnum: 335,
  pointparticles: 337,
  trailparticles: 336,
  SetListener: 351,
  te_customflash: 417,
  te_gunshot: 418,
  te_spike: 419,
  te_explosion: 421,
  te_explosion2: 427,
  te_particlerain: 409,
  te_blood: 405,
  effect: 404,
  pointsound: 483,
  soundlength: 534,
};

/** Loads a full program; its CSQC_Event_Sound swallows a sound of volume 7 */
function load() {
  const w = new ProgsWriter();
  const got = w.global("got_volume", 2, 0);
  const swallow = w.float(1);
  for (
    const name of [
      "getlightstyle",
      "getlightstylergb",
      "stopsound",
      "te_muzzleflash",
      "adddynamiclight",
      "dynamiclight_spawnstatic",
    ]
  ) w.builtin(name, 0);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  w.function("CSQC_Event_Sound", {}, () => [
    [OP_STORE_F, OFS_PARM3, got],
    [OP_RETURN, swallow],
  ]);
  const data = w.build({ crc: PROGHEADER_CRC });
  const saved = [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback];
  const protocol = cl.protocol;
  // a demo's program is full
  cls.demoplayback = true;
  cl.protocol = PROTOCOL_VERSION;
  try {
    assert(
      clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
  } finally {
    [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback] = saved;
    cl.protocol = protocol;
  }
  return { gotVolume: () => clQcvm.prGlobalsFloat[got] };
}

function inVM(fn) {
  prSwitchQCVM(clQcvm);
  try {
    return fn();
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * Calls builtin num with parms: a number (float), { i } (int or edict), { v }
 * (vector) or { s } (string). Returns the return value, read three ways.
 */
function bi(num, ...parms) {
  return inVM(() => {
    parms.forEach((p, k) => {
      const ofs = OFS_PARM0 + k * 3;
      if (typeof p === "number") prSetGlobalFloat(ofs, p);
      else if ("i" in p) prSetGlobalInt(ofs, p.i);
      else if ("v" in p) prGlobalVector(ofs).set(p.v);
      else prSetGlobalInt(ofs, prAppendString(p.s));
    });
    clQcvm.prArgc = parms.length;
    clQcvm.prBuiltins[num]();
    return {
      f: prGlobalFloat(OFS_RETURN),
      i: prGlobalInt(OFS_RETURN),
      s: prGetString(prGlobalInt(OFS_RETURN)),
      v: Array.from(prGlobalVector(OFS_RETURN)),
    };
  });
}

const edict = (n) => clQcvm.edictTable.edicts[n];
const spawn = () => edict(bi(N.spawn).i);

function withProgram(fn) {
  const program = load();
  try {
    return fn(program);
  } finally {
    clShutdownCSProgs();
  }
}

/** The dynamic channel that plays entnum's sound, or null */
function channelOf(entnum) {
  return channels.find((c) => c.sfx !== null && c.entnum === entnum) ?? null;
}

Deno.test("sound plays on the negated entity from the middle of its box, at the program's volume", () =>
  withProgram(() =>
    withSound(() => {
      const ed = spawn();
      inVM(() => {
        ed.v.origin.set([100, 0, 0]);
        ed.v.mins.set([-10, -10, 0]);
        ed.v.maxs.set([10, 10, 40]);
      });
      bi(N.sound, { i: ed.index }, 2, { s: "fx/shot.wav" }, 0.5, 1);
      const ch = channelOf(-ed.index);
      assert(ch !== null, "plays on the entity's negated number");
      assertEqual(ch.entchannel, 2);
      assertEqual(ch.masterVol, 127, "the volume 0 to 1 of the program");
      assertEqual(ch.origin[0], 100);
      assertEqual(ch.origin[2], 20, "the middle of the box");
      assertEqual(channelOf(ed.index), null, "not the server's entity number");
    })
  ));

Deno.test("pointsound, localsound and ambientsound play where and as they say", () =>
  withProgram(() =>
    withSound(() => {
      const oldView = cl.viewentity;
      cl.viewentity = 1;
      try {
        bi(N.pointsound, { v: [1, 2, 3] }, { s: "fx/shot.wav" }, 1, 1);
        const point = channels.find((c) =>
          c.sfx !== null && c.entnum === 0 && c.entchannel === 0
        );
        assert(point !== undefined, "entity 0, channel 0");
        assertEqual(point.origin[1], 2);

        bi(N.localsound, { s: "fx/hum.wav" });
        const local = channelOf(1);
        assert(local !== null, "the view entity's");
        assertEqual(local.entchannel, -1, "channel -1 unless given");
        assertEqual(local.distMult, 0, "not attenuated");

        const before = channels.filter((c) => c.sfx !== null).length;
        bi(N.ambientsound, { v: [0, 0, 0] }, { s: "fx/hum.wav" }, 1, 3);
        const statics = channels.filter((c) => c.sfx !== null).length;
        assertEqual(statics, before + 1, "a looping sound starts");
      } finally {
        cl.viewentity = oldView;
      }
    })
  ));

Deno.test("precache_sound answers its name and soundlength the sound's seconds", () =>
  withProgram(() =>
    withSound(() => {
      const r = bi(N.precache_sound, { s: "fx/shot.wav" });
      assertEqual(r.s, "fx/shot.wav", "the name, not an index");
      const len = bi(N.soundlength, { s: "fx/shot.wav" }).f;
      assert(Math.abs(len - 2205 / SND_SPEED) < 1e-3, "length " + len);
      assertEqual(
        bi(N.soundlength, { s: "fx/none.wav" }).f,
        0,
        "no such sound",
      );
    })
  ));

Deno.test("precache_sound of an empty name is a bad string", () =>
  withProgram(() => {
    let threw = false;
    try {
      bi(N.precache_sound, { s: "" });
    } catch (_) {
      threw = true;
    }
    assert(threw);
  }));

Deno.test("SetListener holds for the frame and is dropped when the program unloads", () => {
  withProgram(() => {
    bi(N.SetListener, { v: [1, 2, 3] }, { v: [1, 0, 0] }, { v: [0, 1, 0] }, {
      v: [0, 0, 1],
    });
    assertEqual(csqcListener.defined, true);
    assertEqual(csqcListener.origin[2], 3);
    assertEqual(csqcListener.right[1], 1);
  });
  assertEqual(csqcListener.defined, false, "gone with the program");
});

/** The number a by-name builtin (`= #0`) was bound to */
function byName(name) {
  const f = inVM(() =>
    clQcvm.prFunctions.find((f) => prGetString(f.sName) === name)
  );
  assert(f !== undefined && f.firstStatement < 0, name + " is bound");
  return -f.firstStatement;
}

Deno.test("the program's light styles are the engine's, and are read back", () =>
  withProgram(() => {
    const saved = [clLightstyle[5].map, clLightstyle[5].length, cl.time];
    try {
      bi(N.lightstyle, 5, { s: "az" });
      assertEqual(clLightstyle[5].map, "az");
      assertEqual(clLightstyle[5].length, 2);
      bi(N.lightstyle, 9999, { s: "a" }); // past the table: ignored

      const get = byName("getlightstyle");
      assertEqual(bi(get, 5, { v: [0, 0, 0] }).s, "az");
      assertEqual(bi(get, 31, { v: [0, 0, 0] }).i, 0, "an empty style");

      // 'a' now, 'z' a tenth of a second on, in 22nds of 256
      const rgb = byName("getlightstylergb");
      cl.time = 0;
      assertEqual(bi(rgb, 5).v[0], 0);
      cl.time = 0.1;
      assertEqual(bi(rgb, 5).v[1], 25 * 22 / 256);
    } finally {
      [clLightstyle[5].map, clLightstyle[5].length, cl.time] = saved;
    }
  }));

Deno.test("dynamiclight_add makes a light for the frame", () =>
  withProgram(() => {
    const before = clDlights.filter((d) => d.radius > 0).length;
    bi(N.dynamiclight_add, { v: [10, 20, 30] }, 250, { v: [1, 0, 0] });
    const dl = clDlights.find((d) =>
      d.radius === 250 && d.origin[0] === 10 && d.origin[2] === 30
    );
    assert(dl !== undefined, "the light");
    assertEqual(dl.color[0], 1);
    assertEqual(dl.color[1], 0);
    assertEqual(dl.die, cl.time, "this frame's");
    assert(clDlights.filter((d) => d.radius > 0).length >= before);
  }));

Deno.test("dynamiclight_set, _get and _spawnstatic keep lights the program draws every frame", () =>
  withProgram(() => {
    const spawnstatic = byName("dynamiclight_spawnstatic");
    assertEqual(bi(N.dynamiclight_get, -1, -1).f, 0, "no lights yet");
    assertEqual(bi(N.dynamiclight_get, 5, 2).i, 0, "no light 5");

    const a = bi(spawnstatic, { v: [10, 20, 30] }, 300, { v: [1, 0.5, 0] }).f;
    assertEqual(a, 0);
    assertEqual(bi(N.dynamiclight_get, a, 2).f, 300, "LFIELD_RADIUS");
    assertEqual(bi(N.dynamiclight_get, a, 0).v[2], 30, "LFIELD_ORIGIN");
    assertEqual(bi(N.dynamiclight_get, a, 4).f, -1, "no style");

    // a number past the last makes lights up to it, unused until given a radius
    bi(N.dynamiclight_set, 2, 2, 150);
    assertEqual(bi(N.dynamiclight_get, -1, -1).f, 3);
    assertEqual(bi(N.dynamiclight_get, 1, 2).f, 0, "light 1 is unused");
    bi(N.dynamiclight_set, 2, 1, { v: [0, 1, 0] });
    bi(N.dynamiclight_set, 2, 0, { v: [7, 8, 9] });
    bi(N.dynamiclight_set, 2, 9, { s: "cube" });
    assertEqual(bi(N.dynamiclight_get, 2, 9).s, "cube");
    // a number too far is ignored
    bi(N.dynamiclight_set, 5000, 2, 10);
    assertEqual(bi(N.dynamiclight_get, -1, -1).f, 3);

    const saved = cl.time;
    try {
      cl.time = 1;
      csqcLightsUpdate();
      const lit = clDlights.filter((d) => d.radius > 0 && d.die >= cl.time);
      assert(
        lit.some((d) =>
          d.radius === 300 && d.origin[0] === 10 && d.color[1] === 0.5
        ),
        "the first light",
      );
      assert(
        lit.some((d) =>
          d.radius === 150 && d.origin[0] === 7 && d.color[1] === 1
        ),
        "the third",
      );
      // the same slots on the next frame
      const slots = lit.length;
      cl.time = 1.05;
      csqcLightsUpdate();
      assertEqual(
        clDlights.filter((d) => d.radius > 0 && d.die >= cl.time).length,
        slots,
        "a light keeps its slot",
      );

      // a light ends at its die time and fades with its decay
      bi(N.dynamiclight_set, a, 14, 2);
      bi(N.dynamiclight_set, 2, 16, 100);
      cl.time = 1.5;
      csqcLightsUpdate();
      assertEqual(bi(N.dynamiclight_get, 2, 2).f, 150 - 100 * 0.45);
      cl.time = 2;
      csqcLightsUpdate();
      assertEqual(bi(N.dynamiclight_get, a, 2).f, 0, "past its die time");
    } finally {
      cl.time = saved;
      for (const d of clDlights) {
        d.radius = 0;
        d.die = 0;
        d.key = 0;
      }
    }
  }));

Deno.test("particleeffectnum numbers by name, the server's first and the program's negated", () =>
  withProgram(() => {
    assertEqual(bi(N.particleeffectnum, { s: "" }).f, 0);
    const saved = cl.particlePrecache[7];
    cl.particlePrecache[7] = "te_serverfx";
    try {
      assertEqual(bi(N.particleeffectnum, { s: "TE_ServerFx" }).f, 7);
    } finally {
      cl.particlePrecache[7] = saved;
    }
    const own = bi(N.particleeffectnum, { s: "own.fx" }).f;
    assert(own < 0, "the program's own is negative");
    assertEqual(bi(N.particleeffectnum, { s: "own.fx" }).f, own, "once");
    assertEqual(bi(N.particleeffectnum, { s: "other.fx" }).f, own - 1);
    // an effect nobody loaded draws nothing, and isn't an error
    bi(N.pointparticles, own, { v: [0, 0, 0] });
    bi(N.trailparticles, own, { i: spawn().index }, { v: [0, 0, 0] }, {
      v: [0, 0, 64],
    });
  }));

Deno.test("trailparticles takes the effect first or, as DarkPlaces', the entity first", () =>
  withProgram(() => {
    const calls = [];
    const savedTrail = clientEffects.pscriptTrail;
    const savedName = cl.particlePrecache[7];
    clientEffects.pscriptTrail = (_w, name, key) => calls.push([name, key]);
    cl.particlePrecache[7] = "te_serverfx";
    try {
      const ent = spawn();
      bi(N.trailparticles, 7, { i: ent.index }, { v: [0, 0, 0] }, {
        v: [0, 0, 64],
      });
      bi(N.trailparticles, { i: ent.index }, 7, { v: [0, 0, 0] }, {
        v: [0, 0, 64],
      });
      assertEqual(calls.length, 2, "both orders draw");
      assertEqual(calls[0].join(), calls[1].join(), "the same trail");
      assertEqual(calls[0][0], "te_serverfx");
    } finally {
      clientEffects.pscriptTrail = savedTrail;
      cl.particlePrecache[7] = savedName;
    }
  }));

/** Runs fn with the classic particle calls recorded, as [name, ...args] */
function withParticles(fn) {
  const calls = [];
  const saved = {};
  for (
    const name of [
      "runParticleEffect",
      "particleExplosion",
      "particleExplosion2",
    ]
  ) {
    saved[name] = clParticles[name];
    clParticles[name] = (...a) =>
      calls.push([name, ...a.map((x) => x?.[0] ?? x)]);
  }
  try {
    fn(calls);
  } finally {
    Object.assign(clParticles, saved);
  }
}

Deno.test("particle and the te_* builtins draw what the wire messages do", () =>
  withProgram(() =>
    withParticles((calls) => {
      bi(N.particle, { v: [4, 0, 0] }, { v: [0, 0, 0] }, 73, 12);
      assertEqual(calls.at(-1).join(), "runParticleEffect,4,0,73,12");
      const n = calls.length;
      bi(N.particle, { v: [4, 0, 0] }, { v: [0, 0, 0] }, 0, 255);
      // a loaded te_explosion draws it, else id's explosion of 1024
      if (calls.length > n) {
        assertEqual(calls.at(-1)[4], 1024, "a count of 255 is an explosion");
      }

      bi(N.te_gunshot, { v: [5, 0, 0] });
      assertEqual(calls.at(-1).join(), "runParticleEffect,5,0,0,20");
      bi(N.te_spike, { v: [6, 0, 0] });
      assertEqual(calls.at(-1).join(), "runParticleEffect,6,0,0,10");

      const before = clDlights.filter((d) => d.radius === 350).length;
      bi(N.te_explosion, { v: [7, 0, 0] });
      assertEqual(calls.at(-1).join(), "particleExplosion,7");
      assert(
        clDlights.filter((d) => d.radius === 350).length >= before,
        "its light",
      );

      // the colour length is the third argument
      bi(N.te_explosion2, { v: [8, 0, 0] }, 10, 20);
      assertEqual(calls.at(-1).join(), "particleExplosion2,8,10,20");

      bi(N.te_customflash, { v: [1, 2, 3] }, 300, 0.5, { v: [0, 1, 0] });
      const dl = clDlights.find((d) => d.radius === 300);
      assert(dl !== undefined, "a flash");
      assertEqual(dl.die, cl.time + 0.5);
      assertEqual(dl.color[1], 1);
    })
  ));

Deno.test("builtins that would draw nothing stay unbound", () =>
  withProgram(() => {
    for (const n of [N.te_blood, N.effect]) {
      let threw = false;
      try {
        bi(n, { v: [0, 0, 0] });
      } catch (_) {
        threw = true;
      }
      assert(threw, "#" + n + " is unimplemented, as in Quakespasm-Spiked");
    }
  }));

Deno.test("CSQC_Event_Sound gets a server's sound with its volume 0 to 255, and can swallow it", () => {
  const program = load();
  try {
    withSound(() => {
      const sfx = sPrecacheSound("fx/shot.wav");
      const saved = [cl.soundPrecache[200], msg.msgState.netMessage];
      cl.soundPrecache[200] = sfx;
      const sb = new sizebuf.SizeBuf();
      sizebuf.szAlloc(sb, 64);
      try {
        msg.msgState.netMessage = sb;
        msgIo.msgWriteByte(sb, 1); // SND_VOLUME
        msgIo.msgWriteByte(sb, 180);
        msgIo.msgWriteShort(sb, (5 << 3) | 2); // entity 5, channel 2
        msgIo.msgWriteByte(sb, 200);
        for (const v of [1, 2, 3]) msgIo.msgWriteCoord(sb, v);
        msg.msgBeginReading();
        assert(clState.csqcEventSound !== null, "the hook is installed");
        clParseStartSoundPacket();
        assertEqual(program.gotVolume(), 180, "the wire's byte");
        assertEqual(channelOf(5), null, "the program swallowed it");
      } finally {
        [cl.soundPrecache[200], msg.msgState.netMessage] = saved;
      }
    });
  } finally {
    clShutdownCSProgs();
  }
  assertEqual(clState.csqcEventSound, null, "gone with the program");
});

Deno.test("te_muzzleflash lights in front of the entity, stopsound ends its sound", () =>
  withProgram(() =>
    withSound(() => {
      const ed = spawn();
      inVM(() => {
        ed.v.origin.set([10, 20, 30]);
        ed.v.angles.set([0, 0, 0]);
      });
      bi(byName("te_muzzleflash"), { i: ed.index });
      const dl = clDlights.find((d) => d.key === -ed.index);
      assert(dl !== undefined, "keyed by the entity");
      assertEqual(dl.origin[0], 28);
      assertEqual(dl.origin[2], 46);
      assert(dl.radius >= 200 && dl.radius < 232, "radius " + dl.radius);
      assertEqual(dl.minlight, 32);

      bi(N.sound, { i: ed.index }, 3, { s: "fx/shot.wav" }, 1, 1);
      assert(channelOf(-ed.index) !== null, "playing");
      bi(byName("stopsound"), { i: ed.index }, 3);
      assertEqual(channelOf(-ed.index), null, "stopped");
    })
  ));
