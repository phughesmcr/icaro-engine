// parse/clientdata.ts: svc_clientdata.

import { assertEqual } from "../../../support/assert.ts";
import { required } from "../../../support/required.ts";
import type { SizeBufLike } from "../../../../src/net/framing.ts";
import { msgState } from "../../../../src/net/msg_read.ts";
import { withServerMessage } from "../../../support/server_messages.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const {
  clParseServerMessage,
} = await import("../../../../src/client/net/parse/message.ts");
const { cl, cls } = await import("../../../../src/client/session.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const msg = await import("../../../../src/net/msg_read.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const engine_defs = await import("../../../../src/sim/limits.ts");
const protocol_defs = await import(
  "../../../../src/net/protocol/protocol_defs.ts"
);
const { TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
await import("../../../support/client_calls.ts");
const client_host = await import("../../../../src/host/client_port.ts");
const { msgWriteByte } = msgIo;
const { clParseClientdata } = await import(
  "../../../../src/client/net/parse/clientdata.ts"
);
await import("../../../support/model_bind.ts");

Deno.test("svc_clientdata stops pitch drift during signon", () => {
  const saved = {
    signon: cls.signon,
    nodrift: cl.nodrift,
    laststop: cl.laststop,
    pitchvel: cl.pitchvel,
    time: cl.time,
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    items: cl.items,
    onground: cl.onground,
    inwater: cl.inwater,
    stats: Int32Array.from(cl.stats),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;

    for (
      const [signon, drifting] of [[2, false], [
        client_host.SIGNONS,
        true,
      ]] as const
    ) {
      cls.signon = signon;
      cl.time = 3;
      cl.laststop = 0;
      cl.nodrift = false;
      cl.pitchvel = 10;
      // bits 0: items, health, ammo, four ammo counts and the weapon
      net_framing.netMessage.cursize = 16;
      net_framing.netMessage.data.fill(0);
      msg.msgBeginReading();

      clParseClientdata(0);

      assertEqual(cl.nodrift, !drifting, "nodrift at signon " + signon);
      assertEqual(
        cl.laststop,
        drifting ? 0 : 3,
        "laststop at signon " + signon,
      );
    }
  } finally {
    cls.signon = saved.signon;
    cl.nodrift = saved.nodrift;
    cl.laststop = saved.laststop;
    cl.pitchvel = saved.pitchvel;
    cl.time = saved.time;
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.items = saved.items;
    cl.onground = saved.onground;
    cl.inwater = saved.inwater;
    cl.stats.set(saved.stats);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

Deno.test("svc_clientdata sets the view height and ideal pitch stats a client program reads", () => {
  const saved = {
    signon: cls.signon,
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    items: cl.items,
    stats: Int32Array.from(cl.stats),
    statsf: Float32Array.from(cl.statsf),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    cls.signon = client_host.SIGNONS;
    const parse = (bytes: number[], bits: number) => {
      net_framing.netMessage.data.fill(0);
      net_framing.netMessage.data.set(bytes);
      net_framing.netMessage.cursize = 32;
      msg.msgBeginReading();
      clParseClientdata(bits);
    };

    parse([17, 5], protocol_defs.SU_VIEWHEIGHT | protocol_defs.SU_IDEALPITCH);
    assertEqual(cl.viewheight, 17, "viewheight");
    assertEqual(cl.stats[engine_defs.STAT_VIEWHEIGHT], 17, "stat");
    assertEqual(cl.statsf[engine_defs.STAT_VIEWHEIGHT], 17, "float stat");
    assertEqual(cl.stats[engine_defs.STAT_IDEALPITCH], 5, "idealpitch stat");
    assertEqual(cl.statsf[engine_defs.STAT_IDEALPITCH], 5, "float stat");

    parse([], 0);
    assertEqual(cl.stats[engine_defs.STAT_VIEWHEIGHT], 22, "the default");
    assertEqual(cl.statsf[engine_defs.STAT_VIEWHEIGHT], 22, "the default f");
    assertEqual(cl.stats[engine_defs.STAT_IDEALPITCH], 0, "no ideal pitch");
    assertEqual(cl.statsf[engine_defs.STAT_IDEALPITCH], 0, "no ideal pitch f");
  } finally {
    cls.signon = saved.signon;
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.items = saved.items;
    cl.stats.set(saved.stats);
    cl.statsf.set(saved.statsf);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

Deno.test("a message without svc_clientdata leaves cl.onground alone", () => {
  const onground = cl.onground;
  try {
    cl.onground = true;
    withServerMessage(
      (m: SizeBufLike) => msgWriteByte(m, 1), // svc_nop
      () => clParseServerMessage(),
    );
    assertEqual(cl.onground, true, "onground");
  } finally {
    cl.onground = onground;
  }
});

Deno.test("svc_playerinfo refuses a bit of PF_EXTEND2's byte this revision doesn't define", async () => {
  const { clientHostCalls } = await import(
    "../../../../src/client/host_calls.ts"
  );
  const { withServerBytes } = await import(
    "../../../support/server_messages.ts"
  );
  const { clParsePlayerInfo } = await import(
    "../../../../src/client/net/parse/clientdata.ts"
  );
  const { PROTOCOL_ICARO, PF_EXTEND, PF_EXTEND2 } = protocol_defs;
  const saved = clientHostCalls.hostError;
  const errors: string[] = [];
  clientHostCalls.hostError = (text) => {
    errors.push(text);
    throw new Error(text);
  };
  try {
    // the player, the flags with both extend bytes, and bit 28, which no revision defines
    const bytes = [1, PF_EXTEND & 255, PF_EXTEND >> 8, PF_EXTEND2 >> 16, 0x10];
    let thrown: unknown = null;
    try {
      withServerBytes(PROTOCOL_ICARO, bytes, () => {
        msg.msgBeginReading();
        clParsePlayerInfo();
      });
    } catch (e) {
      thrown = e;
    }
    assertEqual(thrown !== null, true, "an unknown bit is a host error");
    assertEqual(
      errors[0].includes("unknown bits 0x10"),
      true,
      "the error names the bits",
    );
  } finally {
    clientHostCalls.hostError = saved;
  }
});

Deno.test("svc_playerinfo reads an origin as floats and a velocity as shorts", async () => {
  const { withServerBytes } = await import(
    "../../../support/server_messages.ts"
  );
  const { clParsePlayerInfo } = await import(
    "../../../../src/client/net/parse/clientdata.ts"
  );
  const { clGetPredictedPlayer } = await import(
    "../../../../src/client/predict/prediction.ts"
  );
  const { clSnapshotReset } = await import(
    "../../../../src/client/net/parse/snapshot.ts"
  );
  const { PROTOCOL_ICARO, PF_ORIGIN1, PF_ORIGIN2, PF_ORIGIN3 } = protocol_defs;
  const { PF_VELOCITY1, PF_VELOCITY3 } = protocol_defs;
  const bytes: number[] = [];
  const float = (v: number) => {
    const d = new DataView(new ArrayBuffer(4));
    d.setFloat32(0, v, true);
    for (let i = 0; i < 4; i++) bytes.push(d.getUint8(i));
  };
  // no svc_serversequence: from the defaults, as a reliable message
  const flags = PF_ORIGIN1 | PF_ORIGIN2 | PF_ORIGIN3 | PF_VELOCITY1 |
    PF_VELOCITY3;
  bytes.push(6, flags & 255, flags >> 8); // slot 6, no PF_EXTEND
  float(100.0625);
  float(-50.3);
  float(24.01);
  bytes.push(319 & 255, 319 >> 8, -12 & 255, 255);
  withServerBytes(PROTOCOL_ICARO, bytes, () => {
    clSnapshotReset();
    msg.msgBeginReading();
    clParsePlayerInfo();
    assertEqual(msgState.msgBadRead, false, "read to the end");
    assertEqual(msgState.msgReadCount === bytes.length, true, "all of it");
  });
  const p = required(clGetPredictedPlayer(6), "player 6");
  assertEqual(
    Array.from(p.stateOrigin).join(),
    [100.0625, -50.3, 24.01].map(Math.fround).join(),
    "the origin",
  );
  assertEqual(
    Array.from(p.stateVelocity).join(),
    "319,0,-12",
    "the velocity",
  );
  p.active = false;
});

Deno.test("svc_clientdata reads ammo above 255 and a mission pack's no weapon", async () => {
  const { comArgsState } = await import(
    "../../../../src/console/args_state.ts"
  );
  const { STAT_SHELLS, STAT_ACTIVEWEAPON, STAT_ARMOR } = engine_defs;
  const { SU_EXTEND1, SU_SHELLS2, SU_ARMOR, SU_ARMOR2 } = protocol_defs;
  const savedMission = comArgsState.missionPack;
  const saved = {
    stats: Int32Array.from(cl.stats),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
    signon: cls.signon,
  };
  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    cls.signon = client_host.SIGNONS;
    const parse = (bytes: number[], bits: number) => {
      net_framing.netMessage.data.fill(0);
      net_framing.netMessage.data.set(bytes);
      net_framing.netMessage.cursize = bytes.length;
      msg.msgBeginReading();
      clParseClientdata(bits);
      assertEqual(msgState.msgBadRead, false, "not read past the end");
      assertEqual(msgState.msgReadCount, bytes.length, "read to the end");
    };
    // extension byte, items, armor, health, ammo, shells..cells, weapon,
    // then the high bytes of armor and shells
    const high = (SU_SHELLS2 | SU_ARMOR2) >> 16;
    const bytes = (weapon: number) => [
      high,
      0,
      0,
      0,
      0,
      250,
      100,
      0,
      9,
      44,
      2,
      3,
      4,
      weapon,
      0,
      1,
    ];
    comArgsState.missionPack = true;
    parse(bytes(12), SU_EXTEND1 | SU_ARMOR);
    assertEqual(cl.stats[STAT_SHELLS], 300, "shells, with the high byte");
    assertEqual(cl.stats[STAT_ARMOR], 250, "armour");
    assertEqual(cl.stats[STAT_ACTIVEWEAPON], 1 << 12, "the weapon's bit");
    parse(bytes(255), SU_EXTEND1 | SU_ARMOR);
    assertEqual(cl.stats[STAT_ACTIVEWEAPON], 0, "no weapon: no icon");
  } finally {
    comArgsState.missionPack = savedMission;
    cl.stats.set(saved.stats);
    cls.signon = saved.signon;
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

Deno.test("svc_playerinfo for a slot past the players leaves other entities' PF_EXTEND fields alone", async () => {
  const { withServerBytes } = await import(
    "../../../support/server_messages.ts"
  );
  const { clParsePlayerInfo } = await import(
    "../../../../src/client/net/parse/clientdata.ts"
  );
  const { clEntityScale } = await import(
    "../../../../src/client/net/parse/entity_ext.ts"
  );
  const { PROTOCOL_ICARO, PF_EXTEND, PF_SCALE } = protocol_defs;
  const { ENTSCALE_DEFAULT } = engine_defs;
  // slot 200, PF_EXTEND with PF_SCALE, then a scale
  const bytes = [200, PF_EXTEND & 255, PF_EXTEND >> 8, PF_SCALE >> 16];
  bytes.push(ENTSCALE_DEFAULT + 32);
  withServerBytes(PROTOCOL_ICARO, bytes, () => {
    msg.msgBeginReading();
    clParsePlayerInfo();
    assertEqual(msgState.msgBadRead, false, "read to the end");
    assertEqual(msgState.msgReadCount === bytes.length, true, "all of it");
  });
  assertEqual(clEntityScale(201), ENTSCALE_DEFAULT, "entity 201's scale");
});

Deno.test("svc_playerinfo with a model index past MAX_MODELS is a host error", async () => {
  const { withServerBytes, expectHostError } = await import(
    "../../../support/server_messages.ts"
  );
  const { clParsePlayerInfo } = await import(
    "../../../../src/client/net/parse/clientdata.ts"
  );
  const { PROTOCOL_ICARO, PF_MODEL } = protocol_defs;
  const bad = engine_defs.MAX_MODELS + 904;
  // slot 1, PF_MODEL, then the model
  const bytes = [1, PF_MODEL & 255, PF_MODEL >> 8];
  bytes.push(bad & 255, bad >> 8);
  expectHostError(() => {
    withServerBytes(PROTOCOL_ICARO, bytes, () => {
      msg.msgBeginReading();
      clParsePlayerInfo();
    });
  }, "CL_ParsePlayerInfo: bad modelindex");
});

Deno.test("svc_playerinfo reads a player's box, and a player with none sent has the standard one", async () => {
  const { withServerBytes } = await import(
    "../../../support/server_messages.ts"
  );
  const { clParsePlayerInfo } = await import(
    "../../../../src/client/net/parse/clientdata.ts"
  );
  const { clGetPredictedPlayer } = await import(
    "../../../../src/client/predict/prediction.ts"
  );
  const { clSnapshotReset } = await import(
    "../../../../src/client/net/parse/snapshot.ts"
  );
  const { PROTOCOL_ICARO, PF_SIZE, PF_EXTEND, PF_EXTEND2 } = protocol_defs;
  const read = (slot: number, box: number[] | null) => {
    const bytes: number[] = [];
    const float = (v: number) => {
      const d = new DataView(new ArrayBuffer(4));
      d.setFloat32(0, v, true);
      for (let i = 0; i < 4; i++) bytes.push(d.getUint8(i));
    };
    const flags = box === null ? 0 : PF_SIZE | PF_EXTEND | PF_EXTEND2;
    bytes.push(slot, flags & 255, (flags >> 8) & 255);
    if (box !== null) bytes.push((flags >> 16) & 255, (flags >>> 24) & 255);
    if (box !== null) { for (const v of box) float(v); }
    withServerBytes(PROTOCOL_ICARO, bytes, () => {
      clSnapshotReset();
      msg.msgBeginReading();
      clParsePlayerInfo();
      assertEqual(msgState.msgBadRead, false, "read to the end");
      assertEqual(msgState.msgReadCount === bytes.length, true, "all of it");
    });
    return required(clGetPredictedPlayer(slot), "player " + slot);
  };
  let p = read(7, [-16, -16, -24, 16, 16, 12.5]);
  assertEqual(Array.from(p.mins).join(), "-16,-16,-24", "mins");
  assertEqual(Array.from(p.maxs).join(), "16,16,12.5", "maxs, exactly");
  p = read(7, null);
  assertEqual(Array.from(p.mins).join(), "-16,-16,-24", "the standard mins");
  assertEqual(Array.from(p.maxs).join(), "16,16,32", "the standard maxs");
  // a box that is not a number or is past any map is the standard one
  p = read(7, [NaN, -16, -24, 16, 16, 32]);
  assertEqual(Array.from(p.maxs).join(), "16,16,32", "NaN");
  p = read(7, [-16, -16, -24, 16, 1e9, 32]);
  assertEqual(Array.from(p.maxs).join(), "16,16,32", "too large");
  p.active = false;
});
